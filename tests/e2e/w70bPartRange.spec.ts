// W70b 부위 범위 보기: 부위 단계 편집기에서 지금 부위 줄, 부위 색(단계 화면과 같은 색), 마우스 아래 부위, 목록에 올린 부위,
// 부위 색 모두 보기, 칠하는 도구를 쥐면 고른 부위는 제 색. 라이브러리는 임시 폴더. 부위 설정은 poseTask.spec.ts의 옛 네발 리그 시험과 같다.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { findRigLayer, rigGuideHash } from '../../src/core/methods/pixel/rigChanges'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { versionRef } from '../../src/core/stages/state'
import { guideColor } from '../../src/shared/mannequinModel'

const DARK = '#000000'
const RED = '#c0602e'
const LIGHT = '#f0c09a'
const W = 32
const H = 24

/** A small 네발 rig with the 3D model's part ids (`fl_l_up`), so every name on screen comes from an id. */
function rigJson(): RigFolderJson {
  const bone = (name: string, parent: string | null, pivot: [number, number], part: string) => ({ name, parent, pivot, radius: 1, part })
  return {
    version: 1,
    char: 'test',
    body: 'quadruped',
    canvas: [W, H],
    ground_y: 22,
    height: 20,
    bones: [
      bone('spine', null, [8, 10], 'spine'),
      bone('chest', 'spine', [20, 10], 'spine'),
      bone('neck', 'chest', [22, 8], 'head'),
      bone('head', 'neck', [24, 6], 'head'),
      bone('tail_1', 'spine', [6, 9], 'tail_1'),
      bone('fl_l_up', 'chest', [19, 13], 'fl_l_up'),
      bone('fl_l_lo', 'fl_l_up', [19, 17], 'fl_l_lo'),
      bone('hl_l_thigh', 'spine', [8, 13], 'hl_l_thigh'),
      bone('hl_l_shin', 'hl_l_thigh', [8, 17], 'hl_l_shin')
    ],
    ik: { fl_l: { bones: ['fl_l_up', 'fl_l_lo'], end: [19, 21], bend: -1 }, hl_l: { bones: ['hl_l_thigh', 'hl_l_shin'], end: [8, 21], bend: 1 } },
    slots: ['tail_1', 'hl_l_thigh', 'hl_l_shin', 'spine', 'fl_l_up', 'fl_l_lo', 'head'].map((name) => ({
      name, bone: name === 'head' ? 'neck' : name, part: name, bones: name === 'spine' ? ['spine', 'chest'] : name === 'head' ? ['neck', 'head'] : [name]
    })),
    tips: { head: [27, 4], tail_1: [2, 8] },
    rest: null,
    thickness: {},
    edits: [],
    symbols: { '.': null, '1': DARK, '2': RED, '3': LIGHT },
    base: 'base.png'
  } as unknown as RigFolderJson
}

const rows = (w: number, h: number, c: string): string[] => Array.from({ length: h }, () => c.repeat(w))
const PARTS: Record<string, { at: [number, number]; rows: string[] }> = {
  spine: { at: [6, 8], rows: rows(16, 5, '1') },
  head: { at: [22, 3], rows: rows(6, 6, '2') },
  tail_1: { at: [2, 8], rows: rows(4, 2, '1') },
  fl_l_up: { at: [18, 13], rows: rows(2, 4, '3') },
  fl_l_lo: { at: [18, 17], rows: rows(2, 5, '3') },
  // W70b: the thigh reaches up under the back (등 is drawn in front), so 4 of its cells are hidden.
  hl_l_thigh: { at: [7, 11], rows: rows(2, 6, '3') },
  hl_l_shin: { at: [7, 17], rows: rows(2, 5, '3') }
}

const rgb = (hex: string): number[] => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16))
/** The picture colour washed with the part colour at the bar's 40 % (at 50 % it is the stage picture's `tintParts`). */
const washed = (picture: string, part: string, a = 0.4): number[] => rgb(picture).map((c, i) => c * (1 - a) + rgb(part)[i] * a)

/** The art canvas's rgba at the middle of a picture cell. */
const seen = (page: Page, x: number, y: number): Promise<number[]> => page.locator('canvas.ed-layer').evaluate((canvas: HTMLCanvasElement, [cx, cy, w]) => {
  const zoom = canvas.width / w
  return Array.from(canvas.getContext('2d')?.getImageData(cx * zoom + Math.floor(zoom / 2), cy * zoom + Math.floor(zoom / 2), 1, 1).data ?? [])
}, [x, y, W])

const near = (got: number[], want: number[]): boolean => got.length === want.length && got.every((c, i) => Math.abs(c - want[i]) <= 2)

/** The 네발 picture as a library with a 06 부위 draft, in a temp folder. */
async function partsLibrary(temp: string, mannequin = false) {
  const lib = await createLibrary(join(temp, 'lib'), '시험')
  const png = join(temp, 'base.png')
  const picture = blankImage(W, H)
  const colors: Record<string, string> = { '1': DARK, '2': RED, '3': LIGHT }
  for (const { at, rows: lines } of Object.values(PARTS)) {
    lines.forEach((line, y) => [...line].forEach((c, x) => { if (colors[c]) setPixel(picture, at[0] + x, at[1] + y, colors[c]) }))
  }
  await writeFile(png, encodePng(picture))
  const { assetId } = await importPicture(lib, png, { name: '네발 시험', palette: [DARK, RED, LIGHT] })
  const meta = join(lib.root, 'assets', assetId, 'meta.json')
  await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'quadruped', ...(mannequin ? { mannequin: true } : {}) }))
  const asset = await openAsset(lib, assetId)
  const { layer } = await readRigFolder({ rig: rigJson(), parts: PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const base = { schemaVersion: PIXEL_SCHEMA_VERSION, width: W, height: H, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }], tags: [] }
  const parts = new StageStore<PixelDocument>(asset, '06-parts')
  await parts.createDraft({ ...base, layers: [layer] } as PixelDocument, 'tool:test')
  return { lib, layer, parts }
}

test('W70b 부위 범위 보기: 부위를 바꾸면 지금 부위 줄과 부위 색 범위가 바뀐다', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w70b-range-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  try {
    const { lib, layer } = await partsLibrary(temp)
    const colorOf = (id: string): string => guideColor(layer.parts.findIndex((p) => p.id === id), layer.parts.length)

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeTestSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const range = page.getByRole('dialog', { name: '부위 범위' })
      const row = (name: string) => range.locator('.wa-pick-row').getByRole('button', { name: new RegExp('^' + name + '(?: |$)') }).filter({ has: page.locator('b') })
      const line = page.locator('.ws-info')
      await openPartEditor(page, true)
      const tools = page.getByRole('navigation', { name: '도구' })
      const hit = await page.locator('.ed-hit').boundingBox()
      if (!hit) throw new Error('편집 칸이 보이지 않습니다')
      const zoom = hit.width / W
      const cell = (x: number, y: number): [number, number] => [hit.x + (x + 0.5) * zoom, hit.y + (y + 0.5) * zoom]
      await button('부위 범위').click()
      // 부위 단계에서는 고른 부위 범위가 처음부터 켜져 있다.
      await expect(page.getByRole('group', { name: '부위 색' }).getByRole('button', { name: '고른 부위' })).toHaveAttribute('aria-pressed', 'true')

      // 고른 부위: 제 색, 다른 부위는 막대만큼 옅게, 가려진 칸은 앞 부위 위로 꺼내 그린다.
      await range.locator('.wa-pick-group').filter({ hasText: '왼뒷다리' }).click()
      await row('왼 뒷다리 허벅지').click()
      await expect(line).toContainText('지금 부위: 왼 뒷다리 허벅지 · 보이는 픽셀 8 · 가려진 픽셀 4')
      await expect.poll(() => seen(page, 7, 14)).toEqual([...rgb(LIGHT), 255])
      await expect.poll(async () => (await seen(page, 7, 11))[0]).toBeGreaterThan(200)
      expect((await seen(page, 12, 10))[3]).toBeLessThan(120)
      if (shots) await page.screenshot({ path: join(shots, 'w70b-range-hidden.png'), scale: 'css' })

      // 부위를 바꾸면 줄과 범위가 함께 바뀐다.
      await range.locator('.wa-pick-group').filter({ hasText: '머리' }).click()
      await row('머리').click()
      await range.getByRole('button', { name: '닫기', exact: true }).click()
      await expect(line).toContainText('지금 부위: 머리 · 보이는 픽셀 36 · 가려진 픽셀 0')
      await expect.poll(() => seen(page, 24, 5)).toEqual([...rgb(RED), 255])
      // Faint cells keep their colour (within rounding of a see-through pixel).
      await expect.poll(async () => near((await seen(page, 7, 11)).slice(0, 3), rgb(DARK))).toBe(true)

      const scrollSize = () => page.locator('.ed-scroll').evaluate((box) => ({
        width: box.scrollWidth, height: box.scrollHeight, visibleWidth: box.clientWidth
      }))
      const beforeHover = await scrollSize()
      expect(beforeHover.width).toBe(beforeHover.visibleWidth)
      const hint = await page.locator('.ws-note').textContent()
      // 겹친 칸은 앞 부위 이름 하나만 표시한다.
      await page.mouse.move(...cell(7, 11))
      const pointerTag = page.locator('.ed-pointer-tag')
      await expect(pointerTag).toHaveText('등')
      expect(await scrollSize()).toEqual(beforeHover)
      await expect(page.locator('.ws-note')).toHaveText(hint ?? '')
      expect(await page.locator('.ed-hit').boundingBox()).toEqual(hit)

      // 오른쪽에 가까운 칸에서는 이름표가 가리킨 칸 왼쪽에 들어온다.
      await page.mouse.move(...cell(27, 4))
      await expect(pointerTag).toHaveText('머리')
      const tag = await pointerTag.boundingBox()
      if (!tag) throw new Error('이름표가 보이지 않습니다')
      expect(tag.x).toBeGreaterThanOrEqual(hit.x)
      expect(tag.x + tag.width).toBeLessThan(cell(27, 4)[0])
      expect(await scrollSize()).toEqual(beforeHover)
      // 부위 고르기로 겹친 칸을 다시 누르면 아래 부위.
      await expect(tools.getByRole('button', { name: '부위 고르기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await page.mouse.click(...cell(7, 11))
      await expect(line).toContainText('지금 부위: 등 · 보이는 픽셀 80 · 가려진 픽셀 0')
      await page.mouse.click(...cell(7, 11))
      await expect(line).toContainText('지금 부위: 왼 뒷다리 허벅지 · 보이는 픽셀 8 · 가려진 픽셀 4')
      const pickedNote = await page.locator('.ws-note').textContent()
      await page.mouse.move(...cell(0, 0))
      await expect(pointerTag).toHaveCount(0)
      await expect(page.locator('.ws-note')).toHaveText(pickedNote ?? '')

      // 목록 이름에 올리면 그 부위가 그림과 줄에.
      await button('부위 범위').click()
      await range.locator('.wa-pick-group').filter({ hasText: '몸통' }).click()
      await row('등').click()
      await row('꼬리 1').hover()
      await expect(line).toContainText('올려 봄: 꼬리 1 · 보이는 픽셀 8 · 가려진 픽셀 0')
      await expect.poll(async () => (await seen(page, 3, 8))[3]).toBe(255)
      expect(await page.locator('.ed-hit').boundingBox()).toEqual(hit)

      await page.mouse.move(...cell(0, 0))
      await expect(line).toContainText('지금 부위: 등')
      await row('꼬리 1').focus()
      await expect(line).toContainText('올려 봄: 꼬리 1')
      await expect.poll(async () => (await seen(page, 3, 8))[3]).toBe(255)
      await button('부위 색 모두 보기').focus()

      // 부위 색 모두 보기: 모든 부위가 각자 색으로.
      await button('부위 색 모두 보기').click()
      await expect.poll(async () => near(await seen(page, 12, 10), [...washed(DARK, colorOf('spine')), 255])).toBe(true)
      await button('진하게').click()
      await expect.poll(async () => near(await seen(page, 12, 10), [...rgb(colorOf('spine')), 255])).toBe(true)
      await button('옅게').click()
      await expect.poll(async () => near(await seen(page, 12, 10), [...washed(DARK, colorOf('spine')), 255])).toBe(true)
      if (shots) await page.screenshot({ path: join(shots, 'w70b-range-all.png'), scale: 'css' })

      // 끔: 그림은 그대로, 지금 부위 줄은 남는다.
      await button('끔').click()
      await expect.poll(() => seen(page, 12, 10)).toEqual([...rgb(DARK), 255])
      await expect(line).toContainText('지금 부위: 등 · 보이는 픽셀 80 · 가려진 픽셀 0')
      await range.getByRole('button', { name: '닫기', exact: true }).click()

      const view = page.getByRole('menu', { name: '보기' })
      const viewOption = async (name: string, checked?: boolean, role: 'menuitemcheckbox' | 'menuitemradio' = 'menuitemcheckbox') => {
        await button('보기').click()
        const option = view.getByRole(role, { name, exact: true })
        if (checked !== undefined) await expect(option).toHaveAttribute('aria-checked', String(checked))
        await option.click()
      }
      const art = page.locator('.ed-art')
      const acrossGrid = async (column: number, row: number): Promise<number[]> => {
        const clip = { x: Math.floor(hit.x + column * zoom) - 2, y: Math.floor(hit.y + (row + 0.5) * zoom), width: 5, height: 1 }
        const { data } = decodePng(await page.screenshot({ clip, scale: 'css' }))
        return Array.from(data.filter((_, i) => i % 4 === 0))
      }
      await viewOption('체크', true, 'menuitemradio')
      await expect(art).toHaveCSS('background-image', /repeating-conic-gradient/)
      await tools.getByRole('button', { name: '사각형 선택', exact: true }).click()
      await page.mouse.move(...cell(12, 9))
      await page.mouse.down()
      await page.mouse.move(...cell(15, 11))
      await page.mouse.up()
      const selected = page.locator('.ed-sel')
      const toolbarBounds = await page.getByRole('toolbar', { name: '단계와 도구 값' }).boundingBox()
      for (const [value, color] of [
        ['흰색', 'rgb(255, 255, 255)'],
        ['검은색', 'rgb(0, 0, 0)']
      ] as const) {
        await viewOption(value === '흰색' ? '밝음' : '어두움', undefined, 'menuitemradio')
        await expect(art).toHaveCSS('background-color', color)
        const empty = await acrossGrid(2, 2)
        if (value === '흰색') {
          expect(Math.min(...empty)).toBeLessThan(230)
          const blackArt = await acrossGrid(9, 10)
          expect.soft(Math.max(...blackArt), '흰 배경에서 검은 그림 위의 격자').toBeGreaterThan(25)
          await viewOption('실루엣')
          expect.soft(Math.max(...await acrossGrid(9, 10)), '검은 실루엣 위의 격자').toBeGreaterThan(25)
          await viewOption('그대로')
        } else {
          expect(Math.max(...empty)).toBeGreaterThan(25)
        }
        // White dashes on a wider black line, seen on any picture.
        await expect(selected.locator('path').first()).toHaveCSS('stroke', 'rgb(0, 0, 0)')
        await expect(selected.locator('.ed-sel-dash')).toHaveCSS('stroke', 'rgb(255, 255, 255)')
        expect(await page.locator('.ed-hit').boundingBox()).toEqual(hit)
        expect(await page.getByRole('toolbar', { name: '단계와 도구 값' }).boundingBox()).toEqual(toolbarBounds)
      }
      await page.reload()
      await openPartEditor(page, true)
      await viewOption('어두움', true, 'menuitemradio')
      await viewOption('체크', undefined, 'menuitemradio')
      await expect(art).toHaveCSS('background-image', /repeating-conic-gradient/)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

async function openPartEditor(page: Page, legacy = false) {
  await page.getByRole('button', { name: '네발 시험', exact: true }).click()
  if (legacy) await page.locator('.strip').getByTitle('부위', { exact: true }).click()
  else await page.getByRole('group', { name: '단계', exact: true }).getByRole('button', { name: /^자세(?: |$)/ }).click()
  const canvas = page.locator('.ed-hit')
  await expect(canvas).toBeVisible()
  await page.getByRole('button', { name: '부위 고르기', exact: true }).click()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('편집 칸이 보이지 않습니다')
  const zoom = box.width / W
  const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
  return { at, zoom }
}

test('G3 리뷰 · 영역 채우기는 울타리 안에서 가려진 모양 바깥 픽셀을 채운다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w76-guide-fill-'))
  try {
    const { lib, layer, parts } = await partsLibrary(temp, true)
    const draft = await parts.readDraft()
    const touchStore = new StageStore<PixelDocument>(parts.asset, '04-touch')
    const touch = versionRef(parts.asset, await touchStore.commitVersion('human'))
    const guided = { ...layer, guides: {
      v: 1 as const, width: W, height: H, direction: 'e' as const, bodyPlan: null, touch,
      groups: [{ id: 'hl_l_thigh', parts: ['hl_l_thigh'], shapes: [{ kind: 'rect' as const, center: { x: 6, y: 11 }, width: 1, height: 1 }] }]
    } }
    const pose = { touch, drafts: [], appliedGuideHash: rigGuideHash(guided) }
    await parts.replaceDraft({ ...draft.document, layers: [guided] }, 'human', { inputs: [touch], startedFrom: null, pose }, draft)
    const placement = async () => findRigLayer((await parts.readDraft()).document)!.frames.f1.find(({ partId }) => partId === 'hl_l_thigh')!
    expect((await placement()).x).toBe(7)
    const readHash = async () => documentHash((await parts.readDraft()).document)
    const originalHash = await readHash()

    await writeTestSettings(join(temp, 'user'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const { at } = await openPartEditor(page)
      await page.mouse.click(...at(7, 14))
      await expect(page.locator('.ws-info')).toContainText('왼 뒷다리 허벅지')
      await expect.soft(page.getByText(/고른 부위는 제 색에 둘레 선/)).toHaveCount(0, { timeout: 1000 })
      await page.keyboard.press('p')
      await page.getByRole('group', { name: '마우스 옆 팔레트' }).getByRole('button', { name: RED, exact: true }).click()
      await button('사각형 선택').click()
      await page.mouse.click(...at(6, 11))
      await page.getByRole('button', { name: /^색 채우기/ }).click()
      await expect(page.locator('.ws-note')).toContainText('1픽셀 채움')
      await expect.poll(async () => (await placement()).x).toBe(6)
      const saved = findRigLayer((await parts.readDraft()).document)!
      const shape = saved.shapes.find(({ id }) => id === saved.frames.f1.find(({ partId }) => partId === 'hl_l_thigh')?.shapeId)!
      expect(pixelAt(decodePng(await parts.asset.blobs.get(shape.image)), 0, 0)).toBe(RED)
      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(readHash).toBe(originalHash)

      await page.keyboard.press('Escape')
      await page.mouse.move(...at(6, 11))
      await page.mouse.down()
      await page.mouse.move(...at(6, 12))
      await page.mouse.up()
      await page.getByRole('button', { name: /^색 채우기/ }).click()
      await expect(page.locator('.ws-note')).toContainText('거절함 · 울타리 안의 가려진 픽셀만 편집 가능 · (6, 12)')
      expect(await readHash()).toBe(originalHash)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W70b 붙는 점 하나로: 같은 칸이면 손잡이 하나로 함께, 나누면 따로, 합치면 다시 같은 칸', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w70b-joined-'))
  try {
    const { lib, parts } = await partsLibrary(temp, true)
    await new StageStore<PixelDocument>(parts.asset, '04-touch').commitVersion('human')
    const points = async (id: string) => {
      const rig = (await parts.readDraft()).document.layers.find((l) => l.kind === 'rig-part')
      const part = rig?.kind === 'rig-part' ? rig.parts.find((p) => p.id === id) : undefined
      return { anchor: part?.anchor, pivot: part?.pivot }
    }
    const start = await points('fl_l_up')
    expect(start.anchor).toEqual(start.pivot)
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeTestSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const { at, zoom } = await openPartEditor(page)
      await page.mouse.click(...at(19, 15))
      await expect(page.locator('.ws-info')).toContainText('왼 앞다리 위')
      const handles = page.locator('.ed-rig-handles:not(.ed-rig-reference *)').first()
      const anchor = handles.getByRole('button', { name: '왼 앞다리 위 붙는 점 끌기' })
      const pivot = handles.getByRole('button', { name: '왼 앞다리 위 도는 점 끌기' })
      await expect(anchor).toBeVisible()
      await expect(pivot).toHaveCount(0)
      const drag = async (handle: typeof anchor, dx: number, dy: number): Promise<void> => {
        const box = await handle.boundingBox()
        if (!box) throw new Error('손잡이가 보이지 않습니다')
        const x = box.x + box.width / 2, y = box.y + box.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + dx * zoom, y + dy * zoom, { steps: 4 })
        await page.mouse.up()
      }
      // 합친 손잡이를 끌면 붙는 점과 도는 점이 함께.
      await drag(anchor, 0, 1)
      const moved = { x: start.anchor!.x, y: start.anchor!.y + 1 }
      await expect.poll(() => points('fl_l_up')).toEqual({ anchor: moved, pivot: moved })

      // 도는 점 나누기: 도는 점 손잡이가 따로 생기고, 끌면 도는 점만.
      await button('도는 점 나누기').click()
      await expect(pivot).toBeVisible()
      await drag(pivot, 1, 0)
      await expect.poll(() => points('fl_l_up')).toEqual({ anchor: moved, pivot: { x: moved.x + 1, y: moved.y } })
      // 도는 점 합치기: 다시 같은 칸, 손잡이 하나.
      await button('도는 점 합치기').click()
      await expect.poll(() => points('fl_l_up')).toEqual({ anchor: moved, pivot: moved })
      await expect(pivot).toHaveCount(0)
      await expect(button('도는 점 나누기')).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
