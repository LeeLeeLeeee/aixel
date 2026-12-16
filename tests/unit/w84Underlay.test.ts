import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createLibrary } from '../../src/core/library'
import { createKindAsset } from '../../src/core/stages/kinds'
import { testMapUnderlays } from '../../src/core/kinds/tileTestMap'
import { confirmedMaterial } from '../fixtures/confirmedMaterial'

async function treeText(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out[join(entry.parentPath, entry.name)] = await readFile(join(entry.parentPath, entry.name), 'utf8')
  }
  return out
}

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
      const before = await treeText(lib.root)
      const rows = await testMapUnderlays(lib.root, asset.meta.assetId)
      expect(rows.map(({ name, version }) => [name, version])).toEqual([['모래 재질', 1], ['풀밭 재질', 1]])
      expect(rows.every(({ picture }) => picture.startsWith('data:image/png;base64,'))).toBe(true)
      expect(await treeText(lib.root)).toEqual(before)
      // Not a tileset: nothing to lay under.
      expect(await testMapUnderlays(lib.root, grass.assetId)).toEqual([])
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  })
})
