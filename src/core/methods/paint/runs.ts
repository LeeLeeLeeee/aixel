import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { PaintDocument } from '../../../shared/paint'
import { drawingLimit } from '../../ai/drawingLimit'
import type { MethodRunContext, MethodRuns } from '../../method'
import { encodePng } from '../../png'
import { compositePaint } from './composite'
import { comparePaintRun, takePaintRun } from './runCompare'
import { drawBackground, readBackground } from './pixelBackground'
import { designInputs, drawsDots, publishDesign } from './runDesign'
import { fixMask, generatorInput, scopedLayer } from './runMask'
import { crop, GENERATOR_SIZE, tileCrop } from './runPixels'
import { documentHash } from '../../stage'
import { pngUrl } from '../../stages/pictures'
import { completeDepth, prepareDepth } from './depthRun'
import { depthTask, designCount, feather, readScope } from './runScope'
import { applyMasked, maskedReceipt, paintApplyMasked, paintRead, readPaintRun } from './runTools'

const payload = z.discriminatedUnion('kind', [
  depthTask,
  z.object({ kind: z.literal('paint-design'), count: designCount.default(3), fromCandidate: z.string().min(1).optional(), reason: z.string().trim().min(1).optional() }).strict(),
  z.object({ kind: z.literal('paint-review'), question: z.string().trim().min(1).optional() }).strict(),
  z.object({ kind: z.literal('paint-masked'), reason: z.string().trim().min(1), featherPx: feather.default(0) }).strict()
])

async function generation(ctx: MethodRunContext, count: number, images: string[], instructions: string) {
  const command = [join(ctx.resourceRoot, 'resources', 'stages', 'gen.sh'), ctx.directory, String(count)]
  await writeFile(join(ctx.directory, 'prompt.txt'), instructions)
  const worker = ctx.run.worker
  const prompt = worker.type === 'cli' && worker.choice.tool === 'claude'
    ? `${instructions}\n\nBash로 다음 명령을 한 번 실행하고 결과를 확인하세요.\n${command.map((arg, i) => i === 2 ? arg : `"${arg.replace(/["\\$`]/g, '\\$&')}"`).join(' ')}`
    : `${instructions}\n\n내장 image_gen을 사용하고 이 실행 폴더의 out/candidate-1.png부터 out/candidate-${count}.png까지 저장하세요.`
  return { generation: { count, command, images }, prompt }
}

export const paintRuns: MethodRuns<PaintDocument> = {
  async prepare(task, doc, ctx) {
    const parsed = payload.safeParse(task.payload)
    if (!parsed.success) throw new Error('2D 실행 종류, 수정 이유 또는 생성 옵션을 확인해 주세요.')
    const args = parsed.data
    if (ctx.run.worker.type !== 'cli' || !['claude', 'codex'].includes(ctx.run.worker.choice.tool)) {
      throw new Error('2D 그림 실행은 Claude 또는 Codex에서 사용할 수 있습니다.')
    }
    if (args.kind === 'paint-design') {
      if (ctx.run.target.stageId !== '01-design') throw new Error('시안은 디자인에서 그릴 수 있습니다.')
      const scope = { ...args, fromCandidate: args.fromCandidate ?? null, reason: args.reason ?? null }
      if (await drawsDots(ctx.stage!.asset, scope)) {
        return { scope: { ...scope, count: 1, pixel: true }, permission: 'read', review: true, direct: true, prompt: '', generation: { count: 1, command: [] } }
      }
      const { images, prompt } = await designInputs(ctx, scope)
      return { scope, permission: 'read', review: true, ...await generation(ctx, scope.count, images, prompt) }
    }
    if (!doc) throw new Error('실행할 2D 작업본이 없습니다.')
    if (args.kind === 'paint-depth') {
      if (ctx.stage?.asset.meta.kind !== 'background' || !doc ||
          (ctx.stage.id !== '02-refine' && !(ctx.stage.id === '01-design' && ['draw', 'split'].includes(args.action)))) {
        throw new Error('배경 그림에서 실행해 주세요.')
      }
      const one = args.action === 'redraw' || args.action === 'fill'
      if (one !== (doc.schemaVersion === 2) || (one && !doc.layers.some(l => l.id === args.id))) throw new Error('다시 그릴 겹을 골라 주세요.')
      return { scope: args, permission: 'edit', direct: true, prompt: '' }
    }
    if (args.kind === 'paint-review') {
      return { scope: { kind: args.kind }, permission: 'read', review: true, prompt: args.question ?? 'paint_read로 합성 그림을 보고 수정할 곳을 알려 주세요.' }
    }
    if (ctx.run.target.stageId !== '02-refine') throw new Error('마스크 다시 그리기는 다듬기에서 할 수 있습니다.')
    const write = await fixMask(doc, ctx.blobs, args.featherPx)
    const { sourceBounds, generatorBox } = write
    const layer = scopedLayer(doc, write)
    const [source, composite, mask] = await Promise.all([
      tileCrop(ctx.blobs, doc, layer.tiles, sourceBounds),
      compositePaint(doc, ctx.blobs).then((image) => crop(image, sourceBounds)),
      tileCrop(ctx.blobs, doc, write.mask.tiles, sourceBounds)
    ])
    const pictures = [
      ['source-candidate.png', source], ['reference-1.png', composite], ['painted-mask.png', mask]
    ] as const
    await Promise.all(pictures.map(([name, image]) => writeFile(join(ctx.directory, name), encodePng(generatorInput(image, generatorBox, name === 'painted-mask.png')))))
    const instructions = [
      '2D 그림을 다시 그립니다. source-candidate.png가 대상 레이어이며 reference-1.png는 같은 위치의 합성 참고 그림입니다.',
      'painted-mask.png의 불투명한 부분만 수정하세요. 나머지 위치, 크기, 투명도 및 주위 그림을 유지하세요.',
      '결과는 같은 구도의 정사각형 RGBA PNG 한 장으로 저장하세요.',
      drawingLimit(1),
      `수정 이유: ${args.reason}`
    ].join('\n')
    const warning = Math.max(sourceBounds.width, sourceBounds.height) > GENERATOR_SIZE ? '줄여서 그린 뒤 키웁니다' : undefined
    return {
      scope: { kind: args.kind, reason: args.reason, canvas: doc.canvas, write }, permission: 'edit', warning,
      ...await generation(ctx, 1, pictures.map(([name]) => join(ctx.directory, name)), instructions)
    }
  },
  tools(value) {
    const scope = readScope(value)
    if (scope.kind === 'paint-design' || scope.kind === 'paint-depth') return []
    return scope.kind === 'paint-masked' ? [paintRead, paintApplyMasked] : [paintRead]
  },
  direct(ctx) {
    const scope = readScope(ctx.scope)
    if (scope.kind === 'paint-depth') return prepareDepth(ctx, scope)
    if (scope.kind !== 'paint-design' || !scope.pixel) throw new Error('도트로 그리는 실행이 아닙니다.')
    return drawBackground(ctx, scope)
  },
  async complete(ctx) {
    const scope = readScope(ctx.scope)
    if (scope.kind === 'paint-depth') return completeDepth(ctx, scope)
    if (scope.kind === 'paint-design') {
      const warnings = scope.pixel ? await readBackground(ctx) : []
      return { candidateIds: await publishDesign(ctx, scope), message: warnings.join('\n') || undefined }
    }
    if (scope.kind === 'paint-review') return {}
    const { result } = await readPaintRun(ctx.tool)
    const receipt = await maskedReceipt(ctx.tool)
    if (receipt) {
      if (receipt.hash !== result.baseHash) throw new Error('AI 그림과 저장한 결과의 해시가 다릅니다.')
      return { detail: receipt.alignmentWarning }
    }
    const applied = await applyMasked(ctx.tool, { baseHash: result.baseHash, before: result.before, reason: scope.reason })
    return { detail: applied.alignmentWarning }
  },
  async compare(base, ai, mine, ctx) {
    if (readScope(ctx.scope).kind !== 'paint-depth') return comparePaintRun(base, ai, mine, ctx)
    const picture = async (doc: PaintDocument) => pngUrl(encodePng(await compositePaint(doc, ctx.blobs)))
    return { summary: { beforePreview: await picture(mine), afterPreview: await picture(ai) }, detail: { kind: 'paint-depth' } }
  },
  async take(base, ai, mine, detail, ctx) {
    if (readScope(ctx.scope).kind !== 'paint-depth') return takePaintRun(base, ai, mine, detail, ctx)
    if (ctx.blockedWhy) throw new Error(ctx.blockedWhy)
    if (documentHash(base) !== documentHash(mine)) throw new Error('실행 뒤에 배경이 바뀌었습니다. 다시 실행해 주세요.')
    return [{ type: 'paint-background', before: mine, after: ai }]
  }
}
