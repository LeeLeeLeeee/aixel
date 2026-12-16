import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  brushCount, edgeAnchorRange, edgeBand, edgeBandWidth, edgeFileProblem, edgeLocked, edgePiecePixels, edgeSeams, edgeShape,
  legacyShape, proposedEdge, type EdgeGrid, type TileEdgeValues
} from '../../src/shared/tileEdgeShape'
import { testMapShape } from '../../src/shared/tileTestMap'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createLibrary } from '../../src/core/library'
import { createKindAsset } from '../../src/core/stages/kinds'
import { readTestMap } from '../../src/core/kinds/tileTestMap'
import { EDGE_SHAPE_FILE, readEdgeShape, saveEdgeShape } from '../../src/core/kinds/tileEdgeShape'

const pythonPath = process.env.AIXEL_TEST_PYTHON as string

const flat = (size: number): EdgeGrid => ({ width: size, height: size, quarter: false })
const bits = (shape: Uint8Array) => Array.from(shape).join('')

/** A brush on piece 6 (오른쪽이 위 재질): the boundary pushed into the lower side, over locked pixels too (they stay). */
function pushBrush(size: number): string {
  return Array.from({ length: size * size }, (_, i) => {
    const x = i % size, y = Math.floor(i / size)
    return (x - size * 0.6) ** 2 / (size * 0.9) + (y - size * 0.47) ** 2 / (size * 0.55) <= 1 ? '1' : (x === 2 && y === 3 ? '0' : '.')
  }).join('')
}

const CASES: { size: number; quarter: boolean; values: TileEdgeValues; brush?: Record<string, string> }[] = [
  { size: 32, quarter: false, values: proposedEdge(32) },
  { size: 32, quarter: false, values: { anchor: 11, wobble: 80, round: 90, jag: 55, line: 2, dark: 55, seed: 7 }, brush: { 6: pushBrush(32) } },
  { size: 16, quarter: false, values: { anchor: 4, wobble: 100, round: 0, jag: 100, line: 1, dark: 45, seed: 12 } },
  { size: 24, quarter: false, values: { anchor: 19, wobble: 30, round: 100, jag: 0, line: 0, dark: 0, seed: 999 } },
  { size: 48, quarter: false, values: { anchor: 20, wobble: 65, round: 40, jag: 70, line: 1, dark: 45, seed: 5 }, brush: { 9: pushBrush(48) } },
  { size: 32, quarter: true, values: { anchor: 12, wobble: 70, round: 60, jag: 50, line: 1, dark: 45, seed: 4 } }
]

describe('W83 E1 경계 모양 계산', () => {
  it('값이 없으면 지금 모양(쌍선형 0.5)과 같다', () => {
    for (const size of [16, 32]) for (let m = 0; m < 16; m++) {
      expect(bits(testMapShape(m, size))).toBe(bits(legacyShape(m, flat(size))))
      expect(bits(edgeShape(m, flat(size), null))).toBe(bits(legacyShape(m, flat(size))))
    }
  })

  // vitest.config.ts finds a Python with Pillow and NumPy (or stops), so this always runs.
  it('python tile_shape(경계 모양 값)과 픽셀까지 같다 · 여러 값, 여러 크기, 붓 고침, 쿼터뷰', () => {
    const out = execFileSync(pythonPath, ['-c', `
import json, sys
from kinds_tileset import tile_shape
cases = json.loads(sys.argv[1])
rows = []
for case in cases:
    settings = {"tileSize": case["size"], "view": "quarter" if case["quarter"] else "top-down", "layout": 16,
                "edge": dict(case["values"], brush=case.get("brush") or {})}
    rows.append([''.join('1' if v else '0' for v in tile_shape(m, settings)[0].ravel()) for m in range(16)])
print(json.dumps(rows))
`, JSON.stringify(CASES)], { env: { ...process.env, PYTHONPATH: join(process.cwd(), 'python') }, encoding: 'utf8' })
    const rows = JSON.parse(out) as string[][]
    CASES.forEach((c, i) => {
      const grid = { width: c.size, height: c.quarter ? Math.ceil(c.size / 2) : c.size, quarter: c.quarter }
      for (let m = 0; m < 16; m++) expect(bits(edgeShape(m, grid, c.values, c.brush?.[String(m)])), `case ${i} piece ${m}`).toBe(rows[i][m])
    })
  })

  it('맞닿는 128쌍의 바깥 줄 · 재질 · 투명도 · 테두리 어긋남 0 (고정점이 가운데가 아닐 때, 붓 고침 포함)', () => {
    for (const c of CASES.filter(({ quarter }) => !quarter)) {
      const grid = flat(c.size)
      const shapes = Array.from({ length: 16 }, (_, m) => edgeShape(m, grid, c.values, c.brush?.[String(m)]))
      const upper = { color: [0xff, 0xce, 0x73] as [number, number, number] }
      const lower = { width: 3, height: 3, data: Uint8ClampedArray.from({ length: 36 }, (_, i) => (i % 4 === 3 ? 255 : (i * 37) % 256)) }
      const pictures = shapes.map((shape, m) => edgePiecePixels(shape, grid, upper, lower, c.values.line, c.values.dark, { mask: m, anchor: c.values.anchor }))
      const bases = shapes.map((shape) => edgePiecePixels(shape, grid, upper, lower, 0, 0))
      expect(edgeSeams(shapes, c.size, pictures, bases)).toEqual({ pairs: 128, material: 0, alpha: 0, deco: 0 })
    }
  })

  it('바깥 줄의 테두리는 변의 두 귀퉁이와 고정점만으로: 경계가 변을 지나는 점 옆 굵기만큼, 귀퉁이 픽셀은 빼고', () => {
    const grid = flat(32)
    const values = { ...proposedEdge(32), anchor: 11, line: 2 as const, dark: 100 }
    const shape = edgeShape(1 | 8, grid, values) // 왼쪽 위 재질: 위 · 아래 변을 왼쪽에서 11 px에 지남
    const upper = { color: [255, 206, 115] as [number, number, number] }, lower = { color: [67, 133, 117] as [number, number, number] }
    const pic = edgePiecePixels(shape, grid, upper, lower, 2, 100, { mask: 1 | 8, anchor: 11 })
    const darkAt = (x: number, y: number) => pic[(y * 32 + x) * 4] === 0x64
    expect([8, 9, 10, 11].map((x) => darkAt(x, 0))).toEqual([false, true, true, false])
    expect([8, 9, 10, 11].map((x) => darkAt(x, 31))).toEqual([false, true, true, false])
    expect(darkAt(0, 0)).toBe(false)
    // Without the ring the outer row stays plain, as before.
    const old = edgePiecePixels(shape, grid, upper, lower, 2, 100)
    expect(old[(0 * 32 + 10) * 4]).toBe(255)
  })

  it('고정점은 위 재질 귀퉁이에서 잰다: 바깥 줄의 위 재질 픽셀 수가 고정점과 같다', () => {
    const values = { ...proposedEdge(32), anchor: 11 }
    // 1: only 왼위 is upper. Top row: 11 upper pixels from the left; left column: 11 from the top.
    const one = edgeShape(1, flat(32), values)
    expect(Array.from(one.slice(0, 32)).filter(Boolean)).toHaveLength(11)
    expect(one[10]).toBe(1)
    expect(one[11]).toBe(0)
    // 2: only 오위 is upper. Top row: 11 upper pixels from the right.
    const two = edgeShape(2, flat(32), values)
    expect(two[31]).toBe(1)
    expect(two[21]).toBe(1)
    expect(two[20]).toBe(0)
  })

  it('경계 없는 두 조각과 잠김: 0 · 15는 다 잠기고, 나머지는 바깥 줄과 고정점 근처 min(4 px, 조각/8)', () => {
    expect(edgeLocked(0, flat(32), 16).every(Boolean)).toBe(true)
    expect(edgeLocked(15, flat(32), 16).every(Boolean)).toBe(true)
    const lock = edgeLocked(1 | 8, flat(32), 11) // 왼쪽 위 재질: 위 · 아래 변에 고정점(왼쪽에서 11 px)
    expect(lock[0]).toBe(1)
    expect(lock[16 * 32 + 16]).toBe(0)
    expect(lock[3 * 32 + 10]).toBe(1) // (10, 3): within 4 px of (10.5, 0)
    expect(lock[4 * 32 + 10]).toBe(0)
    expect(edgeLocked(1 | 8, flat(16), 8)[3 * 16 + 7]).toBe(0) // 16 px: radius 2
    // A brush on a locked pixel or on piece 0 changes nothing.
    const brush = '1'.repeat(32 * 32)
    expect(bits(edgeShape(0, flat(32), proposedEdge(32), brush))).toBe('0'.repeat(1024))
    const brushed = edgeShape(1 | 8, flat(32), proposedEdge(32), brush)
    expect(brushed[31]).toBe(0) // the top row's right end stays lower
  })

  it('허용 띠 폭과 띠: 32 px 3, 16 px 이하 2, 64 px 6', () => {
    expect([edgeBandWidth(16), edgeBandWidth(12), edgeBandWidth(32), edgeBandWidth(64)]).toEqual([2, 2, 3, 6])
    const shape = edgeShape(1 | 8, flat(32), { ...proposedEdge(32), wobble: 0, jag: 0 })
    const band = edgeBand(shape, 32, 32, 3)
    const row = Array.from(band.slice(16 * 32, 17 * 32))
    expect(row.filter(Boolean)).toHaveLength(6)
  })

  it('고정점 범위는 조각 폭의 20~80%, 파일 검사', () => {
    expect(edgeAnchorRange(32)).toEqual([6, 26])
    expect(edgeAnchorRange(16)).toEqual([3, 13])
    const file = { schemaVersion: 1, revision: 0, values: proposedEdge(32), brush: { 6: pushBrush(32) } }
    expect(edgeFileProblem(file, flat(32))).toBeNull()
    expect(edgeFileProblem({ ...file, values: { ...file.values, anchor: 27 } }, flat(32))).toMatch('고정점')
    expect(edgeFileProblem({ ...file, brush: { 0: pushBrush(32) } }, flat(32))).toMatch('조각')
    expect(edgeFileProblem({ ...file, brush: { 6: 'x' } }, flat(32))).toMatch('크기')
    expect(brushCount(pushBrush(32))).toBeGreaterThan(0)
  })
})

describe('W83 E1 경계 모양 · 저장과 맵 칠하기', () => {
  it('저장하면 다시 읽어도 그대로이고, 맵 칠하기의 맵도 그 모양을 받는다 · 옛 판에서 온 저장은 거절', async () => {
    registerBuiltinMethods()
    const dir = await mkdtemp(join(tmpdir(), 'aixel-edge-'))
    try {
      const lib = await createLibrary(join(dir, 'lib'), '시험')
      const { asset } = await createKindAsset({ root: lib.root, name: '모래길', request: '모래길', gameId: null,
        settings: { kind: 'tileset', tileset: { tileSize: 32, view: 'top-down', layout: 16,
          upper: { source: 'words', description: '마른 모래' }, lower: { source: 'words', description: '짧은 풀' } } } })
      const id = asset.meta.assetId
      expect((await readEdgeShape(lib.root, id))?.file).toBeNull()
      expect((await readTestMap(lib.root, id))?.edge).toBeNull()
      const values = { ...proposedEdge(32), anchor: 11, wobble: 80 }
      const brush = { 6: pushBrush(32) }
      const saved = await saveEdgeShape(lib.root, id, { schemaVersion: 1, revision: 0, values, brush })
      expect(saved.revision).toBe(1)
      expect((await readEdgeShape(lib.root, id))?.file).toEqual(saved)
      expect((await readTestMap(lib.root, id))?.edge).toEqual({ values, brush })
      await expect(saveEdgeShape(lib.root, id, { schemaVersion: 1, revision: 0, values, brush })).rejects.toThrow('다른 곳에서 바뀌었습니다')
      expect(JSON.parse(await readFile(join(asset.dir, EDGE_SHAPE_FILE), 'utf8')).values.anchor).toBe(11)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
