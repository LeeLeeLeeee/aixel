import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { PaintApplyMaskedRequest, PaintApplyMaskedResult, PaintDocument, PaintReadResult, PaintRect } from '../../../shared/paint'
import { assertCurrentMethodRun, methodDraftTarget } from '../../ai/methodAccess'
import { assertLive, author, defineTool, rectArg, requireEdit, save, type ToolContext } from '../../ai/toolBase'
import { exists, readJson, writeJsonAtomic } from '../../fsx'
import { withStageLock } from '../../stageLock'
import { canonicalJson } from '../../hash'
import { encodePng } from '../../png'
import { documentHash } from '../../stage'
import { compositePaint } from './composite'
import { maskedChanges, scopedLayer, tilePreconditions } from './runMask'
import { canvasRect, crop, tileCrop } from './runPixels'
import { readScope, tilePrecondition } from './runScope'
import { decodePaintPng, UnreadablePngError } from './tiles'

export function pngUrl(png: Buffer): string {
  return `data:image/png;base64,${png.toString('base64')}`
}

const MAX_OUTPUT_BYTES = 70 * 1024 * 1024

/** Only open the numbered output in the real work directory, without following an output symlink. */
export async function candidatePng(directory: string, number: number): Promise<Buffer> {
  const out = join(directory, 'out')
  const output = join(out, `candidate-${number}.png`)
  try {
    if ((await lstat(directory)).isSymbolicLink() || (await lstat(out)).isSymbolicLink() ||
        await realpath(out) !== join(await realpath(directory), 'out')) throw new Error('시안은 실행 폴더의 out 안에 저장해 주세요.')
    const handle = await open(output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > MAX_OUTPUT_BYTES) throw new Error('시안 PNG의 파일 종류나 크기 한도를 확인해 주세요.')
      if (stat.size < 33) throw new UnreadablePngError('시안 PNG의 파일 종류나 크기 한도를 확인해 주세요.')
      const bytes = Buffer.alloc(stat.size + 1)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset !== stat.size) throw new Error('읽는 동안 시안 PNG가 바뀌었습니다.')
      return bytes.subarray(0, offset)
    } finally {
      await handle.close()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`실행 폴더에 out/candidate-${number}.png가 없습니다.`)
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw new Error('시안 PNG의 바로가기는 읽을 수 없습니다.')
    throw error
  }
}

function grid(data: Uint8Array, width: number, height: number): string[][] {
  const hex = Buffer.from(data).toString('hex')
  return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => {
    const i = (y * width + x) * 8
    return `#${hex.slice(i, i + 8)}`
  }))
}

export async function readPaintRun(ctx: ToolContext, rect?: PaintRect): Promise<{ result: PaintReadResult; preview: Buffer }> {
  const scope = readScope(ctx.key.methodScope)
  const { asset, stage } = await methodDraftTarget<PaintDocument>(ctx, 'paint')
  const { document: doc } = await stage.readDraft()
  assertLive(ctx)
  const layer = scope.kind === 'paint-masked' ? scopedLayer(doc, scope.write) : null
  if (rect && (rect.width > 64 || rect.height > 64 || rect.x + rect.width > doc.canvas.width || rect.y + rect.height > doc.canvas.height)) {
    throw new Error('읽을 영역은 캔버스 안에서 가로·세로 64px 이하여야 합니다.')
  }
  const composite = await compositePaint(doc, asset.blobs)
  const preview = encodePng(composite)
  const area = rect && (layer ? await tileCrop(asset.blobs, doc, layer.tiles, rect) : crop(composite, rect))
  assertLive(ctx)
  return {
    preview,
    result: {
      baseHash: documentHash(doc), canvas: doc.canvas, preview: pngUrl(preview),
      scope: scope.kind === 'paint-masked' ? scope.write : null,
      before: scope.kind === 'paint-masked' ? tilePreconditions(doc, scope.write) : [],
      pixels: area ? grid(area.data, area.width, area.height) : null
    }
  }
}

const receiptName = 'masked-result.json'
const receiptSchema = z.object({ hash: z.string(), alignmentWarning: z.string().nullable() })

export async function maskedReceipt(ctx: ToolContext): Promise<z.infer<typeof receiptSchema> | null> {
  const { stage } = await methodDraftTarget<PaintDocument>(ctx, 'paint')
  const file = join(stage.dir, receiptName)
  return await exists(file) ? receiptSchema.parse(await readJson(file)) : null
}

export async function applyMasked(ctx: ToolContext, args: PaintApplyMaskedRequest): Promise<PaintApplyMaskedResult> {
  requireEdit(ctx)
  const scope = readScope(ctx.key.methodScope)
  if (scope.kind !== 'paint-masked') throw new Error('이 실행에는 다시 그릴 마스크가 없습니다.')
  const { asset, stage, directory } = await methodDraftTarget<PaintDocument>(ctx, 'paint')
  const reason = args.reason.trim()
  if (!reason) throw new Error('다시 그리는 이유를 적어 주세요.')
  const receipt = join(stage.dir, receiptName)
  const guard = async (): Promise<void> => {
    assertLive(ctx)
    await assertCurrentMethodRun(asset, ctx.key.stageId, ctx.key.runId)
    assertLive(ctx)
  }
  return save(ctx, () => withStageLock(join(stage.dir, '.masked-result.lock'), async () => {
    const drawn = decodePaintPng(await candidatePng(directory, 1))
    let base: PaintDocument | undefined
    let changes: Awaited<ReturnType<typeof maskedChanges>> | undefined
    const saved = await stage.saveEdit({
      author: author(ctx.key), reason, baseHash: args.baseHash, guard,
      async prepare(draft) {
        if (await exists(receipt) || draft.history.done.length) throw new Error('이 실행의 생성 PNG는 이미 적용했습니다.')
        base = draft.document
        if (canonicalJson(canvasRect(base.canvas)) !== canonicalJson(canvasRect(scope.canvas))) throw new Error('다시 그릴 캔버스 크기가 바뀌었습니다.')
        const supplied = [...args.before].sort((a, b) => a.y - b.y || a.x - b.x)
        if (canonicalJson(supplied) !== canonicalJson(tilePreconditions(base, scope.write))) throw new Error('다시 그릴 범위의 시작 타일 참조가 다릅니다. 그림을 다시 읽어 주세요.')
        changes = await maskedChanges(base, scope.write, drawn, asset.blobs)
        return changes.changedPixels ? [changes.change] : []
      }
    })
    if (!base || !changes) throw new Error('다시 그릴 작업본을 읽을 수 없습니다.')
    const { changedPixels, alignmentWarning } = changes
    const after = saved?.document ?? base
    const hash = documentHash(after)
    await writeJsonAtomic(receipt, { hash, alignmentWarning }, { beforeRename: guard })
    const [beforePreview, afterPreview] = await Promise.all([base, after].map(async (doc) => pngUrl(encodePng(await compositePaint(doc, asset.blobs)))))
    return { hash, changedPixels, beforePreview, afterPreview, alignmentWarning }
  }))
}

export const paintRead = defineTool({
  name: 'paint_read', title: '2D 그림 읽기', description: '합성 미리보기, 실행 범위와 타일 참조를 읽습니다. 색 격자는 64×64px까지 읽을 수 있습니다.',
  readOnly: true, input: { rect: rectArg.optional() },
  async run(ctx, { rect }) {
    const { result, preview } = await readPaintRun(ctx, rect)
    return { text: JSON.stringify(result), images: [{ label: '2D 그림 합성', png: preview }] }
  }
})

export const paintApplyMasked = defineTool({
  name: 'paint_apply_masked', title: '마스크에 다시 그린 그림 넣기', description: '실행 폴더의 out/candidate-1.png를 고정 마스크 안에만 넣습니다.',
  readOnly: false, input: { baseHash: z.string(), before: z.array(tilePrecondition).max(4096), reason: z.string().trim().min(1) },
  async run(ctx, args) {
    return { text: JSON.stringify(await applyMasked(ctx, args)), images: [] }
  }
})
