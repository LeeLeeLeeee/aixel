// M29 부위 단계 막힘 (M27 A ①③): 부위 편집기에서 모양 「복제」를 누르면 새 모양이 생기고(전에는 「모양 이름은 영어 소문자…」로
// 늘 거절), 그 부위만 바뀌었으니 다른 부위의 검토 지적은 「이 부위만 다시」와 「넘기기」를 그대로 쓸 수 있다(전에는 모든 지적이
// 「지난 결과」). 라이브러리와 AI 대역은 임시 폴더에 둔다.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { hashJson } from '../../src/core/hash'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { lookPartHashes } from '../../src/core/stages/rigLook'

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

test('R07 · M29: 모양 복제, 고친 부위만 지난 검토 지적', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m29parts-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`), scale: 'css' })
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
    const parts = new StageStore<PixelDocument>(asset, '06-parts')
    const swatch = blankImage(1, 1)
    setPixel(swatch, 0, 0, '#c1612f')
    const reference = { id: 'swatch', name: '참고 색', kind: 'reference' as const, visible: true,
      image: await asset.blobs.put(encodePng(swatch), 'png'), x: 1, y: 2 }
    await parts.createDraft({ ...base, layers: [reference, layer], ramps: [{ name: '다리 그늘', colors: [RED, LIGHT] }] } as PixelDocument, 'tool:test')
    // 부위 검토 결과를 앱이 쓰는 모양 그대로: 왼 앞다리 위와 머리에 지적 하나씩.
    const problem = (part: string) => ({ part, kind: '빠진 곳', pose: 'rest', severity: 'visible', note: `${part} 끝이 비었습니다`, both: true })
    await writeJsonAtomic(join(parts.dir, 'look.json'), {
      rigHash: hashJson(layer), partHashes: lookPartHashes(layer), asks: [], problems: [problem('fl_l_up'), problem('head')], accepted: []
    })

    const userData = join(temp, 'user')
    await mkdir(userData)
    const bin = join(temp, 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    await writeTestSettings(userData)
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: [bin, process.env.PATH].join(delimiter) }
    })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      await button('네발 시험').click()
      await page.locator('.strip').getByTitle('부위', { exact: true }).click()
      await expect(page.locator('.ed-hit')).toBeVisible()

      // ① 자세의 부위 목록에서 왼 앞다리 위를 골라 모양을 복제한다.
      await button('부위 범위').click()
      const range = page.getByRole('dialog', { name: '부위 범위' })
      await range.locator('.wa-pick-group').filter({ hasText: '왼앞다리' }).click()
      await range.locator('.wa-pick-row').getByRole('button', { name: /^왼 앞다리 위(?: |$)/ }).filter({ has: page.locator('b') }).click()
      await range.getByRole('button', { name: '닫기', exact: true }).click()
      await button('팔레트').click()
      const palette = page.getByRole('dialog', { name: '팔레트' })
      await palette.getByRole('button', { name: '색 추가', exact: true }).click()
      const hex = palette.getByRole('textbox', { name: '색 값' })
      await hex.fill('#947463')
      await palette.getByRole('button', { name: '넣기', exact: true }).click()
      await palette.getByRole('button', { name: '#947463' }).click()
      await palette.getByRole('button', { name: '이 색 고치기', exact: true }).click()
      await hex.fill('#876e53')
      await palette.getByRole('button', { name: '바꾸기', exact: true }).click()
      await expect(palette.getByRole('button', { name: '#876e53' })).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(async () => (await parts.readDraft()).document.palette).toEqual([DARK, RED, LIGHT, '#876e53'])
      await palette.getByRole('button', { name: '닫기', exact: true }).click()
      await button('스포이트').click()
      const canvas = page.locator('.ed-hit')
      const box = await canvas.boundingBox()
      if (!box) throw new Error('캔버스가 보이지 않습니다')
      await canvas.click({ position: { x: 1.5 * box.width / W, y: 2.5 * box.height / H } })
      await expect(palette).toContainText('#c1612f')
      await palette.getByRole('button', { name: '가장 가까운 색 쓰기' }).click()
      await expect(palette.getByRole('button', { name: RED })).toHaveAttribute('aria-pressed', 'true')
      await palette.getByRole('button', { name: '#876e53' }).click()
      await palette.getByRole('button', { name: '닫기', exact: true }).click()
      await button('보기').click()
      await page.getByRole('menuitemcheckbox', { name: '±15° 돌려 보기', exact: true }).click()
      const turn = page.getByRole('dialog', { name: '±15° 돌려 보기' })
      await expect(turn.locator('.ed-preview-box')).toHaveCount(3, { timeout: 15_000 })
      await expect(turn.locator('figcaption')).toHaveText([/ −15°$/, '0° · 지금', / \+15°$/])
      await turn.getByRole('button', { name: '닫기', exact: true }).click()
      await button('모양').click()
      const shapeDialog = page.getByRole('dialog', { name: '모양', exact: true })
      await shapeDialog.getByRole('button', { name: `다리 그늘 1단계 ${RED}` }).click()
      await shapeDialog.getByRole('button', { name: '고른 색으로' }).click()
      await expect.poll(async () => (await parts.readDraft()).document.ramps).toEqual([{ name: '다리 그늘', colors: ['#876e53', LIGHT] }])
      const shapes = shapeDialog.getByRole('listitem')
      await expect(shapes).toHaveCount(1)
      await expect(shapes.first().getByRole('button', { name: '지우기', exact: true })).toBeDisabled()
      await shapes.first().getByRole('button', { name: '복제', exact: true }).click()
      await expect(shapes).toHaveCount(2)
      await shapes.nth(1).getByRole('button', { name: '지우기', exact: true }).click()
      await expect(shapes).toHaveCount(1)
      await shapes.first().getByRole('button', { name: '복제', exact: true }).click()
      await expect(shapes).toHaveCount(2)
      await expect(shapes.nth(1)).toContainText('base_copy')
      await expect(page.getByText(/거절함/)).toHaveCount(0)
      await shot(page, 'm29-1-shape-copied')
      await expect.poll(async () => {
        const rig = (await parts.readDraft()).document.layers.find((l) => l.kind === 'rig-part')
        return rig?.kind === 'rig-part' ? rig.shapes.filter(({ id }) => id.startsWith('fl_l_up.')).map(({ id, image }) => ({ id, image })) : []
      }).toEqual([
        { id: 'fl_l_up.base', image: layer.shapes.find(({ id }) => id === 'fl_l_up.base')?.image },
        { id: 'fl_l_up.base_copy', image: layer.shapes.find(({ id }) => id === 'fl_l_up.base')?.image }
      ])
      await page.getByRole('dialog', { name: '모양', exact: true }).getByRole('button', { name: '닫기', exact: true }).click()
      await button('보기').click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()

      // ③ 바뀐 부위(왼 앞다리 위)의 지적만 지난 결과, 머리 지적은 이 부위만 다시와 넘기기를 그대로 쓴다.
      const folded = page.locator('.checks-folded').getByRole('button', { name: '펼치기' })
      await folded.click()
      // 검토 줄은 지적 순서대로(왼 앞다리 위, 머리)이고, 무엇에 대한 지적인지는 줄을 골라야 보인다.
      const rows = page.locator('.check-row').filter({ hasText: '다른 모델의 부위 검토' })
      await expect(rows).toHaveCount(2)
      await rows.nth(0).click()
      await expect(rows.nth(0)).toContainText('지난 결과')
      await expect(button('이 부위만 다시')).toHaveCount(0)
      await rows.nth(1).click()
      await expect(rows.nth(1)).not.toContainText('지난 결과')
      await expect(button('이 부위만 다시')).toBeVisible()
      await shot(page, 'm29-3-head-still-current')
      const runs = () => page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), { root: lib.root, assetId })
      const retry = button('이 부위만 다시')
      const request = page.getByRole('group', { name: '부위 AI 요청 확인' })
      await retry.click()
      await expect(request.getByText('머리', { exact: true })).toBeVisible()
      await request.getByRole('button', { name: '취소', exact: true }).click()
      expect(await runs()).toHaveLength(0)
      await retry.click()
      await request.getByRole('button', { name: 'Codex에 요청 보내기', exact: true }).click()
      await expect.poll(async () => (await runs()).map(({ state, task }) => ({ state, task: task.kind === 'stage' ? task.rig : undefined }))).toEqual([
        { state: 'failed', task: { job: 'fix-look', parts: ['head'] } }
      ])
      await expect(retry).toBeEnabled()
      const reason = '머리 끝은 모자로 가려 둡니다'
      await page.locator('#pass-rig-look').fill(reason)
      await button('까닭 적고 넘기기').click()
      await expect(rows).toHaveCount(1)
      const passedRow = page.getByRole('button', { name: /넘어간 지적.*넘기기 기록/ })
      await expect(passedRow).toHaveCount(1)
      await passedRow.click()
      await expect(page.locator('.zoom-text')).toContainText(reason)
      expect(JSON.parse(await readFile(join(parts.dir, 'look-accepted.json'), 'utf8'))).toEqual([
        { part: 'head', kind: '빠진 곳', reason }
      ])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
