/**
 * M41 T2: 06 움직임 of a moving tileset (docs/contracts/m41-tile-motion.md 1절). The run itself is T1's
 * `tileset-motion` (tileRun.ts); this file decides what it runs on, keeps `finish.motion` and what the screen shows.
 */

import { join } from 'node:path'
import { skipPatterns } from '../../shared/checkSettings'
import { layerPng } from '../ai/layerPictures'
import { nearestPaletteColor } from '../../shared/layered/color'
import { framePng } from '../kinds/run'
import type { LayeredDoc } from '../../shared/layered/types'
import type { LayerPictureRequest } from '../../shared/layered/pictureRequests'
import { openAsset, type AssetHandle } from '../asset'
import type { BlobRef } from '../blobs'
import { checkTrial, readCheckSettings } from '../checkSettings'
import { writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { quarterMask, quarterRoom } from '../kinds/quarterTiles'
import { tileClasses } from '../kinds/tileReferences'
import { finishEdit } from '../kinds/finishChanges'
import { runTileMode, tileMotionKey } from '../kinds/tileRun'
import { openLibrary } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, decodePng, encodePng, pastePixel, type Rgba } from '../png'
import { CheckSupersededError } from '../draftErrors'
import { documentHash, StageStore } from '../stage'
import { latestAssetInput, pinnedAssetInputs, readAssetOutput } from './assetInputs'
import { stageContext } from './character'
import { readTileRequest, type KindArtifacts } from './kinds'
import { pngUrl } from './pictures'
import { tileMaterialPictures, assertStageInputs, type PixelStageOptions, type PixelStageResult, type PreparedStageRun } from './runs'
import { graphLock, readDraft, saveStageArtifacts, stageArtifactsOf, store, viewStage } from './state'
type StageAssetTarget = { root: string; assetId: string }
import type { StageCheck, StageTarget, StageView } from '../../shared/stages'
import {
  MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, TILESET_MOTION_DRAFT_CHANGED, TILESET_MOTION_STAGE, defaultTileMotion, tileMotionPatternSize, tileMotionProblem, tilesetSettingsProblem,
  type TileKindFinish, type TileKindSettings, type TileMotion, type TileMotionMismatch, type TileMotionView
} from '../../shared/tileKinds'
import { tileMotionDurations, tileMotionUv } from '../../shared/tileMotion'

type TilesetFinish = Extract<TileKindFinish, { kind: 'tileset' }>
type TilesetSettings = Extract<TileKindSettings, { kind: 'tileset' }>
type Side = 'upper' | 'lower'

/** `result.motion` of a tileset-motion run (contract 4-1); runTileMode has put `mask` and `cuts` in the asset's blobs. */
export interface TileMotionRun {
  motionKey: string
  mask: BlobRef
  maskPairs: number
  maskMismatches: TileMotionMismatch[]
  stillPairs: number
  stillMismatches: TileMotionMismatch[]
  dropVariants: { upper: number[]; lower: number[] }
  patternSeams: { vertical: number; horizontal: number }
  clampedAlpha: number
  cuts: BlobRef[]
}

const SIDE_WORDS: Record<Side, string> = { upper: '위', lower: '아래' }

const nativeQuarter = (asset: AssetHandle, settings: TilesetSettings) => asset.meta.nativeTiles && settings.tileset.view === 'quarter'
const stillStage = (asset: AssetHandle, settings: TilesetSettings) =>
  nativeQuarter(asset, settings) ? MATERIAL_FINISH_STAGE : TILESET_FINISH_STAGE

async function tilesetRequest(asset: AssetHandle): Promise<TilesetSettings> {
  const settings = (await readTileRequest(asset))?.settings
  if (settings?.kind !== 'tileset' || settings.tileset.motion !== 'scroll') throw new Error('움직임을 켠 타일셋에서만 할 수 있습니다.')
  return settings
}

/** Nearest-pixel resize of a material's first tile to the pattern size: `src = floor(dst × m / P)` (contract 1-5). */
function resized(image: Rgba, size: number): Rgba {
  const out = blankImage(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (Math.floor(y * image.height / size) * image.width + Math.floor(x * image.width / size)) * 4
      out.data.set(image.data.subarray(from, from + 4), (y * size + x) * 4)
      out.data[(y * size + x) * 4 + 3] = image.data[from + 3] >= 128 ? 255 : 0
    }
  }
  return out
}

/** The pattern taken from the side's material at `version` (or its newest confirmed version), copied into this asset. */
async function materialPattern(asset: AssetHandle, settings: TilesetSettings, side: Side, from: { inputs: PreparedStageRun['inputs'] }, newest: boolean, palette: readonly string[]) {
  const choice = settings.tileset[side]
  if (choice.source !== 'asset') return null
  const pin = (await pinnedAssetInputs(asset, from)).find(({ slot }) => slot === side)
  if (!pin) return null
  const ref = newest ? (await latestAssetInput(asset, pin))?.ref ?? pin : pin
  const { source, output } = await readAssetOutput(asset.lib.root, ref)
  if (output.shape !== 'picture') return null
  const picture = decodePng(await source.blobs.get(output.picture))
  const size = tileMotionPatternSize(settings.tileset)
  if (asset.meta.nativeTiles && (nativeQuarter(asset, settings)
    ? picture.width < size || picture.height < size : picture.width !== size || picture.height !== size)) {
    throw new Error(`움직임에 쓸 재질의 한 칸을 ${size}×${size}px로 맞춰 주세요.`)
  }
  // A quarter-view material is an unprojected reference. Copy a 1:1 patch for the scrolling grid.
  const image = nativeQuarter(asset, settings) ? blankImage(size, size) : resized(picture, size)
  if (nativeQuarter(asset, settings)) {
    const x = Math.floor((picture.width - size) / 2), y = Math.floor((picture.height - size) / 2)
    for (let row = 0; row < size; row++) {
      const start = ((y + row) * picture.width + x) * 4
      image.data.set(picture.data.subarray(start, start + size * 4), row * size * 4)
    }
  }
  onPalette(image, palette)
  const blob = await asset.blobs.put(encodePng(image), 'png')
  return { pattern: { hash: blob.hash, ext: 'png' as const }, material: { assetId: choice.assetId, version: ref.version } }
}

/**
 * Every cut keeps to the tileset's palette (contract 2-3), so a pattern takes the nearest palette colour per pixel and
 * keeps only opaque or clear pixels (alpha cut at 128, 1-5).
 */
export function onPalette(image: Rgba, palette: readonly string[]): Rgba {
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] < 128) {
      image.data.fill(0, i, i + 4)
      continue
    }
    const hex = `#${[0, 1, 2].map((c) => image.data[i + c].toString(16).padStart(2, '0')).join('')}`
    const near = nearestPaletteColor(hex, palette)
    image.data.set([1, 3, 5].map((at) => parseInt(near.slice(at, at + 2), 16)), i)
    image.data[i + 3] = 255
  }
  return image
}

/** A first run's values: the defaults, with the moving side's material as the pattern when there is one (1-5). */
async function startingMotion(prepared: PreparedStageRun, settings: TilesetSettings, document: PixelDocument): Promise<TileMotion> {
  const motion = defaultTileMotion(settings.tileset)
  if (nativeQuarter(prepared.asset, settings) && document.finish?.kind === 'tileset') {
    const id = motion.side === 'upper' ? document.finish.tiles.at(-1) : document.finish.lower ?? document.finish.tiles[0]
    if (id) {
      const floor = decodePng(await framePng(prepared.asset, document, id))
      const size = tileMotionPatternSize(settings.tileset)
      const pattern = blankImage(size, size)
      for (let y = 0; y < floor.height; y++) for (let x = 0; x < floor.width; x++) {
        const [u, v] = tileMotionUv(x, y, 'quarter')
        pastePixel(pattern, floor, y * floor.width + x, ((v + size) % size) * size + u % size)
      }
      const blob = await prepared.asset.blobs.put(encodePng(pattern), 'png')
      return { ...motion, pattern: { hash: blob.hash, ext: 'png' }, patternFrom: 'drawn' }
    }
  }
  const found = await materialPattern(prepared.asset, settings, motion.side, prepared, false, document.palette)
  return found ? { ...motion, ...found, patternFrom: 'material' } : motion
}

/** Match the atlas order used by the motion baker so shared colors stay still on the other side. */
async function quarterMotionMask(asset: AssetHandle, settings: TilesetSettings, finish: TilesetFinish, side: Side, { width, height }: PixelDocument) {
  const { layout } = settings.tileset
  const rows = Math.ceil(layout / 8)
  const extras = [...(layout === 47 && finish.lower ? [finish.lower] : []), ...finish.variants.upper, ...finish.variants.lower]
  const mask = blankImage(8 * width, (rows + Math.ceil(extras.length / 8)) * height)
  const fill = (ids: string[], rowOffset: number) => ids.forEach((id, i) => {
    const left = i % 8 * width, top = (rowOffset + Math.floor(i / 8)) * height
    const wanted = side === 'upper' ? 1 : 2
    for (const [pixel, kind] of tileClasses(settings.tileset, quarterMask(settings.tileset, id)).entries()) {
      if (kind !== wanted) continue
      const at = ((top + Math.floor(pixel / width)) * mask.width + left + pixel % width) * 4
      mask.data.set([255, 255, 255, 255], at)
    }
  })
  fill(finish.tiles, 0)
  fill(extras, rows)
  const blob = await asset.blobs.put(encodePng(mask), 'png')
  return { hash: blob.hash, ext: 'png' as const }
}

/** The 04 island 05 kept as the reference layer `island`, for the first mask's colour sorting (as 05 sorts them). */
async function islandPng(asset: AssetHandle, document: PixelDocument): Promise<Uint8Array | null> {
  const layer = document.layers.find((item) => item.kind === 'reference' && item.id === 'island')
  return layer?.kind === 'reference' ? asset.blobs.get(layer.image) : null
}

function motionOf(output: { result: unknown }): TileMotionRun {
  const run = (output.result as { motion?: TileMotionRun }).motion
  if (!run || !run.mask || !Array.isArray(run.cuts)) throw new Error('움직임 실행 결과가 없습니다.')
  return run
}

const withMotion = (document: PixelDocument, motion: TileMotion): PixelDocument & { finish: TilesetFinish } => {
  if (document.finish?.kind !== 'tileset') throw new Error('마무리의 타일 묶음이 없습니다. 마무리를 다시 실행해 주세요.')
  return { ...document, finish: { ...document.finish, motion } }
}

function patternCheck(motion: TileMotion, frameId: string): StageCheck {
  const ok = motion.pattern !== null
  return {
    id: 'motion-pattern', label: '흐르는 무늬', level: 'block', ok,
    text: ok ? '무늬가 있습니다.' : '무늬가 없습니다. 재질에서 가져오거나 Codex에 요청하거나 직접 그려 주세요.',
    amount: ok ? '있음' : '없음', cells: [], cellCount: 0, frameId, candidateId: null, proposalId: null
  }
}

/**
 * Runs `tileset-motion`. A new run (`stage`) starts from the confirmed 05 with the draft's values kept (the mask is made
 * again: the sheet may have changed with 05). A check run (다시 검사, run by itself after every value change) reads the
 * draft, with one retry if it was edited during the bake. A newly made mask is saved only to the draft it was made for.
 */
export async function runTileMotion(prepared: PreparedStageRun, dir: string, options: PixelStageOptions): Promise<PixelStageResult> {
  const { asset, ctx } = prepared
  const settings = await tilesetRequest(asset)
  if (!prepared.baseDocument) throw new Error('먼저 마무리를 확정해 주세요.')
  const check = prepared.task.kind === 'check'
  let document = options.tileRepair ?? prepared.baseDocument
  if (!check && !options.tileRepair) {
    const draft = await readDraft(ctx)
    const kept = draft?.document.finish?.kind === 'tileset' ? draft.document.finish.motion : null
    document = withMotion(document, kept ? { ...kept, mask: null } : await startingMotion(prepared, settings, document))
  }
  const pinned = await tileMaterialPictures(prepared)
  const skip = skipPatterns(ctx.id, await readCheckSettings(asset), checkTrial())
  const toolOptions = { ...options, resourceRoot: prepared.resourceRoot, pythonPath: options.pythonPath ?? prepared.pythonPath, skip }
  const bake = async (source: PixelDocument): Promise<PixelStageResult> => {
    if (source.finish?.kind !== 'tileset' || !source.finish.motion) throw new Error('움직임 값이 없습니다. 움직임을 처음부터 실행해 주세요.')
    const motion = source.finish.motion
    const problem = tileMotionProblem(motion, settings.tileset)
    if (problem) throw new Error(problem)
    const autoMask = nativeQuarter(asset, settings) && !motion.mask
      ? await quarterMotionMask(asset, settings, source.finish, motion.side, source) : null
    const output = await runTileMode(asset, {
      mode: 'tileset-motion', settings, document: source, finish: source.finish, motion: autoMask ? { ...motion, mask: autoMask } : motion,
      island: await islandPng(asset, source), materials: { upper: pinned.upper?.bytes, lower: pinned.lower?.bytes }
    }, dir, toolOptions)
    options.signal?.throwIfAborted()
    const run = motionOf(output)
    const judged = motion.mask ? source : withMotion(source, { ...motion, mask: { hash: run.mask.hash, ext: 'png' } })
    const frameId = judged.frames[0].id
    const checks = [...output.checks.map((row) => ({ ...row, frameId: row.frameId === 'f1' ? frameId : row.frameId })), patternCheck(motion, frameId)]
    const kind: KindArtifacts = {
      suggestedCollision: null,
      review: await Promise.all(output.result.review.map(async ({ file, label }) => ({ label, blob: await asset.blobs.put(output.pictures.get(file)!, 'png') }))),
      tileMotion: run
    }
    return { document: judged, checks, proposals: [], kind, skipped: output.skipped }
  }
  if (!check || options.tileRepair) return bake(document)

  const origin = hashJson(prepared.draft?.origin ?? null)
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await bake(document)
    const sourceHash = documentHash(document)
    const next = await graphLock(asset, async () => {
      options.signal?.throwIfAborted()
      await assertStageInputs(prepared)
      const current = await readDraft(ctx)
      if (!current || hashJson(current.origin ?? null) !== origin) {
        throw new CheckSupersededError(TILESET_MOTION_DRAFT_CHANGED)
      }
      if (documentHash(current.document) !== sourceHash) return current.document
      const { document: judged, ...artifacts } = result
      if (judged !== document) {
        await store(ctx).saveEdit({ author: 'tool:stage', reason: '움직이는 곳 자동으로 잡음', baseHash: sourceHash, changes: [finishEdit(document, judged.finish ?? null)] })
      }
      await saveStageArtifacts(ctx, judged, artifacts)
      return null
    })
    if (!next) return result
    document = next
  }
  throw new CheckSupersededError(TILESET_MOTION_DRAFT_CHANGED)
}

async function motionDraft(target: StageTarget, draftHash: string) {
  const ctx = await stageContext(target)
  if (ctx.id !== TILESET_MOTION_STAGE) throw new Error('움직임에서만 움직임 값을 고칠 수 있습니다.')
  const settings = await tilesetRequest(ctx.asset)
  const draft = await readDraft(ctx)
  if (!draft || draft.document.finish?.kind !== 'tileset' || !draft.document.finish.motion) throw new Error('움직임 작업본이 없습니다. 움직임을 먼저 실행해 주세요.')
  if (documentHash(draft.document) !== draftHash) throw new Error('화면을 연 뒤 작업본이 바뀌었습니다. 다시 열어 주세요.')
  return { ctx, settings, document: draft.document, motion: draft.document.finish.motion }
}

/**
 * Every 06 value change (side, pattern, direction, cuts, loop, mask) as one undoable value edit on `['finish']` with its
 * reason (「흐름 방향 아래 → 오른쪽」). The screen then runs 다시 검사 by itself on the new draft.
 */
export async function setTileMotion(target: StageTarget, draftHash: string, next: TileMotion, reason: string): Promise<StageView> {
  const { ctx, settings, document, motion } = await motionDraft(target, draftHash)
  const problem = tileMotionProblem(next, settings.tileset)
  if (problem) throw new Error(problem)
  const size = tileMotionPatternSize(settings.tileset)
  if (next.pattern && next.pattern.hash !== motion.pattern?.hash) {
    if (!(await ctx.asset.blobs.has(next.pattern))) throw new Error('무늬 그림을 찾지 못했습니다.')
    const image = decodePng(await ctx.asset.blobs.get(next.pattern))
    if (image.width !== size || image.height !== size) throw new Error(`무늬는 ${size}×${size}px여야 합니다.`)
  }
  if (next.mask && next.mask.hash !== motion.mask?.hash && !(await ctx.asset.blobs.has(next.mask))) throw new Error('모양 그림을 찾지 못했습니다.')
  if (next.side !== motion.side && next.mask && next.mask.hash === motion.mask?.hash) next = { ...next, mask: null }
  await store(ctx).saveEdit({ author: 'human', reason: reason.trim() || '움직임 값 고침', baseHash: draftHash, changes: [finishEdit(document, withMotion(document, next).finish)] })
  return viewStage(ctx)
}

/** 「재질에서 가져오기」 / 「다시 가져오기」: the moving side's material, at its newest confirmed version, as the pattern. */
export async function takeMaterialPattern(target: StageTarget, draftHash: string): Promise<StageView> {
  const { ctx, settings, document, motion } = await motionDraft(target, draftHash)
  const found = await materialPattern(ctx.asset, settings, motion.side, { inputs: (await readDraft(ctx))!.origin?.inputs ?? [] }, true, document.palette)
  if (!found) throw new Error(`${SIDE_WORDS[motion.side]} 재질은 재질 에셋으로 고르지 않아 가져올 수 없습니다.`)
  const material = await openAsset(ctx.asset.lib, found.material.assetId)
  return setTileMotion(target, documentHash(document), { ...motion, ...found, patternFrom: 'material' }, `재질 「${material.meta.name}」 ${found.material.version}판 첫 칸을 무늬로 씀`)
}

/** 「이 무늬 쓰기」 (a Codex candidate) or a PNG: checked at the pattern size, alpha cut at 128 (contract 1-5). */
export async function putTileMotionPattern(target: StageTarget, draftHash: string, png: string, from: 'codex' | 'drawn'): Promise<StageView> {
  const { ctx, settings, document, motion } = await motionDraft(target, draftHash)
  const size = tileMotionPatternSize(settings.tileset)
  const image = onPalette(layerPng(png, size, size).image, document.palette)
  const blob = await ctx.asset.blobs.put(encodePng(image), 'png')
  return setTileMotion(target, draftHash, { ...motion, pattern: { hash: blob.hash, ext: 'png' }, patternFrom: from, material: null },
    from === 'codex' ? 'Codex 무늬 후보를 무늬로 씀' : '무늬 직접 그리기')
}

/** The mask painted in the editor (opaque = moves) at the sheet size the last run used. */
export async function putTileMotionMask(target: StageTarget, draftHash: string, mask: Rgba): Promise<StageView> {
  const { ctx, motion } = await motionDraft(target, draftHash)
  if (!motion.mask) throw new Error('모양이 아직 없습니다. 다시 검사가 끝난 뒤 고쳐 주세요.')
  const now = decodePng(await ctx.asset.blobs.get(motion.mask))
  if (now.width !== mask.width || now.height !== mask.height) throw new Error(`모양은 ${now.width}×${now.height}px여야 합니다.`)
  const blob = await ctx.asset.blobs.put(encodePng(mask), 'png')
  return setTileMotion(target, draftHash, { ...motion, mask: { hash: blob.hash, ext: 'png' } }, '움직이는 곳 고침')
}

/**
 * Turns motion on or off in the asset's request (1-1): on adds 06 after 05, off takes it away (its versions stay, so
 * turning it on again brings them back). Quarter view needs a tile size that is a multiple of 4.
 */
export async function setTilesetMotion(target: StageAssetTarget, on: boolean): Promise<void> {
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  await graphLock(asset, async () => {
    const path = join(asset.dir, 'kind-request.json')
    const request = await readTileRequest(asset)
    if (request?.settings.kind !== 'tileset') throw new Error('타일셋에서만 움직임을 켤 수 있습니다.')
    const { motion: _old, ...rest } = request.settings.tileset
    const tileset = on ? { ...rest, motion: 'scroll' as const } : rest
    const problem = tilesetSettingsProblem(tileset, request.settings.tileset)
    if (problem) throw new Error(problem)
    await writeJsonAtomic(path, { ...request, settings: { kind: 'tileset', tileset } })
  })
}

async function motionReviewUrls(asset: AssetHandle, saved: KindArtifacts | undefined) {
  const url = async (label: string) => {
    const blob = saved?.review.find((row) => row.label === label)?.blob
    return blob ? pngUrl(await asset.blobs.get(blob)) : null
  }
  return { island: await url('섬 움직임'), river: await url('꺾인 강 움직임') }
}

export async function tileMotionPictures(asset: AssetHandle, document: PixelDocument, saved: KindArtifacts) {
  const settings = (await readTileRequest(asset))?.settings
  const motion = document.finish?.kind === 'tileset' ? document.finish.motion : undefined
  if (settings?.kind !== 'tileset' || !motion) return
  return { view: settings.tileset.view, durations: tileMotionDurations(motion.cuts, motion.loopMs), ...await motionReviewUrls(asset, saved) }
}

/** The 06 panel (`KindPanelView.tileMotion`) for this draft and what its last run left (`saved`). */
export async function tileMotionView(asset: AssetHandle, document: PixelDocument, saved: KindArtifacts | undefined): Promise<TileMotionView | undefined> {
  const request = await readTileRequest(asset)
  if (request?.settings.kind !== 'tileset' || document.finish?.kind !== 'tileset' || !document.finish.motion) return
  const settings = request.settings
  const motion = document.finish.motion
  const url = async (blob: BlobRef | null) => blob ? pngUrl(await asset.blobs.get(blob)) : null
  const run = saved?.tileMotion
  const materials = { upper: null, lower: null } as TileMotionView['materials']
  for (const pin of await pinnedAssetInputs(asset, { inputs: (await new StageStore<PixelDocument>(asset, TILESET_MOTION_STAGE).hasDraft())
    ? (await new StageStore<PixelDocument>(asset, TILESET_MOTION_STAGE).readDraft()).origin?.inputs ?? [] : [] })) {
    if (pin.slot !== 'upper' && pin.slot !== 'lower') continue
    const source = await openAsset(asset.lib, pin.assetId)
    const newest = (await latestAssetInput(asset, pin))?.ref.version ?? pin.version
    materials[pin.slot] = { assetId: pin.assetId, name: source.meta.name, version: pin.version, newest }
  }
  const words = (side: Side) => {
    const choice = settings.tileset[side]
    return choice.source === 'words' ? choice.description : materials[side]?.name ?? '재질 에셋'
  }
  const finish05 = new StageStore<PixelDocument>(asset, stillStage(asset, settings))
  const confirmed = await new StageStore<PixelDocument>(asset, TILESET_MOTION_STAGE).latestVersion()
  const sent05 = confirmed ? null : await finish05.latestVersion()
  return {
    motion, view: settings.tileset.view, patternSize: tileMotionPatternSize(settings.tileset),
    sides: { upper: words('upper'), lower: words('lower') }, materials,
    pattern: await url(motion.pattern), mask: await url(motion.mask ? await maskForEditor(asset, motion.mask) : null),
    sheet: await url(run?.cuts[0] ?? null),
    result: run ? {
      fresh: run.motionKey === tileMotionKey(motion),
      maskPairs: run.maskPairs, maskMismatches: run.maskMismatches, stillPairs: run.stillPairs, stillMismatches: run.stillMismatches,
      dropVariants: run.dropVariants, patternSeams: run.patternSeams, clampedAlpha: run.clampedAlpha
    } : null,
    durations: tileMotionDurations(motion.cuts, motion.loopMs),
    ...await motionReviewUrls(asset, saved),
    compare: confirmed ? await compareOf(asset, confirmed.version, confirmed.document) : await islandOf05(asset, settings),
    // m41-tile-motion.md 5-3: an older game-workbench refuses a bundle with `motion/`.
    exportNote: sent05 ? `움직임을 처음 확정할 때까지 게임에는 마무리 ${sent05.version}판을 보냅니다.`
      : confirmed ? '게임에는 움직이는 묶음을 보냅니다. game-workbench를 갱신해야 이 묶음을 받습니다.' : null
  }
}

/** A stored mask (alpha 255 / 0) as the white-on-black sheet the screen overlays. */
async function maskForEditor(asset: AssetHandle, mask: BlobRef): Promise<BlobRef> {
  const image = decodePng(await asset.blobs.get(mask))
  const out = blankImage(image.width, image.height)
  for (let i = 0; i < image.data.length; i += 4) {
    const on = image.data[i + 3] === 255 ? 255 : 0
    out.data.set([on, on, on, 255], i)
  }
  return asset.blobs.put(encodePng(out), 'png')
}

async function compareOf(asset: AssetHandle, version: number, document: PixelDocument): Promise<TileMotionView['compare']> {
  const saved = await readArtifactsKind(asset, TILESET_MOTION_STAGE, document)
  const blob = saved?.review.find((row) => row.label === '섬 움직임')?.blob
  if (!blob || document.finish?.kind !== 'tileset' || !document.finish.motion) return null
  return { label: `확정한 움직임 ${version}판`, image: pngUrl(await asset.blobs.get(blob)), cuts: document.finish.motion.cuts }
}

async function islandOf05(asset: AssetHandle, settings: TilesetSettings): Promise<TileMotionView['compare']> {
  const stageId = stillStage(asset, settings)
  const latest = await new StageStore<PixelDocument>(asset, stageId).latestVersion()
  if (!latest) return null
  const label = `마무리 ${latest.version}판 (멈춘 섬)`
  if (nativeQuarter(asset, settings)) {
    const images = new Map(await Promise.all(latest.document.frames.map(async ({ id }) =>
      [id, decodePng(await framePng(asset, latest.document, id))] as const)))
    return { label, image: pngUrl(encodePng(quarterRoom(settings.tileset, images))), cuts: 1 }
  }
  const saved = await readArtifactsKind(asset, stageId, latest.document)
  const blob = saved?.review.find((row) => row.label === '이어 붙인 섬')?.blob
  return blob ? { label, image: pngUrl(await asset.blobs.get(blob)), cuts: 1 } : null
}

async function readArtifactsKind(asset: AssetHandle, stageId: string, document: PixelDocument): Promise<KindArtifacts | undefined> {
  const saved = await stageArtifactsOf(asset, stageId, document)
  return saved && 'kind' in saved ? saved.kind : undefined
}

/**
 * 「Codex에 무늬 요청」: the M37 흐르는 그림 pattern request (`drawLayerPictures`) on a one-layer document the size of the
 * island, with the island as the reference and 「네 변이 모두 이어지게」 added (contract 1-5). Candidates are only shown;
 * 「이 무늬 쓰기」 copies one into `pattern` (`putTileMotionPattern`).
 */
export async function tileMotionPictureJob(target: StageTarget, draftHash: string, prompt: string): Promise<{ layered: LayeredDoc; base: Buffer; palette: string[]; request: LayerPictureRequest }> {
  const { ctx, settings, document, motion } = await motionDraft(target, draftHash)
  const size = tileMotionPatternSize(settings.tileset)
  const base = Buffer.from(await islandPng(ctx.asset, document) ?? await framePng(ctx.asset, document))
  const island = decodePng(base)
  const direction = motion.direction.startsWith('down') ? 'down' : motion.direction.startsWith('up') ? 'up' : motion.direction === 'left' ? 'left' : 'right'
  const layered: LayeredDoc = {
    version: 1, canvas: { width: island.width, height: island.height },
    layers: [{ id: 'motion', name: '흐르는 무늬', blend: 'normal', x: 0, y: 0, phaseMs: 0, speed: 1, prompt: '',
      body: { kind: 'scroll', width: size, height: size, pattern: null, patternWidth: size, patternHeight: size, mask: null, direction, pxPerSec: 16 } }]
  }
  const choice = settings.tileset[motion.side]
  const what = choice.source === 'words' ? choice.description : `${SIDE_WORDS[motion.side]} 재질`
  const text = [
    prompt.trim() || `${what}이(가) 흐르는 모습의 무늬`,
    `scene.png는 이 타일셋의 섬 그림입니다. ${SIDE_WORDS[motion.side]} 재질(${what})의 색과 결을 맞춥니다.`,
    '네 변이 모두 이어지게 그립니다. 위아래와 좌우로 이어 붙여도 이음새가 보이지 않아야 합니다.'
  ].join('\n').slice(0, 2000)
  return { layered, base, palette: document.palette, request: { layerId: 'motion', part: 'pattern', prompt: text, count: 1 } }
}
