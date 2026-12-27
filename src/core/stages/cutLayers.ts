/**
 * W233: a drawn motion keeps one joined picture a cut. The layers it was joined from are kept beside it under the joined
 * picture's own hash, so they are found only while the cut is still that very picture, and again after an undo.
 */
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { LAYERS_STAGE, REDRAW_COLORS, REDRAW_LIMIT, type LayerSplitFailure } from '../../shared/characterLayers'
import type { CutLayer, CutLayersAction, CutLayersAnswer, CutLayersJob, CutLayersView, LayerMove, LayerSample, SampleView } from '../../shared/cutLayers'
import type { JsonValue } from '../../shared/json'
import type { StageTarget } from '../../shared/stages'
import { openAiDraft } from '../aiDraft'
import type { AssetHandle } from '../asset'
import type { BlobRef } from '../blobs'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { sha256 } from '../hash'
import type { PixelDocument } from '../methods/pixel/document'
import { drawOrder } from '../methods/pixel/grid'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, decodePng, encodePng, paste, pixelAt, type Rgba } from '../png'
import { documentHash, StageStore } from '../stage'
import type { DirectJob } from './directDraw'
import { readPartLayers } from './directPartLayers'
import { drawsWithCode, fill, lookCommand, readWords } from './drawCode'
import { changedLayerFiles, failureWords, measureLayers, readRedrawn, redrawColors, splitRequest, tooManyColors } from './layerSplit'
import type { PreparedMotionRun } from './motionRuns'
import { motionContext, readMotion } from './motions'
import { changedCells } from './pictures'
import { jointNotes, readVerdicts, type LookAt } from './jointCheck'
import { runRecordPath, type RunRecord } from './planRecord'
import { changesBetween, motionLimbs, recordPlannedNotes, type PlannedLive } from './plannedRuns'
import { celKey, isPlanned, readPlanRules } from './plannedMotion'
import { graphLock } from './state'
import { stillZoom, writeLook } from './stillDraw'

interface StoredLayer { id: string; name: string; image: BlobRef; redrawn?: true }
export interface KeptLayer { id: string; name: string; image: Rgba; redrawn?: true }

/** The share of the anchor's seen cells that may differ before it counts as turned or drawn another way. */
const TURNED = 0.15
const REACH = 16

const folderOf = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'cut-layers')
const failurePath = (stage: StageStore<PixelDocument>): string => join(folderOf(stage), 'split-failed.json')
const dataUrl = (image: Rgba): string => `data:image/png;base64,${encodePng(image).toString('base64')}`

/** Clear cells may hold any color under them: only what is seen counts. */
function pictureKey({ width, height, data }: Rgba): string {
  const seen = Buffer.from(data)
  for (let i = 0; i < seen.length; i += 4) if (!seen[i + 3]) seen.fill(0, i, i + 4)
  return sha256(Buffer.concat([Buffer.from(`${width}x${height}:`), seen]))
}

function joined(layers: readonly KeptLayer[], { width, height }: { width: number; height: number }): Rgba {
  const image = blankImage(width, height)
  for (const layer of layers) paste(image, layer.image, 0, 0)
  return image
}

export async function keepCutLayers(asset: AssetHandle, stage: StageStore<PixelDocument>, layers: readonly KeptLayer[]): Promise<void> {
  const rows = await Promise.all(layers.map(async ({ id, name, image, redrawn }): Promise<StoredLayer> =>
    ({ id, name, image: await asset.blobs.put(encodePng(image), 'png'), ...(redrawn && { redrawn }) })))
  await mkdir(folderOf(stage), { recursive: true })
  await writeJsonAtomic(join(folderOf(stage), `${pictureKey(joined(layers, layers[0].image))}.json`), { schemaVersion: 1, layers: rows } as unknown as JsonValue)
}

/** W240: a cut pasted from another motion of the character has that motion's layers. The key holds the size, so another size is never found. */
async function layersPath(stage: StageStore<PixelDocument>, picture: Rgba): Promise<string | null> {
  const name = join('cut-layers', `${pictureKey(picture)}.json`)
  const own = join(stage.dir, name)
  if (await exists(own)) return own
  const stages = dirname(stage.dir)
  for (const folder of (await readdir(stages)).filter((id) => id.startsWith('motion-')).sort()) {
    const path = join(stages, folder, name)
    if (await exists(path)) return path
  }
  return null
}

export async function cutLayersOf(asset: AssetHandle, stage: StageStore<PixelDocument>, picture: Rgba): Promise<KeptLayer[] | null> {
  const path = await layersPath(stage, picture)
  if (!path) return null
  const { layers } = await readJson(path) as unknown as { layers: StoredLayer[] }
  const read = await Promise.all(layers.map(async ({ image, ...row }) => ({ ...row, image: decodePng(await asset.blobs.get(image)) })))
  return changedCells(picture, joined(read, picture)).length ? null : read
}

/** The layers a direct drawing left for each cut it drew, kept for the pictures they join to. */
export async function keepDrawnLayers(asset: AssetHandle, stage: StageStore<PixelDocument>, folder: string, job: DirectJob): Promise<void> {
  for (const layers of (await readPartLayers(folder, job)).values()) {
    await keepCutLayers(asset, stage, layers.map(({ id, image }) => ({ id, image, name: job.parts?.find((part) => part.id === id)?.label ?? id })))
  }
}

const cutPicture = (asset: AssetHandle, document: PixelDocument, cutId: string): Promise<Rgba> =>
  renderFrame(document, { blobs: asset.blobs }, cutId, BODY_KINDS)

interface Cut { id: string; durationMs: number; picture: Rgba; layers: KeptLayer[] | null }

const readCuts = (asset: AssetHandle, stage: StageStore<PixelDocument>, document: PixelDocument): Promise<Cut[]> =>
  Promise.all(document.frames.map(async ({ id, durationMs }) => {
    const picture = await cutPicture(asset, document, id)
    return { id, durationMs, picture, layers: await cutLayersOf(asset, stage, picture) }
  }))

/** The standing picture's layers as they are now, on the motion's canvas. A turned motion has no standing layers. */
async function standingLayers(asset: AssetHandle, stage: StageStore<PixelDocument>, size: PixelDocument): Promise<KeptLayer[] | null> {
  if ((await readMotion(stage)).dir) return null
  const store = new StageStore<PixelDocument>(asset, LAYERS_STAGE)
  const source = await store.hasDraft() ? (await store.readDraft()).document : (await store.latestVersion())?.document
  if (!source || source.height !== size.height || (size.width - source.width) % 2 || size.width < source.width) return null
  const frameId = source.frames[0].id
  return Promise.all(drawOrder(source, frameId).flatMap((id) => source.layers.filter((layer) => layer.id === id && layer.kind === 'pixel' && layer.visible))
    .map(async (layer) => {
      const image = blankImage(size.width, size.height)
      paste(image, await renderFrame({ ...source, layers: [layer], groups: undefined }, { blobs: asset.blobs }, frameId, BODY_KINDS), (size.width - source.width) / 2, 0)
      return { id: layer.id, name: layer.name, image }
    }))
}

const same = (layers: readonly KeptLayer[] | null | undefined, { id, name }: { id: string; name: string }): KeptLayer | undefined =>
  layers?.find((layer) => layer.id === id) ?? layers?.find((layer) => layer.name === name)

/** The cells of one layer that nothing in front of it covers. */
function seenCells(layers: readonly KeptLayer[], layer: KeptLayer): [number, number, string][] {
  const front = layers.slice(layers.indexOf(layer) + 1)
  const cells: [number, number, string][] = []
  for (let y = 0; y < layer.image.height; y++) for (let x = 0; x < layer.image.width; x++) {
    const color = pixelAt(layer.image, x, y)
    if (color && front.every(({ image }) => !pixelAt(image, x, y))) cells.push([x, y, color])
  }
  return cells
}

/** How far one part stands from the same part in another picture, and the share of its seen cells that do not match there. */
export function partShift(from: readonly KeptLayer[], a: KeptLayer, to: readonly KeptLayer[], b: KeptLayer): { x: number; y: number; miss: number } {
  const seenA = seenCells(from, a), seenB = seenCells(to, b)
  let best = { x: 0, y: 0, miss: 1 }
  const total = seenA.length + seenB.length
  if (!seenA.length || !seenB.length) return best
  // A hidden cell is a guess each drawing made for itself: only seen cells are looked up in the other part.
  const { width, height } = a.image
  const at = (image: Rgba, x: number, y: number): string | null => x < 0 || y < 0 || x >= width || y >= height ? null : pixelAt(image, x, y)
  for (let y = -REACH; y <= REACH; y++) for (let x = -REACH; x <= REACH; x++) {
    let miss = 0
    for (const [cx, cy, color] of seenA) if (at(b.image, cx + x, cy + y) !== color) miss++
    for (const [cx, cy, color] of seenB) if (at(a.image, cx - x, cy - y) !== color) miss++
    if (miss / total < best.miss) best = { x, y, miss: miss / total }
  }
  return best
}

/** The part a thing sits on: the layer it covers or touches the most. */
export function touchedMost(layers: readonly KeptLayer[], picked: KeptLayer): KeptLayer | undefined {
  let best: { layer: KeptLayer; cells: number } | undefined
  for (const layer of layers) {
    if (layer === picked) continue
    let cells = 0
    for (let y = 0; y < picked.image.height; y++) for (let x = 0; x < picked.image.width; x++) {
      if (!pixelAt(picked.image, x, y)) continue
      if (([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const).some(([dx, dy]) => {
        const nx = x + dx, ny = y + dy
        return nx >= 0 && ny >= 0 && nx < picked.image.width && ny < picked.image.height && pixelAt(layer.image, nx, ny)
      })) cells++
    }
    if (cells && (!best || cells > best.cells)) best = { layer, cells }
  }
  return best?.layer
}

/** Whether a third of the picture is in colors the old one never had: a part in another pose keeps its colors. */
function newColored(old: Rgba, now: Rgba): boolean {
  const known = new Set(cellsOf(old)), cells = cellsOf(now).filter((cell) => cell !== null)
  return cells.filter((cell) => !known.has(cell)).length * 3 > cells.length
}

interface Sample extends SampleView { layers: KeptLayer[]; layer: KeptLayer }

/** Where the same thing is already drawn anew: this motion's redrawn cuts first, then a standing layer unlike the cuts'. */
function samplesFor(picked: KeptLayer, cuts: readonly Cut[], standing: KeptLayer[] | null): Sample[] {
  const found = cuts.flatMap(({ id, layers, picture }, i): Sample[] => {
    const layer = same(layers, picked)
    return layers && layer?.redrawn ? [{ sample: { from: 'cut', cutId: id }, label: `${i + 1}컷`, picture: dataUrl(picture), sure: true, layers, layer }] : []
  })
  const stood = same(standing, picked)
  const old = cuts.flatMap(({ layers }) => {
    const layer = same(layers, picked)
    return layers && layer ? [{ layers, layer }] : []
  })[0]
  if (!standing || !stood || !old || partShift(standing, stood, old.layers, old.layer).miss <= TURNED) return found
  return [...found, { sample: { from: 'standing' }, label: '서 있는 그림', picture: dataUrl(joined(standing, stood.image)), sure: newColored(old.layer.image, stood.image), layers: standing, layer: stood }]
}

const equalSample = (a: LayerSample, b: LayerSample): boolean => a.from === b.from && (a.from === 'standing' || (b.from === 'cut' && a.cutId === b.cutId))

function cellsOf(image: Rgba): (string | null)[] {
  return Array.from({ length: image.width * image.height }, (_, i) => pixelAt(image, i % image.width, Math.floor(i / image.width)))
}

async function readFailure(stage: StageStore<PixelDocument>): Promise<LayerSplitFailure | null> {
  return await exists(failurePath(stage)) ? await readJson(failurePath(stage)) as unknown as LayerSplitFailure : null
}

async function readView(asset: AssetHandle, stage: StageStore<PixelDocument>): Promise<CutLayersView> {
  const { document } = await stage.readDraft()
  const [cuts, standing, failure] = await Promise.all([readCuts(asset, stage, document), standingLayers(asset, stage, document), readFailure(stage)])
  const kinds = new Map(cuts.flatMap(({ layers }) => (layers ?? []).map((layer) => [layer.id, layer] as const)))
  return {
    width: document.width, height: document.height, draftHash: documentHash(document), failure,
    cuts: cuts.map(({ id, durationMs, picture, layers }) => ({
      id, durationMs, preview: dataUrl(picture), layers: layers && layers.map((layer): CutLayer => ({ id: layer.id, name: layer.name, cells: cellsOf(layer.image) }))
    })),
    samples: Object.fromEntries([...kinds].map(([id, layer]) => [id, samplesFor(layer, cuts, standing).map(({ sample, label, picture, sure }) => ({ sample, label, picture, sure }))]))
  }
}

/** The document with some cuts drawn as one picture each, as a direct drawing leaves them. */
async function withCutPictures(asset: AssetHandle, document: PixelDocument, pictures: ReadonlyMap<string, Rgba>): Promise<PixelDocument> {
  const next = structuredClone(document)
  const layer = next.layers.find((item) => item.kind === 'pixel' && item.visible)
  if (!layer || layer.kind !== 'pixel') throw new Error('그림을 넣을 보이는 픽셀 레이어가 없습니다.')
  for (const [cutId, picture] of pictures) {
    for (const item of next.layers) if (item.kind === 'pixel' && item.visible) delete item.cels[cutId]
    layer.cels[cutId] = { image: await asset.blobs.put(encodePng(picture), 'png'), x: 0, y: 0, z: 0 }
    next.palette.push(...redrawColors(picture, next.palette))
  }
  return next
}

/** The cut with one layer's picture changed, and nothing else: a cell neither picture of that layer drew stays as it was. */
function swapped(cut: Cut, layerId: string, image: Rgba): { layers: KeptLayer[]; picture: Rgba } {
  const old = cut.layers!.find(({ id }) => id === layerId)!
  const layers = cut.layers!.map((layer) => layer === old ? { ...layer, image, redrawn: true as const } : layer)
  const picture = joined(layers, cut.picture)
  if (changedCells(cut.picture, picture).some(({ x, y }) => !pixelAt(old.image, x, y) && !pixelAt(image, x, y))) throw new Error('다른 레이어의 칸이 바뀌어 넣지 않았습니다.')
  return { layers, picture }
}

async function moveLayer(asset: AssetHandle, stage: StageStore<PixelDocument>, action: Extract<CutLayersAction, { type: 'move' }>): Promise<LayerMove> {
  const draft = await stage.readDraft()
  if (documentHash(draft.document) !== action.draftHash) throw new Error('보고 있던 작업본이 바뀌었습니다. 다시 보고 바꿔 주세요.')
  const cuts = await readCuts(asset, stage, draft.document)
  const picked = cuts.flatMap(({ layers }) => layers?.filter(({ id }) => id === action.layerId) ?? [])[0]
  if (!picked) throw new Error('바꿀 레이어가 없습니다.')
  const sample = samplesFor(picked, cuts, await standingLayers(asset, stage, draft.document)).find((one) => equalSample(one.sample, action.sample))
  if (!sample) throw new Error('견본이 바뀌었습니다. 다시 골라 주세요.')
  const wanted = action.anchorId ? cuts.flatMap(({ layers }) => layers?.filter(({ id }) => id === action.anchorId) ?? [])[0] : undefined
  const anchor = wanted ? same(sample.layers, wanted) : touchedMost(sample.layers, sample.layer)
  if (!anchor) throw new Error('따라 움직일 부위를 골라 주세요.')
  const done = new Map<string, ReturnType<typeof swapped>>()
  const rows = cuts.map((cut): LayerMove['cuts'][number] => {
    const kept = (why: LayerMove['cuts'][number]['why']) => ({ cutId: cut.id, picture: null, why })
    if (action.sample.from === 'cut' && action.sample.cutId === cut.id) return kept('sample')
    const old = cut.layers?.find(({ id }) => id === action.layerId)
    const base = same(cut.layers, anchor)
    if (!cut.layers || !old || !base) return kept('layers')
    const { x, y, miss } = partShift(sample.layers, anchor, cut.layers, base)
    if (miss > TURNED) return kept('turned')
    const image = blankImage(cut.picture.width, cut.picture.height)
    paste(image, sample.layer.image, x, y)
    const count = (of: Rgba): number => of.data.reduce((n, a, i) => i % 4 === 3 && a ? n + 1 : n, 0)
    if (count(image) !== count(sample.layer.image)) return kept('outside')
    const result = swapped(cut, action.layerId, image)
    done.set(cut.id, result)
    return { cutId: cut.id, picture: dataUrl(result.picture), why: null }
  })
  // The cut's own id of the anchor, which the screen shows picked.
  const anchorId = cuts.flatMap(({ layers }) => same(layers, anchor)?.id ?? [])[0] ?? anchor.id
  if (action.apply && done.size) {
    for (const { layers } of done.values()) await keepCutLayers(asset, stage, layers)
    const next = await withCutPictures(asset, draft.document, new Map([...done].map(([id, { picture }]) => [id, picture])))
    await stage.saveEdit({
      author: 'human', reason: `「${picked.name}」 ${done.size}컷 바꾸기`, baseHash: action.draftHash,
      changes: changesBetween(draft.document, next)
    })
  }
  return { anchorId, draftHash: action.draftHash, cuts: rows }
}

export async function cutLayersAction(target: StageTarget, action: CutLayersAction, resourceRoot: string): Promise<CutLayersAnswer> {
  const { asset, stage } = await motionContext(target)
  if (!isPlanned(await readMotion(stage))) throw new Error('AI가 그린 동작에서만 부위를 바꿉니다.')
  if (action.type === 'result') {
    const { document } = await openAiDraft(asset, target.stageId, action.runId).readDraft()
    const { joints } = await readRecord(stage, action.runId)
    return { ...(joints && { joints }), pictures: Object.fromEntries(await Promise.all(document.frames.map(async ({ id }) => [id, dataUrl(await cutPicture(asset, document, id))]))) }
  }
  if (action.type === 'read') return { view: await readView(asset, stage) }
  const move = await graphLock(asset, () => moveLayer(asset, stage, action))
  if (!action.apply) return { move }
  await recordPlannedNotes(asset, stage, readPlanRules(resourceRoot))
  return { move, view: await readView(asset, stage) }
}

// ---------- the AI's part ----------

export const cutLayersJob = ({ task }: Pick<PreparedMotionRun, 'task'>): CutLayersJob | null => task.kind === 'stage' ? task.cutLayers ?? null : null

/** Refuses before the run starts what it could not do. */
export async function checkCutLayers({ asset, stage, settings, draft, worker }: PreparedMotionRun, job: CutLayersJob): Promise<void> {
  if (!draft || !isPlanned(settings)) throw new Error('AI가 그린 동작에서만 부위를 바꿉니다.')
  if (!drawsWithCode(worker)) throw new Error('부위는 Claude나 Codex로 요청해 주세요.')
  const ids = job.job === 'split' ? [job.cutId] : job.cutIds
  if (!ids.length || new Set(ids).size !== ids.length || ids.some((id) => !draft.document.frames.some((frame) => frame.id === id) || !celKey(draft.document, id))) {
    throw new Error('그림이 있는 컷을 골라 주세요.')
  }
  if (job.job === 'split') return
  if (job.request.length > REDRAW_LIMIT) throw new Error(`무엇으로 바꿀지 ${REDRAW_LIMIT}자까지 적어 주세요.`)
  const { cuts, sample } = await redrawPlan({ asset, stage, document: draft.document }, job)
  if (!job.request.trim() && !sample) throw new Error('무엇으로 바꿀지 적어 주세요.')
  const missing = cuts.flatMap(({ number, cut }) => cut.layers?.some(({ id }) => id === job.layerId) ? [] : [number])
  if (missing.length) throw new Error(`${missing.join(', ')}컷에 이 레이어가 없습니다. 먼저 컷 레이어를 나눠 주세요.`)
}

async function redrawPlan({ asset, stage, document }: { asset: AssetHandle; stage: StageStore<PixelDocument>; document: PixelDocument },
  job: Extract<CutLayersJob, { job: 'redraw' }>) {
  const all = await readCuts(asset, stage, document)
  const cuts = all.flatMap((cut, i) => job.cutIds.includes(cut.id) ? [{ number: i + 1, cut }] : [])
  const picked = cuts.flatMap(({ cut }) => cut.layers?.filter(({ id }) => id === job.layerId) ?? [])[0]
  // A cut that is drawn again is no sample for itself, but the one picked for all the cuts is.
  const samples = picked && job.sample !== null ? samplesFor(picked, all, await standingLayers(asset, stage, document)) : []
  const sample = job.sample ? samples.find((one) => equalSample(one.sample, job.sample!))
    : samples.find(({ sample: one, sure }) => sure && (one.from === 'standing' || !job.cutIds.includes(one.cutId)))
  if (job.sample && !sample) throw new Error('견본이 바뀌었습니다. 다시 골라 주세요.')
  return { all, cuts, picked, sample }
}

const layerFiles = ({ number, cut }: { number: number; cut: Cut }) =>
  cut.layers!.map((layer, i) => ({ ...layer, file: `${number}-${String(i + 1).padStart(2, '0')}-${layer.id}` }))

const outName = (number: number): string => `out/new-${number}.png`

export async function cutLayersCli(prepared: PreparedMotionRun, folder: string, job: CutLayersJob) {
  const { asset, stage } = prepared
  const { document } = prepared.draft!
  if (job.job === 'split') {
    const cuts = await readCuts(asset, stage, document)
    const known = cuts.find(({ layers }) => layers)?.layers ?? await standingLayers(asset, stage, document) ?? undefined
    return splitRequest(prepared, folder, { base: cuts.find(({ id }) => id === job.cutId)!.picture, names: null, known })
  }
  const { all, cuts, picked, sample } = await redrawPlan({ asset, stage, document }, job)
  await mkdir(join(folder, 'layers'), { recursive: true })
  await mkdir(join(folder, 'out'), { recursive: true })
  const rows = cuts.map((entry) => ({ entry, files: layerFiles(entry) }))
  for (const { entry: { number, cut }, files } of rows) {
    await writeFile(join(folder, `base-${number}.png`), encodePng(cut.picture))
    await writeLook(folder, `base-big-${number}.png`, cut.picture, stillZoom(cut.picture))
    for (const { file, image } of files) await writeFile(join(folder, 'layers', `${file}.png`), encodePng(image))
  }
  await writeJsonAtomic(join(folder, 'layers', 'order.json'), rows.map(({ entry: { number }, files }) => ({
    base: `base-${number}.png`, out: outName(number), rows: files.map(({ id, file, name }) => ({ file, name, ...(id === job.layerId && { redraw: true }) }))
  })))
  await writeJsonAtomic(join(folder, 'palette.json'), paletteWith(document, sample))
  if (sample) {
    await writeFile(join(folder, 'sample.png'), encodePng(sample.layer.image))
    await writeFile(join(folder, 'sample-on.png'), encodePng(joined(sample.layers, sample.layer.image)))
  }
  const anchor = job.anchorId ? cuts[0].cut.layers!.find(({ id }) => id === job.anchorId) : touchedMost(cuts[0].cut.layers!, picked)
  const words = await readWords(prepared.resourceRoot, '05-layers.md')
  const command = lookCommand({ resourceRoot: prepared.resourceRoot, pythonPath: prepared.pythonPath }, folder, 'layer_swap_look', prepared.worker)
  const { request } = prepared.settings
  const targets = rows.map(({ files }) => `layers/${files.find(({ id }) => id === job.layerId)!.file}.png`)
  const poses = prepared.settings.aiPlan?.cuts ?? []
  const times = cuts.map(({ number, cut }) => `${number} ${poses.find(({ cutId }) => cutId === cut.id)?.poseText.trim() ?? ''}(${cut.durationMs}ms)`).join(', ')
  const loops = request.loop && cuts.length === all.length ? ` ${all.length} 다음에 1로 돌아갑니다.` : ''
  const prompt = fill(words['컷에서 한 레이어'], {
    motion: request.name, width: String(document.width), height: String(document.height),
    where: cuts.length === 1 ? `${cuts[0].number}번 컷의 「${picked.name}」 레이어(${targets[0]}) 한 장만 새로 그립니다. base-big-${cuts[0].number}.png는 이 컷을 크게 본 것입니다.`
      : `${cuts.map(({ number }) => number).join(', ')}번 컷의 「${picked.name}」 레이어(${targets.join(', ')})만 새로 그려 모두 같은 물건으로 바꿉니다. base-big-N.png는 각 컷을 크게 본 것입니다.`,
    request: job.request.trim() || '견본의 물건입니다.', sample: sample ? ` ${words['견본']}` : '',
    move: `${fill(words['붙어 움직임'], { times: `컷은 ${times}입니다.${loops}`, anchor: anchor?.name ?? '몸' })}${job.follow ? ` ${fill(words['끝이 늦게'], { anchor: anchor?.name ?? '몸' }).trim()}` : ''}`,
    colors: String(REDRAW_COLORS), out: cuts.map(({ number }) => outName(number)).join(', '), look: command.map((word) => `"${word}"`).join(' '),
    view: cuts.length === 1 ? '왼쪽 원본, 오른쪽 붙인 것' : '위 원본, 아래 붙인 것'
  })
  await writeFile(join(folder, 'prompt.txt'), prompt)
  const codex = prepared.worker.type === 'cli' && prepared.worker.choice.tool === 'codex'
  return {
    prompt, direct: true as const, write: true, command,
    images: codex ? [...cuts.map(({ number }) => join(folder, `base-big-${number}.png`)), ...(sample ? [join(folder, 'sample-on.png')] : [])] : undefined,
    async followUp() {
      const { wrong } = await measureCuts(folder, document, job.layerId, cuts, sample)
      return wrong.length ? fill(words['한 장 고치기'], { wrong: wrong.map((line) => `- ${line}`).join('\n') }) : null
    }
  }
}

const paletteWith = ({ palette }: PixelDocument, sample: Sample | undefined): string[] => [...palette, ...(sample ? redrawColors(sample.layer.image, palette) : [])]

async function measureCuts(folder: string, document: PixelDocument, layerId: string, cuts: { number: number; cut: Cut }[], sample: Sample | undefined) {
  const drawn = await Promise.all(cuts.map(async (entry) => ({ ...entry, ...await readRedrawn(join(folder, outName(entry.number)), outName(entry.number), document) })))
  const others = cuts.flatMap((entry) => layerFiles(entry).filter(({ id }) => id !== layerId))
  return { drawn, wrong: [
    ...drawn.flatMap(({ wrong }) => wrong), ...tooManyColors(drawn.flatMap(({ image }) => image ? [image] : []), paletteWith(document, sample)),
    ...await changedLayerFiles(folder, others)
  ] }
}

/** A split is kept for the cut's picture as it is and leaves the draft alone; a redrawn layer comes back as the cuts' new pictures. */
export async function completeCutLayers(prepared: PreparedMotionRun, folder: string, job: CutLayersJob, guard: () => void, runId = '', live: PlannedLive = {}): Promise<PixelDocument | null> {
  const { asset, stage } = prepared
  const { document } = prepared.draft!
  if (job.job === 'split') {
    const { layers, failure } = await measureLayers(folder, await cutPicture(asset, document, job.cutId), null)
    guard()
    await mkdir(folderOf(stage), { recursive: true })
    if (failure) {
      await writeJsonAtomic(failurePath(stage), { runId, ...failure } as unknown as JsonValue)
      throw new Error(`나눈 레이어를 받지 않았습니다. ${failureWords(failure)}`)
    }
    await rm(failurePath(stage), { force: true })
    await keepCutLayers(asset, stage, layers)
    return null
  }
  const { cuts, sample } = await redrawPlan({ asset, stage, document }, job)
  const { drawn, wrong } = await measureCuts(folder, document, job.layerId, cuts, sample)
  guard()
  if (wrong.length) throw new Error(`새로 그린 레이어를 받지 않았습니다. ${wrong.join(' · ')}`)
  const pictures = new Map<string, Rgba>()
  for (const { cut, image } of drawn) {
    const { layers, picture } = swapped(cut, job.layerId, image!)
    await keepCutLayers(asset, stage, layers)
    pictures.set(cut.id, picture)
  }
  if (job.limb && live.look) {
    live.progress?.('다시 그린 컷의 관절을 확인하는 중')
    const joints = await redrawnJoints(prepared, folder, pictures, live.look)
    guard()
    await writeJsonAtomic(runRecordPath(stage, runId), { checks: {}, joints } satisfies RunRecord as unknown as JsonValue)
  }
  return withCutPictures(asset, document, pictures)
}

/** A picture with nothing to hold it against counts as not read: the person asked for this limb because it was off. */
async function redrawnJoints(prepared: PreparedMotionRun, folder: string, pictures: ReadonlyMap<string, Rgba>, look: LookAt): Promise<NonNullable<RunRecord['joints']>> {
  const limbs = await motionLimbs(prepared.asset, prepared.settings, prepared.draft!.document)
  return Object.fromEntries(await Promise.all([...pictures].map(async ([id, picture]) => {
    const models = limbs?.cuts.get(id)
    return [id, limbs && models ? await readVerdicts(prepared, join(folder, 'joints', id), encodePng(picture), models, limbs.scale, look) : null] as const
  })))
}

const readRecord = async (stage: StageStore<PixelDocument>, runId: string): Promise<Partial<RunRecord>> =>
  await exists(runRecordPath(stage, runId)) ? await readJson(runRecordPath(stage, runId)) as unknown as RunRecord : {}

/** 받기: only the cuts that were sent, each still the picture it was sent as. */
export async function acceptCutLayers(prepared: PreparedMotionRun, document: PixelDocument, runId: string, guard?: () => void): Promise<void> {
  const job = cutLayersJob(prepared)
  if (job?.job !== 'redraw') throw new Error('받을 컷이 없습니다.')
  const { asset, stage } = prepared
  await graphLock(asset, async () => {
    guard?.()
    const now = (await stage.readDraft()).document
    if (job.cutIds.some((id) => celKey(now, id) !== celKey(prepared.draft!.document, id))) throw new Error('요청한 뒤 이 컷의 그림이 바뀌었습니다. 버리고 다시 요청해 주세요.')
    const pictures = new Map(await Promise.all(job.cutIds.map(async (id) => [id, await cutPicture(asset, document, id)] as const)))
    await stage.saveEdit({
      author: `run:${runId}`, reason: '컷의 레이어 다시 그리기', baseHash: documentHash(now), guard,
      changes: changesBetween(now, await withCutPictures(asset, now, pictures))
    })
  })
  const { joints = {} } = await readRecord(stage, runId)
  await recordPlannedNotes(asset, stage, readPlanRules(prepared.resourceRoot), Object.entries(joints).flatMap(([id, verdicts]) => jointNotes(id, verdicts)))
}
