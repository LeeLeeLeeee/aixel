import { describe, expect, it } from 'vitest'
import rules from '../../resources/rules/tilesetRules.json'
import { runTileMode, tileMotionKey } from '../../src/core/kinds/tileRun'
import { blankImage, decodePng, encodePng } from '../../src/core/png'
import { createCharacter } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { tilesetIslandCanvas, type TileMotion, type TilesetSettings } from '../../src/shared/tileKinds'
import { tileMotionCut, tileMotionDurations, tileMotionUv } from '../../src/shared/tileMotion'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const patternColours = [[10, 20, 30], [50, 60, 70], [90, 100, 110]] as const

function patternAt(x: number, y: number) {
  return patternColours[(x * 7 + y * 3 + x * y) % 3]
}

function patternImage(size: number, holes: boolean) {
  const pattern = blankImage(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      pattern.data.set([...patternAt(x, y), holes && x === 0 ? 127 : holes && y === 1 ? 128 : 255], (y * size + x) * 4)
    }
  }
  return pattern
}

it.each([4, 8, 16] as const)('나누어떨어지지 않는 무늬와 %i컷의 한 바퀴', (cuts) => {
  for (const [view, w, h] of [['quarter', 12, 6], ['top-down', 30, 30]] as const) {
    const tile = blankImage(w, h)
    tile.data.fill(12)
    const mask = blankImage(w, h)
    mask.data.fill(255, 4)
    const motion = { view, pattern: patternImage(h, true), direction: 'down' as const, cuts }
    const first = tileMotionCut(tile, mask, motion, 0)
    for (let k = 0; k < cuts; k++) {
      const cut = tileMotionCut(tile, mask, motion, k)
      expect(cut.data.subarray(0, 4)).toEqual(new Uint8ClampedArray([12, 12, 12, 12]))
    }
    expect(first).toEqual(tileMotionCut(tile, mask, motion, cuts))
    expect(first.data.some((v, i) => i % 4 === 3 && v === 255)).toBe(true)
    expect(first.data.some((v, i) => i > 3 && i % 4 === 3 && v === 12)).toBe(true)
  }
})

it('쿼터뷰 양쪽 격자 이동과 정확한 한 바퀴 시간', () => {
  for (let y = -6; y < 6; y++) {
    for (let x = -12; x < 12; x++) {
      const [u, v] = tileMotionUv(x, y, 'quarter')
      expect(tileMotionUv(x + 6, y + 3, 'quarter')).toEqual([u + 6, v])
      expect(tileMotionUv(x - 6, y + 3, 'quarter')).toEqual([u, v + 6])
    }
  }
  expect(tileMotionDurations(4, 91)).toEqual([23, 23, 22, 23])
})

it('무늬 진하기 127은 타일 색을 두고 128은 불투명하게 얹습니다', () => {
  const tile = blankImage(4, 4)
  tile.data.fill(12)
  const mask = blankImage(4, 4)
  mask.data.fill(255)
  const pattern = blankImage(4, 4)
  pattern.data.set([1, 2, 3, 127, 4, 5, 6, 128])
  const cut = tileMotionCut(tile, mask, { view: 'side', pattern, direction: 'down', cuts: 4 }, 0)
  expect([...cut.data.subarray(0, 8)]).toEqual([12, 12, 12, 12, 4, 5, 6, 255])
})

const modes = [[16, 'side', 30, 4], [47, 'side', 12, 8], [16, 'quarter', 12, 16], [47, 'quarter', 12, 8]] as const

describe.skipIf(!pythonPath)('tileset-motion 실행 폴더', () => {
  it('쿼터뷰 30px 실행 실패를 검사 결과로 돌려줍니다', async () => {
    const { root } = await tempLibrary()
    const { asset } = await createCharacter(root, { name: '물결', request: '흐르는 물', gameId: null })
    const document = pixelDocument(30, 15, [], await asset.blobs.put(encodePng(blankImage(30, 15)), 'png'))
    const id = document.frames[0].id
    const result = await runTileMode(asset, {
      mode: 'tileset-motion',
      settings: { kind: 'tileset', tileset: {
        tileSize: 30, layout: 16, view: 'quarter',
        upper: { source: 'words', description: '돌' }, lower: { source: 'words', description: '물' }
      } },
      document,
      finish: { kind: 'tileset', tiles: Array(16).fill(id), lower: null, variants: { upper: [], lower: [] }, harmonized: null, weights: null },
      motion: { version: 1, side: 'lower', pattern: null, mask: null, patternFrom: 'drawn',
        material: null, direction: 'down', cuts: 4, loopMs: 91 }
    }, await tempDir(), { resourceRoot: process.cwd(), pythonPath })
    expect(result.result.ok).toBe(false)
    expect(result.result.failure?.reason).toContain('4의 배수')
    expect(result.pictures.size).toBe(0)
  })

  it.each(modes)('%i장 %s 섬 이음새와 TS·파이썬 컷', async (layout, view, w, cuts) => {
    const h = view === 'quarter' ? w / 2 : w
    const { root } = await tempLibrary()
    const { asset } = await createCharacter(root, { name: '물결', request: '흐르는 물', gameId: null })
    const settings: TilesetSettings = {
      tileSize: w, layout, view, upper: { source: 'words', description: '돌' }, lower: { source: 'words', description: '물' }
    }
    const tile = blankImage(w, h)
    const movingTile = blankImage(w, h)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (view === 'quarter' && Math.abs((x + .5) * 2 - w) + Math.abs((y + .5) * 2 - h) * 2 > w) continue
        tile.data.set([4, 5, 6, 255], (y * w + x) * 4)
        movingTile.data.set([255, 255, 255, 255], (y * w + x) * 4)
      }
    }
    const document = pixelDocument(w, h, ['#040506', '#0a141e', '#323c46', '#5a646e'], await asset.blobs.put(encodePng(tile), 'png'))
    const id = document.frames[0].id
    const finish = {
      kind: 'tileset' as const, tiles: Array.from({ length: layout }, () => id), lower: layout === 47 ? id : null,
      variants: { upper: [id], lower: [id] }, weights: null, harmonized: null
    }
    const pattern = patternImage(h, false)
    const direction = view === 'quarter' ? 'down-left' : 'down'
    const motion: TileMotion = {
      version: 1, side: 'lower', pattern: await asset.blobs.put(encodePng(pattern), 'png').then(({ hash }) => ({ hash, ext: 'png' })),
      patternFrom: 'drawn', material: null, direction, cuts, loopMs: 641, mask: null
    }
    const work = await tempDir()
    const options = { resourceRoot: process.cwd(), pythonPath }
    const input = { mode: 'tileset-motion' as const, settings: { kind: 'tileset' as const, tileset: settings }, document, finish }
    const initial = await runTileMode(asset, { ...input, motion }, work, options)
    expect(initial.result.ok).toBe(true)
    expect(initial.result.motion!.motionKey).toBe(tileMotionKey({ ...motion, mask: initial.result.motion!.mask }))
    const generated = decodePng(await asset.blobs.get(initial.result.motion!.mask))
    expect(generated.data.every((part) => part === 0)).toBe(true)
    const atlasMask = blankImage(generated.width, generated.height)
    const firstExtra = Math.ceil(layout / 8) * 8
    const indices = [...finish.tiles.keys(), ...Array.from({ length: layout === 47 ? 3 : 2 }, (_, i) => firstExtra + i)]
    const offset = (index: number, x: number, y: number) => ((Math.floor(index / 8) * h + y) * generated.width + index % 8 * w + x) * 4
    for (const i of indices) {
      for (let y = 0; y < h; y++) {
        atlasMask.data.set(movingTile.data.subarray(y * w * 4, (y + 1) * w * 4), offset(i, 0, y))
      }
    }
    const { hash } = await asset.blobs.put(encodePng(atlasMask), 'png')
    const edited = { ...motion, mask: { hash, ext: 'png' as const } }
    const output = await runTileMode(asset, { ...input, motion: edited }, work, options)
    const baked = output.result.motion!
    expect(output.result.ok).toBe(true)
    expect(baked.motionKey).toBe(tileMotionKey(edited))
    expect(baked.dropVariants).toEqual({ upper: [0], lower: [0] })
    expect(baked.stillPairs).toBe(0)
    const preview = decodePng(output.pictures.get(baked.review.island)!)
    const size = tilesetIslandCanvas(settings)
    const originX = view === 'quarter' ? (rules.island.length - (layout === 16 ? 2 : 1)) * w / 2 : 0
    expect([preview.width, preview.height]).toEqual([size.width, size.height * cuts])
    const stacked = decodePng(output.pictures.get('motion-cuts.png')!)
    for (const [k, ref] of baked.cuts.entries()) {
      const png = await asset.blobs.get(ref)
      expect(png).toEqual(output.pictures.get(`motion-cuts/${k}.png`))
      const cut = decodePng(png)
      expect(cut.data).toEqual(stacked.data.subarray(k * cut.data.length, (k + 1) * cut.data.length))
      const expected = tileMotionCut(tile, movingTile, { view, pattern, direction, cuts }, k)
      const expectedSheet = new Uint8Array(cut.data.length)
      for (const i of indices) {
        for (let y = 0; y < h; y++) {
          expectedSheet.set(expected.data.subarray(y * w * 4, (y + 1) * w * 4), offset(i, 0, y))
        }
      }
      expect(Buffer.from(cut.data)).toEqual(Buffer.from(expectedSheet))
      // The assembled island must match one continuous pattern in canvas coordinates, across every tile boundary.
      const pixels = preview.data.subarray(k * size.height * size.width * 4, (k + 1) * size.height * size.width * 4)
      const expectedIsland = new Uint8Array(pixels.length)
      const displacement = Math.floor(k * h / cuts)
      for (let y = 0; y < size.height; y++) {
        for (let x = 0; x < size.width; x++) {
          const i = (y * size.width + x) * 4
          if (pixels[i + 3] === 0) continue
          const [u, v] = tileMotionUv(x - originX, y, view)
          expectedIsland.set([...patternAt((u % h + h) % h, ((v - displacement) % h + h) % h), 255], i)
        }
      }
      expect(Buffer.from(pixels)).toEqual(Buffer.from(expectedIsland))
    }
  }, 20_000)
})
