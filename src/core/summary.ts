import { openAsset, type AssetKind } from './asset'
import { listAssetIds, profileState, profileText, type Library } from './library'
import { getMethod } from './method'
import { lastExport } from './sendToGame'
import { documentHash, StageStore } from './stage'
import { exportStageOf } from './stages/kinds'
import { KIND_STAGE_LABELS } from '../shared/kinds'

/** Stage names people read. Kinds and methods add theirs as stages are built (M2). */
const STAGE_LABELS: Record<string, string> = { '04-touch': '04 손질' }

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
  /** The library's profile is not the version the asset was made with (or cannot be read). */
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
    const shown = draft?.document ?? latest?.document ?? null
    const preview = shown === null ? null : await method.renderPreview(shown, { blobs: asset.blobs })
    const exported = await lastExport(lib, assetId)
    const profile = await profileState(lib, asset.meta.profile)
    return {
      assetId,
      name: asset.meta.name,
      kind: asset.meta.kind,
      method: method.id,
      methodLabel: method.label,
      stageLabel: STAGE_LABELS[exportStage] ?? KIND_STAGE_LABELS[exportStage] ?? exportStage,
      stateText: stateText(latest?.version ?? null, latest ? documentHash(latest.document) : null, draft ? documentHash(draft.document) : null),
      exportText: exported ? `게임에 보낸 판 v${exported.exportVersion}` : '아직 안 보냄',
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

function stateText(version: number | null, versionHash: string | null, draftHash: string | null): string {
  if (version === null) return draftHash === null ? '빈 에셋' : '작업본 · 확정 전'
  if (draftHash === null || draftHash === versionHash) return `v${version} 확정`
  return `v${version} 확정 · 작업본에 고친 것 있음`
}
