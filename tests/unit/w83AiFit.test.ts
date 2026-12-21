import { execFile } from 'node:child_process'
import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { edgeCheckCounts, edgeFillPixels } from '../../src/core/kinds/tileEdgeCheck'
import { blit, resize } from '../../src/core/methods/paint/runPixels'
import { blankImage, decodePng, encodePng } from '../../src/core/png'
import type { TilesetSettings, TileView } from '../../src/shared/tileKinds'
import { tempDir } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const run = promisify(execFile)
const python = process.env.AIXEL_TEST_PYTHON!

// Codex results before in-app repairs. W83 side: 20261216124636-daa44cba, quarter: 20261216125522-fb27f63a.
// W84 top-down: 20261217005135-690909fc, reduced to the fit's 416×416 logical grid.
async function fixture(view: TileView | 'w85-snow' | 'w85-quarter-cover') {
  const dir = await tempDir()
  await cp(join('tests', 'fixtures', 'w83-ai-fit', view), dir, { recursive: true })
  return dir
}

async function croppedFixture(name: 'w85-snow' | 'w85-quarter-cover', at: { x: number; y: number }, size?: { width: number; height: number }) {
  const dir = await fixture(name)
  const reference = decodePng(await readFile(join(dir, 'island-base.png')))
  const input = size ? resize(reference, size.width, size.height, true) : reference
  blit(decodePng(await readFile(join(dir, 'crop.png'))), input, at)
  await writeFile(join(dir, 'input.png'), encodePng(input))
  return { dir, input }
}

async function inspect(dir: string) {
  const { stdout } = await run(python, ['-B', 'python/stage.py', '--edge-check', dir])
  return JSON.parse(stdout) as {
    ok: boolean; message?: string; colors: string[]; cleared: number; specks: number
    checks: { id: string; ok: boolean; detail: string }[]
  }
}

async function check(dir: string) {
  const { kindSpec } = JSON.parse(await readFile(join(dir, 'input.json'), 'utf8'))
  const tileset: TilesetSettings = {
    ...kindSpec.tileset,
    upper: { source: 'asset', assetId: 'upper' },
    lower: kindSpec.tileset.lower ?? { source: 'asset', assetId: 'lower' }
  }
  const report = await inspect(dir)
  expect(report.ok, report.message).toBe(true)
  const image = async (name: string) => decodePng(await readFile(join(dir, name)))
  const mask = async (name: string) => {
    const pic = await image(name)
    return Uint8Array.from({ length: pic.width * pic.height }, (_, i) => pic.data[i * 4] > 127 ? 1 : 0)
  }
  const [shape, band, placed, restored, holes] = await Promise.all([
    image('island-base.png'), mask('island-band.png'), image('placed.png'), mask('restored.png'),
    mask('band-holes.png').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
  ])
  expect(Array.from(new Set(placed.data.filter((_, i) => i % 4 === 3))).sort()).toEqual([0, 255])
  const specks = report.specks ? await mask('band-specks.png') : null
  const counts = edgeCheckCounts({ tileset, shape, band, placed, restored, holes, specks, allowed: new Set(report.colors), uses: null })
  const empty = counts.pieces.reduce((sum, piece) => sum + piece.empty, 0)
  return { counts, empty, report, shape, band, placed, holes, specks }
}

it('실제 옆뷰 AI 결과에서 허용 띠 안의 열린 경계를 받아들이고 외딴 점을 보존해 알린다', async () => {
  const { counts, empty, report, shape, specks } = await check(await fixture('side'))
  expect(report.checks.find(({ id }) => id === 'alpha')?.ok).toBe(true)
  expect(empty).toBe(0)
  expect(counts.pieces.every((piece) => piece.offPalette === 0)).toBe(true)
  expect(counts).toMatchObject({ pairs: 128, seamPixels: 0 })
  expect(report).toMatchObject({ cleared: 0, specks: 44 })
  // A two-pixel mark straddles the boundary, adding one clear cell to the 27 wholly on the clear side.
  expect(specks?.filter((marked, i) => marked && shape.data[i * 4 + 3] === 0).length).toBe(28)
  expect(specks?.filter((marked, i) => marked && shape.data[i * 4 + 3] === 255).length).toBe(16)
  expect(counts.pieces.flatMap((piece) => piece.specks).length).toBeGreaterThan(0)
})

it('실제 쿼터뷰 AI 결과에서 마름모 가장자리를 되돌리고 128쌍이 이어진다', async () => {
  const { counts } = await check(await fixture('quarter'))
  expect(counts.pieces.every((piece) => piece.empty === 0 && piece.offPalette === 0)).toBe(true)
  expect(counts.pieces.reduce((sum, piece) => sum + piece.restored, 0)).toBeGreaterThan(0)
  expect(counts).toMatchObject({ pairs: 128, seamPixels: 0 })
})

it('실제 탑다운 풀밭 덮개에서 열린 경계를 보존하고 Python과 TS 모두 닫힌 구멍만 막는다', async () => {
  const { counts, empty, report, shape, band, placed } = await check(await fixture('top-down'))
  expect(report.checks.filter(({ ok }) => !ok)).toEqual([
    { id: 'alpha', ok: false, detail: '위 재질 경계에 닫힌 구멍이 있습니다(빈 픽셀 3개)' }
  ])
  expect(empty).toBe(3)
  expect(counts.pieces.filter((piece) => piece.empty > 0).map((piece) => piece.piece)).toEqual([2, 12])
  expect(counts.pieces.every((piece) => piece.offPalette === 0)).toBe(true)
  expect(counts).toMatchObject({ pairs: 128, seamPixels: 0 })
  expect(band.reduce((n, pixel, i) =>
    n + Number(pixel === 1 && shape.data[i * 4 + 3] === 255 && placed.data[i * 4 + 3] === 0), 0)).toBe(257)
})

it('옆뷰 눈 덮개의 닫힌 빈 곳을 허용 띠에서 열면 Python과 TS 검사 모두 통과한다', async () => {
  // 20261217034732-9b07c8d3, a crop of the fitted AI output on the logical grid.
  const { dir } = await croppedFixture('w85-snow', { x: 137, y: 137 })
  const before = await check(dir)
  expect(before.report.checks.find(({ id }) => id === 'alpha')).toMatchObject({ ok: false, detail: expect.stringContaining('639개') })
  expect(before.empty).toBe(639)
  expect(before.holes?.reduce((n, p, i) => n + Number(p === 1 && !before.band[i]), 0)).toBe(628)
  expect(before.counts.pieces.reduce((n, piece) => n + piece.closed, 0)).toBeGreaterThan(628)
  const repair = edgeFillPixels(before, [...before.counts.fill.values()].flat())
  expect(repair).toHaveLength(12)
  for (const i of repair) before.placed.data.set(before.shape.data.subarray(i * 4, i * 4 + 4), i * 4)
  await writeFile(join(dir, 'input.png'), encodePng(before.placed))
  const after = await check(dir)
  expect(after.report.checks.find(({ id }) => id === 'alpha')?.ok).toBe(true)
  expect(after.empty).toBe(0)
  expect(after.counts.seamPixels).toBe(0)
}, 20_000)

it('쿼터뷰 덮개의 빈 아래는 통과하고 덮개 안쪽에 뚫린 원본 구멍은 막는다', async () => {
  // 20261217035637-e961d14b, a source-resolution crop around the rejected pixel.
  const { dir, input } = await croppedFixture('w85-quarter-cover', { x: 1328, y: 534 }, { width: 1774, height: 887 })
  const fit = await check(dir)
  expect(fit.report.checks.find(({ id }) => id === 'alpha')?.ok).toBe(true)
  expect(fit.empty).toBe(0)
  const interior = (350 * input.width + 700) * 4 + 3
  expect(input.data[interior]).toBe(255)
  input.data[interior] = 0
  await writeFile(join(dir, 'input.png'), encodePng(input))
  expect(await inspect(dir)).toMatchObject({ ok: false, message: expect.stringContaining('원본 견본의 면 안에 빈 곳') })
}, 20_000)

it('띠 밖 투명 픽셀을 가둔 테두리에 장식이 붙어 있어도 한 픽셀만 열어 검사에 통과한다', async () => {
  const dir = await fixture('top-down')
  const picture = decodePng(await readFile(join(dir, 'island-base.png')))
  const band = blankImage(picture.width, picture.height)
  // Piece 4, local (2, 2) and (3, 2). Leave a diagonal opening in the painted ring.
  const x = 34, y = 2
  const gap = y * picture.width + x
  expect(picture.data[gap * 4 + 3]).toBe(0)
  expect(picture.data[(gap + 1) * 4 + 3]).toBe(0)
  for (let row = y - 1; row <= y + 1; row++) for (let col = x - 1; col <= x + 2; col++) {
    const i = row * picture.width + col
    if ((row === y && (col === x || col === x + 1)) || (row === y - 1 && col === x - 1)) continue
    band.data.fill(255, i * 4, i * 4 + 4)
    picture.data.set([0x43, 0x85, 0x75, 255], i * 4)
  }
  const decoration = [gap + picture.width + 3, gap + picture.width + 4]
  for (const i of decoration) {
    expect(picture.data[i * 4 + 3]).toBe(0)
    band.data.fill(255, i * 4, i * 4 + 4)
    picture.data.set([0x43, 0x85, 0x75, 255], i * 4)
  }
  await writeFile(join(dir, 'island-band.png'), encodePng(band))
  const input = join(dir, 'input.png')
  await writeFile(input, encodePng(picture))

  const closed = await check(dir)
  expect(closed.report.checks.find(({ id }) => id === 'alpha')?.ok).toBe(false)
  expect(closed.band[gap]).toBe(0)
  expect(closed.holes?.[gap]).toBe(1)
  expect(closed.holes?.[gap + 1]).toBe(1)
  expect(closed.empty).toBe(2)
  expect(closed.counts.pieces[4]).toMatchObject({ empty: 2, errors: [{ x: 2, y: 2 }, { x: 3, y: 2 }] })
  expect(closed.counts).toMatchObject({ pairs: 128, seamPixels: 0 })

  const repair = edgeFillPixels(closed, closed.counts.fill.get(4)!)
  expect(repair).toHaveLength(1)
  expect([gap - picture.width, gap + 1 - picture.width, gap - 1, gap + 2, gap + picture.width, gap + 1 + picture.width]).toContain(repair[0])
  for (const i of repair) closed.placed.data.set(closed.shape.data.subarray(i * 4, i * 4 + 4), i * 4)
  await writeFile(input, encodePng(closed.placed))
  const opened = await check(dir)
  expect(opened.report.checks.find(({ id }) => id === 'alpha')?.ok).toBe(true)
  expect(opened.holes?.[gap]).toBe(0)
  expect(opened.empty).toBe(0)
  for (const i of decoration) expect(opened.placed.data.slice(i * 4, i * 4 + 4)).toEqual(closed.placed.data.slice(i * 4, i * 4 + 4))
})

it('쿼터뷰 띠 밖의 1px 투명 줄은 마름모 바깥과 연결된 경우에만 복원한다', async () => {
  const dir = await fixture('quarter')
  const path = join(dir, 'input.png')
  const original = await readFile(path)
  const cut = async (x: number, start: number) => {
    const image = decodePng(original)
    // A cut about six logical pixels into the diamond after the fit. Leave an opaque bridge for the enclosed case.
    for (let y = start; y < 443; y++) image.data[(y * image.width + x) * 4 + 3] = 0
    await writeFile(path, encodePng(image))
    return inspect(dir)
  }
  const open = await cut(93, 407)
  expect(open.ok, open.message).toBe(true)
  const placed = decodePng(await readFile(join(dir, 'placed.png')))
  const shape = decodePng(await readFile(join(dir, 'island-base.png')))
  const band = decodePng(await readFile(join(dir, 'island-band.png')))
  expect(band.data.some((value, i) => i % 4 === 0 && value === 0 && placed.data[i + 3] !== shape.data[i + 3])).toBe(false)
  // Check a source column the logical grid misses and one it samples.
  for (const x of [93, 95]) {
    const enclosed = await cut(x, 415)
    expect(enclosed).toMatchObject({ ok: false })
    expect(enclosed.message).toContain('원본 견본의 면 안에 빈 곳')
  }
}, 20_000)

it('경계 모양을 쓰지 않는 쿼터뷰는 실제 견본의 잘린 가장자리를 계속 막는다', async () => {
  const dir = await fixture('quarter')
  const specPath = join(dir, 'input.json')
  const spec = JSON.parse(await readFile(specPath, 'utf8'))
  delete spec.kindSpec.tileset.edge
  await writeFile(specPath, JSON.stringify(spec))
  const report = await inspect(dir)
  expect(report).toMatchObject({ ok: false })
  expect(report.message).toContain('빈 칸 738개')
  expect(report.message).toContain('참조의 면을 불투명하게 채워 디자인을 다시 요청하세요.')
})

it('쿼터뷰 허용 띠 안을 비워 받기가 막히면 경계 모양에 맞는 두 행동을 안내한다', async () => {
  const dir = await fixture('quarter')
  const specPath = join(dir, 'input.json')
  const spec = JSON.parse(await readFile(specPath, 'utf8'))
  await writeFile(specPath, JSON.stringify({ ...spec, stageId: '02-pixel', fromDesign: true }))
  const shape = decodePng(await readFile(join(dir, 'island-base.png')))
  const band = decodePng(await readFile(join(dir, 'island-band.png')))
  const at = band.data.findIndex((value, i) => i % 4 === 0 && value === 255 && shape.data[i + 3] === 255)
  expect(at).toBeGreaterThanOrEqual(0)
  shape.data.fill(0, at, at + 4)
  await writeFile(join(dir, 'input.png'), encodePng(shape))
  const { stdout } = await run(python, ['-B', 'python/stage.py', '--failure-location', dir])
  const report = JSON.parse(stdout) as { code: string; reason: string; next: string }
  expect(report.code).toBe('face-empty')
  expect(report.reason).toContain('「다시 요청」을 누르거나 「앱이 만든 모양으로 계속」을 선택하세요.')
  expect(report.next).toContain('「앱이 만든 모양으로 계속」')
})
