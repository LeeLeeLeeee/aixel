import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import legacyMain from '../fixtures/w83-legacy-edge-main.json'
import {
  AIR_EDGE_PAINT, EDGE_DARK, EDGE_SIDE_DEFAULTS, edgeSidePixels, brushCount, edgeAllowedBand, edgeAnchorRange, edgeBand, edgeBandWidth, edgeFileProblem, edgeLocked, edgePiecePixels, edgeShape,
  edgeRingRim, proposedEdge, withEdgeSideDefaults, type EdgeGrid, type TileEdgeValues
} from '../../src/shared/tileEdgeShape'
import { testMapShape } from '../../src/shared/tileTestMap'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createLibrary } from '../../src/core/library'
import { createKindAsset } from '../../src/core/stages/kinds'
import { readTestMap } from '../../src/core/kinds/tileTestMap'
import { EDGE_SHAPE_FILE, readEdgeShape, removeEdgeShape, saveEdgeShape } from '../../src/core/kinds/tileEdgeShape'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON as string

const flat = (size: number): EdgeGrid => ({ width: size, height: size, quarter: false })
const bits = (shape: Uint8Array) => Array.from(shape).join('')
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const runPython = (script: string, args: unknown): string => execFileSync(pythonPath, ['-c', script, JSON.stringify(args)], {
  env: { ...process.env, PYTHONPATH: join(process.cwd(), 'python') }, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024
})

/**
 * Every pair of pieces that can touch (p's right side = q's left side, p's bottom = q's top: 64 + 64), and the pixels of
 * the shared rows that differ: `shapes` by material, `pictures` (RGBA) by alpha and by decoration (a picture pixel that
 * differs from `bases`, the same piece painted with no 테두리).
 */
function edgeSeams(shapes: Uint8Array[], size: number, pictures?: Uint8ClampedArray[], bases?: Uint8ClampedArray[]): { pairs: number; material: number; alpha: number; deco: number } {
  const T = size
  const corners = (mask: number) => [mask & 1, mask & 2, mask & 4, mask & 8].map(Boolean)
  const out = { pairs: 0, material: 0, alpha: 0, deco: 0 }
  const deco = pictures && bases ? pictures.map((pic, m) => Uint8Array.from({ length: T * T }, (_, i) =>
    [0, 1, 2, 3].some((c) => pic[i * 4 + c] !== bases[m][i * 4 + c]) ? 1 : 0)) : null
  for (let p = 0; p < 16; p++) for (let q = 0; q < 16; q++) {
    const [, ptr, pbr, pbl] = corners(p), [qtl, qtr, , qbl] = corners(q)
    const pairs: [number, number][][] = []
    if (ptr === qtl && pbr === qbl) pairs.push(Array.from({ length: T }, (_, y) => [y * T + T - 1, y * T]))
    if (pbl === qtl && pbr === qtr) pairs.push(Array.from({ length: T }, (_, x) => [(T - 1) * T + x, x]))
    for (const pixels of pairs) {
      out.pairs++
      for (const [a, b] of pixels) {
        if (shapes[p][a] !== shapes[q][b]) out.material++
        if (pictures && pictures[p][a * 4 + 3] !== pictures[q][b * 4 + 3]) out.alpha++
        if (deco && deco[p][a] !== deco[q][b]) out.deco++
      }
    }
  }
  return out
}

/** A brush on piece 6 (오른쪽이 위 재질): the boundary pushed into the lower side, over locked pixels too (they stay). */
function pushBrush(size: number): string {
  return Array.from({ length: size * size }, (_, i) => {
    const x = i % size, y = Math.floor(i / size)
    return (x - size * 0.6) ** 2 / (size * 0.9) + (y - size * 0.47) ** 2 / (size * 0.55) <= 1 ? '1' : (x === 2 && y === 3 ? '0' : '.')
  }).join('')
}

const CASES: { size: number; quarter: boolean; values: TileEdgeValues; brush?: Record<string, string> }[] = [
  { size: 32, quarter: false, values: proposedEdge(32) },
  { size: 32, quarter: false, values: { ...proposedEdge(32), anchor: 6, wobble: 100, round: 0, jag: 100 }, brush: { 6: pushBrush(32) } },
  { size: 32, quarter: false, values: { ...proposedEdge(32), anchor: 26, wobble: 0, round: 100, jag: 0 }, brush: { 6: pushBrush(32), 10: pushBrush(32) } },
  { size: 11, quarter: false, values: { ...proposedEdge(11), anchor: 8, wobble: 100, round: 100, jag: 100 }, brush: { 6: pushBrush(11) } },
  { size: 31, quarter: true, values: { ...proposedEdge(31), anchor: 7, wobble: 100, round: 0, jag: 100 } },
  { size: 32, quarter: false, values: { anchor: 11, wobble: 80, round: 90, jag: 55, line: 2, dark: 55, seed: 7 }, brush: { 6: pushBrush(32) } },
  { size: 16, quarter: false, values: { anchor: 4, wobble: 100, round: 0, jag: 100, line: 1, dark: 45, seed: 12 } },
  { size: 24, quarter: false, values: { anchor: 19, wobble: 30, round: 100, jag: 0, line: 0, dark: 0, seed: 999 } },
  { size: 48, quarter: false, values: { anchor: 20, wobble: 65, round: 40, jag: 70, line: 1, dark: 45, seed: 5 }, brush: { 9: pushBrush(48) } },
  { size: 32, quarter: true, values: { anchor: 12, wobble: 70, round: 60, jag: 50, line: 1, dark: 45, seed: 4 } }
]

describe('W83 E1 경계 모양 계산', () => {
  it('경계 값 없는 조각, 9개 검사 영역과 검사 결과가 main의 고정 결과와 같다', () => {
    const settings = legacyMain.cases.map((c) => c.settings)
    const actual = JSON.parse(runPython(`
from hashlib import sha256
import json, sys
from pathlib import Path
from tempfile import TemporaryDirectory
import numpy as np
from kinds_tileset import masks_check, tile_shape
from tileset_geometry import entries, tile_mask

def digest(parts):
    return sha256(np.array(parts, dtype=np.uint8).tobytes()).hexdigest()

cases = []
for settings in json.loads(sys.argv[1]):
    results = [tile_shape(m, settings) for m in range(16)]
    face = tile_mask(settings)
    lower = np.where(face[..., None], [67, 133, 117, 255], 0).astype(np.uint8)
    upper = np.where(face[..., None], [255, 206, 115, 255], 0).astype(np.uint8)
    tiles = [np.where(results[e["bitmask"]][0][..., None], upper, lower) for e in entries(settings)]
    with TemporaryDirectory() as folder:
        good = masks_check(tiles, lower, settings, Path(folder))
        tiles[9] = upper
        failures = []
        bad = masks_check(tiles, lower, settings, Path(folder), failures)
    cases.append(dict(settings=settings, shapesSha256=digest([shape for shape, _ in results]),
                      regionsSha256=digest([regions for _, regions in results]), good=good, bad=bad,
                      failureSpansSha256=sha256(json.dumps(failures, separators=(',', ':')).encode()).hexdigest()))
print(json.dumps(cases))
`, settings))
    expect(actual).toEqual(legacyMain.cases)
    for (const { settings: { tileSize: w, view }, shapesSha256 } of legacyMain.cases) {
      const quarter = view === 'quarter'
      const grid = { width: w, height: quarter ? Math.ceil(w / 2) : w, quarter }
      const shapes = Array.from({ length: 16 }, (_, m) => edgeShape(m, grid, null))
      expect(sha256(Buffer.concat(shapes))).toBe(shapesSha256)
      if (!quarter) expect(sha256(Buffer.concat(shapes.map((_, m) => testMapShape(m, w))))).toBe(shapesSha256)
    }
  })

  it('Python·TS 모양과 허용 띠가 픽셀까지 같다 · 홀수 폭, 16px 미만, 고정점 양 끝, 극단값과 붓', () => {
    const out = runPython(`
import json, sys
from kinds_tileset import tile_shape
from tile_edge import band_width, edge_band, edge_allowed_band

def bits(pixels):
    return ''.join('1' if v else '0' for v in pixels.ravel())

rows = []
for case in json.loads(sys.argv[1]):
    settings = {"tileSize": case["size"], "view": "quarter" if case["quarter"] else "top-down", "layout": 16,
                "edge": dict(case["values"], brush=case.get("brush") or {})}
    k = band_width(case["size"])
    shapes = [tile_shape(m, settings)[0] for m in range(16)]
    rows.append([k, [[bits(s), bits(edge_band(s, k)), bits(edge_allowed_band(s, k))] for s in shapes]])
print(json.dumps(rows))
`, CASES)
    const rows = JSON.parse(out) as [number, string[][]][]
    CASES.forEach((c, i) => {
      const width = c.size, height = c.quarter ? Math.ceil(width / 2) : width
      const k = edgeBandWidth(width)
      expect(k).toBe(rows[i][0])
      for (let m = 0; m < 16; m++) {
        const shape = edgeShape(m, { width, height, quarter: c.quarter }, c.values, c.brush?.[String(m)])
        const raw = edgeBand(shape, width, height, k)
        const allowed = edgeAllowedBand(shape, width, height, k)
        expect([bits(shape), bits(raw), bits(allowed)], `case ${i} piece ${m}`).toEqual(rows[i][1][m])
      }
    })
  })

  it('쿼터뷰 조각은 Python 마름모 안만 칠하고 바깥 RGBA는 0이다', () => {
    const sizes = [11, 31, 32, 33]
    const faces = JSON.parse(runPython(`
import json, sys
from tileset_geometry import tile_mask
print(json.dumps([tile_mask({"tileSize": size, "view": "quarter", "layout": 16}).ravel().astype(int).tolist()
                  for size in json.loads(sys.argv[1])]))
`, sizes)) as number[][]
    for (const [i, width] of sizes.entries()) {
      const grid = { width, height: Math.ceil(width / 2), quarter: true }
      for (let mask = 0; mask < 16; mask++) {
        const shape = edgeShape(mask, grid, proposedEdge(width))
        const rgba = edgePiecePixels(shape, grid, { color: [255, 206, 115] }, { color: [67, 133, 117] }, 2, 75)
        for (let p = 0; p < shape.length; p++) {
          expect(rgba[p * 4 + 3]).toBe(faces[i][p] * 255)
          if (!faces[i][p]) expect(rgba.slice(p * 4, p * 4 + 4)).toEqual(new Uint8ClampedArray(4))
        }
      }
    }
  })

  it('맞닿는 128쌍의 바깥 줄 · 재질 · 투명도 · 테두리 어긋남 0 (고정점이 가운데가 아닐 때, 붓 고침 포함)', () => {
    for (const c of CASES.filter(({ quarter }) => !quarter)) {
      const grid = flat(c.size)
      const shapes = Array.from({ length: 16 }, (_, m) => edgeShape(m, grid, c.values, c.brush?.[String(m)]))
      const upper = { color: [0xff, 0xce, 0x73] as [number, number, number] }
      const lower = c.size === 48 ? AIR_EDGE_PAINT : { color: [67, 133, 117] as [number, number, number] }
      const pictures = shapes.map((shape, m) => edgePiecePixels(shape, grid, upper, lower, c.values.line, c.values.dark, { mask: m, anchor: c.values.anchor }))
      const bases = shapes.map((shape) => edgePiecePixels(shape, grid, upper, lower, 0, 0))
      expect(edgeSeams(shapes, c.size, pictures, bases)).toEqual({ pairs: 128, material: 0, alpha: 0, deco: 0 })
      const k = c.values.dark / 100
      const mixed = upper.color.map((ch, i) => Math.floor(ch * (1 - k) + EDGE_DARK[i] * k))
      for (const [mask, rgba] of pictures.entries()) {
        const rim = edgeRingRim(mask, c.size, c.values.anchor, c.values.line)
        for (let i = 0; i < rim.length; i++) {
          const x = i % c.size, y = Math.floor(i / c.size)
          if (x !== 0 && y !== 0 && x !== c.size - 1 && y !== c.size - 1) continue
          const expected = rim[i] ? [...mixed, 255] : Array.from(bases[mask].slice(i * 4, i * 4 + 4))
          expect(Array.from(rgba.slice(i * 4, i * 4 + 4))).toEqual(expected)
        }
      }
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
    expect([edgeBandWidth(16), edgeBandWidth(12), edgeBandWidth(32), edgeBandWidth(48), edgeBandWidth(64)]).toEqual([2, 2, 3, 5, 6])
    const shape = edgeShape(1 | 8, flat(32), { ...proposedEdge(32), wobble: 0, jag: 0 })
    const band = edgeBand(shape, 32, 32, 3)
    const allowed = edgeAllowedBand(shape, 32, 32, 3)
    expect(band.slice(0, 32).filter(Boolean)).toHaveLength(6)
    expect(allowed.slice(0, 32).some(Boolean)).toBe(false)
    expect(allowed.slice(-32).some(Boolean)).toBe(false)
    expect(allowed.slice(16 * 32, 17 * 32).filter(Boolean)).toHaveLength(6)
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
      const saved = await saveEdgeShape(lib.root, id, { schemaVersion: 1, revision: 0, values, brush }, null)
      expect(saved.revision).toBe(1)
      expect((await readEdgeShape(lib.root, id))?.file).toEqual(saved)
      expect((await readTestMap(lib.root, id))?.edge).toEqual({ values, brush })
      await expect(saveEdgeShape(lib.root, id, { schemaVersion: 1, revision: 0, values, brush }, null)).rejects.toThrow('다른 곳에서 바뀌었습니다')
      await expect(removeEdgeShape(lib.root, id, 0, null)).rejects.toThrow('다른 곳에서 바뀌었습니다')
      expect(JSON.parse(await readFile(join(asset.dir, EDGE_SHAPE_FILE), 'utf8')).values.anchor).toBe(11)
      await removeEdgeShape(lib.root, id, saved.revision, saved)
      expect((await readEdgeShape(lib.root, id))?.file).toBeNull()
      expect((await readTestMap(lib.root, id))?.edge).toBeNull()
      const redone = await saveEdgeShape(lib.root, id, { ...saved, revision: 0 }, null)
      expect(redone).toEqual(saved)
      // Removing and re-creating a shape reuses revision 1. A window still showing the old 1 may neither edit nor remove it.
      await removeEdgeShape(lib.root, id, redone.revision, redone)
      const other = await saveEdgeShape(lib.root, id, { ...saved, revision: 0, values: { ...values, round: 42 } }, null)
      expect(other.revision).toBe(saved.revision)
      // Old IPC callers that omit the base must not replace or remove the new revision 1.
      await expect(Reflect.apply(saveEdgeShape, null, [lib.root, id, saved])).rejects.toThrow('다른 곳에서 바뀌었습니다')
      await expect(Reflect.apply(removeEdgeShape, null, [lib.root, id, saved.revision])).rejects.toThrow('다른 곳에서 바뀌었습니다')
      await expect(saveEdgeShape(lib.root, id, saved, saved)).rejects.toThrow('다른 곳에서 바뀌었습니다')
      await expect(removeEdgeShape(lib.root, id, saved.revision, saved)).rejects.toThrow('다른 곳에서 바뀌었습니다')
      expect((await readEdgeShape(lib.root, id))?.file).toEqual(other)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

/** SHA-256 of each case's 16 pictures, fixed when the TS and Python painters gave the same pixels. */
const SIDE_PICTURES = [
  'addef86c0cf06a8f3b13da857b1199dd74b47a49dce819870826cb8815017e49',
  'bf1ec966cf7cd5cba9f72d3b1753243c6287724e9a0a763a5c236615449f6999',
  '4379134ff5a66e263083367ec0b3e24415e3f60b1a60e8dac7e894f8e159a468',
  '56f97890e70329bcd76e62a14da848fe24bfc24d85367797746e55e8eb31334f',
  '3c49f3584d6b45a29afb2ec30a0067ba2d93df87325b3568ea29a1eedb6fb5e0',
  '5a71429a06c35ab62710144c325ad1c773a386d88486378bc426e71ddcd2b7f3',
  'eb3a90c3cffc96e90c823e3961e4d0b65ec26cb25a3e65f1880d4ec8f0785379',
  '00aca017019048ee6b38520b646bfb2f0b90b210312ce94ee09304290de5bccc'
]

describe('W83 E3 옆뷰와 빈 곳', () => {
  it('그린 옆면이 고정한 그림과 같고, 브러시 고침을 포함해 맞닿는 128쌍의 바깥 줄이 같다', () => {
    const cases = CASES.filter(({ quarter }) => !quarter).map((c, i) => ({
      ...c, side: i % 2 ? { cap: 8, capColor: null, drape: 100, brightness: 24 }
        : withEdgeSideDefaults(c.values, true, i === 0 ? [] : ['#333333', '#88bb80']).side!
    }))
    for (const [index, { size, values, side, brush }] of cases.entries()) {
      const grid = flat(size)
      const shapes = Array.from({ length: 16 }, (_, mask) => edgeShape(mask, grid, values, brush?.[String(mask)]))
      const bases = shapes.map((shape) => edgePiecePixels(shape, grid, { color: [255, 206, 115] }, AIR_EDGE_PAINT, 0, 0))
      const pictures = shapes.map((shape, mask) => {
        expect(edgeSidePixels(bases[mask], shape, grid, undefined)).toBe(bases[mask])
        return edgeSidePixels(bases[mask], shape, grid, side)
      })
      expect(sha256(Buffer.concat(pictures.map((picture) => Buffer.from(picture))))).toBe(SIDE_PICTURES[index])
      expect(edgeSeams(shapes, size, pictures, bases)).toEqual({ pairs: 128, material: 0, alpha: 0, deco: 0 })

      const row = (mask: number, y: number) => Buffer.from(pictures[mask].slice(y * size * 4, (y + 1) * size * 4)).toString('hex')
      const column = (mask: number, x: number) => pictures[mask].filter((_, i) => Math.floor(i / 4) % size === x).join(',')
      for (let p = 0; p < 16; p++) for (let q = 0; q < 16; q++) {
        if (!!(p & 2) === !!(q & 1) && !!(p & 4) === !!(q & 8)) expect(column(p, size - 1)).toBe(column(q, 0))
        if (!!(p & 8) === !!(q & 1) && !!(p & 4) === !!(q & 2)) expect(row(p, size - 1)).toBe(row(q, 0))
      }
    }
  })

  it('윗면, 밑면, 옆면에 해당하는 설정을 적용하고 뿌리는 허용 띠 안에 그린다', () => {
    const grid = flat(16)
    const straight = { ...proposedEdge(16), wobble: 0, round: 100, jag: 0 }
    const shape = (mask: number) => edgeShape(mask, grid, straight)
    const base = (mask: number) => edgePiecePixels(shape(mask), grid, { color: [255, 206, 115] }, AIR_EDGE_PAINT, 0, 0)
    const paint = (mask: number) => edgeSidePixels(base(mask), shape(mask), grid, { ...EDGE_SIDE_DEFAULTS, drape: 100 })
    const pixel = (image: Uint8ClampedArray, x: number, y: number) => Array.from(image.slice((16 * y + x) * 4, (16 * y + x + 1) * 4))
    expect(pixel(paint(12), 8, 8)).toEqual([134, 191, 129, 255])
    expect(pixel(paint(3), 4, 7)).toEqual([100, 49, 73, 255])
    expect(pixel(paint(3), 4, 8)).toEqual([100, 49, 73, 255])
    expect(pixel(paint(6), 8, 8)).toEqual([165, 133, 74, 255])
    expect(paint(0)).toEqual(base(0))
    expect(paint(15)).toEqual(base(15))
    for (let mask = 0; mask < 16; mask++) {
      const band = edgeBand(shape(mask), 16, 16, edgeBandWidth(16))
      const alpha = paint(mask).filter((_, i) => i % 4 === 3)
      expect(alpha.every((value, i) => !value || shape(mask)[i] || band[i])).toBe(true)
    }
  })

  it('1:1과 2:1 비탈의 픽셀 색은 기울기의 비율대로 섞인다', () => {
    const slopes = [1, 2]
    const expected = [[149, 162, 101, 255], [155, 152, 92, 255]]
    const grid = flat(16)
    const actual = slopes.map((slope) => {
      const shape = Uint8Array.from({ length: 16 * 16 }, (_, i) => Number(Math.floor(i / 16) >= slope * (i % 16)))
      const base = edgePiecePixels(shape, grid, { color: [255, 206, 115] }, AIR_EDGE_PAINT, 0, 0)
      const pixel = (4 * 16 + 4 / slope) * 4
      return Array.from(edgeSidePixels(base, shape, grid, EDGE_SIDE_DEFAULTS).slice(pixel, pixel + 4))
    })
    expect(actual).toEqual(expected)
  })

  it('빈 곳 혼합 견본을 픽셀에 맞추고 조각 PNG에서 의도한 투명 픽셀과 구멍을 구분한다', () => {
    expect(runPython(`
import numpy as np
from pathlib import Path
from tempfile import TemporaryDirectory
from kinds_tileset import assemble, check_tiles, load_rgba, save, start, tile_interior, tile_shape
from tile_fit import fit
from tileset_geometry import alpha_check, entries, patch_positions, sample_canvas, tile_mask

colors = ["#ffce73"]
review = lambda *_: None
for view in ("side", "top-down", "quarter"):
    for layout in (16, 47):
        for size in ((16,) if view == "quarter" else (16, 18)):
            settings = {"tileSize": size, "view": view, "layout": layout, "variantPatch": layout == 47,
                        "lower": {"source": "empty"}}
            face = tile_mask(settings)
            solid = np.where(face[..., None], [255, 206, 115, 255], 0).astype(np.uint8)
            empty = np.zeros_like(solid)
            masks = [entry["bitmask"] for entry in entries(settings)]
            shapes = [tile_shape(mask, settings) for mask in masks]
            tiles = [np.where(shape[..., None], solid, 0) for shape, _ in shapes]
            painted = assemble(tiles, empty, settings)
            width, height = sample_canvas(settings)
            sample = np.zeros((height, width, 4), dtype=np.uint8)
            sample[:painted.shape[0], :painted.shape[1]] = painted
            h, w = face.shape
            for x, y in patch_positions(settings):
                sample[y:y + h, x:x + w][face] = solid[face]
            assert alpha_check(sample, settings)["ok"], (view, layout, size)
            no_patch = {**settings, "variantPatch": False}
            assert not alpha_check(assemble([solid] * layout, solid, no_patch), no_patch)["ok"]

            if view != "quarter":
                fitted = fit("tileset", sample, settings, colors)
                assert fitted["ok"], fitted
                sample = fitted["placed"]
                # A one-pixel hole in the solid tile already fails the sample alpha check.
                broken_tiles = tiles.copy()
                broken_tiles[-1] = solid.copy()
                broken_tiles[-1][h // 2, w // 2] = 0
                broken = assemble(broken_tiles, empty, settings)
                assert not alpha_check(broken, no_patch)["ok"]

            spec = {"tileset": settings, "criteria": {"palette": {"colors": colors}}}
            with TemporaryDirectory() as folder:
                path = Path(folder)
                save(sample, path / "picture.png")
                # Quarter view enters here with the logical sample until E2 updates fit.
                checks, _ = start(path, spec, {}, review)
                assert all(row["ok"] for row in checks), (view, layout, size, checks)
                index = masks.index(5)
                png = path / "out" / "sheet" / f"{index}.png"
                rgba = load_rgba(png)
                expected, regions = shapes[index]
                # Quarter-view contact pixels can be harmonized when the pieces are cut.
                area = tile_interior(settings) if view == "quarter" else face
                assert (area & expected).any() and (area & ~expected).any(), (view, layout, size)
                assert np.array_equal(rgba[area, 3], expected[area] * 255), (view, layout, size)
                assert not rgba[~face, 3].any(), (view, layout, size)
                checks, _ = check_tiles(path / "out", spec, {}, review)
                assert all(row["ok"] for row in checks), checks

                hole = max((region for region in regions if region.any() and expected[region].all()),
                           key=np.count_nonzero)
                rgba[hole] = 0
                save(rgba, png)
                checks, _ = check_tiles(path / "out", spec, {}, review)
                rows = {row["id"]: row for row in checks}
                assert rows["alpha"]["ok"] and not rows["masks"]["ok"], rows
                assert rows["masks"]["text"].endswith(f"타일 {index + 1}"), rows["masks"]
print("ok")
`, null).trim()).toBe('ok')
  })

  it('옛 옆뷰에서 하늘로 설명한 재질도 빈 곳으로 읽는다', () => {
    expect(runPython(`
from tileset_geometry import permits_transparent_sky
assert permits_transparent_sky({"view": "side", "lower": {"source": "words", "description": "푸른 하늘"}})
assert not permits_transparent_sky({"view": "side", "lower": {"source": "words", "description": "하늘", "opaque": True}})
assert not permits_transparent_sky({"view": "top-down", "lower": {"source": "words", "description": "하늘"}})
print("ok")
`, null).trim()).toBe('ok')
  })
})
