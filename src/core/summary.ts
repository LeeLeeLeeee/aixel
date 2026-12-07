import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset, type AssetKind } from './asset'
import { exists, readJson } from './fsx'
import { asInt, asRecord } from './json'
import { libraryPaths, listAssetIds, profileState, profileText, type Library } from './library'
import { getMethod } from './method'
import { documentHash, StageStore } from './stage'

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
  previewPng: Buffer | null
  /** The game profile the asset was made with, and whether the library's copy has changed since. */
  profileText: string | null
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
    const stage = new StageStore(asset, method.exportStage)
    const hasDraft = await stage.hasDraft()
    const draft = hasDraft ? await stage.readDraft() : null
    const latest = await stage.latestVersion()
    const shown = draft?.document ?? latest?.document ?? null
    const preview = shown === null ? null : await method.renderPreview(shown, { blobs: asset.blobs })
    const exported = await readExport(lib, assetId)
    return {
      assetId,
      name: asset.meta.name,
      kind: asset.meta.kind,
      method: method.id,
      methodLabel: method.label,
      stageLabel: STAGE_LABELS[method.exportStage] ?? method.exportStage,
      stateText: stateText(latest?.version ?? null, latest ? documentHash(latest.document) : null, draft ? documentHash(draft.document) : null),
      exportText: exported ? `내보낸 판 v${exported.version}` : '아직 안 내보냄',
      exportDate: exported?.date ?? null,
      previewPng: preview,
      profileText: profileText(await profileState(lib, asset.meta.profile)),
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
      previewPng: null,
      profileText: null,
      problem: error instanceof Error ? error.message : String(error)
    }
  }
}

function stateText(version: number | null, versionHash: string | null, draftHash: string | null): string {
  if (version === null) return draftHash === null ? '빈 에셋' : '작업본 · 확정 전'
  if (draftHash === null || draftHash === versionHash) return `v${version} 확정`
  return `v${version} 확정 · 작업본에 고친 것 있음`
}

async function readExport(lib: Library, assetId: string): Promise<{ version: number; date: string } | null> {
  const path = join(libraryPaths.export(lib.root, assetId), 'export.json')
  if (!(await exists(path))) return null
  const raw = asRecord(await readJson(path), 'export.json')
  const info = await stat(path)
  return { version: asInt(raw.exportVersion, 'exportVersion', 1), date: info.mtime.toISOString() }
}
