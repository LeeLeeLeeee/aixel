/**
 * M33b 미리 보기 무대의 자료: 에셋 폴더 `preview.json`(판 없음), 무대에 고를 캐릭터와 타일셋, 캐릭터 동작의 컷.
 * 게임에는 보내지 않습니다. 미리 보기 설정이 깨져 있으면 기본값으로 읽습니다(사람이 다시 고르면 됨).
 */
import { join, resolve } from 'node:path'
import { openAsset, type AssetHandle } from './asset'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { libraryPaths, listAssetIds, listProfiles, openLibrary, readProfile, type Library } from './library'
import { getMethod } from './method'
import type { PixelDocument } from './methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { encodePng, type Rgba } from './png'
import { StageStore } from './stage'
import { exportStageOf, readTileRequest } from './stages/kinds'
import { findMotions } from './stages/motions'
import { pngUrl } from './stages/pictures'
import {
  DEFAULT_PREVIEW, STAGE_ATTACHES, STAGE_SCALES, STAGE_SPEEDS,
  type EffectPreview, type StageCharacter, type StageFloor, type StageMotion, type StageTileset
} from '../shared/effectStage'

export const previewPath = (asset: AssetHandle): string => join(asset.dir, 'preview.json')

const pick = <T>(list: readonly T[], value: unknown, fallback: T): T => (list.includes(value as T) ? (value as T) : fallback)
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null)

/** 읽은 값을 무대 설정으로. 모르는 칸이나 틀린 값은 기본값으로 둡니다. */
export function parsePreview(value: unknown): EffectPreview {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const d = DEFAULT_PREVIEW
  const attacker = raw.attacker && typeof raw.attacker === 'object' ? (raw.attacker as Record<string, unknown>) : null
  const floorRaw = raw.floor && typeof raw.floor === 'object' ? (raw.floor as Record<string, unknown>) : null
  const floor: StageFloor = floorRaw?.kind === 'light' ? { kind: 'light' }
    : floorRaw?.kind === 'tileset' && text(floorRaw.assetId) ? { kind: 'tileset', assetId: text(floorRaw.assetId)! } : { kind: 'dark' }
  const startCut = typeof raw.startCut === 'number' && Number.isInteger(raw.startCut) && raw.startCut >= 1 ? raw.startCut : d.startCut
  return {
    version: 1,
    backdrop: raw.backdrop === 'plain' ? 'plain' : 'character',
    attacker: attacker && text(attacker.assetId) && text(attacker.motion) ? { assetId: text(attacker.assetId)!, motion: text(attacker.motion)! } : null,
    startCut,
    attach: pick(STAGE_ATTACHES, raw.attach, d.attach),
    target: text(raw.target),
    floor,
    scale: pick(STAGE_SCALES, raw.scale, d.scale),
    characterOpacity: typeof raw.characterOpacity === 'number' && raw.characterOpacity >= 0 && raw.characterOpacity <= 1
      ? raw.characterOpacity : d.characterOpacity,
    facing: raw.facing === 'left' ? 'left' : 'right',
    speed: pick(STAGE_SPEEDS, raw.speed, d.speed),
    ...(raw.timelineSpeed === 2 ? { timelineSpeed: 2 } : {}),
    grid: typeof raw.grid === 'boolean' ? raw.grid : d.grid,
    cross: typeof raw.cross === 'boolean' ? raw.cross : d.cross
  }
}

async function effectAsset(root: string, assetId: string): Promise<AssetHandle> {
  if (!assetId || assetId.startsWith('.') || /[/\\]/.test(assetId)) throw new Error('에셋 ID가 올바르지 않습니다')
  return openAsset(await openLibrary(root), assetId)
}

const previewWrites = new Map<string, Promise<EffectPreview>>()

export async function readPreview(root: string, assetId: string): Promise<EffectPreview> {
  await previewWrites.get(libraryPaths.asset(resolve(root), assetId))?.catch(() => undefined)
  const asset = await effectAsset(root, assetId)
  const path = previewPath(asset)
  if (!(await exists(path))) return { ...DEFAULT_PREVIEW }
  return parsePreview(await readJson(path).catch(() => null))
}

export async function savePreview(root: string, assetId: string, preview: EffectPreview): Promise<EffectPreview> {
  const key = libraryPaths.asset(resolve(root), assetId)
  const write = async () => {
    const asset = await effectAsset(root, assetId)
    const clean = parsePreview(preview)
    await writeJsonAtomic(previewPath(asset), clean)
    return clean
  }
  // Queue before opening the asset so even a slower first lookup cannot reverse the edits.
  const next = (previewWrites.get(key) ?? Promise.resolve()).then(write, write)
  previewWrites.set(key, next)
  try {
    return await next
  } finally {
    if (previewWrites.get(key) === next) previewWrites.delete(key)
  }
}

/** 게임 프로필의 타일 크기(가로). 에셋의 프로필, 없으면 라이브러리의 첫 프로필, 그것도 없으면 32. */
async function tileSizeOf(lib: Library, asset: AssetHandle | null): Promise<number> {
  const profile = asset?.meta.profile ? await readProfile(lib, asset.meta.profile.gameId).catch(() => null) : null
  const any = profile ?? (await listProfiles(lib).catch(() => []))[0] ?? null
  return any?.tileSize?.width ?? 32
}

/** 무대에 고를 캐릭터(동작이 하나라도 있는 것)와 타일셋, 타일 크기. */
export async function stageScene(root: string, assetId?: string): Promise<{ characters: StageCharacter[]; tilesets: StageTileset[]; tileSize: number }> {
  const lib = await openLibrary(root)
  const characters: StageCharacter[] = []
  const tilesets: StageTileset[] = []
  for (const id of await listAssetIds(lib)) {
    const asset = await openAsset(lib, id).catch(() => null)
    if (!asset) continue
    if (asset.meta.kind === 'character' && asset.meta.method === 'pixel') {
      const motions = (await findMotions(asset).catch(() => []))
        .map(({ stage, settings }) => ({ stageId: stage.stageId, name: settings.request.name }))
      if (motions.length) characters.push({ assetId: id, name: asset.meta.name, motions })
    }
    if (asset.meta.kind === 'tileset') {
      const tile = await tilePicture(asset).catch(() => null)
      const settings = (await readTileRequest(asset).catch(() => null))?.settings
      const quarter = settings?.kind === 'tileset' && settings.tileset.view === 'quarter'
      if (tile) tilesets.push({ assetId: id, name: asset.meta.name, tile, ...(quarter ? { quarter } : {}) })
    }
  }
  const own = assetId ? await openAsset(lib, assetId).catch(() => null) : null
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ko')
  return { characters: characters.sort(byName), tilesets: tilesets.sort(byName), tileSize: await tileSizeOf(lib, own) }
}

/** 타일셋의 보내는 단계 그림(확정 판, 없으면 작업본): 타일 한 장. 무대가 이 그림을 통째로 되풀이해 깝니다. */
async function tilePicture(asset: AssetHandle): Promise<string | null> {
  const stage = new StageStore(asset, await exportStageOf(asset))
  const doc = (await stage.latestVersion())?.document ?? (await stage.hasDraft() ? (await stage.readDraft()).document : null)
  if (doc === null) return null
  return pngUrl(await getMethod(asset.meta.method).renderPreview(doc, { blobs: asset.blobs }))
}

/** 불투명한 칸의 상자. 모두 비면 null. */
export function opaqueBox(image: Rgba): { left: number; top: number; right: number; bottom: number } | null {
  let left = image.width, top = image.height, right = -1, bottom = -1
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[(y * image.width + x) * 4 + 3] === 0) continue
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      if (y > bottom) bottom = y
    }
  }
  return right < 0 ? null : { left, top, right, bottom }
}

/** 캐릭터 동작의 컷들. 가장 최근 확정 판, 없으면 작업본. 발 자리와 키는 첫 컷의 불투명한 칸에서 잽니다. */
export async function stageMotion(root: string, assetId: string, stageId: string): Promise<StageMotion> {
  const asset = await effectAsset(root, assetId)
  const found = (await findMotions(asset)).find(({ stage }) => stage.stageId === stageId)
  if (!found) throw new Error('동작을 찾을 수 없습니다')
  const store: StageStore<PixelDocument> = found.stage
  const doc = found.latest?.document ?? (await store.hasDraft() ? (await store.readDraft()).document : null)
  if (!doc) throw new Error(`「${found.settings.request.name}」 동작에 아직 컷이 없습니다`)
  const pictures = await Promise.all(doc.frames.map(async ({ id, durationMs }) => ({
    durationMs, rgba: await renderFrame(doc, { blobs: asset.blobs }, id, PREVIEW_KINDS)
  })))
  const first = pictures[0].rgba
  const box = opaqueBox(first)
  const hit = found.settings.plan.rig?.hit
  const hitCut = hit ? (found.settings.model?.cutIds ?? doc.frames.map(({ id }) => id)).indexOf(hit.cutId) + 1 : 0
  return {
    ...(hitCut && hitCut <= pictures.length && { hitCut }),
    width: first.width,
    height: first.height,
    frames: pictures.map(({ durationMs, rgba }) => ({ durationMs, image: pngUrl(encodePng(rgba)) })),
    foot: box ? { x: Math.round((box.left + box.right + 1) / 2), y: box.bottom + 1 } : { x: Math.round(first.width / 2), y: first.height },
    heightCells: box ? box.bottom - box.top + 1 : first.height
  }
}
