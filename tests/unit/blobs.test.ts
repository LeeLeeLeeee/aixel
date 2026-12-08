import { readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BlobStore } from '../../src/core/blobs'
import { sha256 } from '../../src/core/hash'
import { tempDir } from './helpers'

describe('blobs', () => {
  it('names a file by its SHA-256 and keeps any file type, not only PNG', async () => {
    const store = new BlobStore(join(await tempDir(), 'blobs'))
    const glb = Buffer.from('glTF\u0002\u0000\u0000\u0000model bytes')
    const ref = await store.put(glb, '.GLB')
    expect(ref).toEqual({ hash: sha256(glb), ext: 'glb' })
    expect(await readdir(store.dir)).toEqual([`${sha256(glb)}.glb`])
    expect(Buffer.compare(await store.get(ref), glb)).toBe(0)
  })

  it('writes the same bytes once', async () => {
    const store = new BlobStore(join(await tempDir(), 'blobs'))
    const a = await store.put(Buffer.from('same'), 'png')
    const b = await store.put(Buffer.from('same'), 'png')
    expect(b).toEqual(a)
    expect(await readdir(store.dir)).toHaveLength(1)
  })

  it('renews the file time when the same bytes are put again, and writes them again if the file went away', async () => {
    const store = new BlobStore(join(await tempDir(), 'blobs'))
    const ref = await store.put(Buffer.from('again'), 'png')
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
    await utimes(store.path(ref), old, old)
    await store.put(Buffer.from('again'), 'png')
    expect((await stat(store.path(ref))).mtimeMs).toBeGreaterThan(Date.now() - 60_000)
    await rm(store.path(ref))
    await store.put(Buffer.from('again'), 'png')
    expect(await store.has(ref)).toBe(true)
  })

  it('refuses a blob whose bytes no longer match its name', async () => {
    const store = new BlobStore(join(await tempDir(), 'blobs'))
    const ref = await store.put(Buffer.from('original'), 'png')
    await writeFile(store.path(ref), 'tampered')
    await expect(store.get(ref)).rejects.toThrow('이름과 다릅니다')
  })

  it('refuses a bad extension', async () => {
    const store = new BlobStore(join(await tempDir(), 'blobs'))
    await expect(store.put(Buffer.from('x'), '../x')).rejects.toThrow('확장자')
  })
})
