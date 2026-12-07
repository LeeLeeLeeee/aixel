import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { motionIdFor, openAsset, saveAssetMeta, type AssetKind } from './asset'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { sha256 } from './hash'
import { asInt, asRecord } from './json'
import { libraryPaths, type Library } from './library'
import { getMethod, type MethodExport } from './method'
import { StageStore } from './stage'

export const EXPORT_BUNDLE_VERSION = 1

/** `exports/<assetId>/export.json` (export bundle spec v1). */
export interface ExportJson {
  version: 1
  libraryId: string
  assetId: string
  exportVersion: number
  kind: AssetKind
  name: string
  motions: Record<string, { motionId: string }>
  /** Path inside the bundle → SHA-256 (lowercase hex). Every file but export.json. */
  files: Record<string, string>
  profile: { gameId: string; version: number } | null
  rig: MethodExport['rig']
}

/** Test seam: runs after every file is written and checked, before the bundle is published. */
export interface ExportHooks {
  beforePublish?: (tmpDir: string) => void | Promise<void>
}

/**
 * Writes the asset's newest confirmed version as a bundle. Everything goes into a hidden temp folder first,
 * each file is read back and its hash checked, and only then is the folder renamed to `exports/<assetId>/`.
 */
export async function writeExportBundle(lib: Library, assetId: string, hooks?: ExportHooks): Promise<{ dir: string; exportJson: ExportJson }> {
  const asset = await openAsset(lib, assetId)
  const method = getMethod(asset.meta.method)
  const stage = new StageStore(asset, method.exportStage)
  const version = await stage.latestVersion()
  if (!version) throw new Error(`확정한 판이 없어 내보낼 수 없습니다(${method.exportStage} 단계). 먼저 확정해 주세요`)
  const out = await method.exportFiles(version.document, { blobs: asset.blobs }, asset.meta)

  // Motion ids must survive a crash after publishing, so they are saved before anything is published.
  const motions: ExportJson['motions'] = {}
  for (const name of out.motions) motions[name.normalize('NFC')] = { motionId: motionIdFor(asset.meta, name.normalize('NFC')) }
  await saveAssetMeta(asset)

  const finalDir = libraryPaths.export(lib.root, assetId)
  const exportVersion = Math.max(asset.meta.lastExportVersion, await publishedVersion(finalDir)) + 1
  const files = [{ path: 'asset.json', bytes: Buffer.from(`${JSON.stringify(out.assetJson, null, 2)}\n`) }, ...out.files]

  const tmpDir = join(libraryPaths.exports(lib.root), `.tmp-${assetId}-${randomBytes(4).toString('hex')}`)
  try {
    const hashes: Record<string, string> = {}
    for (const file of files) {
      const path = file.path.normalize('NFC')
      if (path === 'export.json' || path.includes('..') || path.startsWith('/')) throw new Error(`묶음에 넣을 수 없는 경로: ${path}`)
      const target = join(tmpDir, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, file.bytes)
      hashes[path] = sha256(file.bytes)
    }
    for (const [path, hash] of Object.entries(hashes)) {
      if (sha256(await readFile(join(tmpDir, path))) !== hash) throw new Error(`다시 읽은 파일의 해시가 다릅니다: ${path}`)
    }
    const exportJson: ExportJson = {
      version: EXPORT_BUNDLE_VERSION,
      libraryId: lib.info.libraryId,
      assetId: asset.meta.assetId.toLowerCase(),
      exportVersion,
      kind: asset.meta.kind,
      name: asset.meta.name,
      motions,
      files: hashes,
      profile: asset.meta.profile,
      // A migrated character's part rig stays in the game until M5 moves it; keep telling the game about it.
      rig: asset.meta.rigInGame && !out.rig.hasPartRig ? asset.meta.rigInGame : out.rig
    }
    await writeFile(join(tmpDir, 'export.json'), `${JSON.stringify(exportJson, null, 2)}\n`)
    await hooks?.beforePublish?.(tmpDir)
    await publish(tmpDir, finalDir)
    asset.meta.lastExportVersion = exportVersion
    await saveAssetMeta(asset)
    await writeJsonAtomic(join(stage.dir, 'exported', `v${version.version}.json`), { exportVersion, documentHash: version.documentHash })
    return { dir: finalDir, exportJson }
  } catch (error) {
    await rm(tmpDir, { recursive: true, force: true })
    throw error
  }
}

async function publishedVersion(dir: string): Promise<number> {
  const path = join(dir, 'export.json')
  if (!(await exists(path))) return 0
  return asInt(asRecord(await readJson(path), 'export.json').exportVersion, 'export.json exportVersion', 1)
}

/** Swaps the finished temp folder in. The old bundle is moved aside first and put back if the swap fails. */
async function publish(tmpDir: string, finalDir: string): Promise<void> {
  if (!(await exists(finalDir))) {
    await rename(tmpDir, finalDir)
    return
  }
  const oldDir = `${dirname(finalDir)}/.old-${randomBytes(4).toString('hex')}`
  await rename(finalDir, oldDir)
  try {
    await rename(tmpDir, finalDir)
  } catch (error) {
    await rename(oldDir, finalDir)
    throw error
  }
  await rm(oldDir, { recursive: true, force: true })
}
