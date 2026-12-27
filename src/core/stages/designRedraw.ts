import { configurationRoot } from '../asset'
import { join } from 'node:path'
import type { PictureRegion } from '../../shared/picturePixels'
import { gameLabel } from '../../shared/stages'
import type {
  DesignCandidateRedraw, DesignFeature, DesignRedrawAction, DesignRedrawOutcome, DesignRedrawView, DesignReference, DesignStyleSeen, DesignPixelizationView, KindDesignTake, StageTarget
} from '../../shared/stages'
import type { AssetStyleSnapshot, PixelizationDisplay, PixelizationRequest, PixelizationTargetSize, StyleFields, StyleImageRef, StylePixelization, StyleRedrawResult, StyleRef } from '../../shared/styles'
import type { AssetPaletteSnapshot } from '../../shared/palettes'
import type { DesignPixelizationTake, PixelBox } from '../../shared/characterTasks'
import type { AssetHandle } from '../asset'
import { hashJson } from '../hash'
import { isBlobRef } from '../blobs'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { readPalette } from '../palette'
import {
  discardUnpublishedAssetStyle, parseStyleRef, pinAssetStyle, readAssetStyleImage, readAssetStyleSnapshot, readStyle, readStyleImage, withStyleLock
} from '../styles'
import { randomUUID } from 'node:crypto'
import type { ItemSettings } from '../../shared/kinds'
import { blankImage, paste, encodePng, decodePng, type Rgba } from '../png'
import type { PixelDocument } from '../methods/pixel/document'
import { StageStore } from '../stage'
import { readKindPixelization, type KindPixelizationPin } from './kindPixelization'
import { DESIGN, TOUCH, readCharacterSpec, stageAsset, stageContext, type CharacterSpec } from './character'
import { drawnInCells, gridFloor, gridPictureWhy, tooBigWhy, usedColors } from './gridPicture'
import { pngUrl } from './pictures'
import { inspectPixelization, validatePixelization } from './pixelization'
import { readCandidateDesignStyle } from './stylePrompts'
import { designReferenceOrigin, graphLock, pinnedStage, readCandidates } from './state'

/**
 * W79 디자인 고르기: per 시안, the 남길 특징, the 다시 그리기 in progress, the newest result waiting for 받기 or 버리기,
 * the 다시 그린 안 taken, and 쓸 그림. Pictures are the asset's blobs (the redraw handler stores them there).
 */
const filePath = (asset: AssetHandle): string => join(configurationRoot(asset), 'design-redraw.json')

interface StoredPicture { original: StyleImageRef; fitted: StyleImageRef }
type StoredOutcome =
  | ({ state: 'ready' } & StoredPicture)
  | { state: 'improved'; original: StyleImageRef; generationNotice?: string }
  | { state: 'draw-failed'; error: string }
  | { state: 'fit-failed'; original: StyleImageRef; error: string }
  | { state: 'canceled' }

interface PixelizationPictures {
  picture?: StyleImageRef
  pictureFit?: DesignFit
  regions?: PictureRegion[]
  inputHash?: string
  featureColors?: Record<string, number[]>
  warnings?: string[]
  paletteHash?: string
  source: StyleImageRef
  /** The shrunk picture the AI touched up; none for one drawn on the grid (W174). */
  draft?: StyleImageRef
  result: StyleImageRef
  palette: string[]
  fit?: DesignFit
  sourceKind?: PixelizationRequest['source']
  draftMethod?: PixelizationRequest['draftMethod']
  settingsHash?: string
}

export interface DesignFit { source: PixelBox; result: PixelBox }
export interface ReferenceFit extends DesignFit { sourceHash: string; width: number; height: number }

type PixelizationOutcome = ({ state: 'ready' } & PixelizationPictures) | { state: 'failed'; error: string } | { state: 'canceled' }
type PixelizationRecord = { runId: string; at: string; targetSize: PixelizationTargetSize; generationNotice?: string }

interface StoredPixelization {
  running: DesignPixelizationView['running']
  last: (PixelizationRecord & PixelizationOutcome) | null
  received: (PixelizationRecord & PixelizationPictures) | null
  previous?: PixelizationRecord & PixelizationPictures
}

interface CandidateRecord {
  features: DesignFeature[] | null
  removed: DesignFeature[]
  running: { runId: string; startedAt: string } | null
  last: ({ runId: string; at: string } & StoredOutcome) | null
  received: ({ runId: string; at: string } & StoredPicture) | null
  improved?: { runId: string; at: string; original: StyleImageRef }
  pixelization?: StoredPixelization
  use: 'preview' | 'redraw'
}

/** 리뷰 1·2·4: the 다시 그린 안 a design version handed to 픽셀 손질 (a version not listed handed its 게임 크기 미리보기). */
interface ConfirmedRedraw { candidateId: string; runId: string; fitted: StyleImageRef; palette?: string[] }

interface RedrawFile {
  schemaVersion: 1
  candidates: Record<string, CandidateRecord>
  versions?: Record<string, ConfirmedRedraw>
  referenceFits?: Record<string, ReferenceFit>
}

const emptyRecord = (): CandidateRecord => ({ features: null, removed: [], running: null, last: null, received: null, use: 'preview' })

async function readFile(asset: AssetHandle): Promise<RedrawFile> {
  const path = filePath(asset)
  if (!(await exists(path))) return { schemaVersion: 1, candidates: {} }
  const raw = await readJson(path) as RedrawFile
  if (raw?.schemaVersion !== 1 || typeof raw.candidates !== 'object' || raw.candidates === null) {
    throw new Error('이미지 개선과 픽셀화 기록을 읽을 수 없습니다.')
  }
  return raw
}

/** Runs this app process started and has not seen end: a record left 「다시 그리는 중」 by a closed app reads as stopped. */
const live = new Set<string>()
const pixelLive = new Map<string, { runId: string; display?: PixelizationDisplay }>()

const emptyPixelization = (): StoredPixelization => ({ running: null, last: null, received: null })

function designWorkRunning(asset: AssetHandle, file: RedrawFile): boolean {
  return pixelLive.has(asset.dir) || Object.values(file.candidates).some((r) => r.running && live.has(r.running.runId))
}

export const isBox = (box: unknown): boolean => {
  if (!box || typeof box !== 'object') return false
  const { x, y, width, height } = box as Record<string, unknown>
  return [x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n)) &&
    (x as number) >= 0 && (y as number) >= 0 && (width as number) > 0 && (height as number) > 0 &&
    (x as number) + (width as number) <= 1.0001 && (y as number) + (height as number) <= 1.0001
}

/** Only well-formed features with a box on the picture are kept (AI 제안 and the person's edits alike). */
export function cleanFeatures(features: unknown): DesignFeature[] {
  if (!Array.isArray(features)) throw new Error('남길 특징을 읽을 수 없습니다.')
  const seen = new Set<string>()
  return features.flatMap((value): DesignFeature[] => {
    const f = value as Record<string, unknown>
    if (!f || typeof f.id !== 'string' || !f.id || seen.has(f.id) || typeof f.name !== 'string' || !f.name.trim() ||
        typeof f.note !== 'string' || !isBox(f.box)) return []
    seen.add(f.id)
    const box = f.box as DesignFeature['box']
    const sample = f.sample as DesignFeature['sample']
    const erase = Array.isArray(sample?.erase) ? sample.erase.filter(isBox) : []
    return [{ id: f.id, name: f.name.trim().slice(0, 40), note: f.note.slice(0, 80), box: { x: box.x, y: box.y, width: box.width, height: box.height },
      ...(sample && isBox(sample) && { sample: { x: sample.x, y: sample.y, width: sample.width, height: sample.height,
        ...(erase.length && { erase }) } }),
      ...(f.added === true ? { added: true as const } : {}) }]
  })
}

/**
 * The 시안 request record (E): 자세 and the 화풍 사본 it was asked with. No record is an old or hand-made 시안 (free, no
 * 화풍); a record that cannot be read is `unreadable` (리뷰 12), not the same as no 화풍.
 */
async function candidateRequest(asset: AssetHandle, candidate: Parameters<typeof readCandidateDesignStyle>[1]): Promise<{ pose: 'free' | 'mannequin'; snapshotId: string | null; unreadable: boolean }> {
  const design = await readCandidateDesignStyle(asset, candidate).catch(() => null)
  if (!design) return { pose: 'free', snapshotId: null, unreadable: true }
  return { pose: design.mannequinReference ? 'mannequin' : 'free', snapshotId: design.styleSnapshotId ?? null, unreadable: false }
}

async function seen(asset: AssetHandle, snapshot: AssetStyleSnapshot): Promise<DesignStyleSeen> {
  const missing = await readStyle(asset.lib, snapshot.styleId, snapshot.version).then(() => false, () => true)
  const images = await Promise.all(snapshot.representativeImages.map(async (image) => ({
    hash: image.hash, name: image.name,
    src: pngUrl(await readAssetStyleImage(asset, snapshot.snapshotId, image.hash).catch(() => null)) ?? ''
  })))
  return { snapshotId: snapshot.snapshotId, styleId: snapshot.styleId, version: snapshot.version, name: snapshot.name, missing, images: images.filter(({ src }) => src) }
}

const OUTLINE = { keep: '그대로', none: '없음', 'one-color': '한 색' } as const
const DITHERING = { off: '안 씀', 'shadow-edge': '그림자 경계만', on: '씀' } as const

/** The values that differ between two saved versions. */
export function styleChanges(a: Pick<StyleFields, 'description' | 'pixelization'>, b: Pick<StyleFields, 'description' | 'pixelization'>): string[] {
  const out: string[] = []
  const line = (name: string, x: string, y: string): void => { if (x !== y) out.push(`${name} ${x} → ${y}`) }
  const outline = (value: StylePixelization['outline']): string =>
    value.mode === 'one-color' ? `${OUTLINE['one-color']} ${value.color}` : OUTLINE[value.mode]
  if (a.description !== b.description) out.push('설명 글 고침')
  line('외곽선', outline(a.pixelization.outline), outline(b.pixelization.outline))
  line('디더링', DITHERING[a.pixelization.dithering], DITHERING[b.pixelization.dithering])
  line('경계 중간색', a.pixelization.edgeMidtones ? '씀' : '안 씀', b.pixelization.edgeMidtones ? '씀' : '안 씀')
  return out
}

async function assetPalette(asset: AssetHandle, spec: { defaults: { palette: string[] | null }; palette?: AssetPaletteSnapshot } | null): Promise<DesignRedrawView['palette']> {
  const colors = spec?.defaults.palette ?? null
  if (!colors?.length) return null
  const ref = spec?.palette
  const name = ref?.paletteId
    ? (await readPalette(asset.lib, ref.paletteId, ref.version).catch(() => null))?.name ?? ref.paletteId : '게임 팔레트'
  return { name, colors: colors.map((c) => c.toLowerCase()) }
}

interface PictureFacts { src: string; hash: string; width: number; height: number; colors: number; outside: number | null }

/** The 다시 그린 안's picture and its counts (색 수, 팔레트 밖 색 against the asset's fixed palette). */
async function fittedFacts(asset: AssetHandle, ref: StyleImageRef, palette: string[] | null): Promise<PictureFacts> {
  const bytes = await asset.blobs.get({ hash: ref.hash, ext: 'png' })
  const image = decodePng(bytes)
  const used = usedColors(image)
  const allowed = palette ? new Set(palette) : null
  return {
    src: pngUrl(bytes), hash: ref.hash, width: image.width, height: image.height, colors: used.size,
    outside: allowed ? [...used].filter((c) => !allowed.has(c)).length : null
  }
}

async function blobUrl(asset: AssetHandle, ref: StyleImageRef): Promise<string> {
  return pngUrl(await asset.blobs.get({ hash: ref.hash, ext: 'png' }))
}

async function outcomeView(asset: AssetHandle, outcome: StoredOutcome, palette: string[] | null): Promise<DesignRedrawOutcome> {
  if (outcome.state === 'ready') {
    const f = await fittedFacts(asset, outcome.fitted, palette)
    return { state: 'ready', original: await blobUrl(asset, outcome.original), fitted: f.src, fittedHash: f.hash, width: f.width, height: f.height, colors: f.colors, outside: f.outside }
  }
  if (outcome.state === 'fit-failed') return { state: 'fit-failed', original: await blobUrl(asset, outcome.original), error: outcome.error }
  if (outcome.state === 'improved') return { state: 'improved', original: await blobUrl(asset, outcome.original), generationNotice: outcome.generationNotice }
  return outcome
}

async function pixelizationPictures(asset: AssetHandle, saved: PixelizationRecord & PixelizationPictures) {
  const [source, draft, resultBytes] = await Promise.all([
    blobUrl(asset, saved.source), saved.draft && blobUrl(asset, saved.draft), asset.blobs.get({ hash: saved.result.hash, ext: 'png' })
  ])
  const result = pngUrl(resultBytes)
  const facts = inspectPixelization(decodePng(resultBytes), saved.palette ?? [], saved.targetSize.kind)
  const resultFacts = {
    outside: saved.palette?.length && !facts.partial ? facts.outside : null,
    height: facts.last >= 0 ? facts.actual : null,
    bottomRow: facts.last >= 0 ? facts.last + 1 : null
  }
  const { pictureFit, picture } = saved
  const fit = pictureFit && picture ? { ...pictureFit, sourceSize: { width: picture.width, height: picture.height },
    resultSize: { width: saved.result.width, height: saved.result.height } } : saved.fit && {
    source: saved.fit.source, result: saved.fit.result,
    sourceSize: { width: saved.source.width, height: saved.source.height }, resultSize: { width: saved.result.width, height: saved.result.height }
  }
  return {
    runId: saved.runId, at: saved.at, targetSize: saved.targetSize, source, sourceHash: saved.source.hash, ...(draft && { draft }), result, resultFacts,
    generationNotice: saved.generationNotice,
    ...(saved.sourceKind && { sourceKind: saved.sourceKind }),
    ...(picture && picture.hash !== saved.source.hash && { picture: await blobUrl(asset, picture) }),
    ...(saved.warnings?.length && { warnings: saved.warnings }),
    resultHash: saved.result.hash, ...(saved.draftMethod && { draftMethod: saved.draftMethod }), ...(fit && { fit })
  }
}

async function pixelizationLast(asset: AssetHandle, saved: PixelizationRecord & PixelizationPictures) {
  try {
    return { ...await pixelizationPictures(asset, saved), state: 'ready' as const }
  } catch (error) {
    const { runId, at, targetSize } = saved
    return { runId, at, targetSize, generationNotice: saved.generationNotice, state: 'failed' as const, error: messageOf(error) }
  }
}

async function pixelizationView(asset: AssetHandle, saved = emptyPixelization()): Promise<DesignPixelizationView> {
  const active = pixelLive.get(asset.dir)
  const running = saved.running && saved.running.runId === active?.runId ? { ...saved.running, ...active.display } : null
  if (saved.running && !running) {
    const { runId, targetSize, phaseAt } = saved.running
    saved = { ...saved, last: { runId, targetSize, at: phaseAt, state: 'canceled' } }
  }
  const [last, received, previous] = await Promise.all([
    saved.last?.state === 'ready' ? pixelizationLast(asset, saved.last) : saved.last,
    saved.received ? pixelizationPictures(asset, saved.received).catch(() => null) : null,
    saved.previous ? pixelizationPictures(asset, saved.previous).catch(() => null) : null
  ])
  return { running, last, received, previous }
}

async function asIsWhy(asset: AssetHandle, { blob }: { blob: string }, defaults: Pick<CharacterSpec['defaults'], 'canvas' | 'palette' | 'maxColors'>): Promise<Pick<DesignCandidateRedraw, 'asIsWhy' | 'bigDrawing'>> {
  const png = await asset.blobs.get({ hash: blob, ext: 'png' }).catch(() => null)
  if (!png) return { asIsWhy: '시안 그림을 읽지 못했습니다.' }
  const why = gridPictureWhy(png, { ...defaults, floor: gridFloor(asset.meta, defaults.canvas) })
  if (!why) return { asIsWhy: null }
  const picture = decodePng(png)
  return { asIsWhy: why, ...(tooBigWhy(picture, defaults.canvas) && !drawnInCells(picture, defaults.maxColors) && { bigDrawing: true as const }) }
}

export async function readDesignRedraw(target: StageTarget): Promise<DesignRedrawView> {
  const { asset } = await stageContext({ ...target, stageId: '01-design' })
  const file = await readFile(asset)
  const kind = await readKindPixelization(asset)
  const spec = await readCharacterSpec(asset).catch(() => null)
  const character = asset.meta.kind === 'character' ? spec : null
  const palette = await assetPalette(asset, kind ?? character)
  const defaults = character?.defaults
  const canvas = kind?.defaults ?? defaults
  const pixelizationDefaults = kind?.targetSize ?? (defaults ? { ...defaults.canvas, characterHeight: defaults.characterHeight } : null)
  const profile = spec?.profile
  const pinned = asset.meta.profile
  const pixelSizeGame = profile?.tileSize && pinned?.gameId === profile.gameId && pinned.version === profile.version
    ? { name: gameLabel(profile), tileSize: profile.tileSize } : null
  const own = await readAssetStyleSnapshot(asset).then((snapshot) => ({ snapshot }), () => null)
  // 리뷰 12: a 화풍 the request names whose copy cannot be read is 찾을 수 없음 (다시 찾기, 다른 화풍 고르기), not 화풍 없음.
  let style: DesignRedrawView['style'] = own ? null : await unreadableOwnStyle(asset)
  const mine = own?.snapshot
  if (mine) {
    const base = await seen(asset, mine)
    const current = await readStyle(asset.lib, mine.styleId).catch(() => null)
    const newer = current && current.version > mine.version ? {
      version: current.version, changes: styleChanges(mine, current),
      image: current.representativeImages[0]
        ? pngUrl(await readStyleImage(asset.lib, { styleId: mine.styleId }, current.representativeImages[0]).catch(() => null)) : null
    } : null
    style = { ...base, newer }
  }
  const snapshots = new Map<string, DesignStyleSeen | null>()
  const candidates: Record<string, DesignCandidateRedraw> = {}
  for (const candidate of await readCandidates(asset)) {
    const request = await candidateRequest(asset, candidate)
    let styleSeen: DesignStyleSeen | null = null
    if (request.snapshotId) {
      if (!snapshots.has(request.snapshotId)) {
        const snapshot = await readAssetStyleSnapshot(asset, request.snapshotId).catch(() => null)
        snapshots.set(request.snapshotId, snapshot ? await seen(asset, snapshot) : null)
      }
      styleSeen = snapshots.get(request.snapshotId) ?? null
    }
    const styleUnreadable = request.unreadable || (request.snapshotId !== null && styleSeen === null)
    const record = { ...emptyRecord(), ...file.candidates[candidate.id] }
    const running = record.running && live.has(record.running.runId) ? record.running : null
    const last = record.running && !running ? { runId: record.running.runId, at: record.running.startedAt, state: 'canceled' as const } : record.last
    const improved = record.improved ?? record.received
    candidates[candidate.id] = {
      pose: request.pose, style: styleSeen, styleUnreadable, features: record.features, removed: record.removed, running,
      last: last ? { runId: last.runId, at: last.at, ...await outcomeView(asset, last, palette?.colors ?? null).catch((e: unknown) => ({ state: 'draw-failed' as const, error: messageOf(e) })) } : null,
      received: record.received ? await (async () => {
        const r = record.received!
        const f = await fittedFacts(asset, r.fitted, palette?.colors ?? null)
        return { runId: r.runId, at: r.at, original: await blobUrl(asset, r.original), fitted: f.src, fittedHash: f.hash, width: f.width, height: f.height, colors: f.colors, outside: f.outside }
      })().catch(() => null) : null,
      improved: improved ? await blobUrl(asset, improved.original)
        .then((src) => ({ runId: improved.runId, at: improved.at, src, hash: improved.original.hash }), () => null) : null,
      pixelization: await pixelizationView(asset, record.pixelization),
      ...(canvas ? await asIsWhy(asset, candidate, canvas) : { asIsWhy: null }),
      use: record.use === 'redraw' && (record.pixelization?.received || record.received) ? 'redraw' : 'preview'
    }
  }
  const confirmed: DesignRedrawView['confirmed'] = {}
  for (const [version, used] of Object.entries(file.versions ?? {})) {
    const f = await fittedFacts(asset, used.fitted, null).catch(() => null)
    if (f) confirmed[version] = { candidateId: used.candidateId, runId: used.runId, src: f.src, width: f.width, height: f.height }
  }
  if (kind) {
    const store = new StageStore(asset, DESIGN)
    for (const number of await store.listVersions()) {
      const version = await store.readVersion(number).catch(() => null)
      if (!version?.candidateId || !version.kindPixelization) continue
      const { runId, result } = version.kindPixelization
      const src = await blobUrl(asset, result).catch(() => null)
      if (src) confirmed[number] = { candidateId: version.candidateId, runId, src, width: result.width, height: result.height }
    }
  }
  return { style, palette, pixelizationDefaults, pixelSizeGame, candidates, confirmed }
}

/** The asset's 화풍 when its request names one whose copy cannot be read: 찾을 수 없음, named from the library if it can. */
async function unreadableOwnStyle(asset: AssetHandle): Promise<NonNullable<DesignRedrawView['style']>> {
  const ref = await (async () => {
    for (const file of REQUEST_FILES) {
      const path = join(configurationRoot(asset), file)
      if (!(await exists(path))) continue
      const request = await readJson(path) as Record<string, unknown>
      return parseStyleRef(request.styleRef)
    }
    return null
  })().catch(() => null)
  const named = ref ? await readStyle(asset.lib, ref.styleId, ref.version).catch(() => readStyle(asset.lib, ref.styleId)).catch(() => null) : null
  return { snapshotId: '', styleId: ref?.styleId ?? '', version: ref?.version ?? 0, name: named?.name ?? '화풍', missing: true, images: [], newer: null }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function storedOutcome(result: StyleRedrawResult): StoredOutcome {
  if (result.state === 'ready') return { state: 'ready', original: result.original, fitted: result.fitted }
  if (result.state === 'fit-failed') return { state: 'fit-failed', original: result.original, error: String(result.error) }
  if (result.state === 'improved') return { state: 'improved', original: result.original, generationNotice: result.generationNotice }
  if (result.state === 'draw-failed') return { state: 'draw-failed', error: String(result.error) }
  return { state: 'canceled' }
}

async function checkPictures(asset: AssetHandle, result: StyleRedrawResult): Promise<void> {
  const refs = result.state === 'ready' ? [result.original, result.fitted]
    : result.state === 'fit-failed' || result.state === 'improved' ? [result.original] : []
  for (const ref of refs) {
    if (!ref || typeof ref.hash !== 'string' || !(await asset.blobs.has({ hash: ref.hash, ext: 'png' }))) {
      throw new Error('개선한 시안을 에셋에서 찾을 수 없습니다.')
    }
    decodePng(await asset.blobs.get({ hash: ref.hash, ext: 'png' }))
  }
}

const REQUEST_FILES = ['character-request.json', 'kind-request.json'] as const

/** 새 판으로 다시 / 다른 화풍 고르기: pin the exact 판 and point the asset's request at it, under the style lock. */
async function restyle(asset: AssetHandle, input: StyleRef): Promise<void> {
  const ref = parseStyleRef(input)
  await withStyleLock(asset.lib, async () => {
    await readStyle(asset.lib, ref.styleId, ref.version)
    const name = await (async () => {
      for (const file of REQUEST_FILES) if (await exists(join(configurationRoot(asset), file))) return file
      return null
    })()
    if (!name) throw new Error('에셋 요청을 찾을 수 없습니다.')
    const pinned = await pinAssetStyle(asset, ref)
    try {
      const request = await readJson(join(configurationRoot(asset), name)) as Record<string, unknown>
      await writeJsonAtomic(join(configurationRoot(asset), name), { ...request, styleRef: pinned.styleRef, styleSnapshotId: pinned.styleSnapshotId })
    } catch (error) {
      await discardUnpublishedAssetStyle(asset, pinned.styleSnapshotId)
      throw error
    }
  })
}

export async function actDesignRedraw(target: StageTarget, action: DesignRedrawAction): Promise<DesignRedrawView> {
  const { asset } = await stageContext({ ...target, stageId: '01-design' })
  if (action.kind === 'restyle') {
    await restyle(asset, action.styleRef)
    return readDesignRedraw(target)
  }
  await graphLock(asset, async () => {
    if (!(await readCandidates(asset)).some(({ id }) => id === action.candidateId)) throw new Error('시안을 찾을 수 없습니다.')
    const file = await readFile(asset)
    const record: CandidateRecord = { ...emptyRecord(), ...file.candidates[action.candidateId] }
    const runningHere = record.running && live.has(record.running.runId) ? record.running : null
    const pixelRunningHere = record.pixelization?.running && record.pixelization.running.runId === pixelLive.get(asset.dir)?.runId
    switch (action.kind) {
      case 'features':
        if (runningHere || pixelRunningHere) throw new Error('이미지 개선이나 픽셀화 중에는 남길 특징을 고칠 수 없습니다.')
        const next = cleanFeatures(action.features)
        const pixels = record.pixelization
        if (pixels && hashJson(next) !== hashJson(record.features ?? [])) {
          if (pixels.last?.state === 'ready' && !pixels.last.targetSize.kind) pixels.last = null
          if (pixels.received && !pixels.received.targetSize.kind) {
            pixels.previous = pixels.received
            pixels.received = null
            record.use = 'preview'
          }
        }
        record.features = next
        record.removed = cleanFeatures(action.removed)
        break
      case 'start':
        if (designWorkRunning(asset, file)) throw new Error('이미지 개선이나 픽셀화가 진행 중입니다.')
        if (!action.runId || typeof action.runId !== 'string') throw new Error('실행을 읽을 수 없습니다.')
        live.add(action.runId)
        record.running = { runId: action.runId, startedAt: new Date().toISOString() }
        record.last = null
        break
      case 'finish':
        // A late answer for another 시안 or an older 다시 그리기 is dropped.
        if (record.running?.runId !== action.runId) return
        live.delete(action.runId)
        record.running = null
        try {
          await checkPictures(asset, action.result)
          record.last = { runId: action.runId, at: new Date().toISOString(), ...storedOutcome(action.result) }
        } catch (error) {
          record.last = { runId: action.runId, at: new Date().toISOString(), state: 'draw-failed', error: messageOf(error) }
        }
        break
      case 'stop':
        if (record.running?.runId !== action.runId) return
        live.delete(action.runId)
        record.running = null
        record.last = { runId: action.runId, at: new Date().toISOString(), state: 'canceled' }
        break
      case 'decide': {
        const last = record.last
        if (last?.runId !== action.runId || (last.state !== 'ready' && last.state !== 'improved')) throw new Error('받을 개선한 시안이 없습니다.')
        const at = new Date().toISOString()
        if (action.take && last.state === 'ready') {
          record.received = { runId: last.runId, at, original: last.original, fitted: last.fitted }
          record.use = 'redraw'
        }
        if (action.take && last.state === 'improved') record.improved = { runId: last.runId, at, original: last.original }
        record.last = null
        break
      }
      case 'decide-pixelization': {
        const pixelization = record.pixelization
        const last = pixelization?.last
        if (!pixelization || last?.runId !== action.runId || last.state !== 'ready') throw new Error('받을 픽셀화 결과가 없습니다.')
        if (action.take) {
          if (last.targetSize.kind) await checkedKindPixelization(asset, action.candidateId, last)
          else validateCharacter((await pixelizationPicture(asset, last)).image, last)
          receivePixelization(record, pixelization, last)
        } else pixelization.last = null
        break
      }
      case 'use':
        if (action.use === 'redraw' && !record.pixelization?.received && !record.received) throw new Error('받은 픽셀화 결과가 없습니다.')
        record.use = action.use
        break
    }
    await writeJsonAtomic(filePath(asset), { ...file, candidates: { ...file.candidates, [action.candidateId]: record } } satisfies RedrawFile)
  })
  return readDesignRedraw(target)
}

/** Keep the painted cells, changing only the item's settings and the transparent border. */
export async function prepareItemCanvas(target: StageTarget, candidateId: string, runId: string, item: ItemSettings, version?: number) {
  const asset = await stageAsset(target)
  await graphLock(asset, async () => {
    const file = await readFile(asset)
    if (designWorkRunning(asset, file)) throw new Error('픽셀화가 진행 중입니다.')
    const px = file.candidates[candidateId]?.pixelization
    const saved = px?.last?.state === 'ready' ? px.last : px?.received
    if (!px || !saved || saved.runId !== runId || saved.targetSize.kind !== 'item') throw new Error('결과를 다시 확인해 주세요.')
    let original: PixelizationRecord & PixelizationPictures = saved
    if (version !== undefined) {
      const past = await new StageStore(asset, DESIGN).readVersion(version)
      const pin = past?.kindPixelization
      if (past?.candidateId !== candidateId || pin?.targetSize.kind !== 'item' || pin.result.width !== item.size) {
        throw new Error('이 크기로 확정한 그림이 없습니다.')
      }
      // Older versions recorded dimensions without the item settings. Validate at the selected size.
      original = { ...pin, targetSize: { ...pin.targetSize, item }, at: past.committedAt }
    }
    await checkedKindPixelization(asset, candidateId, original)
    const kind = await readKindPixelization(asset, item)
    if (!kind || item.size < original.result.width) throw new Error('더 작게 그리려면 픽셀화를 요청해 주세요.')
    const offset = (item.size - original.result.width) / 2
    let result = original.result
    if (offset) {
      const image = blankImage(item.size, item.size)
      paste(image, decodePng(await asset.blobs.get(result)), offset, offset)
      result = { ...result, ...await asset.blobs.put(encodePng(image), 'png'), ext: 'png', width: item.size, height: item.size }
    }
    px.previous = saved
    px.last = { state: 'ready', runId: randomUUID(), at: new Date().toISOString(), source: original.source, sourceKind: original.sourceKind,
      palette: original.palette, result, targetSize: kind.targetSize, settingsHash: kind.settingsHash }
    await writeJsonAtomic(filePath(asset), file)
  })
}

/** Record progress and the decision, while the app works on a separate AI draft. */
export async function runDesignPixelization(
  asset: AssetHandle, input: PixelizationRequest, design: StyleImageRef, targetSize: PixelizationTargetSize, signal: AbortSignal,
  work: (source: StyleImageRef, startAi: (size?: PixelizationTargetSize) => Promise<void>) => Promise<Omit<PixelizationPictures, 'source' | 'draftMethod'>>,
  display?: PixelizationDisplay
): Promise<void> {
  const { candidateId, runId, tool = 'codex' } = input
  const update = (change: (record: CandidateRecord, file: RedrawFile) => void) => graphLock(asset, async () => {
    const file = await readFile(asset)
    const record = { ...emptyRecord(), ...file.candidates[candidateId] }
    change(record, file)
    await writeJsonAtomic(filePath(asset), { ...file, candidates: { ...file.candidates, [candidateId]: record } } satisfies RedrawFile)
  })
  let source = design
  let started = false
  try {
    await update((record, file) => {
      if (designWorkRunning(asset, file)) throw new Error('이미지 개선이나 픽셀화가 진행 중입니다.')
      if (input.source === 'improved') {
        const improved = record.improved ?? record.received
        if (!improved) throw new Error('받은 개선한 시안이 없습니다.')
        source = improved.original
      }
      const at = new Date().toISOString()
      const { last, received, previous } = record.pixelization ?? emptyPixelization()
      const replaced = last?.state === 'ready' ? last
        : received && (!previous || received.at > previous.at) ? received : previous
      const oldSize = replaced?.targetSize
      const resized = oldSize && (oldSize.width !== targetSize.width || oldSize.height !== targetSize.height || oldSize.characterHeight !== targetSize.characterHeight)
      record.pixelization = {
        ...emptyPixelization(), ...record.pixelization, last: null,
        ...(replaced && resized ? { previous: replaced } : {}),
        running: { runId, startedAt: at, phaseAt: at, phase: 'draft', tool, targetSize }
      }
      pixelLive.set(asset.dir, { runId, display })
      started = true
    })
    let outcome: PixelizationOutcome
    try {
      signal.throwIfAborted()
      const pictures = await work(source, (size) => update((record) => {
        signal.throwIfAborted()
        const running = record.pixelization?.running
        if (running) {
          if (size) running.targetSize = targetSize = size
          running.phase = 'ai'
          running.phaseAt = new Date().toISOString()
        }
      }))
      outcome = { state: 'ready', source, sourceKind: input.source, draftMethod: input.draftMethod, ...pictures }
    } catch (error) {
      outcome = { state: 'failed', error: messageOf(error) }
    }
    await update((record) => {
      record.pixelization = {
        ...emptyPixelization(), ...record.pixelization, running: null,
        last: { runId, at: new Date().toISOString(), targetSize, generationNotice: display?.generationNotice,
          ...(signal.aborted ? { state: 'canceled' } : outcome) }
      }
    })
  } finally {
    if (started) pixelLive.delete(asset.dir)
  }
}

/** Whether a 다시 그리기 of this asset is going on now (확정 waits for it). */
export async function redrawRunning(asset: AssetHandle): Promise<boolean> {
  const file = await readFile(asset).catch(() => null)
  return !!file && designWorkRunning(asset, file)
}

export interface RedrawPicture {
  runId: string; fitted: StyleImageRef; bytes: Buffer<ArrayBuffer>; image: Rgba; palette?: string[]; referenceFit?: ReferenceFit
}

export async function designReferenceRecord(asset: AssetHandle, version: number, candidateId?: string) {
  const file = await readFile(asset)
  const record = candidateId ? file.candidates[candidateId] : null
  const improved = (record?.improved ?? record?.received)?.original
  return { improved: isBlobRef(improved) && improved.ext === 'png' ? improved : undefined, fit: file.referenceFits?.[version], features: record?.features ?? null }
}

export async function readDesignReference(target: Pick<StageTarget, 'root' | 'assetId'> & { stageId?: string }): Promise<DesignReference | null> {
  const asset = await stageAsset(target)
  if (asset.meta.method !== 'pixel' && asset.meta.method !== 'paint') return null
  const design = new StageStore<PixelDocument>(asset, DESIGN)
  let pinned
  let referenceOrigin: string | null | undefined
  if (target.stageId && target.stageId !== DESIGN && asset.meta.method === 'pixel' && /^[a-z0-9-]+$/.test(target.stageId)) {
    const work = new StageStore<PixelDocument>(asset, target.stageId)
    const active = await work.hasDraft() ? await work.readDraft() : null
    const origin = active?.origin
    referenceOrigin = active ? designReferenceOrigin(origin) : null
    const inputs = active ? [
      ...(origin?.pixelDesign ? [origin.pixelDesign] : []),
      ...(origin?.pose ? [origin.pose.touch] : []),
      ...(origin?.inputs ?? [])
    ] : (await work.latestVersion())?.inputs ?? []
    pinned = await pinnedStage(asset, inputs, DESIGN)
  }
  const [draft, latest, candidates] = await Promise.all([
    design.hasDraft().then((hasDraft) => hasDraft ? design.readDraft() : null),
    design.latestVersion(),
    readCandidates(asset)
  ])
  const picked = pinned ? pinned.candidateId : draft?.origin?.candidateId ?? latest?.candidateId
  const candidate = candidates.find(({ id }) => id === picked)
  const savedOriginal = pinned?.document.layers.find((layer) => layer.kind === 'reference')?.image
  if (!candidate && !savedOriginal && !pinned?.kindPixelization) return null

  let version = pinned ?? (latest?.candidateId === picked ? latest : null)
  if (!version && latest) {
    for (const number of (await design.listVersions()).reverse()) {
      if (number === latest.version) continue
      const earlier = await design.readVersion(number)
      if (earlier.candidateId !== picked) continue
      version = earlier
      break
    }
  }
  const record = await designReferenceRecord(asset, version?.version ?? 0, picked)
  const taken = version?.kindPixelization
  const takenSource = isBlobRef(taken?.source) && taken.source.ext === 'png' && await asset.blobs.has(taken.source) ? taken.source : null
  const original = savedOriginal ?? (candidate ? { hash: candidate.blob, ext: 'png' } : null)
  const fitSource = pinned && record.fit ? { hash: record.fit.sourceHash, ext: 'png' } : null
  const fittedImage = fitSource && await asset.blobs.has(fitSource) ? fitSource : null
  const improved = record.improved && !fittedImage && await asset.blobs.has(record.improved) ? record.improved : null
  const image = takenSource ?? fittedImage ?? improved ?? original
  if (!image || image.ext !== 'png' || !await asset.blobs.has(image)) return null
  const bytes = await asset.blobs.get(image)
  const kind = takenSource ? taken?.sourceKind ?? 'design' : image.hash !== original?.hash ? 'improved' : 'design'
  const fit = [version?.kindPixelization?.referenceFit, record.fit].find((value) => value?.sourceHash === image.hash)
  const normalized = (box: PixelBox, width: number, height: number): PixelBox => ({
    x: box.x / width, y: box.y / height, width: box.width / width, height: box.height / height
  })
  const dimensions = fit && decodePng(bytes)
  const source = fit && dimensions && normalized(fit.source, dimensions.width, dimensions.height)
  const result = fit && normalized(fit.result, fit.width, fit.height)
  const matchingFit = source && result && isBox(source) && isBox(result) ? { source, result } : null
  let features: DesignReference['features']
  let featuresUnavailable: string | undefined
  if (target.stageId === TOUCH && pinned) {
    if (!record.features) featuresUnavailable = '남길 특징 기록 없음'
    else if (!matchingFit || candidate?.blob !== image.hash) featuresUnavailable = '작업본과 특징을 맞출 값 없음'
    else features = record.features.flatMap((feature) => {
      const { source, result } = matchingFit
      const { box } = feature
      const x = Math.max(0, result.x + (box.x - source.x) / source.width * result.width)
      const y = Math.max(0, result.y + (box.y - source.y) / source.height * result.height)
      const right = Math.min(1, result.x + (box.x + box.width - source.x) / source.width * result.width)
      const bottom = Math.min(1, result.y + (box.y + box.height - source.y) / source.height * result.height)
      if (x >= right || y >= bottom) return []
      return [{ id: feature.id, name: feature.name, note: feature.note, box: { x, y, width: right - x, height: bottom - y } }]
    })
  }
  return {
    src: pngUrl(bytes), kind,
    ...(referenceOrigin !== undefined && { origin: referenceOrigin }),
    ...(matchingFit && { fit: matchingFit }),
    ...(features && { features }), ...(featuresUnavailable && { featuresUnavailable })
  }
}

/** The caller holds the graph lock. Old confirmed designs may have no retained fit. */
export async function rememberReferenceFit(asset: AssetHandle, version: number, fit?: ReferenceFit): Promise<void> {
  const file = await readFile(asset)
  if (!fit && !file.referenceFits?.[version]) return
  const referenceFits = { ...file.referenceFits }
  if (fit) referenceFits[version] = fit
  else delete referenceFits[version]
  await writeJsonAtomic(filePath(asset), { ...file, referenceFits })
}

async function redrawPicture(asset: AssetHandle, runId: string, fitted: StyleImageRef, palette?: string[]): Promise<RedrawPicture> {
  const bytes = Buffer.from(await asset.blobs.get({ hash: fitted.hash, ext: 'png' }))
  return { runId, fitted, bytes, image: decodePng(bytes), palette }
}

/** The 다시 그린 안 taken for a 시안 in this run, as the bytes 확정 hands to 픽셀 손질. */
export async function receivedRedraw(asset: AssetHandle, candidateId: string, runId: string): Promise<RedrawPicture> {
  const record = (await readFile(asset)).candidates[candidateId]
  const pixelized = record?.pixelization?.received
  if (pixelized?.runId === runId) return pixelizationPicture(asset, pixelized)
  const received = pixelized ? null : record?.received
  if (!received || received.runId !== runId) throw new Error('받은 픽셀화 결과가 바뀌었습니다. 다시 확인해 주세요.')
  return redrawPicture(asset, runId, received.fitted)
}

const validateCharacter = (image: Rgba, { targetSize, palette, pictureFit }: PixelizationRecord & PixelizationPictures) =>
  validatePixelization(image, targetSize, palette, false, pictureFit?.result.height)

async function pixelizationPicture(asset: AssetHandle, saved: PixelizationRecord & PixelizationPictures): Promise<RedrawPicture> {
  if (saved.paletteHash) {
    const { defaults, palette } = await readCharacterSpec(asset)
    if (saved.paletteHash !== hashJson([defaults.palette, defaults.maxColors, palette])) {
      throw new Error('팔레트가 바뀌었습니다. 다시 픽셀화해 주세요.')
    }
  }
  const picture = await redrawPicture(asset, saved.runId, saved.result, saved.palette)
  if (saved.fit) picture.referenceFit = {
    ...saved.fit, sourceHash: saved.source.hash, width: picture.image.width, height: picture.image.height
  }
  return picture
}

/** The caller holds the graph lock until the checked result has been handed over. */
export async function pendingPixelization(
  asset: AssetHandle, candidateId: string, designHash: string, runId: string, expected: DesignPixelizationTake, resuming: boolean
): Promise<RedrawPicture> {
  const record = (await readFile(asset)).candidates[candidateId]
  const last = record?.pixelization?.last
  const received = record?.pixelization?.received
  const saved = last?.state === 'ready' && last.runId === runId ? last : resuming && received?.runId === runId ? received : null
  if (!saved) throw new Error('받을 픽셀화 결과가 없습니다.')
  const { width, height, characterHeight } = saved.targetSize
  const target = expected.targetSize
  if (width !== target?.width || height !== target.height || characterHeight !== target.characterHeight) {
    throw new Error('목표 크기가 바뀌었습니다. 다시 픽셀화해 주세요.')
  }
  const sourceHash = expected.source === 'design' ? designHash
    : expected.source === 'improved' ? (record?.improved ?? record?.received)?.original.hash : undefined
  if (saved.source.hash !== sourceHash) throw new Error('원본이 바뀌었습니다. 다시 픽셀화해 주세요.')
  if ((saved.draftMethod ?? 'area') !== (expected.draftMethod ?? 'area')) {
    throw new Error('초안 방식이 바뀌었습니다. 다시 픽셀화해 주세요.')
  }
  const picture = await pixelizationPicture(asset, saved)
  validateCharacter(picture.image, saved)
  return picture
}

function receivePixelization(record: CandidateRecord, pixelization: StoredPixelization, saved: PixelizationRecord & PixelizationPictures): void {
  pixelization.received = { ...saved, at: new Date().toISOString() }
  pixelization.last = null
  record.use = 'redraw'
}

export async function designPixelizationSource(asset: AssetHandle, candidateId: string, source: PixelizationRequest['source'], design: StyleImageRef) {
  if (source === 'design') return design
  if (source !== 'improved') throw new Error('픽셀화할 시안을 골라 주세요.')
  const record = (await readFile(asset)).candidates[candidateId]
  const improved = record?.improved ?? record?.received
  if (!improved) throw new Error('받은 개선한 시안이 없습니다.')
  return improved.original
}

async function checkedKindPixelization(asset: AssetHandle, candidateId: string, saved: PixelizationRecord & PixelizationPictures) {
  const kind = await readKindPixelization(asset, saved.targetSize.kind === 'item' ? saved.targetSize.item : undefined)
  if (!kind || saved.targetSize.kind !== kind.targetSize.kind || kind.settingsHash !== saved.settingsHash ||
      saved.targetSize.width !== kind.targetSize.width || saved.targetSize.height !== kind.targetSize.height) {
    throw new Error('픽셀화 설정이 바뀌었습니다. 다시 픽셀화해 주세요.')
  }
  const candidate = (await readCandidates(asset)).find(({ id }) => id === candidateId)
  if (!candidate) throw new Error('시안을 찾을 수 없습니다.')
  const design: StyleImageRef = { hash: candidate.blob, ext: 'png', width: candidate.width, height: candidate.height, name: '시안' }
  const { sourceKind } = saved
  if (!sourceKind || (await designPixelizationSource(asset, candidateId, sourceKind, design)).hash !== saved.source.hash) {
    throw new Error('원본이 바뀌었습니다. 다시 픽셀화해 주세요.')
  }
  const picture = await pixelizationPicture(asset, saved)
  validatePixelization(picture.image, saved.targetSize, kind.defaults.palette ?? saved.palette)
  return { sourceKind, referenceFit: picture.referenceFit }
}

/** Called under the graph lock before a design version is committed. */
export async function kindPixelizationTake(asset: AssetHandle, take: KindDesignTake): Promise<KindPixelizationPin> {
  const record = (await readFile(asset)).candidates[take.candidateId]
  const saved = record?.pixelization?.received
  if (!saved || saved.runId !== take.runId || !saved.targetSize.kind || !saved.settingsHash) {
    throw new Error('받은 픽셀화 결과가 바뀌었습니다. 다시 확인해 주세요.')
  }
  const { sourceKind, referenceFit } = await checkedKindPixelization(asset, take.candidateId, saved)
  return {
    runId: saved.runId, targetSize: saved.targetSize, settingsHash: saved.settingsHash,
    sourceKind, source: saved.source, result: saved.result, palette: saved.palette, referenceFit, ...(!saved.draft && { drawn: true as const })
  }
}

export async function finishPixelizationTake(asset: AssetHandle, candidateId: string, runId: string): Promise<void> {
  const file = await readFile(asset)
  const record = file.candidates[candidateId]
  const pixelization = record?.pixelization
  if (pixelization?.received?.runId === runId) return
  const last = pixelization?.last
  if (!pixelization || last?.state !== 'ready' || last.runId !== runId) return
  receivePixelization(record, pixelization, last)
  await writeJsonAtomic(filePath(asset), file)
}

/** Keep text only. The design's coordinates belong to a different picture. */
export async function pinnedMotionFeatures(asset: AssetHandle, inputs: Parameters<typeof pinnedStage>[1]) {
  // The second input, if present, belongs to the model, not the pixel reference.
  const design = await pinnedStage(asset, inputs.slice(0, 1), DESIGN)
  if (!design?.candidateId) return []
  const file = await readFile(asset).catch(() => null)
  const used = file?.versions?.[design.version]
  const record = file?.candidates[design.candidateId]
  if (used?.candidateId !== design.candidateId || !Array.isArray(record?.features)) return []
  const received = record.pixelization?.received
  if (!received || received.runId !== used.runId || !received.result?.hash || received.result.hash !== used.fitted?.hash) return []
  return cleanFeatures(record.features).map(({ id, name, note }) => ({ id, name, note }))
}

/** 리뷰 1·2: the 다시 그린 안 a design version handed over, or null when it handed its 게임 크기 미리보기. */
export async function confirmedRedraw(asset: AssetHandle, version: number): Promise<RedrawPicture | null> {
  const file = await readFile(asset)
  const used = file.versions?.[String(version)]
  return used ? { ...await redrawPicture(asset, used.runId, used.fitted, used.palette), referenceFit: file.referenceFits?.[version] } : null
}

/** W160: how tall the newest confirmed design's pixelized picture was drawn, up to a weapon above the head. */
export async function confirmedDrawnHeight(asset: AssetHandle): Promise<number | undefined> {
  const file = await readFile(asset)
  const used = file.versions?.[String(Math.max(...Object.keys(file.versions).map(Number)))]
  const received = used && file.candidates[used.candidateId]?.pixelization?.received
  return received && received.runId === used.runId ? received.pictureFit?.result.height : undefined
}

/** Records what a new design version handed over. The caller holds the asset's graph lock. */
export async function rememberConfirmedRedraw(asset: AssetHandle, version: number, candidateId: string, picture: RedrawPicture | null): Promise<void> {
  const file = await readFile(asset)
  const versions = { ...file.versions }
  if (picture) versions[String(version)] = { candidateId, runId: picture.runId, fitted: picture.fitted, palette: picture.palette }
  else if (String(version) in versions) delete versions[String(version)]
  else return
  await writeJsonAtomic(filePath(asset), { ...file, versions } satisfies RedrawFile)
}
