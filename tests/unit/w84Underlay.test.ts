import { chmod, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BlobStore } from '../../src/core/blobs'
import * as fsx from '../../src/core/fsx'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createLibrary } from '../../src/core/library'
import { createKindAsset } from '../../src/core/stages/kinds'
import { testMapUnderlays } from '../../src/core/kinds/tileTestMap'
import { confirmedMaterial } from '../fixtures/confirmedMaterial'

/** Every file and folder of the library: bytes and modification time, so a renewed blob time shows too. */
async function tree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name)
    const { mtimeMs } = await stat(path)
    out[path] = `${mtimeMs} ${entry.isFile() ? (await readFile(path)).toString('base64') : 'dir'}`
  }
  return out
}

async function writable(dir: string, on: boolean): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    await chmod(join(entry.parentPath, entry.name), entry.isDirectory() ? (on ? 0o755 : 0o555) : (on ? 0o644 : 0o444))
  }
  await chmod(dir, on ? 0o755 : 0o555)
}

afterEach(() => { vi.restoreAllMocks() })

describe('W84 빈 곳 바탕 재질', () => {
  it('타일셋 한 칸 크기의 확정 재질만, 이름 순으로 읽고 아무것도 쓰지 않음', async () => {
    registerBuiltinMethods()
    const temp = await mkdtemp(join(tmpdir(), 'aixel-w84-underlay-'))
    try {
      const lib = await createLibrary(join(temp, 'lib'), '시험')
      const grass = await confirmedMaterial(lib.root, '풀밭 재질', 'upper', 16, '#448866')
      await confirmedMaterial(lib.root, '모래 재질', 'lower', 16, '#d9b96a')
      await confirmedMaterial(lib.root, '큰 돌 재질', 'lower', 32, '#777777')
      // A material with no confirmed version yet is not offered.
      await createKindAsset({ root: lib.root, name: '안 끝난 물', request: '물', gameId: null,
        settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
      const { asset } = await createKindAsset({ root: lib.root, name: '풀 덮개', request: '풀 덮개', gameId: null, assetInputs: [grass],
        settings: { kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'asset', assetId: grass.assetId }, lower: { source: 'empty' } } } })
      const before = await tree(lib.root)
      const put = vi.spyOn(BlobStore.prototype, 'put')
      const writes = [vi.spyOn(fsx, 'writeFileAtomic'), vi.spyOn(fsx, 'writeJsonAtomic')]
      const rows = await testMapUnderlays(lib.root, asset.meta.assetId)
      expect(rows.map(({ name, version }) => [name, version])).toEqual([['모래 재질', 1], ['풀밭 재질', 1]])
      expect(rows.every(({ picture }) => picture.startsWith('data:image/png;base64,'))).toBe(true)
      expect(await tree(lib.root)).toEqual(before)
      expect(put).not.toHaveBeenCalled()
      for (const write of writes) expect(write).not.toHaveBeenCalled()
      // Not a tileset: nothing to lay under.
      expect(await testMapUnderlays(lib.root, grass.assetId)).toEqual([])
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  })

  it('읽기 전용 라이브러리에서도 목록이 나옴', async () => {
    registerBuiltinMethods()
    const temp = await mkdtemp(join(tmpdir(), 'aixel-w84-underlay-ro-'))
    const root = join(temp, 'lib')
    try {
      await createLibrary(root, '시험')
      const sand = await confirmedMaterial(root, '모래 재질', 'upper', 16, '#d9b96a')
      const { asset } = await createKindAsset({ root, name: '풀 덮개', request: '풀 덮개', gameId: null, assetInputs: [sand],
        settings: { kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'asset', assetId: sand.assetId }, lower: { source: 'empty' } } } })
      await writable(root, false)
      const before = await tree(root)
      const rows = await testMapUnderlays(root, asset.meta.assetId)
      expect(rows.map(({ name }) => name)).toEqual(['모래 재질'])
      expect(await tree(root)).toEqual(before)
    } finally {
      await writable(root, true).catch(() => undefined)
      await rm(temp, { recursive: true, force: true })
    }
  })
})
