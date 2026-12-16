import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  emptyTestMap, hasTestMap, quarterMapCell, quarterMapPoint, testMapChanged, testMapInUse, testMapPixels, testMapWith
} from '../../src/shared/tileTestMap'
import { proposedEdge } from '../../src/shared/tileEdgeShape'
import { quarterPiecePosition } from '../../src/renderer/workspace/tiles/quarterTestMap'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createLibrary } from '../../src/core/library'
import { createKindAsset } from '../../src/core/stages/kinds'
import { readTestMap, saveTestMap } from '../../src/core/kinds/tileTestMap'
import { readEdgeShape, saveEdgeShape } from '../../src/core/kinds/tileEdgeShape'
import { edgeOpenOf, mapOpenOf, openTilesetStart } from '../../src/renderer/workspace/tileTabs'

describe('W83 qmap 쿼터뷰 맵 칠하기', () => {
  it('16조각이면 시점과 상관없이 맵이 있고, 쿼터뷰는 칠한 뒤부터 맵으로 봄', () => {
    for (const view of ['top-down', 'side', 'quarter']) expect(hasTestMap({ layout: 16, view })).toBe(true)
    expect(hasTestMap({ layout: 47, view: 'quarter' })).toBe(false)
    const empty = emptyTestMap(4, 3)
    expect(testMapInUse(empty, false)).toBe(true)
    expect(testMapInUse(empty, true)).toBe(false)
    expect(testMapInUse(testMapWith(empty, [5], 1), true)).toBe(true)
  })

  it('새 쿼터뷰 16조각 타일셋도 맵 칠하기로 열림', () => {
    openTilesetStart('/lib', 'q', { layout: 16, view: 'quarter' })
    expect([mapOpenOf.get('/lib\nq'), edgeOpenOf.get('/lib\nq')]).toEqual([true, false])
  })

  it('마름모 칸의 화면 자리와 칸 판정이 서로 거꾸로이고, 조각 가운데가 칸 모서리에 놓임', () => {
    const rows = 5, T = 32
    for (const [u, v] of [[0, 0], [3.5, 1.25], [7, 5], [2, 4]]) {
      const at = quarterMapPoint(u, v, rows, T)
      const back = quarterMapCell(at.x, at.y, rows, T)
      expect(back.u).toBeCloseTo(u)
      expect(back.v).toBeCloseTo(v)
    }
    for (const [x, y] of [[0, 0], [3, 2], [6, 5]]) {
      const [left, top] = quarterPiecePosition(x, y, rows, T)
      expect({ x: left + T / 2, y: top + T / 4 }).toEqual(quarterMapPoint(x, y, rows, T))
    }
    // The pixel at a cell's centre reads as that cell.
    const centre = quarterMapPoint(2.5, 1.5, rows, T)
    const cell = quarterMapCell(centre.x, centre.y, rows, T)
    expect([Math.floor(cell.u), Math.floor(cell.v)]).toEqual([2, 1])
  })

  it('맵 그림 크기: 네모 칸, 마름모 칸과 그 아래 두께', () => {
    expect(testMapPixels({ cols: 16, rows: 10 }, 32)).toEqual({ width: 512, height: 320 })
    expect(testMapPixels({ cols: 16, rows: 10 }, 32, true)).toEqual({ width: 416, height: 208 })
    expect(testMapPixels({ cols: 16, rows: 10 }, 32, true, 6)).toEqual({ width: 416, height: 214 })
    expect(testMapPixels({ cols: 3, rows: 2 }, 15, true)).toEqual({ width: 38, height: 19 })
  })

  it('쿼터뷰 타일셋의 맵을 저장하고 다시 읽으며, 경계 모양(반 높이 조각)도 함께 읽음', async () => {
    registerBuiltinMethods()
    const dir = await mkdtemp(join(tmpdir(), 'aixel-qmap-'))
    try {
      const lib = await createLibrary(join(dir, 'lib'), '시험')
      const { asset } = await createKindAsset({ root: lib.root, name: '풀밭 바닥', request: '풀밭 바닥', gameId: null,
        settings: { kind: 'tileset', tileset: { tileSize: 32, view: 'quarter', layout: 16,
          upper: { source: 'words', description: '풀밭' }, lower: { source: 'empty' } } } })
      const id = asset.meta.assetId
      const first = (await readTestMap(lib.root, id))!
      expect(first).toMatchObject({ quarter: true, tileSize: 32, edge: null, lower: { empty: true } })
      const saved = await saveTestMap(lib.root, id, testMapChanged(first.map, testMapWith(first.map, [0, 17, 18], 1)))
      expect(saved.revision).toBe(1)
      const values = { ...proposedEdge(32), wobble: 70 }
      await saveEdgeShape(lib.root, id, { schemaVersion: 1, revision: 0, values, brush: {} })
      const again = (await readTestMap(lib.root, id))!
      expect(again.map.cells.slice(0, 19)).toBe('1000000000000000011')
      expect(again.edge).toEqual({ values, brush: {} })
      const edge = (await readEdgeShape(lib.root, id))!
      expect(edge.quarter).toBe(true)
      expect(edge.map?.cells).toBe(again.map.cells)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
