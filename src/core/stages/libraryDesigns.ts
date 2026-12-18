import { openAsset } from '../asset'
import { listAssetIds, openLibrary } from '../library'
import { pngUrl } from './pictures'
import { readCandidates } from './state'
import { startBodyOf } from '../../shared/bodyPlan'
import type { LibraryDesign, LibraryDesignPick } from '../../shared/stageSetup'

/**
 * W90 토리 ③: every 시안 in the library (confirmed or not), by asset, for 「시작할 그림」. Previews are read one at a
 * time (`libraryDesignPreview`): a library holds many 1254px 시안.
 */
export async function listLibraryDesigns(root: string): Promise<LibraryDesign[]> {
  const lib = await openLibrary(root)
  const rows = await Promise.all((await listAssetIds(lib)).map(async (assetId): Promise<LibraryDesign | null> => {
    const asset = await openAsset(lib, assetId).catch(() => null)
    if (!asset) return null
    const candidates = await readCandidates(asset).catch(() => [])
    if (!candidates.length) return null
    return { assetId, name: asset.meta.name, kind: asset.meta.kind, profileVersion: asset.meta.profile?.version ?? null,
      candidates: candidates.map(({ id, number, blob }) => ({ candidateId: id, number, blob })),
      ...(asset.meta.kind === 'character' ? { body: startBodyOf(asset.meta) } : {}) }
  }))
  return rows.filter((row) => row !== null)
}

/**
 * The 시안's PNG, after checking that the asset still has that 시안 with that picture (the blob store checks the bytes
 * against the hash). A 시안 removed or changed since the list was read is refused.
 */
export async function readLibraryDesign(root: string, pick: LibraryDesignPick): Promise<{ bytes: Uint8Array; note: string }> {
  const lib = await openLibrary(root)
  const asset = await openAsset(lib, pick.assetId).catch(() => null)
  if (!asset) throw new Error('고른 시안의 에셋을 찾을 수 없습니다.')
  const candidate = (await readCandidates(asset)).find(({ id }) => id === pick.candidateId)
  if (!candidate || candidate.blob !== pick.blob) throw new Error(`「${asset.meta.name}」의 고른 시안이 그사이 바뀌었거나 없어졌습니다. 다시 골라 주세요.`)
  const bytes = await asset.blobs.get({ hash: candidate.blob, ext: 'png' })
  return { bytes, note: `「${asset.meta.name}」 시안 ${candidate.number}` }
}

export async function libraryDesignPreview(root: string, pick: LibraryDesignPick): Promise<string> {
  return pngUrl((await readLibraryDesign(root, pick)).bytes)
}
