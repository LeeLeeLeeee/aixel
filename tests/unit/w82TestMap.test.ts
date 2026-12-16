import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import rules from '../../resources/rules/tilesetRules.json'
import {
  emptyTestMap, testMapBrush, testMapChanged, testMapFileProblem, testMapFill, testMapLost, testMapPiece, testMapPlaces,
  testMapRedo, testMapResize, testMapShape, testMapUndo, testMapUses, testMapWith, TEST_MAP_CORNERS, TEST_MAP_HISTORY,
  type TestMapCells
} from '../../src/shared/tileTestMap'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createLibrary } from '../../src/core/library'
import { createKindAsset } from '../../src/core/stages/kinds'
import { readTestMap, saveTestMap, TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const GW_ROOM_GROUND = join(process.cwd(), '..', 'game-workbench', 'app', 'src', 'shared', 'maker', 'roomGround.ts')

function randomMap(cols: number, rows: number, seed: number): TestMapCells {
  let state = seed
  const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648
  return { cols, rows, cells: Array.from({ length: cols * rows }, () => (next() < 0.45 ? '1' : '0')).join('') }
}

/**
 * game-workbench `renderRoomGround` for 16-piece sets, copied as it is (roomGround.ts: `corners`, `coords` clamping to
 * the map and the `bitmask` sum over the four corner cells). The test below checks the copy still matches the source.
 */
function gwBitmask(map: TestMapCells, x: number, y: number): number {
  const corners = [{ dx: -1, dy: -1, bit: 1 }, { dx: 0, dy: -1, bit: 2 }, { dx: 0, dy: 0, bit: 4 }, { dx: -1, dy: 0, bit: 8 }]
  const { cols, rows } = map
  const coords = (x: number, y: number): number => Math.min(rows - 1, Math.max(0, y)) * cols + Math.min(cols - 1, Math.max(0, x))
  const ids = corners.map(({ dx, dy }) => map.cells[coords(x + dx, y + dy)])
  return corners.reduce((sum, { bit }, i) => sum + (ids[i] === '1' ? bit : 0), 0)
}

describe('W82 T1 시험 맵 · 16 조합 번호', () => {
  it('모서리 비트가 tilesetRules.json corners와 같다', () => {
    // rules: piece at island (x, y) reads cells (x+dx, y+dy); ours reads (x-1+dx, y-1+dy) of the shifted layer.
    const fromRules = rules.corners.map(({ dx, dy, bit }) => [dx - 1, dy - 1, bit])
    expect(TEST_MAP_CORNERS.map((corner) => [...corner])).toEqual(fromRules)
  })

  it('game-workbench roomGround.ts의 번호와 맵 끝 처리가 같다(16 × 10, 40 × 40, 1 × 1)', () => {
    for (const [cols, rows, seed] of [[16, 10, 1], [40, 40, 2], [1, 1, 3], [3, 7, 4]] as const) {
      const map = randomMap(cols, rows, seed)
      for (let y = 0; y <= rows; y++) for (let x = 0; x <= cols; x++) expect(testMapPiece(map, x, y)).toBe(gwBitmask(map, x, y))
    }
  })

  it.skipIf(!existsSync(GW_ROOM_GROUND))('복사한 game-workbench 규칙이 원본 파일과 같다', () => {
    const source = readFileSync(GW_ROOM_GROUND, 'utf8')
    expect(source).toContain('const corners = [{ dx: -1, dy: -1, bit: 1 }, { dx: 0, dy: -1, bit: 2 }, { dx: 0, dy: 0, bit: 4 }, { dx: -1, dy: 0, bit: 8 }]')
    expect(source).toContain('const coords = (x: number, y: number): number => Math.min(rows - 1, Math.max(0, y)) * cols + Math.min(cols - 1, Math.max(0, x))')
    expect(source).toContain('const bitmask = corners.reduce((sum, { bit }, i) => sum + (ids[i] === set.upper ? bit : 0), 0)')
  })

  it('맵 끝은 가장 가까운 가장자리 칸을 이어 쓴다', () => {
    const map: TestMapCells = { cols: 3, rows: 2, cells: '100000' }
    expect(testMapPiece(map, 0, 0)).toBe(15) // all four corners read cell (0, 0)
    expect(testMapPiece(map, 1, 0)).toBe(1 | 8) // left half
    expect(testMapPiece(map, 3, 2)).toBe(0)
  })

  it('16장 모두 쓰이는 맵의 쓰임 수와 자리가 맞다', () => {
    const map = randomMap(16, 10, 9)
    const uses = testMapUses(map)
    expect(uses.reduce((a, b) => a + b, 0)).toBe(17 * 11)
    for (let n = 0; n < 16; n++) expect(testMapPlaces(map, n)).toHaveLength(uses[n])
  })

  it.skipIf(!pythonPath)('python tileset_geometry.mask_at과 tile_shape와 같다', () => {
    const map = randomMap(40, 40, 11)
    // Pad by one repeated edge cell: python reads cells (x..x+1, y..y+1) of the island, outside empty.
    const padded = Array.from({ length: map.rows + 2 }, (_, y) => Array.from({ length: map.cols + 2 }, (_, x) =>
      map.cells[Math.min(map.rows - 1, Math.max(0, y - 1)) * map.cols + Math.min(map.cols - 1, Math.max(0, x - 1))]).join(''))
    const out = execFileSync(pythonPath!, ['-c', `
import json, sys
import numpy as np
from tileset_geometry import mask_at
from kinds_tileset import tile_shape
rows = json.loads(sys.argv[1])
masks = [[mask_at(16, x, y, rows) for x in range(len(rows[0]) - 1)] for y in range(len(rows) - 1)]
shapes = [''.join('1' if v else '0' for v in tile_shape(m, {"tileSize": 32, "view": "top-down", "layout": 16})[0].ravel()) for m in range(16)]
print(json.dumps({"masks": masks, "shapes": shapes}))
`, JSON.stringify(padded)], { env: { ...process.env, PYTHONPATH: join(process.cwd(), 'python') }, encoding: 'utf8' })
    const { masks, shapes } = JSON.parse(out) as { masks: number[][]; shapes: string[] }
    for (let y = 0; y <= map.rows; y++) for (let x = 0; x <= map.cols; x++) expect(testMapPiece(map, x, y)).toBe(masks[y][x])
    for (let m = 0; m < 16; m++) expect(Array.from(testMapShape(m, 32)).join('')).toBe(shapes[m])
  })

  it('한 조각은 두 재질이 빈 곳 없이 채운다(0번은 아래만, 15번은 위만)', () => {
    expect(testMapShape(0, 32).every((v) => v === 0)).toBe(true)
    expect(testMapShape(15, 32).every((v) => v === 1)).toBe(true)
    const half = testMapShape(1 | 8, 32)
    expect(half[0]).toBe(1)
    expect(half[31]).toBe(0)
  })
})

describe('W82 T1 시험 맵 · 칠하기와 크기', () => {
  it('붓, 연결 채우기, 지우개(아래 재질)', () => {
    let map: TestMapCells = emptyTestMap(5, 4)
    map = testMapWith(map, testMapBrush(map, 4, 3, 2), 1) // past the edge: only the one cell inside
    expect(map.cells.split('').filter((c) => c === '1')).toHaveLength(1)
    map = testMapWith(map, testMapBrush(map, 0, 0, 2), 1)
    // fill the lower material around: everything that is not upper and touches (2, 2)
    const fill = testMapFill(map, 2, 2, 1)
    expect(fill).toHaveLength(20 - 5)
    map = testMapWith(map, fill, 1)
    expect(map.cells).toBe('1'.repeat(20))
    expect(testMapFill(map, 0, 0, 1)).toEqual([])
    map = testMapWith(map, testMapBrush(map, 1, 1, 1), 0)
    expect(map.cells[6]).toBe('0')
  })

  it('크기: 늘린 칸은 아래 재질, 줄이면 나갈 위 재질 칸 수, 늘릴 쪽', () => {
    const map: TestMapCells = { cols: 2, rows: 2, cells: '1001' }
    expect(testMapResize(map, 3, 3, 'right-down').cells).toBe('100' + '010' + '000')
    expect(testMapResize(map, 3, 3, 'left-up').cells).toBe('000' + '010' + '001')
    const corner: TestMapCells = { cols: 2, rows: 2, cells: '1000' }
    expect(testMapLost(corner, 1, 1, 'right-down')).toBe(0)
    expect(testMapLost(corner, 1, 1, 'left-up')).toBe(1)
    expect(testMapLost(map, 1, 2, 'right-down')).toBe(1)
    const big = testMapResize(emptyTestMap(), 40, 40, 'right-down')
    expect(big.cells).toHaveLength(1600)
  })

  it('끌어 그린 한 번이 되돌리기 한 번, 기록은 50개까지', () => {
    let file = emptyTestMap(2, 1)
    file = testMapChanged(file, { cols: 2, rows: 1, cells: '10' })
    file = testMapChanged(file, { cols: 2, rows: 1, cells: '11' })
    file = testMapUndo(file)!
    expect(file.cells).toBe('10')
    file = testMapRedo(file)!
    expect(file.cells).toBe('11')
    for (let i = 0; i < 60; i++) file = testMapChanged(file, { cols: 2, rows: 1, cells: i % 2 ? '01' : '10' })
    expect(file.undo).toHaveLength(TEST_MAP_HISTORY)
    expect(testMapFileProblem(file)).toBeNull()
    expect(testMapFileProblem({ ...file, cols: 41 })).not.toBeNull()
  })
})

describe('W82 T1 시험 맵 · 저장', () => {
  it('타일셋 폴더에 저장하고, 옛 판에서 온 저장은 거절', async () => {
    registerBuiltinMethods()
    const dir = await mkdtemp(join(tmpdir(), 'aixel-testmap-'))
    try {
      const lib = await createLibrary(join(dir, 'lib'), '시험')
      const { asset } = await createKindAsset({ root: lib.root, name: '모래길', request: '모래길', gameId: null,
        settings: { kind: 'tileset', tileset: { tileSize: 32, view: 'top-down', layout: 16,
          upper: { source: 'words', description: '마른 모래' }, lower: { source: 'words', description: '짧은 풀' } } } })
      const first = (await readTestMap(lib.root, asset.meta.assetId))!
      expect(first.map).toMatchObject({ cols: 16, rows: 10, revision: 0 })
      expect(first.upper.color).toBe('#ffce73')
      expect(first.pieces).toBeNull()
      const painted = testMapChanged(first.map, testMapWith(first.map, [0, 1, 2], 1))
      const saved = await saveTestMap(lib.root, asset.meta.assetId, painted)
      expect(saved.revision).toBe(1)
      expect(JSON.parse(await readFile(join(asset.dir, TEST_MAP_FILE), 'utf8')).cells.slice(0, 4)).toBe('1110')
      await expect(saveTestMap(lib.root, asset.meta.assetId, painted)).rejects.toThrow('다른 곳에서 바뀌었습니다')
      await expect(saveTestMap(lib.root, asset.meta.assetId, { ...saved, cells: 'x' })).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
