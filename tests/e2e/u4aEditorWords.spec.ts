// U4 앞부분 (사용성 24, 판단 3, 판단 8): 가장 작은 창은 1280×760, 도구 버튼 모서리에 단축키, 편집기를 처음 열면
// P와 T를 한 번 알림, 「외곽선 효과」는 「외곽선 그리기」, 부위 도구는 「붙는 점」과 「도는 점」, 섞기 무늬는 「점점 옅게」.
// 라이브러리는 임시 폴더.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'

const DARK = '#14121a'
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
  hl_l_thigh: { at: [7, 13], rows: rows(2, 4, '3') },
  hl_l_shin: { at: [7, 17], rows: rows(2, 5, '3') }
}

test('U4 앞부분: 가장 작은 창, 도구 단축키, 도구 이름, 섞기 무늬', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-u4a-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  try {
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
    await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'quadruped' }))
    const asset = await openAsset(lib, assetId)
    const { layer } = await readRigFolder({ rig: rigJson(), parts: PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
    const base = { schemaVersion: PIXEL_SCHEMA_VERSION, width: W, height: H, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }], tags: [] }
    await new StageStore<PixelDocument>(asset, '06-parts').createDraft({ ...base, layers: [layer] } as PixelDocument, 'tool:test')

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      // 판단 8: the window cannot be made smaller than 1280×760.
      expect.soft(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getMinimumSize())).toEqual([1280, 760])
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('네발 시험').click()
      await page.getByRole('button', { name: /손질|손질/ }).first().click()
      await button('직접 고치기').click()
      await expect(page.locator('.ed-hit')).toBeVisible()

      // 24: each tool shows its key; P and T are told once on the first open.
      const tools = page.getByRole('navigation', { name: '도구' })
      await expect.soft(page.locator('.ed-pop-intro')).toContainText('마우스 옆에 팔레트')
      for (const [name, key] of [['연필', 'B'], ['지우개', 'E'], ['스포이트', 'I'], ['채우기', 'G'], ['색 바꾸기', 'R'], ['사각형 선택', 'M']]) {
        const b = tools.getByRole('button', { name, exact: true })
        await expect.soft(b).toHaveAttribute('aria-keyshortcuts', key)
        await expect.soft(b.locator('.ed-tool-key')).toHaveText(key)
      }
      await shot(page, 'u4a-1-tools')

      // 판단 3: the outline tool and its window are 「외곽선 그리기」.
      await tools.getByRole('button', { name: '외곽선 그리기', exact: true }).click()
      const outline = page.getByRole('dialog', { name: '외곽선 그리기' })
      await expect.soft(outline).toBeVisible()
      await shot(page, 'u4a-2-outline')
      await outline.getByRole('button', { name: '취소' }).click()
      await expect(outline).toBeHidden()

      // 말 정리: the stepped dither pattern is 「점점 옅게」.
      const hit = page.locator('.ed-hit')
      const box = await hit.boundingBox()
      if (!box) throw new Error('no canvas')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
      await tools.getByRole('button', { name: '사각형 선택', exact: true }).click()
      await page.mouse.move(...at(18, 6))
      await page.mouse.down()
      await page.mouse.move(...at(25, 11), { steps: 4 })
      await page.mouse.up()
      await page.getByRole('toolbar', { name: '고른 영역' }).getByRole('button', { name: /^섞기/ }).click()
      const dither = page.getByRole('dialog', { name: '두 색 섞기' })
      const steps = dither.getByRole('group', { name: '무늬' }).getByRole('button', { name: '점점 옅게' })
      await steps.click()
      await expect.soft(steps).toHaveAttribute('aria-pressed', 'true')
      await shot(page, 'u4a-3-dither')
      await dither.getByRole('button', { name: '취소' }).click()
      await button('단계 화면으로').click()

      // 말 정리: the part tools are 「붙는 점」 and 「도는 점」, and the view toggle 「붙는 점 보기」.
      await page.getByRole('button', { name: /^(?!동작 · ).*부위/ }).first().click()
      // U2: with blocking findings the to-do's 「편집기에서 손질」 opens the editor; the confirm card has no 직접 고치기.
      await page.getByRole('button', { name: /^(직접 고치기|편집기에서 손질)$/ }).first().click()
      await expect(page.locator('.ed-hit')).toBeVisible()
      for (const name of ['붙는 점', '도는 점']) await expect.soft(tools.getByRole('button', { name, exact: true })).toBeVisible()
      await tools.getByRole('button', { name: '도는 점', exact: true }).click()
      await expect.soft(page.getByText('도는 점 · 누른 픽셀로 옮김', { exact: false })).toBeVisible()
      await expect.soft(page.getByRole('button', { name: /^붙는 점 보기/ })).toBeVisible()
      await shot(page, 'u4a-4-part-tools')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
