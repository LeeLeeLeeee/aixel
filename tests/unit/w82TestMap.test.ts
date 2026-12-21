import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, utimes } from 'node:fs/promises'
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
import { inTurn, readTestMap, saveTestMap, TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'

const pythonPath = process.env.AIXEL_TEST_PYTHON as string
// game-workbench is the sibling repository; AIXEL_GW_ROOT points elsewhere (or nowhere, to see the skip).
const GW_ROOT = process.env.AIXEL_GW_ROOT ?? join(process.cwd(), '..', 'game-workbench')
const GW_ROOM_GROUND = join(GW_ROOT, 'app', 'src', 'shared', 'maker', 'roomGround.ts')

function randomMap(cols: number, rows: number, seed: number): TestMapCells {
  let state = seed
  const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648
  return { cols, rows, cells: Array.from({ length: cols * rows }, () => (next() < 0.45 ? '1' : '0')).join('') }
}

/**
 * The piece number game-workbench draws at every corner of `map`: its own `renderRoomGround` runs on the map with a
 * 16-piece set, and its `tileAtPixel` output says which piece covers each pixel. Piece (x, y) covers the pixel at
 * (x·w, y·w), clamped into the room for the right and bottom edge pieces.
 */
async function gwPieces(map: TestMapCells): Promise<number[][]> {
  type GwImage = { width: number; height: number; data: Uint8Array }
  type GwModule = { renderRoomGround(settings: unknown, map: unknown, sets: unknown[], tileAtPixel?: Int16Array): unknown }
  const gw = await import(/* @vite-ignore */ GW_ROOM_GROUND) as GwModule
  const w = 16
  const solid = (): GwImage => ({ width: w, height: w, data: new Uint8Array(w * w * 4).fill(255) })
  const tiles = Object.fromEntries(Array.from({ length: 16 }, (_, n) => [n, solid()]))
  const settings = { size: [map.cols, map.rows], tileSize: w, view: 'top-down', tilesets: [], props: [], description: '' }
  const terrain = Array.from({ length: map.rows }, (_, y) => Array.from({ length: map.cols }, (_, x) => map.cells[y * map.cols + x] === '1' ? 'up' : 'low'))
  const terrains = [{ id: 'up', name: '위', color: '#ffce73' }, { id: 'low', name: '아래', color: '#438575' }]
  const width = map.cols * w, height = map.rows * w
  const picked = new Int16Array(width * height)
  gw.renderRoomGround(settings, { terrain, terrains }, [{ upper: 'up', lower: 'low', layout: 16, tiles, lowerImage: solid() }], picked)
  return Array.from({ length: map.rows + 1 }, (_, y) => Array.from({ length: map.cols + 1 }, (_, x) =>
    picked[Math.min(height - 1, y * w) * width + Math.min(width - 1, x * w)]))
}

describe('W82 T1 시험 맵 · 16 조합 번호', () => {
  it('모서리 비트가 tilesetRules.json corners와 같다', () => {
    // rules: piece at island (x, y) reads cells (x+dx, y+dy); ours reads (x-1+dx, y-1+dy) of the shifted layer.
    const fromRules = rules.corners.map(({ dx, dy, bit }) => [dx - 1, dy - 1, bit])
    expect(TEST_MAP_CORNERS.map((corner) => [...corner])).toEqual(fromRules)
  })

  // Without game-workbench this comparison cannot run: it is skipped with its reason said (never passed unseen); with it,
  // the comparison always runs, and a game-workbench that cannot be loaded fails the test.
  it('game-workbench renderRoomGround가 그리는 번호와 맵 끝 처리가 같다(16 × 10, 40 × 40, 1 × 1, 3 × 7)', async (context) => {
    if (!existsSync(GW_ROOM_GROUND)) {
      const reason = `game-workbench가 없어 비교를 건너뜀: ${GW_ROOM_GROUND}`
      console.warn(reason)
      return context.skip(reason)
    }
    for (const [cols, rows, seed] of [[16, 10, 1], [40, 40, 2], [1, 1, 3], [3, 7, 4]] as const) {
      const map = randomMap(cols, rows, seed)
      const drawn = await gwPieces(map)
      const ours = Array.from({ length: rows + 1 }, (_, y) => Array.from({ length: cols + 1 }, (_, x) => testMapPiece(map, x, y)))
      expect(ours).toEqual(drawn)
    }
    // All 16 numbers come up in the 16 × 10 map, so every corner bit is compared.
    expect(new Set((await gwPieces(randomMap(16, 10, 1))).flat()).size).toBe(16)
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

  // vitest.config.ts finds a Python with Pillow and NumPy (or stops), so this always runs.
  it('python tileset_geometry.mask_at과 tile_shape와 같다', () => {
    const map = randomMap(40, 40, 11)
    // Pad by one repeated edge cell: python reads cells (x..x+1, y..y+1) of the island, outside empty.
    const padded = Array.from({ length: map.rows + 2 }, (_, y) => Array.from({ length: map.cols + 2 }, (_, x) =>
      map.cells[Math.min(map.rows - 1, Math.max(0, y - 1)) * map.cols + Math.min(map.cols - 1, Math.max(0, x - 1))]).join(''))
    const out = execFileSync(pythonPath, ['-c', `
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
      const saved = await saveTestMap(lib.root, asset.meta.assetId, painted, first.map)
      expect(saved.revision).toBe(1)
      expect(JSON.parse(await readFile(join(asset.dir, TEST_MAP_FILE), 'utf8')).cells.slice(0, 4)).toBe('1110')
      await expect(saveTestMap(lib.root, asset.meta.assetId, painted, first.map)).rejects.toThrow('다른 곳에서 바뀌었습니다')
      await expect(saveTestMap(lib.root, asset.meta.assetId, saved, { ...first.map, revision: saved.revision })).rejects.toThrow('다른 곳에서 바뀌었습니다')
      const twice = await Promise.allSettled([[3], [4]].map((cells) => saveTestMap(lib.root, asset.meta.assetId, testMapChanged(saved, testMapWith(saved, cells, 1)), saved)))
      expect(twice.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(JSON.parse(await readFile(join(asset.dir, TEST_MAP_FILE), 'utf8')).revision).toBe(2)
      await expect(saveTestMap(lib.root, asset.meta.assetId, { ...saved, cells: 'x' }, saved)).rejects.toThrow()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

it('같은 파일의 두 독립 대기열은 판 읽기부터 쓰기까지 겹치지 않는다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aixel-map-lock-'))
  try {
    // Different keys for the same file bypass the process-local queue, just like two apps.
    let revision = 0
    const write = (path: string) => inTurn(path, async () => {
      const seen = revision
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (seen !== 0) return false
      revision++
      return true
    })
    const replies = await Promise.all([write(join(dir, TEST_MAP_FILE)), write(`${dir}/./${TEST_MAP_FILE}`)])
    expect(replies.filter(Boolean)).toHaveLength(1)
    expect(revision).toBe(1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('종료된 앱의 잠금과 오래된 빈 잠금은 다음 저장이 회수한다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aixel-map-orphan-'))
  try {
    const file = join(dir, TEST_MAP_FILE)
    const lock = `${file}.lock`
    const pid = execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }).trim()
    await mkdir(join(lock, `${pid}-${randomUUID()}`), { recursive: true })
    await inTurn(file, async () => undefined)
    expect(existsSync(lock)).toBe(false)
    await mkdir(lock)
    await utimes(lock, new Date(0), new Date(0))
    await inTurn(file, async () => undefined)
    expect(existsSync(lock)).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
