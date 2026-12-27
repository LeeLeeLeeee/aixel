import { supportsColorVariant, colorVariantOutdated } from './colorVariant'
import { readColorVariant } from './colorVariantFiles'
import { isPortrait } from '../shared/initialPose'
import { copiedPerGame } from '../shared/kinds'
import { openAsset, type AssetHandle, type AssetKind } from './asset'
import { listAssetIds, assetProfileState, paletteWarning, profileText, type Library } from './library'
import { assetPaletteState } from './palette'
import { listEffectSetFiles } from './effectSets'
import { getMethod } from './method'
import { PICTURE_SET_METHOD, PICTURE_SET_STAGE, PICTURE_SET_SEND_WHY } from './methods/pictureSet'
import { SCENE_METHOD } from '../shared/scene'
import { sendCount } from '../shared/api'
import { SCENE_SEND_WHY } from '../shared/sceneEditor'
import { latestPublication } from './exportBundle'
import { assetRoomWarning, lastExport } from './sendToGame'
import { documentHash, StageStore } from './stage'
import { exportStageOf, readTileRequest, stageGraph } from './stages/kinds'
import { pinnedAssetInputs, readAssetInputs } from './stages/assetInputs'
import type { AssetInputChoice } from '../shared/assetInputs'
import { TILESET_FINISH_STAGE } from '../shared/tileKinds'
import { findMotions, oldBaseMotions } from './stages/motions'
import type { StageId } from '../shared/stages'
import { KIND_STAGE_LABELS, PROP_STATES_STAGE } from '../shared/kinds'
import { DIRECTION_WORDS, RIG_STAGE_LABELS } from '../shared/rig'
import { TILE_KIND_STAGE_LABELS } from '../shared/tileKinds'
import type { MigrationHold } from '../shared/migration'
import { layeredEffectStill } from './layeredBake'
import type { PixelDocument } from './methods/pixel/document'
import { decodePng, encodePng } from './png'
import { withTaskGraphLock } from './stages/taskCommit'

/** Stage names people read, as the stage screen shows them (04 손질, 06 부위, 05 마무리). */
const STAGE_LABELS: Record<string, string> = {
  '04-touch': '손질', [PICTURE_SET_STAGE]: '가져오기', ...RIG_STAGE_LABELS, ...TILE_KIND_STAGE_LABELS, ...KIND_STAGE_LABELS
}

/** One row of the library list: everything in words, nothing that needs a colour to understand. */
export interface AssetSummary {
  pngOnly?: true
  colorVariant?: "create" | "continue" | "remake" | "unconfirmed"
  colorVariantSource?: { assetId: string; name: string; available: boolean }
  assetId: string
  createdAt: string | null
  name: string
  kind: AssetKind
  method: string
  methodLabel: string
  stageLabel: string
  migrationState: MigrationHold['state'] | null
  stateText: string
  exportText: string
  exportDate: string | null
  /** The bundle version last sent to the game, or null. */
  exportVersion: number | null
  previewPng: Buffer | null
  /** The game profile the asset was made with, and whether the library's copy has changed since. */
  profileText: string | null
  /** The game rules have changed, or the profile cannot be read. */
  profileChanged: boolean
  profileIssue?: 'missing' | 'unreadable'
  /** W90 토리 ②: a pixel character whose profile rules changed, which 「지금 기준으로 새로 만들기」 can remake. */
  profileRemake?: true
  /** M26 (design 5절): the palette warning, or null when the asset's library palette is unchanged or it has none. */
  paletteText: string | null
  roomWarning?: string
  /** W60m: confirmed motions built on an older 기준 그림 (their names), empty when none. */
  oldMotions: string[]
  pendingMotions: string[]
  /** W148: the character has motions and every one is drawn whole from a pose, so no 관절 or 부위 is left to make. */
  wholeMotions?: true
  /** W65: the tilesets and effect sets a material or effect goes out in (「타일셋 종탑 돌바닥에 들어감」); empty when none. */
  includedIn: string[]
  /** W65 리뷰 1: the versions of it those tilesets and sets hold; a newer version is not in them yet and is sent as usual. */
  includedVersions: number[]
  problem: string | null
}

const sortedLabels = (labels: Iterable<string>): string[] => [...labels].sort((a, b) => a.localeCompare(b, 'ko'))
const tilesetLabel = (name: string): string => `타일셋 ${name}에 들어감`
const setLabel = (name: string): string => `묶음 ${name} 안`

/**
 * The material assets a tileset is built from, with the versions it holds: the ones its confirmed finish was built
 * from, and the ones picked when it was made (its first design, before a finish is confirmed).
 */
async function tilesetMaterials(asset: AssetHandle): Promise<{ assetId: string; versions: number[] }[]> {
  if (asset.meta.kind !== 'tileset') return []
  const tile = await readTileRequest(asset)
  if (tile?.settings.kind !== 'tileset') return []
  const ids = [tile.settings.tileset.upper, tile.settings.tileset.lower].flatMap((side) => side.source === 'asset' ? [side.assetId] : [])
  const picked = await readAssetInputs(asset).catch((): AssetInputChoice[] => [])
  const confirmed = await new StageStore(asset, TILESET_FINISH_STAGE).latestVersion().catch(() => null)
  const built = confirmed ? await pinnedAssetInputs(asset, confirmed).catch(() => []) : []
  return ids.map((assetId) => ({
    assetId,
    versions: [...built.filter((ref) => ref.assetId === assetId).map(({ version }) => version),
      ...picked.filter((choice) => choice.assetId === assetId).map(({ version }) => version.version)]
  }))
}

/** W65: what one material or effect goes out in, for its stage screen (the library list gets it from `summarizeAssets`). */
export async function assetIncludedIn(lib: Library, assetId: string): Promise<string[]> {
  const asset = await openAsset(lib, assetId)
  if (asset.meta.kind !== 'material' && asset.meta.kind !== 'effect') return []
  const labels = new Set<string>()
  for (const set of await listEffectSetFiles(lib)) {
    if (Object.values(set.phases).some((ref) => ref?.assetId === assetId)) labels.add(setLabel(set.name))
  }
  if (asset.meta.kind === 'material') {
    for (const id of await listAssetIds(lib)) {
      const tileset = await openAsset(lib, id).catch(() => null)
      const materials = tileset ? await tilesetMaterials(tileset).catch(() => []) : []
      if (tileset && materials.some((material) => material.assetId === assetId)) labels.add(tilesetLabel(tileset.meta.name))
    }
  }
  return sortedLabels(labels)
}

interface IncludedMaterial {
  id: string
  label: string
  versions: number[]
}

export type SummaryCache = Map<string, { row: AssetSummary; materials: IncludedMaterial[] }>

export async function summarizeAssets(lib: Library, cache?: SummaryCache): Promise<AssetSummary[]> {
  const [ids, sets] = await Promise.all([listAssetIds(lib), listEffectSetFiles(lib)])
  const parents = new Map<string, { labels: Set<string>; versions: Set<number> }>()
  const include = (id: string, label: string, versions: number[]): void => {
    const parent = parents.get(id) ?? { labels: new Set<string>(), versions: new Set<number>() }
    parent.labels.add(label)
    for (const version of versions) parent.versions.add(version)
    parents.set(id, parent)
  }
  for (const set of sets) {
    for (const ref of Object.values(set.phases)) {
      if (ref) include(ref.assetId, setLabel(set.name), [ref.version])
    }
  }
  const rows = await Promise.all(ids.map(async (id) => {
    if (!cache) return summarize(lib, id, include)
    let entry = cache.get(id)
    if (!entry) {
      const materials: IncludedMaterial[] = []
      const row = await summarize(lib, id, (id, label, versions) => materials.push({ id, label, versions }))
      entry = { row, materials }
      if (!row.problem) cache.set(id, entry)
    }
    for (const material of entry.materials) include(material.id, material.label, material.versions)
    // Parent labels are recomputed below, even when only the parent changed.
    return { ...entry.row }
  }))
  for (const row of rows) {
    if (row.problem !== null || (row.kind !== 'material' && row.kind !== 'effect')) continue
    const parent = parents.get(row.assetId)
    if (!parent) continue
    row.includedIn = sortedLabels(parent.labels)
    row.includedVersions = [...parent.versions].sort((a, b) => a - b)
    if (row.exportText === '아직 안 보냄') row.exportText = `${row.includedIn.join(' · ')} · 따로 보낼 필요 없음`
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'ko'))
}

async function summarize(lib: Library, assetId: string, include: (id: string, label: string, versions: number[]) => void): Promise<AssetSummary> {
  let createdAt: string | null = null
  try {
    const asset = await openAsset(lib, assetId)
    createdAt = asset.meta.createdAt
    return await withTaskGraphLock(asset, async () => {
      for (const { assetId: id, versions } of await tilesetMaterials(asset)) include(id, tilesetLabel(asset.meta.name), versions)
      const method = getMethod(asset.meta.method)
      const exportStage = await exportStageOf(asset)
      const stage = new StageStore(asset, exportStage)
      const hasDraft = await stage.hasDraft()
      const draft = hasDraft ? await stage.readDraft() : null
      const latest = await stage.latestVersion()
      // W160: a prop with state pictures shows its present look, the 05 before them.
      const shown = exportStage === PROP_STATES_STAGE ? await earlierPicture(asset, exportStage)
        : draft?.document ?? latest?.document ?? await earlierPicture(asset, exportStage)
      const current = await currentStage(asset, exportStage, latest?.version ?? null, latest ? documentHash(latest.document) : null, draft ? documentHash(draft.document) : null)
      const preview = shown === null ? null : await effectStill(asset, shown, exportStage) ?? await method.renderPreview(shown, { blobs: asset.blobs, stage: { asset, id: exportStage } })
      const exported = copiedPerGame(asset.meta.kind) || (asset.meta.kind === 'character' && asset.meta.method === 'pixel')
        ? await latestPublication(asset) : await lastExport(lib, assetId)
      const profile = await assetProfileState(asset)
      const palette = await assetPaletteState(asset)
      const roomWarning = latest ? await assetRoomWarning(asset) : null
      const output = method.id === PICTURE_SET_METHOD && shown !== null ? await method.output?.(shown, { blobs: asset.blobs }) : undefined
      const methodLabel = output?.shape === 'picture-set'
        ? `${method.label} · ${output.set.directions.length}방향 · ${output.set.directions[0].frames.length}컷` : method.label
      const migrationState = asset.meta.migration?.state ?? null
      const migrationLabel = migrationState === 'deferred' ? '이전 보류' : '이전 중'
      const pngOnly = isPortrait(asset.meta.composition)
      const exportText = pngOnly ? 'PNG로 내보내기' : method.id === PICTURE_SET_METHOD ? PICTURE_SET_SEND_WHY : method.id === SCENE_METHOD ? SCENE_SEND_WHY : exported ? sendCount(exported.exportVersion) : '아직 안 보냄'
      const motions = await findMotions(asset)
      const pendingMotions = await Promise.all(motions.filter(({ settings }) => !settings.dir || settings.aiPlan?.pose)
        .map(async ({ stage, settings, latest }) => {
          if (!await stage.hasDraft()) return null
          const name = settings.dir && settings.of ? `${settings.of} · ${DIRECTION_WORDS[settings.dir]}` : settings.request.name
          if (!latest) return name
          const { document } = await stage.readDraft()
          return documentHash(document) === documentHash(latest.document) ? null : name
        }))
      const supported = supportsColorVariant(asset)
      const variant = supported ? await readColorVariant(asset) : null
      const originId = variant && asset.meta.variantOf?.assetId
      const origin = originId ? await openAsset(lib, originId).catch(() => null) : null
      const colorVariantSource = originId ? { assetId: originId, name: origin?.meta.name ?? variant?.sourceName ?? '원본', available: !!origin } : undefined
      const colorVariant = variant ? (!origin ? undefined : await colorVariantOutdated(asset, variant) ? 'remake' : 'continue')
        : supported ? latest ? 'create' : 'unconfirmed' : undefined
      return {
        ...(colorVariant && { colorVariant }),
        ...(colorVariantSource && { colorVariantSource }),
        assetId,
        createdAt,
        name: asset.meta.name,
        kind: asset.meta.kind,
        ...(pngOnly && { pngOnly: true as const }),
        method: method.id,
        methodLabel,
        stageLabel: current.label,
        migrationState,
        stateText: migrationState ? migrationLabel : current.state,
        exportText: migrationState ? `이전${migrationState === 'deferred' ? ' 보류' : ''} 중에는 보낼 수 없음` : exportText,
        exportDate: exported?.at ?? null,
        exportVersion: exported?.exportVersion ?? null,
        previewPng: preview,
        profileText: profileText(profile),
        profileChanged: profile.state !== 'none' && profile.state !== 'same',
        ...((profile.state === 'missing' || profile.state === 'unreadable') && { profileIssue: profile.state }),
        ...(profile.state === 'changed' && asset.meta.kind === 'character' && method.id === 'pixel' && { profileRemake: true as const }),
        paletteText: paletteWarning(palette),
        ...(roomWarning && { roomWarning }),
        oldMotions: (await oldBaseMotions(asset, motions)).map(({ label }) => label),
        pendingMotions: pendingMotions.filter((name) => name !== null),
        ...(motions.length > 0 && motions.every(({ settings }) => settings.aiPlan?.pose) && { wholeMotions: true as const }),
        includedIn: [],
        includedVersions: [],
        problem: null
      }
    })
  } catch (error) {
    return {
      assetId,
      createdAt,
      name: assetId,
      kind: 'character',
      method: '?',
      methodLabel: '?',
      stageLabel: '-',
      migrationState: null,
      stateText: '읽지 못함',
      exportText: '-',
      exportDate: null,
      exportVersion: null,
      previewPng: null,
      profileText: null,
      profileChanged: false,
      paletteText: null,
      oldMotions: [],
      pendingMotions: [],
      includedIn: [],
      includedVersions: [],
      problem: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * The picture of the nearest earlier stage, for an export stage that has neither draft nor version yet (an item after
 * 04 is confirmed, before 06 starts). Walks the stages' inputs back; stages that keep candidates (01) hold no document.
 */
async function earlierPicture(asset: AssetHandle, exportStage: StageId): Promise<unknown> {
  const stages = (await stageGraph(asset)).stages
  const queue = [...(stages.find(({ id }) => id === exportStage)?.inputs ?? [])]
  const seen = new Set<StageId>([exportStage])
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (seen.has(id)) continue
    seen.add(id)
    const def = stages.find((stage) => stage.id === id)
    if (!def || def.candidates) continue
    const store = new StageStore(asset, id)
    const doc = (await store.hasDraft() ? (await store.readDraft()).document : null) ?? (await store.latestVersion())?.document
    if (doc) return doc
    queue.push(...def.inputs)
  }
  return null
}

const stageLabel = (id: StageId, label?: string): string => STAGE_LABELS[id] ?? KIND_STAGE_LABELS[id] ?? label ?? id

/** The latest stage holding work can follow the bundle stage (e.g. directions after parts).
 * Keep the preview and the version sent to the game on the bundle stage. */
async function currentStage(asset: AssetHandle, exportStage: StageId, version: number | null, versionHash: string | null, draftHash: string | null) {
  const { stages } = await stageGraph(asset)
  const own = stages.find(({ id }) => id === exportStage)
  const bundle = version !== null || draftHash !== null
    ? { label: stageLabel(exportStage, own?.label), state: stateText(version, versionHash, draftHash) }
    : null
  if (!own && bundle) return bundle
  for (const def of stages.slice().reverse()) {
    if (def === own && bundle) return bundle
    if (def === own) continue
    const store = new StageStore(asset, def.id)
    const draft = await store.hasDraft() ? documentHash((await store.readDraft()).document) : null
    const latest = await store.latestVersion()
    if (draft === null && !latest) continue
    return { label: stageLabel(def.id, def.label), state: stateText(latest?.version ?? null, latest ? documentHash(latest.document) : null, draft) }
  }
  const first = stages[0]
  return { label: first ? stageLabel(first.id, first.label) : stageLabel(exportStage, own?.label), state: stateText(null, null, null) }
}

function stateText(version: number | null, versionHash: string | null, draftHash: string | null): string {
  if (version === null) return draftHash === null ? '빈 에셋' : '작업본 · 확정 전'
  if (draftHash === null || draftHash === versionHash) return `${version}판 확정`
  return `${version}판 확정 · 작업본에 고친 것 있음`
}

/**
 * M52-6: an effect's list picture, cut to what it paints (2 cells around) so a few sparks on a 96 canvas do not shrink
 * to a dot. A layered effect draws its layers (its pixel layers are empty); a value effect its own preview. Null for
 * other kinds, and when nothing paints.
 */
async function effectStill(asset: AssetHandle, doc: unknown, exportStage: StageId): Promise<Buffer | null> {
  if (asset.meta.kind !== 'effect') return null
  const pixel = doc as PixelDocument
  const png = pixel.layered ? await layeredEffectStill(asset, pixel.layered, pixel.palette)
    : await getMethod(asset.meta.method).renderPreview(doc, { blobs: asset.blobs, stage: { asset, id: exportStage } })
  return png && trimmed(png)
}

/** The painted part of a picture with a 2-cell margin, or null when nothing paints. */
function trimmed(png: Buffer): Buffer | null {
  const { width, height, data } = decodePng(png)
  let left = width, top = height, right = -1, bottom = -1
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[(y * width + x) * 4 + 3]) continue
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  if (right < 0) return null
  left = Math.max(0, left - 2); top = Math.max(0, top - 2); right = Math.min(width - 1, right + 2); bottom = Math.min(height - 1, bottom + 2)
  const w = right - left + 1, h = bottom - top + 1
  const out = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) out.set(data.subarray(((top + y) * width + left) * 4, ((top + y) * width + left + w) * 4), y * w * 4)
  return encodePng({ width: w, height: h, data: out })
}
