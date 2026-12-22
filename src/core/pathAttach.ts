/**
 * M33e 「이 길로 만들기」(설계 3-7절, 4-4절): 경로 판을 값 이펙트의 「경로 선」 층, 프레임 이펙트의 밑그림과 편집기 밑바탕에 붙입니다.
 * 묶음 날아감 길은 M33c의 `setTravelPath`가 저장하므로 여기서 다루지 않습니다.
 */
import { join } from 'node:path'
import { openAsset, type AssetHandle } from './asset'
import { readJson, writeJsonAtomic } from './fsx'
import { readProfile, type Library } from './library'
import { createEffectValues } from './methods/effectValues'
import { addReferenceLayer, replaceReferenceImage } from './methods/pixel/docChanges'
import { isUserReference, type PixelDocument } from './methods/pixel/document'
import { blankImage, encodePng, setPixel, type Rgba } from './png'
import { readPreview, savePreview, stageMotion } from './effectPreview'
import { readPath } from './effectPaths'
import { defaultsFor } from './stages/character'
import { chosenPalette } from './stages/paletteChoice'
import { documentHash, StageStore } from './stage'
import type { KindRequestFile } from './kinds/registry'
import { EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE } from '../shared/effects/editor'
import { newEffectLayer } from '../shared/effects/params'
import { pathPointAt, strokeTrace, type PathPoint, type PathRef, type PathRevision, type TimedPoint } from '../shared/effects/paths'
import { strokeBodyFor, shapeClock } from '../shared/effects/stroke'
import type { EffectFile, EffectLayer } from '../shared/effects/types'
import { EFFECT_FRAMES_STAGE } from '../shared/kinds'
import type { PathAttached, PathTarget } from '../shared/effectPaths'

// ── 밑그림 그림 ─────────────────────────────────────────────

const GUIDE_LINE = '#ff5aa0'
const GUIDE_HEAD = '#ffe15e'
const GUIDE_REST = '#ffb3d1'
/** 밑그림 참조의 이름 머리. 다시 붙이면 같은 머리의 참조를 바꿉니다. */
export const GUIDE_PREFIX = '밑그림 · '

/** 경로 점을 캔버스 칸으로: 경로 상자를 캔버스 가운데에 놓고, 2칸 띠 안에 안 들어가면 줄입니다(키우지 않음). */
export function guideTransform(points: readonly PathPoint[], width: number, height: number): (p: PathPoint) => PathPoint {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys)
  const scale = Math.min(1, (width - 4) / Math.max(1, right - left), (height - 4) / Math.max(1, bottom - top))
  const cx = (left + right) / 2
  const cy = (top + bottom) / 2
  return (p) => ({ x: (p.x - cx) * scale + width / 2, y: (p.y - cy) * scale + height / 2 })
}

function line(image: Rgba, a: PathPoint, b: PathPoint, color: string): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)))
  for (let i = 0; i <= steps; i++) {
    const x = Math.floor(a.x + (b.x - a.x) * i / steps)
    const y = Math.floor(a.y + (b.y - a.y) * i / steps)
    if (x >= 0 && y >= 0 && x < image.width && y < image.height) setPixel(image, x, y, color)
  }
}

function timedOf(path: PathRevision): TimedPoint[] {
  return path.kind === 'timed' ? path.points : shapeClock(path.points, path.closed ?? false, 1000)
}

/** 선 전체 그림(밑그림 한 장, 편집기 밑바탕). */
export function guidePicture(path: PathRevision, width: number, height: number): Rgba {
  const image = blankImage(width, height)
  const place = guideTransform(path.points, width, height)
  const points = timedOf(path).map(place)
  for (let i = 1; i < points.length; i++) line(image, points[i - 1], points[i], GUIDE_LINE)
  return image
}

/**
 * 시간 있는 경로의 컷마다 그림: 그 컷 시각까지 그린 선(진하게), 남은 길(옅게), 지금 머리(노랑 2×2). 장 수 = 컷 수.
 * 컷 시각은 이펙트 시작부터이고, 경로보다 길면 끝 점에 머뭅니다.
 */
export function guideCutPictures(path: PathRevision, width: number, height: number, durations: readonly number[]): Rgba[] {
  const timed = timedOf(path)
  const place = guideTransform(path.points, width, height)
  const all = timed.map(place)
  let at = 0
  return durations.map((duration) => {
    const now = at
    at += duration
    const image = blankImage(width, height)
    for (let i = 1; i < all.length; i++) line(image, all[i - 1], all[i], GUIDE_REST)
    const drawn = [...timed.filter((p) => p.tMs < now), { ...pathPointAt(timed, now), tMs: now }].map(place)
    for (let i = 1; i < drawn.length; i++) line(image, drawn[i - 1], drawn[i], GUIDE_LINE)
    const head = drawn.at(-1)!
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const x = Math.floor(head.x) + dx - 1
      const y = Math.floor(head.y) + dy - 1
      if (x >= 0 && y >= 0 && x < width && y < height) setPixel(image, x, y, GUIDE_HEAD)
    }
    return image
  })
}

/** 컷 그림들을 `columns`열 시트 한 장으로(프레임 그리기 요청의 참조와 같은 칸 배치). */
export function guideSheet(pictures: readonly Rgba[], columns: number): Rgba {
  const { width, height } = pictures[0]
  const sheet = blankImage(width * columns, height * Math.ceil(pictures.length / columns))
  pictures.forEach((picture, i) => {
    const ox = (i % columns) * width
    const oy = Math.floor(i / columns) * height
    for (let y = 0; y < height; y++) sheet.data.set(picture.data.subarray(y * width * 4, (y + 1) * width * 4), ((oy + y) * sheet.width + ox) * 4)
  })
  return sheet
}

// ── 프레임 이펙트 밑그림 ───────────────────────────────────

/** `kind-request.json`의 밑그림(요청 사본). 참조 목록에도 같은 그림이 `밑그림 · …` 이름으로 들어갑니다. */
export interface KindGuide {
  path: PathRef
  name: string
  kind: 'timed' | 'shape'
}
type GuidedRequest = KindRequestFile & { guide?: KindGuide }

const requestFile = (asset: AssetHandle): string => join(asset.dir, 'kind-request.json')

export async function readKindGuide(asset: AssetHandle): Promise<KindGuide | null> {
  try {
    return ((await readJson(requestFile(asset))) as GuidedRequest).guide ?? null
  } catch {
    return null
  }
}

function guideReferenceName(path: PathRevision): string {
  return path.kind === 'timed'
    ? `${GUIDE_PREFIX}${path.name}: 분홍 선이 이펙트가 지나는 길입니다(${path.points.at(-1)!.tMs}ms). 이 길을 따라 나아가게 그리고, 선은 그림에 넣지 않습니다.`
    : `${GUIDE_PREFIX}${path.name}: 분홍 선이 이펙트의 모양입니다. 이 모양을 따라 그리고, 선은 그림에 넣지 않습니다.`
}

async function attachFrameGuide(lib: Library, ref: PathRef, assetId: string): Promise<void> {
  const asset = await openAsset(lib, assetId)
  if (asset.meta.kind !== 'effect' || asset.meta.method !== 'pixel') throw new Error('밑그림은 그림으로 그리는 프레임 이펙트에 붙일 수 있습니다.')
  const path = await readPath(lib.root, ref)
  const request = (await readJson(requestFile(asset))) as GuidedRequest
  const { width, height } = request.defaults.canvas
  const png = encodePng(guidePicture(path, width, height))
  const blob = await asset.blobs.put(png, 'png')
  const references = request.references.filter(({ name }) => !name.startsWith(GUIDE_PREFIX))
  references.push({ name: guideReferenceName(path), blob })
  await writeJsonAtomic(requestFile(asset), { ...request, references, guide: { path: ref, name: path.name, kind: path.kind } })
  // 편집기 밑바탕: 프레임 그리기 단계 작업본이 있으면 선 그림을 되돌릴 수 있는 참조 층으로 깝니다.
  // 다시 붙이면 앞서 깐 밑그림 층을 같은 자리에서 바꿉니다(층 순서와 보이기는 그대로).
  const stage = new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE)
  if (!(await stage.hasDraft())) return
  const draft = await stage.readDraft()
  if (draft.document.width !== width || draft.document.height !== height) return
  const name = `${GUIDE_PREFIX}${path.name}`
  const old = draft.document.layers.find((layer) => isUserReference(layer) && layer.name.startsWith(GUIDE_PREFIX))
  await stage.saveEdit({
    author: 'human', reason: `${name} 밑바탕 ${old ? '바꾸기' : '깔기'}`, baseHash: documentHash(draft.document),
    changes: old ? replaceReferenceImage(draft.document, old.id, blob, name) : addReferenceLayer(draft.document, blob, name).changes
  })
}

/**
 * 프레임 그리기 요청에 붙일 컷마다 밑그림 시트. 밑그림이 없거나 시간 없는 경로면 null(모양은 디자인 단계 참조로 이미 붙음).
 * `rows`는 요청에 넣는 컷들의 시작 시각(이펙트 시작부터, ms).
 */
export async function frameGuideSheet(asset: AssetHandle, durations: readonly number[], rowIndexes: readonly number[], columns: number,
  width: number, height: number): Promise<Uint8Array | null> {
  const guide = await readKindGuide(asset)
  if (!guide || guide.kind !== 'timed' || !rowIndexes.length) return null
  const path = await readPath(asset.lib.root, guide.path).catch(() => null)
  if (!path) return null
  const pictures = guideCutPictures(path, width, height, durations)
  return encodePng(guideSheet(rowIndexes.map((i) => pictures[i]), columns))
}

export const FRAME_GUIDE_DETAIL = '세 번째 참조는 밑그림입니다. 칸마다 그 컷 시각까지 지난 길(진한 분홍), 남은 길(옅은 분홍), 지금 머리(노랑)입니다. 이펙트가 이 길을 따라 나아가게 그리고, 선과 점은 그림에 넣지 마세요.'

// ── 값 이펙트 「경로 선」 층 ────────────────────────────────

/** 층 목록에 「경로 선」 층을 더하거나(`layerId` 없음) 그 층의 경로를 바꿉니다. 값은 남깁니다. */
export function withStrokeLayer(doc: EffectFile, ref: PathRef, path: PathRevision, layerId?: string): { doc: EffectFile; layerId: string } {
  const trace = strokeTrace(path)
  const old = layerId ? doc.layers.find((layer) => layer.id === layerId) : undefined
  if (layerId && !old) throw new Error('경로를 바꿀 층이 없습니다.')
  const body = strokeBodyFor(ref, trace, old?.style === 'stroke' ? old.params : undefined)
  if (old) return { doc: { ...doc, layers: doc.layers.map((layer) => layer.id === old.id ? { ...layer, ...body } as EffectLayer : layer) }, layerId: old.id }
  const ids = new Set(doc.layers.map((layer) => layer.id))
  let n = doc.layers.length + 1
  while (ids.has(`layer-${n}`)) n++
  const layer = { ...newEffectLayer(`layer-${n}`, body), order: Math.max(0, ...doc.layers.map((l) => l.order + 1)) }
  return { doc: { ...doc, layers: [...doc.layers, layer] }, layerId: layer.id }
}

/**
 * 발밑 길은 공격자 중심에 붙는 게임과 묶음에서도 같은 자리에 보이도록 층을 키의 반만큼 내립니다.
 */
async function feetOffset(root: string, path: PathRevision): Promise<number> {
  if (path.anchor !== 'actorFeet') return 0
  const { characterAssetId, motion } = path.backdrop
  const scene = characterAssetId && motion ? await stageMotion(root, characterAssetId, motion).catch(() => null) : null
  return Math.round((scene?.heightCells ?? path.backdrop.heightPx ?? 0) / 2)
}

async function placePreview(root: string, assetId: string, path: PathRevision, fresh: boolean): Promise<void> {
  if (path.anchor !== 'actorFeet') return
  const preview = await readPreview(root, assetId)
  const { characterAssetId, motion } = path.backdrop
  const drawnOn = characterAssetId && motion ? { assetId: characterAssetId, motion } : null
  const takeDrawn = drawnOn && (fresh || !preview.attacker)
  await savePreview(root, assetId, {
    ...preview, backdrop: 'character', attach: 'attacker',
    ...(takeDrawn ? { attacker: drawnOn, startCut: path.backdrop.startCut ?? 1, facing: path.backdrop.facing ?? 'right' } : {})
  })
}

async function attachValueLayer(lib: Library, ref: PathRef, target: Extract<PathTarget, { kind: 'valueLayer' }>): Promise<string> {
  const path = await readPath(lib.root, ref)
  const offsetY = await feetOffset(lib.root, path)
  if (target.assetId === null) {
    const setup = target.newEffect
    if (setup?.gameId && (setup.gameId.startsWith('.') || /[/\\]/.test(setup.gameId))) throw new Error('게임 프로필 ID가 올바르지 않습니다')
    const owner = path.backdrop.characterAssetId ? await openAsset(lib, path.backdrop.characterAssetId).catch(() => null) : null
    const profile = setup
      ? (setup.gameId ? await readProfile(lib, setup.gameId) : null)
      : (owner?.meta.profile ? await readProfile(lib, owner.meta.profile.gameId).catch(() => null) : null)
    if (profile && setup?.profileVersion !== undefined && profile.version !== setup.profileVersion) {
      throw new Error('게임 프로필이 바뀌었습니다. 새 이펙트 화면에서 프로필을 다시 골라 주세요.')
    }
    const palette = setup ? await chosenPalette(lib, setup.palette, defaultsFor(profile)) : null
    const empty: EffectFile = { version: 2, id: 'effect-new', name: path.name, description: '', layers: [] }
    const { doc: stroke } = withStrokeLayer(empty, ref, path)
    const doc = { ...stroke, layers: stroke.layers.map((layer) => ({ ...layer, offsetY })) }
    const pathName = path.name.endsWith('궤적') ? path.name : `${path.name} 궤적`
    const name = setup ? target.name : [...pathName].slice(0, 40).join('')
    const asset = await createEffectValues(lib, { name, description: setup?.request || path.meaning, profile, palette, viewpoint: setup?.viewpoint, document: doc })
    await placePreview(lib.root, asset.meta.assetId, path, true)
    return asset.meta.assetId
  }
  const asset = await openAsset(lib, target.assetId)
  if (asset.meta.method !== EFFECT_VALUES_METHOD) throw new Error('경로 선 층은 값 이펙트에 붙일 수 있습니다.')
  const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
  const draft = await stage.readDraft()
  await stage.saveEdit({
    author: 'human', reason: `경로 선 · ${path.name} 붙이기`, baseHash: documentHash(draft.document),
    prepare: async (current) => {
      const { doc, layerId } = withStrokeLayer(current.document, ref, path, target.layerId)
      const after = target.layerId ? doc : { ...doc, layers: doc.layers.map((layer) => layer.id === layerId ? { ...layer, offsetY } : layer) }
      return [{ type: 'effect-values', before: current.document, after }]
    }
  })
  await placePreview(lib.root, asset.meta.assetId, path, false)
  return asset.meta.assetId
}

/** 경로 판을 붙일 곳에 붙입니다. 묶음 날아감 길(`setTravel`)은 화면이 M33c `setTravelPath`로 저장합니다. */
export async function attachPath(lib: Library, ref: PathRef, target: PathTarget): Promise<PathAttached> {
  if (target.kind === 'valueLayer') return { target, ref, ownerId: await attachValueLayer(lib, ref, target) }
  if (target.kind === 'frameGuide') {
    await attachFrameGuide(lib, ref, target.assetId)
    return { target, ref, ownerId: target.assetId }
  }
  throw new Error('묶음 날아감 길은 묶음 화면에서 저장합니다.')
}
