import { configurationRoot } from '../asset'
import { randomBytes } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tryStageLock, withStageLock } from '../stageLock'
import { openAsset, type AssetHandle } from '../asset'
import { applyLayerPicture, pictureLayer } from '../ai/layerPictures'
import type { PendingPaint } from '../../shared/editor'
import { readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { openLibrary } from '../library'
import type { Cel, Layer, PixelDocument, PixelLayer, ReferenceLayer } from '../methods/pixel/document'
import { renderFrame } from '../methods/pixel/render'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../png'
import { documentHash, StageStore, type DraftOrigin } from '../stage'
import { framePng } from '../kinds/run'
import { pngUrl } from './pictures'
import { setLayered, stageArtifactsOf } from './state'
import { PROP_LAYERS_STAGE } from '../../shared/kinds'
import { LAYER_PAINT_LABELS, LAYER_PAINT_LAYER, MASK_PALETTE_WHY, TILE_MOTION_PAINT, layerPaintStage, parseLayerPaintStage, type LayerPaintPart } from '../../shared/layered/paint'
import { TILESET_MOTION_STAGE, tileMotionPatternSize } from '../../shared/tileKinds'
import { readTileRequest } from './kinds'
import { putTileMotionMask, putTileMotionPattern } from './tileMotion'
import type { LayerBlob, LayeredDoc } from '../../shared/layered/types'
import type { StageTarget, StageView } from '../../shared/stages'

/**
 * M37f 레이어 그림 손질: a layer's picture opened in the 2D pixel editor. The picture is copied into a scratch stage
 * draft specific to this window the editor opens like any other; 「레이어에 넣기」 puts it back into the
 * 04-layers layer document as one `setLayered` edit, so 레이어 편집's 되돌리기 takes it back.
 */

const WHITE = '#ffffff'
const BLACK = '#000000'
/** Mask pictures are painted with these two only: white shows, black hides. */
const MASK_PALETTE = [WHITE, BLACK]
const BASE_LAYER = 'base'
const NEW_CUT_MS = 100

type LayersDoc = PixelDocument & { layered?: LayeredDoc | null }

export class LayerPaintConflict extends Error {
  constructor(readonly retryHash: string | null) {
    super(retryHash ? '그리는 동안 작업본이 바뀌었습니다. 최신 작업본에 이 그림만 다시 적용할 수 있습니다.'
      : '그리는 동안 대상 그림이 바뀌어 안전하게 합칠 수 없습니다.')
  }
}

function checkParent(opened: DraftOrigin['layerPaint'], current: string, picture: unknown, retryHash?: string) {
  if (opened?.parent === current) return
  if (!opened || opened.picture !== hashJson(picture)) throw new LayerPaintConflict(null)
  if (retryHash !== current) throw new LayerPaintConflict(current)
}

// A parent can change between checkParent and the guarded save. Read it again on rejection.
async function savePicture(store: StageStore<LayersDoc>, hash: string, layerId: string, opened: DraftOrigin['layerPaint'],
  save: () => Promise<StageView>): Promise<StageView> {
  try {
    return await save()
  } catch (error) {
    if (!await store.hasDraft()) throw new LayerPaintConflict(null)
    const { document } = await store.readDraft()
    const current = documentHash(document)
    if (current !== hash) {
      const picture = layerId === TILE_MOTION_PAINT
        ? (document.finish?.kind === 'tileset' ? document.finish.motion : null)
        : document.layered?.layers.find(item => item.id === layerId)?.body
      checkParent({ parent: hash, picture: opened?.picture ?? '' }, current, picture ?? null)
    }
    throw error
  }
}

async function layersDraft(asset: AssetHandle): Promise<{ store: StageStore<LayersDoc>; document: LayersDoc; layered: LayeredDoc }> {
  const store = new StageStore<LayersDoc>(asset, PROP_LAYERS_STAGE)
  if (!(await store.hasDraft())) throw new Error('레이어 편집 작업본이 없습니다. 단계를 다시 열어 주세요.')
  const { document } = await store.readDraft()
  if (!document.layered) throw new Error('레이어 문서를 먼저 열어 주세요.')
  return { store, document, layered: document.layered }
}

/** The layer picture `part` is, as LayerPictureRequests names it, and the box it fills. */
function paintBox(layered: LayeredDoc, layerId: string, part: LayerPaintPart) {
  const found = pictureLayer(layered, layerId, part === 'pattern' || part === 'mask' ? part : 'picture')
  const kind = found.layer.body.kind
  const fits = part === 'cuts' ? kind === 'frames' : part === 'still' ? kind === 'still' : kind === 'scroll'
  if (!fits) throw new Error('이 레이어에서 그릴 수 있는 그림이 아닙니다.')
  return found
}

async function blobImage(asset: AssetHandle, blob: LayerBlob): Promise<Rgba> {
  return decodePng(await asset.blobs.get(blob))
}

/** A mask as the editor shows it: shown cells white, hidden cells black. No mask = the whole box shows. */
function maskCells(mask: Rgba | null, width: number, height: number): Rgba {
  const out = blankImage(width, height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const shown = !mask || (x < mask.width && y < mask.height && mask.data[(y * mask.width + x) * 4 + 3] !== 0)
      setPixel(out, x, y, shown ? WHITE : BLACK)
    }
  }
  return out
}

/** A mask holds only white, black and empty cells: any other colour would be lost without a word, so it is refused. */
function refuseMaskColors(painted: Rgba, cut: string | null): void {
  for (let y = 0; y < painted.height; y++) {
    for (let x = 0; x < painted.width; x++) {
      const color = pixelAt(painted, x, y)?.slice(0, 7)
      if (color && color !== WHITE && color !== BLACK) {
        throw new Error(`${cut ? `${cut} ` : ''}(${x}, ${y}) 칸이 ${color}입니다. ${MASK_PALETTE_WHY}.`)
      }
    }
  }
}

/** The editor's mask back as the layer stores it: white cells opaque, every other cell transparent. */
function maskPicture(painted: Rgba): Rgba {
  const out = blankImage(painted.width, painted.height)
  for (let y = 0; y < painted.height; y++) {
    for (let x = 0; x < painted.width; x++) if (pixelAt(painted, x, y)?.slice(0, 7) === WHITE) setPixel(out, x, y, WHITE)
  }
  return out
}

// Stable UUIDv8 from the window-specific scratch name. It survives a renderer or app restart.
async function pendingDrawing(dir: string, stageId: string) {
  const h = hashJson(stageId)
  const id = `${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`
  const path = join(dir, '.pending-edits', `layer-${id}.json`)
  const pending: PendingPaint[] = []
  try {
    const file = await readJson(path) as { schemaVersion: number; stageId: string; waiting: PendingPaint[] }
    if (file.schemaVersion !== 1 || file.stageId !== stageId || !Array.isArray(file.waiting)) throw new Error('보관한 레이어 편집을 읽을 수 없습니다.')
    pending.push(...file.waiting)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  async function keep(waiting: PendingPaint[]) {
    if (waiting.length) await writeJsonAtomic(path, { schemaVersion: 1, stageId, waiting })
    else await rm(path, { force: true })
    pending.splice(0, pending.length, ...waiting)
  }
  return { pending, keep }
}

function removeDrawing(store: StageStore<PixelDocument>) {
  // Graph writers enumerate the stage directories while saving. Never remove a lock from under them.
  return withStageLock(join(store.asset.dir, '.stage-graph-lock'), () => rm(store.dir, { recursive: true, force: true }))
}

/** Keep the drawing reserved across editor calls, including a rejected put. A dead process loses only its reservation. */
async function openDrawing(asset: AssetHandle, part: LayerPaintPart, layerId: string, scratch: PixelDocument, origin: NonNullable<DraftOrigin['layerPaint']>) {
  const fresh = layerPaintStage(part, layerId, randomBytes(6).toString('hex'))
  const candidates = (await readdir(join(configurationRoot(asset), 'stages'))).filter(id => {
    const parsed = parseLayerPaintStage(id)
    return parsed?.part === part && parsed.layerId === layerId && id !== `layerpaint-${part}-${layerId}`
  })
  for (const stageId of [...candidates, fresh]) {
    const release = await tryStageLock(join(asset.dir, `.${stageId}-lock`))
    if (!release) continue
    const store = new StageStore<PixelDocument>(asset, stageId)
    try {
      const { pending, keep } = await pendingDrawing(asset.dir, stageId)
      const drawing = { stageId, recovered: stageId !== fresh, release, pending, keep, discard: async () => {
        if (pending.length) await keep([])
        await removeDrawing(store)
      } }
      if (!drawing.recovered) {
        const layerPaint = { ...origin, initial: documentHash(store.method.parseDocument(scratch)) }
        await store.createDraft(scratch, 'human', { inputs: [], startedFrom: null, layerPaint })
        return drawing
      }
      if (!await store.hasDraft()) {
        await release()
        continue
      }
      const draft = await store.readDraft()
      if (pending.length || draft.history.done.length || draft.history.undone.length ||
          draft.origin?.layerPaint?.initial !== documentHash(draft.document)) return drawing
      await removeDrawing(store)
      await release()
    } catch (error) {
      await release()
      throw error
    }
  }
  throw new Error('그리기를 열 수 없습니다. 다시 시도해 주세요.')
}

/**
 * 「직접 그리기」: resumes an abandoned drawing or starts from the layer's picture.
 * Frames: one cut per layer cut (its time kept). Still, pattern, mask: one cut. An empty layer starts blank.
 * Pictures placed on the canvas (cuts, still, mask) get the base laid underneath at the layer's place, to line up with.
 */
export async function openLayerPaint(target: StageTarget, seenHash: string, layerId: string, part: LayerPaintPart) {
  if (target.stageId === TILESET_MOTION_STAGE) return openTileMotionPaint(target, seenHash, part)
  if (target.stageId !== PROP_LAYERS_STAGE) throw new Error('레이어 편집 단계에서 그림을 그려 주세요.')
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  const { document, layered } = await layersDraft(asset)
  if (documentHash(document) !== seenHash) throw new Error('화면을 연 뒤 작업본이 바뀌었습니다. 다시 열어 주세요.')
  const { layer, width, height } = paintBox(layered, layerId, part)
  const { body } = layer
  let pictures: Rgba[]
  let durations: number[]
  if (body.kind === 'frames') {
    pictures = body.cuts.length ? await Promise.all(body.cuts.map((cut) => blobImage(asset, cut.image))) : [blankImage(width, height)]
    durations = body.cuts.length ? body.cuts.map((cut) => cut.durationMs) : [NEW_CUT_MS]
  } else if (body.kind === 'still') {
    pictures = [body.image ? await blobImage(asset, body.image) : blankImage(width, height)]
    durations = [1000]
  } else if (body.kind === 'scroll' && part === 'pattern') {
    pictures = [body.pattern ? await blobImage(asset, body.pattern) : blankImage(width, height)]
    durations = [1000]
  } else if (body.kind === 'scroll') {
    pictures = [maskCells(body.mask ? await blobImage(asset, body.mask) : null, width, height)]
    durations = [1000]
  } else throw new Error('값 레이어는 그림이 없습니다.')

  const frames = durations.map((durationMs, i) => ({ id: `cut-${i + 1}`, durationMs }))
  const cels: Record<string, Cel> = {}
  for (const [i, frame] of frames.entries()) {
    const { hash, ext } = await asset.blobs.put(encodePng(pictures[i]), 'png')
    cels[frame.id] = { image: { hash, ext }, x: 0, y: 0, z: 0 }
  }
  const layers: Layer[] = []
  if (part !== 'pattern') {
    const { hash, ext } = await asset.blobs.put(await framePng(asset, document), 'png')
    const under: ReferenceLayer = { id: BASE_LAYER, name: '바탕', kind: 'reference', visible: true, image: { hash, ext }, x: -layer.x, y: -layer.y }
    layers.push(under)
  }
  const paint: PixelLayer = { id: LAYER_PAINT_LAYER, name: `${layer.name} ${LAYER_PAINT_LABELS[part]}`, kind: 'pixel', visible: true, cels }
  layers.push(paint)
  const scratch: PixelDocument = {
    schemaVersion: document.schemaVersion,
    width,
    height,
    palette: part === 'mask' ? MASK_PALETTE : document.palette,
    frames,
    tags: [],
    layers
  }
  return openDrawing(asset, part, layerId, scratch, { parent: seenHash, picture: hashJson(layer.body) })
}

/**
 * 「레이어에 넣기」: the scratch draft's picture goes into the layer (pictures checked as A4's PNG put checks them, cut
 * times from the editor's cuts) as one `setLayered` edit, then the scratch stage is removed.
 */
export async function applyLayerPaint(target: StageTarget, retryHash?: string): Promise<{ stage: StageView; message: string }> {
  const parsed = parseLayerPaintStage(target.stageId)
  if (!parsed) throw new Error('레이어 그림을 그리던 화면이 아닙니다.')
  const { part, layerId } = parsed
  if (layerId === TILE_MOTION_PAINT) return applyTileMotionPaint(target, part, retryHash)
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  const scratchStore = new StageStore<PixelDocument>(asset, target.stageId)
  if (!(await scratchStore.hasDraft())) throw new Error('그리던 그림이 없습니다. 레이어 편집에서 다시 열어 주세요.')
  const { document: scratch, origin } = await scratchStore.readDraft()
  // Every shown picture layer, the one it opened with and any the person added (새 레이어, 새 이펙트); not the base underneath.
  const drawn = scratch.layers.filter((item) => (item.kind === 'pixel' || item.kind === 'fx') && item.visible)
  if (!drawn.length) throw new Error('보이는 그림 레이어가 없습니다. 레이어를 보이게 한 뒤 넣어 주세요.')
  const merged: PixelDocument = { ...scratch, layers: drawn }
  const cuts: string[] = []
  const pictures: Rgba[] = []
  for (const frame of scratch.frames) {
    const picture = await renderFrame(merged, { blobs: asset.blobs }, frame.id, ['pixel', 'fx'], true)
    if (part === 'mask') refuseMaskColors(picture, scratch.frames.length > 1 ? frame.id : null)
    pictures.push(picture)
    cuts.push(pngUrl(encodePng(part === 'mask' ? maskPicture(picture) : picture)))
  }
  const { document, layered, store } = await layersDraft(asset)
  const hash = documentHash(document)
  checkParent(origin?.layerPaint, hash, layered.layers.find(item => item.id === layerId)?.body ?? null, retryHash)
  const { layer } = paintBox(layered, layerId, part)
  // Colours added with 색 추가 while painting live in the scratch palette; the ones the picture uses join the asset's.
  const palette = part === 'mask' ? document.palette : withUsedColors(document.palette, scratch.palette, pictures)
  let next = await applyLayerPicture(layered, palette, asset.blobs, layerId,
    { part: part === 'pattern' || part === 'mask' ? part : 'picture', cuts, x: layer.x, y: layer.y, prompt: layer.prompt })
  if (part === 'cuts') {
    next = {
      ...next,
      layers: next.layers.map((item) => {
        if (item.id !== layerId || item.body.kind !== 'frames') return item
        const timed = item.body.cuts.map((cut, i) => ({ ...cut, durationMs: scratch.frames[i]?.durationMs ?? cut.durationMs }))
        const length = timed.reduce((ms, cut) => ms + cut.durationMs, 0)
        // The start offset kept against the new cut times, from the layer as it was (not the one applyLayerPicture cut down).
        return { ...item, phaseMs: layer.phaseMs % length, body: { ...item.body, cuts: timed } }
      })
    }
  }
  const what = part === 'pattern' ? '무늬' : part === 'mask' ? '모양' : '그림'
  const reason = `${layer.name} ${what} 직접 그리기`
  const object = part === 'pattern' ? '무늬를' : `${what}을`
  const stage = await savePicture(store, hash, layerId, origin?.layerPaint, () =>
    setLayered({ ...target, stageId: PROP_LAYERS_STAGE }, hash, next, reason,
      palette.length > document.palette.length ? palette : undefined))
  await removeDrawing(scratchStore)
  return { stage, message: `「${layer.name}」 ${object} 레이어에 넣었습니다. 레이어 편집의 [되돌리기]로 돌아갈 수 있습니다.` }
}

/**
 * M41 06 움직임: 「직접 그리기」 (pattern, at its fixed size) and 「모양 고치기」 (the mask sheet in white and black, the
 * last run's cut 0 underneath to line up with) open in the same scratch stage as a layer picture.
 */
async function openTileMotionPaint(target: StageTarget, seenHash: string, part: LayerPaintPart) {
  if (part !== 'pattern' && part !== 'mask') throw new Error('움직임에서는 무늬와 모양만 그립니다.')
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  const motionStore = new StageStore<PixelDocument>(asset, TILESET_MOTION_STAGE)
  const { document } = await motionStore.readDraft()
  if (documentHash(document) !== seenHash) throw new Error('화면을 연 뒤 작업본이 바뀌었습니다. 다시 열어 주세요.')
  const motion = document.finish?.kind === 'tileset' ? document.finish.motion : null
  if (!motion) throw new Error('움직임 작업본이 없습니다. 움직임을 먼저 실행해 주세요.')
  const settings = (await readTileRequest(asset))?.settings
  if (settings?.kind !== 'tileset') throw new Error('타일셋에서만 그릴 수 있습니다.')
  let picture: Rgba
  const layers: Layer[] = []
  if (part === 'pattern') {
    const size = tileMotionPatternSize(settings.tileset)
    picture = motion.pattern ? await blobImage(asset, motion.pattern) : blankImage(size, size)
  } else {
    if (!motion.mask) throw new Error('모양이 아직 없습니다. 다시 검사가 끝난 뒤 고쳐 주세요.')
    const mask = await blobImage(asset, motion.mask)
    picture = maskCells(mask, mask.width, mask.height)
    const saved = await stageArtifactsOf(asset, TILESET_MOTION_STAGE, document)
    const cut = saved && 'kind' in saved ? saved.kind?.tileMotion?.cuts[0] : undefined
    if (cut) layers.push({ id: BASE_LAYER, name: '첫 컷', kind: 'reference', visible: true, image: { hash: cut.hash, ext: 'png' }, x: 0, y: 0 })
  }
  const { hash, ext } = await asset.blobs.put(encodePng(picture), 'png')
  const frames = [{ id: 'cut-1', durationMs: 1000 }]
  layers.push({ id: LAYER_PAINT_LAYER, name: part === 'pattern' ? '흐르는 무늬' : '움직이는 곳', kind: 'pixel', visible: true, cels: { 'cut-1': { image: { hash, ext }, x: 0, y: 0, z: 0 } } })
  const scratch: PixelDocument = { schemaVersion: document.schemaVersion, width: picture.width, height: picture.height, palette: part === 'mask' ? MASK_PALETTE : document.palette, frames, tags: [], layers }
  return openDrawing(asset, part, TILE_MOTION_PAINT, scratch, { parent: seenHash, picture: hashJson(motion) })
}

async function applyTileMotionPaint(target: StageTarget, part: LayerPaintPart, retryHash?: string): Promise<{ stage: StageView; message: string }> {
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  const scratchStore = new StageStore<PixelDocument>(asset, target.stageId)
  if (!(await scratchStore.hasDraft())) throw new Error('그리던 그림이 없습니다. 움직임에서 다시 열어 주세요.')
  const { document: scratch, origin } = await scratchStore.readDraft()
  const drawn = scratch.layers.filter((item) => (item.kind === 'pixel' || item.kind === 'fx') && item.visible)
  if (!drawn.length) throw new Error('보이는 그림 레이어가 없습니다. 레이어를 보이게 한 뒤 넣어 주세요.')
  const picture = await renderFrame({ ...scratch, layers: drawn }, { blobs: asset.blobs }, scratch.frames[0].id, ['pixel', 'fx'], true)
  const motionStore = new StageStore<PixelDocument>(asset, TILESET_MOTION_STAGE)
  const { document } = await motionStore.readDraft()
  const hash = documentHash(document)
  checkParent(origin?.layerPaint, hash, document.finish?.kind === 'tileset' ? document.finish.motion ?? null : null, retryHash)
  const where = { ...target, stageId: TILESET_MOTION_STAGE }
  if (part === 'mask') refuseMaskColors(picture, null)
  const stage = await savePicture(motionStore, hash, TILE_MOTION_PAINT, origin?.layerPaint, () =>
    part === 'mask' ? putTileMotionMask(where, hash, maskPicture(picture))
      : putTileMotionPattern(where, hash, pngUrl(encodePng(picture)), 'drawn'))
  await removeDrawing(scratchStore)
  return { stage, message: part === 'mask' ? '움직이는 곳을 넣었습니다. 움직임이 새 모양으로 다시 검사합니다.' : '무늬를 넣었습니다. 움직임이 새 무늬로 다시 굽습니다.' }
}

/** `palette` plus the scratch colours `pictures` paint with that it lacks (compared case-insensitively), in scratch order. */
function withUsedColors(palette: readonly string[], scratch: readonly string[], pictures: readonly Rgba[]): string[] {
  const have = new Set(palette.map((color) => color.toLowerCase()))
  const used = new Set<string>()
  for (const { data } of pictures) {
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]) used.add('#' + [data[i], data[i + 1], data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join(''))
    }
  }
  return [...palette, ...scratch.filter((color) => !have.has(color.toLowerCase()) && used.has(color.toLowerCase()))]
}
