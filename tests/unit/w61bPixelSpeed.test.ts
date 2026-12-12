/**
 * W61b: the library opens faster because pictures are compared and drawn byte by byte, a blob picture is decoded once
 * for the same bytes, and a mannequin mask is cast once for the same input. The answers stay what they were: the old
 * ways are kept here word for word and compared on random pictures.
 */
import { Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'
import type { MethodContext } from '../../src/core/method'
import { checkPixelDocument } from '../../src/core/methods/pixel/checks'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, paste, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { sha256 } from '../../src/core/hash'
import { changedCells } from '../../src/core/stages/pictures'
import { defaultView, type MannequinFit } from '../../src/shared/mannequin'
import { partMask, posedModel } from '../../src/shared/mannequinModel'

const decodes = vi.hoisted(() => ({ count: 0 }))
vi.mock('../../src/core/png', async (orig) => {
  const real = await orig<typeof import('../../src/core/png')>()
  return { ...real, decodePng: (bytes: Uint8Array) => { decodes.count++; return real.decodePng(bytes) } }
})

// ── the old ways, as they were before W61b ──
function oldPixelAt(image: Rgba, x: number, y: number): string | null {
  const i = (y * image.width + x) * 4
  const a = image.data[i + 3]
  if (a === 0) return null
  const hex = [image.data[i], image.data[i + 1], image.data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')
  return a === 255 ? `#${hex}` : `#${hex}${a.toString(16).padStart(2, '0')}`
}

function oldPaste(dst: Rgba, src: Rgba, dx: number, dy: number, swap?: Record<string, string>, preserveAlpha = false): void {
  for (let y = 0; y < src.height; y++) {
    const ty = y + dy
    if (ty < 0 || ty >= dst.height) continue
    for (let x = 0; x < src.width; x++) {
      const tx = x + dx
      if (tx < 0 || tx >= dst.width) continue
      const color = oldPixelAt(src, x, y)
      if (color === null) continue
      const base = color.slice(0, 7)
      setPixel(dst, tx, ty, swap?.[base] ?? base)
      if (preserveAlpha) dst.data[(ty * dst.width + tx) * 4 + 3] = src.data[(y * src.width + x) * 4 + 3]
    }
  }
}

function oldChangedCells(a: Rgba, b: Rgba): { x: number; y: number }[] {
  const cells: { x: number; y: number }[] = []
  const color = (image: Rgba, x: number, y: number): string | null => x < image.width && y < image.height ? oldPixelAt(image, x, y) : null
  for (let y = 0; y < Math.max(a.height, b.height); y++) {
    for (let x = 0; x < Math.max(a.width, b.width); x++) {
      if (color(a, x, y) !== color(b, x, y)) cells.push({ x, y })
    }
  }
  return cells
}

const NEIGHBOURS: [number, number][] = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]
function oldChecks(image: Rgba, palette: Set<string>, frameId: string, dither: Set<number>): unknown[] {
  const findings: unknown[] = []
  const opaque = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < image.width && y < image.height && oldPixelAt(image, x, y) !== null
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const color = oldPixelAt(image, x, y)
      if (color === null) continue
      if (!palette.has(color)) findings.push({ check: 'palette', frameId, blocking: true, x, y, width: 1, height: 1, label: `팔레트 밖 색 ${color}` })
      if (dither.has(y * image.width + x)) continue
      let neighbours = 0
      for (const [dx, dy] of NEIGHBOURS) if (opaque(x + dx, y + dy)) neighbours++
      if (neighbours === 0) findings.push({ check: 'stray', frameId, blocking: false, x, y, width: 1, height: 1, label: '외톨이 점(둘레 8칸이 모두 투명)' })
    }
  }
  return findings
}

// ── random pictures ──
function random(seed: number): () => number {
  let s = seed
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648
}
const COLORS = ['#c0602e', '#14121a', '#ffffff', '#3a7d44', '#000000']
function randomImage(next: () => number, width: number, height: number, alphas = [0, 0, 255, 255, 255, 128, 1]): Rgba {
  const image = blankImage(width, height)
  for (let i = 0; i < width * height; i++) {
    const [r, g, b] = next() < 0.7 ? COLORS[Math.floor(next() * COLORS.length)].slice(1).match(/../g)!.map((h) => parseInt(h, 16)) : [next() * 256, next() * 256, next() * 256].map(Math.floor)
    image.data.set([r, g, b, alphas[Math.floor(next() * alphas.length)]], i * 4)
  }
  return image
}

describe('W61b 빠른 그림 계산이 예전과 같은 답', () => {
  it('색 읽기, 붙이기(바꿀 색·투명도 유지), 바뀐 칸이 예전 방식과 같음', () => {
    const next = random(7)
    for (let round = 0; round < 40; round++) {
      const src = randomImage(next, 3 + Math.floor(next() * 9), 3 + Math.floor(next() * 9))
      for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) expect(pixelAt(src, x, y)).toBe(oldPixelAt(src, x, y))
      const dst = randomImage(next, 10, 8, [0, 255])
      const dx = Math.floor(next() * 8) - 3, dy = Math.floor(next() * 8) - 3
      const swap: Record<string, string> | undefined = round % 3 === 0 ? { '#c0602e': '#3a7d44', '#ffffff': '#14121a' } : round % 3 === 1 ? {} : undefined
      const preserve = round % 2 === 0
      const a = { ...dst, data: dst.data.slice() }, b = { ...dst, data: dst.data.slice() }
      paste(a, src, dx, dy, swap, preserve)
      oldPaste(b, src, dx, dy, swap, preserve)
      expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true)
      const other = randomImage(next, 6 + Math.floor(next() * 6), 6 + Math.floor(next() * 6))
      expect(changedCells(a, other)).toEqual(oldChangedCells(a, other))
      expect(changedCells(other, src)).toEqual(oldChangedCells(other, src))
      expect(changedCells(a, b)).toEqual([])
    }
  })

  it('팔레트 밖 색과 외톨이 점 검사가 예전 방식과 같음, 같은 그림 조각은 한 번만 풂', async () => {
    const next = random(11)
    const pictures = [randomImage(next, 9, 7, [0, 0, 0, 255]), randomImage(next, 9, 7, [0, 0, 0, 0, 255])]
    const bytes = new Map(pictures.map((image) => { const png = encodePng(image); return [sha256(png), png] }))
    const [first, second] = [...bytes.keys()]
    const ctx = { blobs: { get: async (ref: { hash: string }) => bytes.get(ref.hash)! } } as unknown as MethodContext
    const doc = {
      schemaVersion: 1, width: 12, height: 9, tags: [],
      // An upper-case entry and an alpha entry never matched a cell before, and still do not.
      palette: ['#c0602e', '#14121a', '#FFFFFF', '#3a7d44ff'],
      frames: [{ id: 'f1', durationMs: 100 }, { id: 'f2', durationMs: 100 }],
      layers: [
        { id: 'a', name: 'a', kind: 'pixel', visible: true, cels: {
          f1: { image: { hash: first, ext: 'png' }, x: 0, y: 0, z: 0, dither: [{ x: 1, y: 1 }] },
          f2: { image: { hash: second, ext: 'png' }, x: 3, y: 2, z: 0 }
        } },
        { id: 'b', name: 'b', kind: 'pixel', visible: true, cels: { f1: { image: { hash: second, ext: 'png' }, x: 4, y: 3, z: 0 } } }
      ]
    } as unknown as PixelDocument
    decodes.count = 0
    const found = await checkPixelDocument(doc, ctx)
    const expected: unknown[] = []
    for (const frameId of ['f1', 'f2']) {
      const dither = new Set<number>()
      expected.push(...oldChecks(await renderFrame(doc, ctx, frameId, BODY_KINDS, false, dither), new Set(doc.palette), frameId, dither))
    }
    expect(found.length).toBeGreaterThan(0)
    expect(found.some((f) => f.check === 'stray')).toBe(true)
    expect(found).toEqual(expected)
    // Two pictures drawn six times (checks, then the comparison above): each decoded once.
    expect(decodes.count).toBe(2)
  })

  it('마네킹 부위 그림: 같은 입력이면 다시 계산하지 않고, 자세가 바뀌면 새로, 받은 쪽이 고쳐도 다음 답은 그대로', () => {
    const fit: MannequinFit = {
      template: 'humanoid', templateVersion: 1, body: {}, joints: {}, extras: [], rest: { 'arm_l_up.raise': 40 },
      view: defaultView('side', 'e'), scale: 40, ground: { x: 24, y: 46 }
    }
    const first = partMask(fit, posedModel(fit), 48, 48)
    const same = structuredClone(fit), sameModel = posedModel(same)
    const raised = { ...fit, rest: { 'arm_l_up.raise': 90 } }, raisedModel = posedModel(raised)
    const cast = vi.spyOn(Vector3.prototype, 'applyMatrix4')
    try {
      const again = partMask(same, sameModel, 48, 48)
      expect(cast).not.toHaveBeenCalled()
      expect(again).toEqual(first)
      again.cells.fill(0)
      again.marks.fill(1)
      expect(partMask(same, sameModel, 48, 48)).toEqual(first)
      expect(cast).not.toHaveBeenCalled()
      const moved = partMask(raised, raisedModel, 48, 48)
      expect(cast).toHaveBeenCalled()
      expect(Buffer.from(moved.cells).equals(Buffer.from(first.cells))).toBe(false)
    } finally {
      cast.mockRestore()
    }
  })
})

describe('W61b 리뷰 고침: 그림 밖 좌표, 기억 상한', () => {
  it('그림 밖 칸을 읽으면 예외, 그림 밖 디더 표시는 외톨이 점 경고를 숨기지 않음', async () => {
    expect(() => pixelAt(blankImage(1, 1), 1, 0)).toThrow()
    // Lower picture: a lone dot at (1, 0). Upper picture: one clear cell with a dither mark at (1, 0), outside it.
    const lower = blankImage(2, 1)
    setPixel(lower, 1, 0, '#c0602e')
    const pictures = [lower, blankImage(1, 1)].map((image) => encodePng(image))
    const bytes = new Map(pictures.map((png) => [sha256(png), png]))
    const [low, up] = [...bytes.keys()]
    const ctx = { blobs: { get: async (ref: { hash: string }) => bytes.get(ref.hash)! } } as unknown as MethodContext
    const doc = {
      schemaVersion: 1, width: 2, height: 1, tags: [], palette: ['#c0602e'],
      frames: [{ id: 'f1', durationMs: 100 }],
      layers: [
        { id: 'a', name: 'a', kind: 'pixel', visible: true, cels: { f1: { image: { hash: low, ext: 'png' }, x: 0, y: 0, z: 0 } } },
        { id: 'b', name: 'b', kind: 'pixel', visible: true, cels: { f1: { image: { hash: up, ext: 'png' }, x: 0, y: 0, z: 0, dither: [{ x: 1, y: 0 }] } } }
      ]
    } as unknown as PixelDocument
    const found = await checkPixelDocument(doc, ctx)
    expect(found.filter((f) => f.check === 'stray').map((f) => [f.x, f.y])).toEqual([[1, 0]])
  })

  it('기억 상한보다 큰 풀린 그림은 기억하지 않음', { timeout: 60_000 }, async () => {
    // 4097×4096 RGBA is just over the 64 MiB budget.
    const png = encodePng(blankImage(4097, 4096))
    const hash = sha256(png)
    const ctx = { blobs: { get: async () => png } } as unknown as MethodContext
    const doc = {
      schemaVersion: 1, width: 1, height: 1, tags: [], palette: [], frames: [{ id: 'f1', durationMs: 100 }],
      layers: [{ id: 'a', name: 'a', kind: 'pixel', visible: true, cels: { f1: { image: { hash, ext: 'png' }, x: 0, y: 0, z: 0 } } }]
    } as unknown as PixelDocument
    decodes.count = 0
    await renderFrame(doc, ctx, 'f1', BODY_KINDS)
    await renderFrame(doc, ctx, 'f1', BODY_KINDS)
    expect(decodes.count).toBe(2)
  })

  it('마네킹 부위 그림은 최근 64개까지만 기억함', () => {
    const fit: MannequinFit = {
      template: 'humanoid', templateVersion: 1, body: {}, joints: {}, extras: [], rest: {},
      view: defaultView('side', 'e'), scale: 8, ground: { x: 4, y: 8 }
    }
    const model = posedModel(fit)
    const at = (i: number) => ({ ...fit, ground: { x: 4 + i / 100, y: 8 } })
    for (let i = 0; i <= 64; i++) partMask(at(i), model, 8, 8)
    const cast = vi.spyOn(Vector3.prototype, 'applyMatrix4')
    try {
      partMask(at(1), model, 8, 8)
      partMask(at(64), model, 8, 8)
      expect(cast).not.toHaveBeenCalled()
      partMask(at(0), model, 8, 8)
      expect(cast).toHaveBeenCalled()
    } finally {
      cast.mockRestore()
    }
  })
})
