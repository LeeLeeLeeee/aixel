import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { processPicture } from '../../src/core/stages/picturePixels'
import { picturePixelsExample, type PicturePixelsInput, type PictureRegion } from '../../src/shared/picturePixels'
import { readFile } from 'node:fs/promises'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const SKIN = '#e6b48c'
const EYE = '#28282f'
const CLOTH = '#ebebf0'
const SHADE = '#b4aac8'
const ORANGE = '#dc7828'
const GREEN = '#3c8c46'
const STEP = 8
const HEAD = { x: 8, y: 2, width: 16, height: 12 }
const share = { x: HEAD.x / 32, y: HEAD.y / 32, width: HEAD.width / 32, height: HEAD.height / 32 }

const fill = (image: Rgba, x: number, y: number, width: number, height: number, color: string): void => {
  for (let b = y; b < y + height; b++) for (let a = x; a < x + width; a++) if (a >= 0 && b >= 0 && a < image.width && b < image.height) setPixel(image, a, b, color)
}
/** The 32×32 character, `zoom` dots a cell, moved by (dx, dy) dots. */
function person(image: Rgba, zoom: number, dx: number, dy: number, leg: string, eye = 2): void {
  const box = (x: number, y: number, w: number, h: number, color: string) => fill(image, Math.round(x * zoom + dx), Math.round(y * zoom + dy), Math.round(w * zoom), Math.round(h * zoom), color)
  box(8, 2, 16, 12, SKIN)
  box(11, 7, 2, eye, EYE)
  box(19, 7, 2, eye, EYE)
  box(10, 14, 12, 8, CLOTH)
  box(11, 22, 4, 8, CLOTH)
  box(17, 22, 4, 8, leg)
}

describe('W126 새로 그린 시트를 줄이는 방법', () => {
  let folder: string
  let source: string
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'w126-steady-'))
    const base = blankImage(32, 32)
    person(base, 1, 0, 0, SHADE)
    fill(base, 23, 14, 4, 6, ORANGE)
    fill(base, 10, 14, 1, 3, GREEN)
    source = join(folder, 'base.png')
    await writeFile(source, encodePng(base))
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))

  async function shrink(cuts: ((image: Rgba) => void)[], extra: Partial<PicturePixelsInput>, heads = true): Promise<Rgba[]> {
    const sheet = blankImage(32 * STEP * cuts.length, 32 * STEP)
    cuts.forEach((draw, i) => {
      const cell = blankImage(32 * STEP, 32 * STEP)
      draw(cell)
      for (let y = 0; y < cell.height; y++) for (let x = 0; x < cell.width; x++) { const color = pixelAt(cell, x, y); if (color) setPixel(sheet, i * cell.width + x, y, color) }
    })
    const path = join(folder, 'sheet.png')
    await writeFile(path, encodePng(sheet))
    const input: PicturePixelsInput = {
      ...picturePixelsExample.input, source: { path: source, hash: 'base' }, width: 32, height: 32, characterHeight: 28, groundY: 29,
      palette: { colors: [SKIN, EYE, CLOTH, SHADE, ORANGE, GREEN] }, columns: cuts.length, loop: true,
      cuts: cuts.map((_, i) => ({ cutId: `f${i + 1}`, cell: i + 1, grounded: false, poseText: '', regions: [], ...(heads && extra.steady && { head: share }) })), ...extra
    }
    const result = await processPicture(input, { folder, resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON!, picture: async () => path }, new AbortController().signal, {
      locate: async () => new Map(), edit: async (_cut, draft) => draft
    })
    expect(result.palette).toHaveLength(6)
    return Promise.all(result.cuts.map(async ({ result: file }) => decodePng(await readFile(file!))))
  }
  const colors = (image: Rgba): Set<string | null> => new Set(Array.from({ length: 32 * 32 }, (_, i) => pixelAt(image, i % 32, Math.floor(i / 32))))
  /** Cells of the head, read from its own top left, that differ. */
  function headDifference(a: Rgba, b: Rgba): number {
    const corner = (image: Rgba) => {
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) if (pixelAt(image, x, y)) return { x, y }
      throw new Error('empty')
    }
    const [p, q] = [corner(a), corner(b)]
    let count = 0
    for (let y = 0; y < HEAD.height; y++) for (let x = 0; x < HEAD.width; x++) if (pixelAt(a, p.x + x, p.y + y) !== pixelAt(b, q.x + x, q.y + y)) count++
    return count
  }

  it('흐린 그늘을 선명한 색이나 기준 그림에 거의 없는 색으로 바꾸지 않는다', async () => {
    // A brownish shade of white trousers, nearer to the orange than to the shade by plain distance.
    const draw = (image: Rgba): void => person(image, STEP, 0, 0, '#c89678')
    const [before] = await shrink([draw], { palette: { colors: [EYE, CLOTH, SHADE, ORANGE, GREEN, SKIN] } })
    expect(colors(before).has(ORANGE) || colors(before).has(SKIN)).toBe(true)
    const [after] = await shrink([draw, (image) => person(image, STEP, 0, 0, '#50825a')], { steady: {} })
    expect(colors(after).has(ORANGE)).toBe(false)
    const both = await shrink([draw, (image) => person(image, STEP, 0, 0, '#50825a')], { steady: {} })
    expect(both.some((image) => colors(image).has(GREEN))).toBe(false)
  }, 60_000)

  it('도트 자리가 조금씩 밀린 컷도 머리가 첫 컷과 같다', async () => {
    const moves = [[0, 0], [3, 4], [-4, 3], [4, -3]]
    const cuts = moves.map(([dx, dy]) => (image: Rgba): void => person(image, STEP, dx, dy, SHADE))
    const plain = await shrink(cuts, {})
    expect(Math.max(...plain.slice(1).map((image) => headDifference(plain[0], image)))).toBeGreaterThan(0)
    const steady = await shrink(cuts, { steady: {} })
    expect(steady.slice(1).map((image) => headDifference(steady[0], image))).toEqual([0, 0, 0])
  }, 60_000)

  it('한 컷만 다시 그려도 이미 받은 첫 컷의 머리에 맞추고, 감은 눈은 그대로 둔다', async () => {
    const first = join(folder, 'first.png')
    const drawn = blankImage(32, 32)
    person(drawn, 1, 0, 0, SHADE)
    await writeFile(first, encodePng(drawn))
    const [cut] = await shrink([(image) => person(image, STEP, 4, 4, SHADE)], { steady: { first: { path: first, head: share } } })
    expect(headDifference(drawn, cut)).toBe(0)
    const [shut] = await shrink([(image) => person(image, STEP, 0, 0, SHADE, 1)], { steady: { first: { path: first, head: share } } })
    expect(headDifference(drawn, shut)).toBe(4)
  }, 60_000)

  it('모형 동작에서 발 표시가 빠져도 접지 컷만 공통 바닥에 놓는다', async () => {
    const draw = (image: Rgba): void => person(image, STEP, 0, -3 * STEP, SHADE)
    const cuts = [true, false].map((grounded, i) => ({
      cutId: `f${i + 1}`, cell: i + 1, grounded, poseText: '', regions: []
    }))
    const [grounded, air] = await shrink([draw, draw], { steady: {}, cuts })
    expect(pixelAt(grounded, 12, 29)).toBe(CLOTH)
    expect(pixelAt(air, 12, 29)).toBeNull()
    expect(pixelAt(air, 12, 26)).toBe(CLOTH)
  }, 60_000)

  it('누운 컷은 위쪽에 그려진 발 대신 몸이 바닥에 닿는다', async () => {
    const draw = (image: Rgba): void => {
      fill(image, 6 * STEP, 17 * STEP, 16 * STEP, 6 * STEP, CLOTH)
      fill(image, 20 * STEP, 15 * STEP, 4 * STEP, 4 * STEP, SHADE)
    }
    const foot: PictureRegion = { id: 'foot', part: 'foot', box: { x: 20 / 32, y: 15 / 32, width: 4 / 32, height: 4 / 32 } }
    const cuts = [{ cutId: 'f1', cell: 1, grounded: true, bodyContact: true, poseText: '', regions: [foot] }]
    const [grounded] = await shrink([draw], { steady: {}, cuts })
    expect(pixelAt(grounded, 12, 29)).toBe(CLOTH)
    expect(pixelAt(grounded, 12, 30)).toBeNull()
  }, 60_000)

  it('축소 중 빠진 눈의 지정색을 보이는 컷에만 한 칸 남긴다', async () => {
    const sample = { x: 10 / 32, y: 14 / 32, width: 1 / 32, height: 1 / 32 }
    const outline: [number, number][] = [[12.25, 8.25], [12.75, 8.25], [12.75, 8.75], [12.25, 8.75]]
      .map(([x, y]) => [x / 32, y / 32])
    const marked: PictureRegion = { id: 'eye', name: '눈', part: 'feature', visibility: 'visible', mode: 'detail', sample, outline }
    const hidden: PictureRegion = { id: 'eye', name: '눈', part: 'feature', visibility: 'hidden' }
    const draw = (image: Rgba): void => {
      person(image, STEP, 0, 0, SHADE)
      fill(image, 12 * STEP + 2, 8 * STEP + 2, 3, 3, GREEN)
    }
    const noEye = (image: Rgba): void => person(image, STEP, 0, 0, SHADE, 1)
    const cuts = [marked, hidden, marked].map((region, i) => ({
      cutId: `f${i + 1}`, cell: i + 1, grounded: false, poseText: '', regions: [region]
    }))
    const [visible, closed, missing] = await shrink([draw, draw, noEye], { steady: {}, cuts })
    expect(pixelAt(visible, 12, 8)).toBe(GREEN)
    expect(colors(closed).has(GREEN)).toBe(false)
    expect(colors(missing).has(GREEN)).toBe(false)
  }, 60_000)

  it('머리를 알 수 없는 몸은 컷마다 색이 가장 덜 섞이는 자리를 고른다', async () => {
    const cuts = [[0, 0], [4, 4]].map(([dx, dy]) => (image: Rgba): void => person(image, STEP, dx, dy, SHADE))
    const [a, b] = await shrink(cuts, { steady: {} }, false)
    expect(headDifference(a, b)).toBe(0)
  }, 60_000)
})
