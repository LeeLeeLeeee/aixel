import { openAsset, type AssetHandle, type AssetKind } from './asset'
import { listAssetIds, assetProfileState, profileText, type Library } from './library'
import { getMethod } from './method'
import { PICTURE_SET_METHOD, PICTURE_SET_STAGE, PICTURE_SET_SEND_WHY } from './methods/pictureSet'
import { SCENE_METHOD } from '../shared/scene'
import { SCENE_SEND_WHY } from '../shared/sceneEditor'
import { lastExport } from './sendToGame'
import { documentHash, StageStore } from './stage'
import { exportStageOf, stageGraph } from './stages/kinds'
import type { StageId } from '../shared/stages'
import { KIND_STAGE_LABELS } from '../shared/kinds'

/** Stage names people read. Kinds and methods add theirs as stages are built (M2). */
const STAGE_LABELS: Record<string, string> = { '04-touch': '04 손질', [PICTURE_SET_STAGE]: '01 가져오기' }

/** One row of the library list: everything in words, nothing that needs a colour to understand. */
export interface AssetSummary {
  assetId: string
  name: string
  kind: AssetKind
  method: string
  methodLabel: string
  stageLabel: string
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
  problem: string | null
}

export async function summarizeAssets(lib: Library): Promise<AssetSummary[]> {
  const ids = await listAssetIds(lib)
  const rows = await Promise.all(ids.map((id) => summarize(lib, id)))
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'ko'))
}

async function summarize(lib: Library, assetId: string): Promise<AssetSummary> {
  try {
    const asset = await openAsset(lib, assetId)
    const method = getMethod(asset.meta.method)
    const exportStage = await exportStageOf(asset)
    const stage = new StageStore(asset, exportStage)
    const hasDraft = await stage.hasDraft()
    const draft = hasDraft ? await stage.readDraft() : null
    const latest = await stage.latestVersion()
    const shown = draft?.document ?? latest?.document ?? await earlierPicture(asset, exportStage)
    const preview = shown === null ? null : await method.renderPreview(shown, { blobs: asset.blobs })
    const exported = await lastExport(lib, assetId)
    const profile = await assetProfileState(asset)
    const output = method.id === PICTURE_SET_METHOD && shown !== null ? await method.output?.(shown, { blobs: asset.blobs }) : undefined
    const methodLabel = output?.shape === 'picture-set'
      ? `${method.label} · ${output.set.directions.length}방향 · ${output.set.directions[0].frames.length}컷` : method.label
    return {
      assetId,
      name: asset.meta.name,
      kind: asset.meta.kind,
      method: method.id,
      methodLabel,
      stageLabel: STAGE_LABELS[exportStage] ?? KIND_STAGE_LABELS[exportStage] ?? exportStage,
      stateText: stateText(latest?.version ?? null, latest ? documentHash(latest.document) : null, draft ? documentHash(draft.document) : null),
      exportText: method.id === PICTURE_SET_METHOD ? PICTURE_SET_SEND_WHY : method.id === SCENE_METHOD ? SCENE_SEND_WHY : exported ? `게임에 보낸 판 v${exported.exportVersion}` : '아직 안 보냄',
      exportDate: exported?.at ?? null,
      exportVersion: exported?.exportVersion ?? null,
      previewPng: preview,
      profileText: profileText(profile),
      profileChanged: profile.state !== 'none' && profile.state !== 'same',
      problem: null
    }
  } catch (error) {
    return {
      assetId,
      name: assetId,
      kind: 'character',
      method: '?',
      methodLabel: '?',
      stageLabel: '-',
      stateText: '읽지 못함',
      exportText: '-',
      exportDate: null,
      exportVersion: null,
      previewPng: null,
      profileText: null,
      profileChanged: false,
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

function stateText(version: number | null, versionHash: string | null, draftHash: string | null): string {
  if (version === null) return draftHash === null ? '빈 에셋' : '작업본 · 확정 전'
  if (draftHash === null || draftHash === versionHash) return `v${version} 확정`
  return `v${version} 확정 · 작업본에 고친 것 있음`
}
