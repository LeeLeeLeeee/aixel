import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { standingRow, type PaintDocument } from '../../../shared/paint'
import { aiDraftStageId } from '../../aiDraft'
import { author, save } from '../../ai/toolBase'
import { methodDraftTarget } from '../../ai/methodAccess'
import type { BlobStore } from '../../blobs'
import type { MethodRunContext, MethodRunCompletionContext } from '../../method'
import { encodePng, type Rgba } from '../../png'
import { documentHash, StageStore } from '../../stage'
import { fill, lookCommand, readWords } from '../../stages/drawCode'
import { backgroundInput, readBackgroundLayers } from './backgroundLayers'
import { checkDepth } from './checks'
import { compositePaint } from './composite'
import { fitBackground } from './runDesign'
import type { PaintRunScope } from './runScope'
import { readPaintSettings } from './settings'
import { decodePaintPng, paintDocumentFromImage, paintTilesFromImage } from './tiles'

type Task = Extract<PaintRunScope, { kind: 'paint-depth' }>

async function inputFor(ctx: MethodRunContext, doc: PaintDocument) {
  const settings = await readPaintSettings(ctx.stage!.asset)
  if (settings.kind !== 'background') throw new Error('배경을 골라 주세요.')
  const image = await compositePaint(doc, ctx.blobs)
  const { size, pixel } = settings.background
  const fitted = doc.schemaVersion === 1 && (image.width !== size.width || image.height !== size.height)
  return backgroundInput(fitted ? fitBackground(image, size) : image, !!pixel || !!doc.pixel)
}

export async function dotBackground(image: Rgba, blobs: BlobStore): Promise<PaintDocument> {
  return { ...await paintDocumentFromImage(image, blobs, '도트 배경'), pixel: true }
}

async function result(ctx: MethodRunContext, task: Task, before: PaintDocument) {
  const out = join(ctx.directory, 'out')
  if (task.action === 'dots') {
    const image = decodePaintPng(await readFile(join(out, 'dots.png')), before.canvas)
    return dotBackground(image, ctx.blobs)
  }
  if (before.schemaVersion === 1) return readBackgroundLayers(out, await inputFor(ctx, before), task.action === 'split', ctx.blobs)
  if (!task.id || !before.layers.some(layer => layer.id === task.id)) throw new Error('다시 그릴 겹이 없습니다.')
  const image = decodePaintPng(await readFile(join(out, task.id + '.png')), before.canvas)
  return replaceDepth(before, task.id, image, task.action === 'fill', ctx.blobs)
}

// Flood from the edges so that transparent space around a building stays transparent.
function exterior({ data, width, height }: Rgba) {
  const outside = new Uint8Array(width * height)
  const queue = new Int32Array(outside.length)
  let end = 0
  const visit = (p: number) => {
    if (outside[p] || data[p * 4 + 3]) return
    outside[p] = 1
    queue[end++] = p
  }
  for (let x = 0; x < width; x++) {
    visit(x)
    visit((height - 1) * width + x)
  }
  for (let y = 0; y < height; y++) {
    visit(y * width)
    visit(y * width + width - 1)
  }
  for (let i = 0; i < end; i++) {
    const p = queue[i]
    if (p % width) visit(p - 1)
    if (p % width < width - 1) visit(p + 1)
    if (p >= width) visit(p - width)
    if (p + width < outside.length) visit(p + width)
  }
  return outside
}

export async function replaceDepth(before: PaintDocument, id: string, image: Rgba, filling: boolean, blobs: BlobStore): Promise<PaintDocument> {
  const layers = before.layers.slice()
  const index = layers.findIndex(layer => layer.id === id)
  const layer = layers[index]
  const exposed = { ...before.exposed }
  const maskFor = (row: typeof layer) => compositePaint({ ...before, layers: [{ ...row, tiles: exposed[row.id] ?? [] }] }, blobs)
  if (filling) {
    const old = await compositePaint({ ...before, layers: [layer] }, blobs)
    const mask = layer.depth!.repeat ? null : await maskFor(layer)
    for (let i = 0; i < image.data.length; i += 4) {
      if (old.data[i + 3] === 255 || (mask && !mask.data[i + 3])) image.data.set(old.data.subarray(i, i + 4), i)
    }
  }
  layers[index] = { ...layer, tiles: await paintTilesFromImage(image, blobs) }
  // A line belongs to the old ground. Find it again in the new picture, as Paint does.
  if (!filling && layer.standingY !== undefined) layers[index].standingY = standingRow(image) ?? layer.standingY
  if (!filling) delete exposed[id]
  for (let i = 0; !filling && i < index; i++) {
    const back = layers[i]
    if (back.depth!.repeat || back.depth!.front) continue
    const target = await compositePaint({ ...before, layers: [back] }, blobs)
    const outside = exterior(target)
    const oldCover = await compositePaint({ ...before, layers: before.layers.slice(i + 1) }, blobs)
    const newCover = await compositePaint({ ...before, layers: layers.slice(i + 1) }, blobs)
    const mask = await maskFor(back)
    for (let k = 3; k < target.data.length; k += 4) {
      if (outside[k >> 2] || target.data[k] === 255 || newCover.data[k] === 255) mask.data[k] = 0
      else if (oldCover.data[k] === 255) mask.data.fill(255, k - 3, k + 1)
    }
    const tiles = await paintTilesFromImage(mask, blobs)
    if (tiles.length) exposed[back.id] = tiles
    else delete exposed[back.id]
  }
  const { exposed: _, ...doc } = before
  return { ...doc, layers, ...(Object.keys(exposed).length ? { exposed } : {}) }
}

export async function prepareDepth(ctx: MethodRunContext & { pythonPath?: string }, task: Task) {
  const { asset, id } = ctx.stage!
  const { document } = await new StageStore<PaintDocument>(asset, aiDraftStageId(id, ctx.run.runId)).readDraft()
  const { directory, resourceRoot } = ctx
  const { picture, precise, canvas } = await inputFor(ctx, document)
  const size = task.action === 'dots' || document.schemaVersion !== 1 ? document.canvas : canvas
  const given = join(directory, 'given')
  await mkdir(given, { recursive: true })
  const layers = document.schemaVersion !== 1 ? document.layers : []
  for (const layer of layers) {
    const image = await compositePaint({ ...document, layers: [layer] }, ctx.blobs)
    const tiles = document.exposed?.[layer.id]
    if (tiles && task.action === 'fill' && layer.id === task.id) {
      const mask = await compositePaint({ ...document, layers: [{ ...layer, tiles }] }, ctx.blobs)
      await writeFile(join(given, 'holes.png'), encodePng(mask))
    }
    await writeFile(join(given, layer.id + '.png'), encodePng(image))
  }
  const source = join(directory, 'picture.png')
  await writeFile(source, encodePng(picture))
  await writeFile(join(directory, 'job.json'), JSON.stringify({ ...size, ...task, precise, layers: layers.map(({ id, name, depth }) => ({ id, name, ...depth })) }))
  const command = lookCommand({ resourceRoot, pythonPath: ctx.pythonPath ?? 'python3' }, directory, 'background_look', ctx.run.worker)
  const words = await readWords(resourceRoot, 'background-depth.md')
  const prompt = fill([words.main, words[task.action], task.action === 'split' || task.action === 'draw' ? words.order : ''].join('\n'), {
    source: picture.width + '×' + picture.height, size: size.width + '×' + size.height, id: task.id ?? '', reason: task.reason ?? '',
    look: command.map(w => '"' + w + '"').join(' ')
  })
  return {
    prompt, command, direct: true as const, write: true,
    images: ctx.run.worker.type === 'cli' && ctx.run.worker.choice.tool === 'codex' ? [source] : undefined,
    async followUp() {
      try {
        const doc = await result(ctx, task, document)
        const issues = doc.schemaVersion !== 1 ? (await checkDepth(doc, ctx.blobs)).filter(c => c.level === 'block').map(c => c.text) : []
        if (task.action === 'split') {
          const wrong = await readFile(join(directory, 'view', 'wrong.txt'), 'utf8').catch(() => '명령으로 겹 경계를 검사해 주세요.')
          if (wrong) issues.push(wrong.slice(0, 500))
        }
        return issues.length ? issues.join('\n') + '\n잘못 간 칸과 빈 곳을 고친 뒤 같은 명령으로 다시 확인하세요.' : null
      } catch (error) {
        return '다음 문제를 고친 뒤 다시 실행하세요. ' + String(error).slice(0, 500)
      }
    }
  }
}

export async function completeDepth(ctx: MethodRunCompletionContext, task: Task) {
  const { stage } = await methodDraftTarget<PaintDocument>(ctx.tool, 'paint')
  const { document: before } = await stage.readDraft()
  const after = await result(ctx, task, before)
  const change = { type: 'paint-background', before, after } as const
  await ctx.beforePublish()
  await save(ctx.tool, () => stage.saveEdit({
    author: author(ctx.tool.key), reason: task.reason || '배경 그리기', baseHash: documentHash(before),
    changes: [change]
  }))
  return {}
}
