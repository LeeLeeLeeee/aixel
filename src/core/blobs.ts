import { readFile, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { exists, writeFileAtomic } from './fsx'
import { sha256 } from './hash'

/** A file stored once under its content hash: `blobs/<sha256>.<ext>`. Any file type (PNG, GLB, …). */
export interface BlobRef {
  hash: string
  ext: string
}

const HASH = /^[0-9a-f]{64}$/
const EXT = /^[a-z0-9]{1,10}$/

export function isBlobRef(value: unknown): value is BlobRef {
  if (value === null || typeof value !== 'object') return false
  const ref = value as Record<string, unknown>
  return typeof ref.hash === 'string' && HASH.test(ref.hash) && typeof ref.ext === 'string' && EXT.test(ref.ext)
}

export function blobFileName(ref: BlobRef): string {
  return `${ref.hash}.${ref.ext}`
}

export class BlobStore {
  constructor(readonly dir: string) {}

  path(ref: BlobRef): string {
    return join(this.dir, blobFileName(ref))
  }

  /**
   * Stores bytes once. Writing the same bytes again returns the same ref and only renews the file time, so library
   * cleanup's 24-hour grace for blobs not yet referenced (m7a-migrate.md 5절) starts again from this put.
   */
  async put(bytes: Uint8Array, ext: string): Promise<BlobRef> {
    const normalized = ext.toLowerCase().replace(/^\./, '')
    if (!EXT.test(normalized)) throw new Error(`blob 확장자가 올바르지 않습니다: ${ext}`)
    const ref = { hash: sha256(bytes), ext: normalized }
    const now = new Date()
    // Fails when the file is not there (never stored, or just removed by cleanup): then it is written.
    if (await utimes(this.path(ref), now, now).then(() => true, () => false)) return ref
    await writeFileAtomic(this.path(ref), bytes)
    return ref
  }

  /** Reads a blob and checks that its bytes still match its name. */
  async get(ref: BlobRef): Promise<Buffer> {
    const bytes = await readFile(this.path(ref))
    const actual = sha256(bytes)
    if (actual !== ref.hash) throw new Error(`blob 내용이 이름과 다릅니다: ${blobFileName(ref)} (실제 ${actual})`)
    return bytes
  }

  async has(ref: BlobRef): Promise<boolean> {
    return exists(this.path(ref))
  }
}
