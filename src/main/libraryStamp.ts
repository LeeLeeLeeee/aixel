import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

interface AssetStamp {
  key: string | null
  refs: Set<string>
}

export interface LibraryStamp {
  shared: string
  assets: Map<string, AssetStamp>
}

/** Include external edits and atomic replacements, even when the writer preserves mtime. */
export async function libraryStamp(root: string, previous?: LibraryStamp): Promise<LibraryStamp | null> {
  const assets = new Map<string, AssetStamp>()
  const shared: string[] = []
  const assetRoot = join(root, 'assets')
  const ids = new Set(previous?.assets.keys())
  let added = false
  async function visit(dir: string, records: string[], json?: string[]): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true })
    // An existing draft can point at an asset that was missing on the previous scan.
    if (dir === assetRoot) {
      for (const entry of entries) {
        if (!entry.isDirectory() || ids.has(entry.name)) continue
        added = true
        ids.add(entry.name)
      }
    }
    await Promise.all(entries.map(async (entry) => {
      const path = join(dir, entry.name)
      // The runner allocates numbers here. The actual run state lives under each asset.
      if (dir === root && (entry.name === 'runs.json' || entry.name === '.runs.lock')) return
      // A stage read takes a temporary lock, changing its parent's timestamps.
      if (entry.isDirectory() && entry.name === '.stage-graph-lock') return
      const stat = await lstat(path, { bigint: true })
      if (stat.isSymbolicLink()) throw new Error('symlink')
      if (stat.isDirectory()) {
        const record = JSON.stringify([path, String(stat.ino), String(stat.mode)])
        if (dir === assetRoot) {
          return scanAsset(entry.name, path, [record]).catch(() => {
            // A file vanished mid-scan or was unreadable. Retry only this asset.
            assets.set(entry.name, { key: null, refs: new Set() })
          })
        }
        records.push(record)
        return visit(path, records, json)
      }
      // Profile saves and library opens can rewrite identical bytes.
      if (path === join(root, 'library.json') || dir === join(root, 'profiles')) {
        records.push(JSON.stringify([path, await readFile(path, 'utf8')]))
        return
      }
      if (entry.name.endsWith('.json')) json?.push(path)
      records.push(JSON.stringify([path, String(stat.ino), String(stat.ctimeNs), String(stat.mtimeNs), String(stat.size)]))
    }))
  }
  async function scanAsset(id: string, path: string, records: string[]): Promise<void> {
    const json: string[] = []
    await visit(path, records, json)
    const key = records.sort().join('\n')
    const cached = previous?.assets.get(id)
    if (!added && cached?.key === key) {
      assets.set(id, cached)
      return
    }
    // References can be in drafts and pinned inputs as well as in meta.json.
    const refs = new Set<string>()
    function collect(value: unknown): void {
      if (typeof value === 'string' && value !== id && ids.has(value)) refs.add(value)
      if (!value || typeof value !== 'object') return
      for (const child of Array.isArray(value) ? value : Object.values(value)) collect(child)
    }
    for (const file of json) {
      const data = await readFile(file, 'utf8')
      try {
        collect(JSON.parse(data))
      } catch (error) {
        // The summary or stage reader reports malformed JSON to the user.
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    assets.set(id, { key, refs })
  }
  try {
    await visit(root, shared)
    return { shared: shared.sort().join('\n'), assets }
  } catch {
    // A file may disappear during the scan. Fall back to the ordinary read.
    return null
  }
}

export function changedAssets(before: LibraryStamp, after: LibraryStamp): Set<string> {
  const changed = new Set<string>()
  for (const id of new Set([...before.assets.keys(), ...after.assets.keys()])) {
    if (before.shared !== after.shared || after.assets.get(id)?.key === null ||
      before.assets.get(id)?.key !== after.assets.get(id)?.key) changed.add(id)
  }
  // Set iteration also visits newly added dependants, including chains of variants.
  for (const source of changed) {
    for (const [id, asset] of after.assets) {
      if (asset.refs.has(source)) changed.add(id)
    }
  }
  return changed
}
