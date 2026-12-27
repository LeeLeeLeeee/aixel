// W116 가: 마무리 값을 그림 위에서 끌어 고친다.
// 1. 아이템: 손에 쥔 아이템을 다른 손으로 끌기, 그리는 순서. 2. 소품: 빛 반지름과 색, 그림판의 변.
// 3. 자세 넷의 잡는 점과 끝점. 4. 픽셀 이펙트의 기준점과 반복.
// 각각 끌기 · Esc · 방향키 · 되돌리기를 저장된 작업본으로 확인하고, 1440×900과 1280×760에서 넘치지 않는지 본다.
// AIXEL_E2E_SHOTS: 화면을 찍어 둘 폴더.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareEffectWorkspace } from '../../src/core/effectFrames'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { framePng } from '../../src/core/kinds/run'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { createMotion } from '../../src/core/stages/motions'
import { acceptPixelStage, prepareStageRun, runPixelStage } from '../../src/core/stages/runs'
import { openStage, setFinish, versionRef } from '../../src/core/stages/state'
import { EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE, PROP_LIGHT_COLORS, type KindFinish, type PropView } from '../../src/shared/kinds'
import { STAGE_IPC } from '../../src/shared/stages'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'
import { pauseIpc, prepareFakeAi } from './taskFixture'
import { onboarding } from './w74LnFixture'
import { openStage as openTab } from './w82Tabs'

requirePrereqs('python', 'onboarding')
const pythonPath = process.env.AIXEL_TEST_PYTHON
const shots = process.env.AIXEL_E2E_SHOTS
const DARK = '#14121a', RED = '#c0602e'
const SIZES = [[1440, 900], [1280, 760]] as const

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const undo = (page: Page) => page.locator('.ws-status').getByRole('button', { name: '되돌리기', exact: true })

/** Both window sizes: nothing scrolls sideways, and every named mark is inside the canvas and on top there. */
async function fits(page: Page, name: string, marks: string[]): Promise<void> {
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height })
    await expect.poll(() => page.evaluate((marks) => {
      const surface = document.querySelector('.ws-canvas')
      if (!surface) return ['캔버스 없음']
      const canvas = surface.getBoundingClientRect()
      const wrong: string[] = []
      if (document.documentElement.scrollWidth > innerWidth + 1) wrong.push('화면이 옆으로 넘침')
      for (const side of Array.from(document.querySelectorAll<HTMLElement>('.ws-palette'))) if (side.scrollWidth > side.clientWidth + 1) wrong.push('오른쪽 칸이 옆으로 넘침')
      for (const label of marks) {
        const mark = document.querySelector(`button[aria-label="${label}"]`)
        if (!mark) { wrong.push(`${label} 없음`); continue }
        const r = mark.getBoundingClientRect()
        if (r.left < canvas.left - 1 || r.right > canvas.right + 1 || r.top < canvas.top - 1 || r.bottom > canvas.bottom + 1) wrong.push(`${label} 화면 밖`)
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        if (!top || !mark.contains(top)) wrong.push(`${label} 가려짐: ${top?.className}`)
      }
      return wrong
    }, marks), { message: `${name} ${width}×${height}` }).toEqual([])
    if (shots) await page.screenshot({ path: join(shots, `${name}-${width}x${height}.png`) })
  }
}

/** Drags a handle by screen pixels, with a real mouse. */
async function drag(page: Page, name: string, dx: number, dy: number, { escape = false, alt = false } = {}): Promise<void> {
  const handle = button(page, name)
  await expect(handle).toBeEnabled()
  const at = (await handle.boundingBox())!
  const x = at.x + at.width / 2, y = at.y + at.height / 2
  await page.mouse.move(x, y)
  if (alt) await page.keyboard.down('Alt')
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 6 })
  if (escape) await page.keyboard.press('Escape')
  await page.mouse.up()
  if (alt) await page.keyboard.up('Alt')
  // Long enough for a save that should not happen to reach the disk.
  if (escape) await page.waitForTimeout(500)
}

async function withApp(root: string, temp: string, work: (page: Page, app: ElectronApplication) => Promise<void>, env: Record<string, string> = {}): Promise<void> {
  const user = join(temp, 'user')
  await mkdir(user, { recursive: true })
  await writeFile(join(user, 'stage-settings.json'), JSON.stringify({ defaultTool: 'codex', agyDraw: false, pythonPath }))
  const app = await electron.launch({ args: ['.', `--user-data-dir=${user}`], env: { ...process.env, AIXEL_LIBRARY: root, ...env } })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    await page.setViewportSize({ width: 1280, height: 760 })
    await work(page, app)
  } finally {
    await app.close()
  }
}

async function library(name: string): Promise<{ temp: string; root: string }> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w116-'))
  const root = join(temp, 'library')
  await createLibrary(root, name)
  return { temp, root }
}

/** Opens a stage of the only asset from its library card. */
async function openAt(page: Page, asset: string, label: string): Promise<void> {
  await button(page, asset).click()
  const tab = page.locator('.ws-tabs').getByRole('button', { name: new RegExp(label) }).or(page.locator('.ws-tabs').getByRole('tab', { name: new RegExp(label) }))
  const strip = page.locator(`.strip-box[title="${label}"]`)
  await expect(tab.or(strip).first()).toBeVisible()
  await tab.or(strip).first().click()
}

const stick = () => {
  const image = blankImage(16, 16)
  for (let x = 2; x <= 12; x++) setPixel(image, x, 8, DARK)
  for (let x = 5; x <= 10; x++) setPixel(image, x, 7, RED)
  return image
}

test('손에 쥔 아이템을 다른 손으로 끌고 그리는 순서를 캐릭터 위에서 고른다', async () => {
  test.skip(!existsSync(onboarding), '온보딩 라이브러리 원본이 없습니다')
  test.setTimeout(120_000)
  const { fixture, assetId: holder, open } = await tallCopy('W116 쥐는 손')
  const { root } = fixture.library
  try {
    const { asset } = await createKindAsset({ root, name: '짧은 막대', request: '막대', gameId: null, settings: { kind: 'item', item: { size: 16, held: true, madeFor: holder } } })
    const base = pixelDocument(16, 16, [DARK, RED], await asset.blobs.put(encodePng(stick()), 'png'))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(base, 'human')
    const pin = versionRef(asset, await touch.commitVersion('human'))
    const item = new StageStore<PixelDocument>(asset, '05-item')
    await item.createDraft({ ...base, finish: { kind: 'item', grip: { x: 3, y: 8 } } }, 'human', { inputs: [pin], startedFrom: pin })
    const hold = async () => {
      const finish = (await item.readDraft()).document.finish
      return finish?.kind === 'item' ? finish.hold ?? null : null
    }
    await open(async (page, app) => {
      await openAt(page, '짧은 막대', '마무리')
      await button(page, '손에 쥔 참고').click()
      const held = button(page, '쥐는 손 끌기')
      await expect(held).toBeVisible()
      await fits(page, '01-쥐는-손', ['쥐는 손 끌기'])
      const select = page.locator('.f3-kind-properties label').filter({ hasText: '쥐는 손' }).locator('select')
      const spots = (await openStage({ root, assetId: asset.meta.assetId, stageId: '05-item' })).kindPanel!.holder!.base!
      const picture = (await page.locator('.f3-picture').boundingBox())!
      const scale = picture.width / spots.width
      const { left, right } = spots.hands as Required<NonNullable<typeof spots.hands>>
      const side = spots.hand!.at.x === left.at.x && spots.hand!.at.y === left.at.y ? 'left' : 'right'
      const other = side === 'left' ? 'right' : 'left'
      const by = { x: (spots.hands![other]!.at.x - spots.hand!.at.x) * scale, y: (spots.hands![other]!.at.y - spots.hand!.at.y) * scale }
      expect(right.at).not.toEqual(left.at)
      await drag(page, '쥐는 손 끌기', by.x, by.y, { escape: true })
      expect(await hold()).toBeNull()
      await drag(page, '쥐는 손 끌기', by.x, by.y)
      await expect.poll(hold).toMatchObject({ hand: other })
      await expect(select).toHaveValue(other)
      await undo(page).click()
      await expect.poll(hold).toBeNull()
      await held.focus()
      await page.keyboard.press(by.x < 0 ? 'ArrowLeft' : 'ArrowRight')
      await expect.poll(hold).toMatchObject({ hand: other })
      const order = page.getByRole('group', { name: '그리는 순서 바꾸기' })
      const next = order.locator('button[aria-pressed="false"]')
      const label = (await next.textContent())!
      await next.click()
      await expect(order.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(hold).toMatchObject({ hand: other, layer: expect.stringMatching(/front|back/) })
      if (shots) await page.screenshot({ path: join(shots, '01-쥐는-손-바꾼-뒤.png') })
      await page.locator('.f3-kind-properties label').filter({ hasText: '그리는 순서' }).locator('select').selectOption('')
      await expect.poll(hold).toEqual({ hand: other })
      // 저장하는 사이에 누른 것도 차례로 저장된다.
      const saving = await pauseIpc(app, STAGE_IPC.setFinish)
      await select.selectOption(side)
      await saving.wait()
      await next.click()
      await held.focus()
      await page.keyboard.press(by.x < 0 ? 'ArrowLeft' : 'ArrowRight')
      await saving.resume()
      await expect.poll(hold).toEqual({ hand: other, layer: expect.stringMatching(/front|back/) })
    })
  } finally {
    await fixture.dispose()
  }
})

/** 손잡이 옆 숫자를 눌러 적는다. */
async function write(page: Page, handle: string, tag: string, unit: string, value: string): Promise<void> {
  await button(page, handle).focus()
  await button(page, `${tag} 직접 적기`).click()
  await page.getByRole('spinbutton', { name: `${tag}${unit}`, exact: true }).fill(value)
  await page.keyboard.press('Enter')
}

for (const view of ['side', 'quarter'] as const satisfies readonly PropView[]) {
  test(`소품(${view === 'side' ? '옆' : '쿼터뷰'})의 빛 반지름과 그림판을 그림 위에서 끈다`, async () => {
    test.setTimeout(120_000)
    const { temp, root } = await library('소품 시험')
    try {
      const { asset } = await createKindAsset({ root, name: '등불', request: '등불', gameId: null, settings: { kind: 'prop', prop: {
        footprint: { cols: 2, rows: 1 }, tileSize: 16, heightAllowance: 1, view, light: null, exitFrame: false } } })
      const [width, height] = view === 'side' ? [32, 32] : [24, 28]
      const image = blankImage(width, height)
      for (let y = 10; y < height - 4; y++) for (let x = 8; x < width - 8; x++) setPixel(image, x, y, RED)
      const document = pixelDocument(width, height, [DARK, RED], await asset.blobs.put(encodePng(image), 'png'))
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(document, 'human')
      const pin = versionRef(asset, await touch.commitVersion('human'))
      const store = new StageStore<PixelDocument>(asset, '05-prop')
      const finish: Extract<KindFinish, { kind: 'prop' }> = { kind: 'prop', anchor: { x: width / 2, y: height - 4 }, collision: { x: 8, y: 16, width: 8, height: 8 },
        light: { at: { x: width / 2, y: 12 }, radius: 24, color: '#ffd78a' } }
      await store.createDraft({ ...document, finish }, 'human', { inputs: [pin], startedFrom: pin })
      const light = async () => {
        const saved = (await store.readDraft()).document.finish
        return saved?.kind === 'prop' ? saved.light : null
      }
      await withApp(root, temp, async (page, app) => {
        await openAt(page, '등불', '마무리')
        await button(page, '빛 반지름').click()
        await fits(page, `02-빛-반지름-${view}`, ['빛 반지름 끌기'])
        const scale = async () => (await page.locator('.f3-picture').boundingBox())!.width / width
        await drag(page, '빛 반지름 끌기', 10 * await scale(), 0, { escape: true })
        expect(await light()).toEqual(finish.light)
        // 24 + 7.8 → 32 (네 반 칸), Alt: 1px씩.
        await drag(page, '빛 반지름 끌기', 7.8 * await scale(), 0)
        await expect.poll(light).toEqual({ ...finish.light, radius: 32 })
        await drag(page, '빛 반지름 끌기', 1.1 * await scale(), 0, { alt: true })
        await expect.poll(light).toMatchObject({ radius: 33 })
        await button(page, '빛 반지름 끌기').focus()
        await page.keyboard.press('ArrowLeft')
        await expect.poll(light).toMatchObject({ radius: 32 })
        // The ring itself, away from the round mark: straight below the light.
        const ring = (await page.getByRole('button', { name: '빛 둘레 끌기' }).boundingBox())!
        const s = await scale()
        await page.mouse.move(ring.x + ring.width / 2, ring.y + ring.height - 9)
        await page.mouse.down()
        await page.mouse.move(ring.x + ring.width / 2, ring.y + ring.height - 9 - 8 * s, { steps: 6 })
        await page.mouse.up()
        await expect.poll(light).toMatchObject({ radius: 24 })
        await undo(page).click()
        await expect.poll(light).toMatchObject({ radius: 32 })
        const radius = (value: string) => write(page, '빛 반지름 끌기', '빛 반지름', ' px', value)
        const field = button(page, '빛 반지름 직접 적기')
        await radius('41')
        await expect.poll(light).toMatchObject({ radius: 41 })
        await page.getByRole('group', { name: '빛 색' }).getByRole('button', { name: '흰색' }).click()
        await expect.poll(async () => (await light())?.color).toBe(PROP_LIGHT_COLORS.white)
        const glow = page.locator('.f3-light-radius')
        const gradient = () => glow.evaluate(el => getComputedStyle(el).backgroundImage)
        const white = await gradient()
        expect(white).toContain('radial-gradient')
        await undo(page).click()
        await expect.poll(light).toEqual({ ...finish.light, radius: 41 })
        await expect.poll(gradient).not.toBe(white)

        // 저장하는 사이에 누른 방향키, 색, 숫자, 되돌리기가 모두 남는다. 이어 누른 방향키는 한 번에 저장된다.
        const saving = await pauseIpc(app, STAGE_IPC.setFinish)
        await button(page, '빛 반지름 끌기').focus()
        await page.keyboard.press('ArrowRight')
        await saving.wait()
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('ArrowRight')
        await page.getByRole('group', { name: '빛 색' }).getByRole('button', { name: '흰색' }).click()
        await radius('60')
        await expect(field).toHaveText('60px')
        await undo(page).click()
        await button(page, '빛 반지름 끌기').focus()
        await expect(field).toHaveText('44px')
        await saving.resume()
        await expect.poll(light).toEqual({ ...finish.light, radius: 44, color: PROP_LIGHT_COLORS.white })
        for (let i = 0; i < 3; i++) await undo(page).click()
        await expect.poll(light).toEqual({ ...finish.light, radius: 41 })
        // 다른 곳에서 바뀌어 저장이 거절되면 까닭과 바뀐 값이 보인다.
        const refused = await pauseIpc(app, STAGE_IPC.setFinish, { before: true })
        await button(page, '빛 반지름 끌기').focus()
        await page.keyboard.press('ArrowRight')
        await refused.wait()
        const target = { root, assetId: asset.meta.assetId, stageId: '05-prop' }
        const elsewhere = await openStage(target)
        await setFinish(target, { ...finish, light: { ...finish.light!, radius: 50 } }, elsewhere.draft!.documentHash)
        await refused.resume()
        await expect(page.locator('.ws-note').first()).toHaveText('화면을 연 뒤 작업본이 바뀌었습니다. 다시 열어 주세요')
        await expect(field).toHaveText('50px')
        await undo(page).click()
        await expect.poll(light).toEqual({ ...finish.light, radius: 41 })
        // 빛을 끄면 null로 저장하고, 다시 켜면 마지막 자리와 반지름, 색을 함께 되살린다.
        await button(page, '빛 끄기').click()
        await expect.poll(light).toBeNull()
        await button(page, '빛 켜기').click()
        await expect.poll(light).toEqual({ ...finish.light, radius: 41 })
        // 고른 것의 숫자만 손잡이 곁에 보이고, 값을 적거나 영역 단추를 누르면 바로 저장한다.
        const box = async () => {
          const saved = (await store.readDraft()).document.finish
          return saved?.kind === 'prop' ? saved.collision : null
        }
        await button(page, '충돌 모양').click()
        await expect(page.getByRole('spinbutton')).toHaveCount(0)
        await expect(page.locator('.handle-tag')).toHaveCount(2)
        await write(page, '충돌 모양 크기', '충돌 모양 너비', ' px', '6')
        await expect.poll(box).toEqual({ ...finish.collision, width: 6 })
        const base = page.getByRole('button', { name: /^기본 영역/ })
        await base.click()
        await expect.poll(box).toMatchObject({ x: 0, width })
        await expect(base).toBeDisabled()
        await fits(page, `02-부딪히는-영역-${view}`, [])
        await button(page, '마무리 설정').click()
        await expect(page.locator('.kind-card')).toBeVisible()
        await expect(page.getByRole('button', { name: /마무리 값 저장|입력 취소/ })).toHaveCount(0)
        await button(page, '마무리 설정').click()
        await page.getByRole('region', { name: '소품 속성' }).getByRole('button', { name: '그림판 크기', exact: true }).click()
        const board = page.locator('.fd-board-tag')
        const cols = (count: number) => expect(board).toContainText(`바닥 ${count}×`)
        const rows = (count: number) => expect(board).toContainText(`×${count}칸`)
        const up = (count: number) => expect(board).toContainText(`위쪽 여유 ${count}칸`)
        await cols(2)
        const edges = view === 'side' ? ['위쪽 여유 끌기', '왼쪽으로 가로 칸 끌기', '오른쪽으로 가로 칸 끌기', '세로 칸 끌기'] : ['위쪽 여유 끌기', '가로 칸 끌기', '세로 칸 끌기']
        await fits(page, `03-그림판-${view}`, edges)
        const tile = 16 * await scale()
        const side = page.locator('.fd-size-form select')
        if (view === 'side') {
          await drag(page, '오른쪽으로 가로 칸 끌기', tile, 0, { escape: true })
          await cols(2)
          await drag(page, '왼쪽으로 가로 칸 끌기', -tile, 0)
          await cols(3)
          await expect(side).toHaveValue('left')
          await drag(page, '오른쪽으로 가로 칸 끌기', 16 * await scale(), 0, { alt: true })
          await cols(4)
          await expect(side).toHaveValue('both')
          await write(page, '세로 칸 끌기', '세로', ' 칸', '2')
          await rows(2)
          await write(page, '세로 칸 끌기', '세로', ' 칸', '1')
          await rows(1)
          await button(page, '위쪽 여유 끌기').focus()
          await page.keyboard.press('ArrowUp')
          await up(2)
        } else {
          await drag(page, '세로 칸 끌기', tile / 2, -tile / 4, { escape: true })
          await rows(1)
          await drag(page, '세로 칸 끌기', tile / 2, -tile / 4)
          await rows(2)
          await expect(side).toHaveValue('right')
          await button(page, '가로 칸 끌기').focus()
          await page.keyboard.press('ArrowLeft')
          await cols(3)
          await expect(side).toHaveValue('left')
        }
        await fits(page, `04-그림판-바꾼-뒤-${view}`, edges)
        expect((await touch.latestVersion())?.version).toBe(1)
        await button(page, '바꾸고 손질 확정').click()
        await expect.poll(async () => {
          const version = await touch.latestVersion()
          return [version?.version, version?.document.width, version?.document.height]
        }).toEqual(view === 'side' ? [2, 64, 48] : [2, 40, 36])
      })
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  })
}

/** 마무리까지 확정한 막대 아이템과, 앱이 아이콘을 돌려 만든 네 자세. 그림판의 한 변은 16px의 배수입니다. */
async function turnedItem(root: string, temp: string, size: 16 | 32 | 48) {
  const { asset: holder } = await createCharacter(root, { name: '손', request: '막대를 드는 캐릭터', gameId: null })
  const { asset } = await createKindAsset({ root, name: '막대', request: '손에 드는 막대', gameId: null,
    settings: { kind: 'item', item: { size, held: true, madeFor: holder.meta.assetId } } })
  const times = size / 16, image = blankImage(size, size)
  for (let y = 7 * times; y < 9 * times; y++) for (let x = 2 * times; x < 13 * times; x++) {
    const [row, column] = [Math.floor(y / times), Math.floor(x / times)]
    if (row === 8) setPixel(image, x, y, DARK)
    else if (column >= 5 && column <= 10) setPixel(image, x, y, RED)
  }
  const base = pixelDocument(size, size, [DARK, RED], await asset.blobs.put(encodePng(image), 'png'))
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(base, 'human')
  const pin = versionRef(asset, await touch.commitVersion('human'))
  const item = new StageStore<PixelDocument>(asset, '05-item')
  await item.createDraft({ ...base, finish: { kind: 'item', grip: { x: 3 * times, y: 8 * times } } }, 'human', { inputs: [pin], startedFrom: pin })
  await item.commitVersion('human')
  const target = { root, assetId: asset.meta.assetId, stageId: '06-poses' }
  const prepared = await prepareStageRun({ worker: { type: 'app', job: 'script', name: '스크립트' }, target, task: { kind: 'stage' }, seenDraftHash: null })
  const out = join(temp, 'run')
  await mkdir(out)
  return { asset, prepared, result: await runPixelStage(prepared, out, { pythonPath }) }
}

/** 자세까지 만든 막대 아이템. */
async function poseItem(root: string, temp: string, size: 16 | 32 | 48) {
  const { asset, prepared, result } = await turnedItem(root, temp, size)
  await acceptPixelStage(prepared, result, 'w116-poses')
  return new StageStore<PixelDocument>(asset, '06-poses')
}

test('자세를 실행하면 AI가 그리고, 그동안 다른 단계를 열 수 있으며, 앱이 돌리는 빨리 보기는 따로 고른다', async () => {
  test.setTimeout(120_000)
  const { temp, root } = await library('자세 AI')
  try {
    const { asset, result } = await turnedItem(root, temp, 32)
    const store = new StageStore<PixelDocument>(asset, '06-poses')
    const ai = await prepareFakeAi(temp)
    const pictures = await Promise.all(result.document.frames.map(async ({ id }) => (await framePng(asset, result.document, id)).toString('base64')))
    await ai.setPlan({ poses: { waitMs: 4000, pictures } })
    await withApp(root, temp, async (page) => {
      await openAt(page, '막대', '자세')
      const run = page.locator('.ws-next')
      await expect(run).toHaveText('실행')
      await expect(page.getByText(/AI가 네 자세를 그립니다 · 6분쯤 · 그리는 동안 다른 일을 할 수 있습니다/).first()).toBeVisible()
      await expect(page.getByText('앱이 아이콘을 돌려 바로 만듭니다. 날과 외곽선이 끊길 수 있습니다.', { exact: true })).toBeVisible()
      if (shots) await page.screenshot({ path: join(shots, '06-자세-실행-전.png') })
      await run.click()
      await expect(run).toHaveText('실행 취소')
      await openTab(page, '마무리')
      await expect(button(page, '손에 쥔 참고')).toBeEnabled()
      await openTab(page, '자세')
      await expect(run).toHaveText('받기', { timeout: 30_000 })
      await expect(page.locator('.fd-pose-picture > img')).toHaveCount(4)
      await expect(page.locator('.fd-pose-state strong')).toHaveText(['맞음', '맞음', '맞음', '맞음'])
      expect(await store.hasDraft()).toBe(false)
      if (shots) await page.screenshot({ path: join(shots, '06-자세-받기-전.png') })
      await run.click()
      await expect(run).toHaveText('1판으로 확정')
      await expect(page.locator('.fd-pose-picture > img')).toHaveCount(4)
      const drawn = await store.readDraft()
      expect(drawn!.createdBy).toMatch(/^run:/)
      expect(drawn!.document.finish).toMatchObject({ kind: 'poses', poses: { held: { grip: { x: expect.any(Number) }, tip: { x: expect.any(Number) } } } })
      if (shots) await page.screenshot({ path: join(shots, '06-자세-그린-뒤.png') })
      await button(page, '자세 설정').click()
      await page.getByRole('tab', { name: '네 자세 다시', exact: true }).click()
      await expect(page.getByText(/AI가 네 자세를 그립니다 · 보통 \d+초 · /)).toBeVisible()
      await expect(button(page, 'Codex에 다시 요청')).toBeEnabled()
      await expect(button(page, '빨리 보기')).toBeEnabled()
      if (shots) await page.screenshot({ path: join(shots, '06-자세-다시.png') })
      // 한 자세만 다시: 나머지 셋은 그대로이고, 받기 전에 지금 자세와 견준다.
      const repainted = decodePng(Buffer.from(pictures[1], 'base64'))
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) if (repainted.data[(y * 32 + x) * 4] === 0xc0) setPixel(repainted, x, y, DARK)
      await ai.setPlan({ poses: { pictures: [encodePng(repainted).toString('base64')] } })
      const shown = () => page.locator('.fd-pose-picture > img').evaluateAll((all) => all.map((one) => (one as HTMLImageElement).src))
      const before = await shown()
      await page.getByRole('tab', { name: '정한 컷만 다시', exact: true }).click()
      await page.getByRole('group', { name: '다시 그릴 자세' }).getByRole('button', { name: '머리 위로 치켜듦', exact: true }).click()
      await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('날을 어둡게')
      await button(page, 'Codex에 다시 요청').click()
      await expect(run).toHaveText('받기', { timeout: 30_000 })
      let after: string[] = []
      await expect.poll(async () => {
        after = await shown()
        return after.map((src, i) => src === before[i])
      }).toEqual([true, false, true, true])
      if (shots) await page.screenshot({ path: join(shots, '06-자세-하나만.png') })
      await button(page, '지금 자세 보기').click()
      await expect.poll(shown).toEqual(before)
      await button(page, '새 자세 보기').click()
      await run.click()
      await expect(run).not.toHaveText('받기')
      await expect.poll(shown).toEqual(after)
    }, ai.env)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('빨리 보기는 AI 없이 앱이 돌린 네 자세를 넣는다', async () => {
  test.setTimeout(120_000)
  const { temp, root } = await library('자세 빨리 보기')
  try {
    const { asset, result } = await turnedItem(root, temp, 32)
    const store = new StageStore<PixelDocument>(asset, '06-poses')
    const png = (doc: PixelDocument, i: number) => framePng(asset, doc, doc.frames[i].id)
    await withApp(root, temp, async (page) => {
      await openAt(page, '막대', '자세')
      await button(page, '빨리 보기').click()
      await expect(page.locator('.ws-next')).toHaveText('받기', { timeout: 30_000 })
      await page.locator('.ws-next').click()
      await expect(page.locator('.ws-next')).toHaveText('1판으로 확정')
      await expect(page.locator('.fd-pose-picture > img')).toHaveCount(4)
      const { document } = (await store.readDraft())!
      for (const i of [0, 1, 2, 3]) expect((await png(document, i)).equals(await png(result.document, i)), `${i + 1}번 자세`).toBe(true)
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

for (const size of [32, 48] as const) test(`${size}px 아이템의 네 자세가 두 창 크기에서 겹치지 않는다`, async () => {
  test.setTimeout(120_000)
  const { temp, root } = await library('큰 아이템 자세')
  try {
    await poseItem(root, temp, size)
    await withApp(root, temp, async (page) => {
      await openAt(page, '막대', '자세')
      await expect(page.locator('.fd-pose-picture > img')).toHaveCount(4)
      const names = await page.locator('.fd-pose > figcaption').allTextContents()
      for (const [width, height] of SIZES) {
        await page.setViewportSize({ width, height })
        await expect.poll(() => page.evaluate(() => {
          const surface = document.querySelector('.ws-canvas')
          if (!surface) return ['캔버스 없음']
          const canvas = surface.getBoundingClientRect(), found: string[] = []
          for (const kind of ['.fd-pose-picture', '.fd-pose-state', '.fd-pose > figcaption']) {
            const boxes = Array.from(document.querySelectorAll(kind), (one) => one.getBoundingClientRect())
            if (boxes.length !== 4) found.push(`${kind} ${boxes.length}개`)
            boxes.forEach((box, i) => {
              if (box.left < canvas.left || box.right > canvas.right || box.top < canvas.top || box.bottom > canvas.bottom) found.push(`${kind} ${i} 화면 밖`)
              if (i && box.left < boxes[i - 1].right) found.push(`${kind} ${i - 1}과 ${i} 겹침`)
            })
          }
          return found
        }), { message: `${size}px ${width}×${height}` }).toEqual([])
        if (shots) await page.screenshot({ path: join(shots, `06-자세-${size}px-${width}x${height}.png`) })
      }
      await fits(page, `06-자세-${size}px-점`, names.flatMap((name) => [`${name} · 잡는 점 끌기`, `${name} · 끝점 끌기`]))
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('네 자세의 잡는 점과 끝점을 그림 위에서 끌고, 없는 점을 끌어 놓는다', async () => {
  test.setTimeout(120_000)
  const { temp, root } = await library('자세 시험')
  try {
    const store = await poseItem(root, temp, 16)
    const poses = async () => {
      const finish = (await store.readDraft()).document.finish
      if (finish?.kind !== 'poses') throw new Error('자세 값 없음')
      return finish.poses
    }
    const before = await poses()
    await withApp(root, temp, async (page, app) => {
      await openAt(page, '막대', '자세')
      const names = await page.locator('.fd-pose > figcaption').allTextContents()
      expect(names).toHaveLength(4)
      await expect(page.locator('.fd-pose-state strong')).toHaveText(['맞음', '맞음', '맞음', '맞음'])
      await fits(page, '05-자세-넷', names.flatMap((name) => [`${name} · 잡는 점 끌기`, `${name} · 끝점 끌기`]))
      const tip = `${names[0]} · 끝점 끌기`
      const scale = (await page.locator('.fd-pose-picture').first().boundingBox())!.width / 16
      // Dragged off the angle: only the zone and the words change until Esc.
      const handle = (await button(page, tip).boundingBox())!
      const at = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }
      await page.mouse.move(at.x, at.y)
      await page.mouse.down()
      await page.mouse.move(at.x, at.y + 5 * scale, { steps: 6 })
      await expect(page.locator('.fd-zone')).toHaveCount(1)
      await expect(page.locator('.fd-pose-state strong').first()).not.toHaveText('맞음')
      if (shots) await page.screenshot({ path: join(shots, '05-자세-끄는-중.png') })
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await page.waitForTimeout(500)
      await expect(page.locator('.fd-pose-state strong').first()).toHaveText('맞음')
      expect(await poses()).toEqual(before)
      // Along the blade by one cell and back with the undo.
      const { grip, tip: end } = before.held
      const toward = { x: Math.sign(grip!.x - end!.x), y: Math.abs(grip!.y - end!.y) > 2 ? Math.sign(grip!.y - end!.y) : 0 }
      await drag(page, tip, toward.x * scale, toward.y * scale)
      await expect.poll(async () => (await poses()).held.tip).not.toEqual(end)
      const moved = (await poses()).held.tip!
      expect((await poses()).held.grip).toEqual(grip)
      await expect(button(page, `${tip.replace(' · ', ' ').replace(' 끌기', '')} X 직접 적기`)).toHaveText(`X${moved.x}`)
      await undo(page).click()
      await expect.poll(poses).toEqual(before)
      await button(page, tip).focus()
      await page.keyboard.press('ArrowLeft')
      await expect.poll(async () => (await poses()).held.tip).toEqual({ ...end!, x: end!.x - 1 })
      // The handle keeps the focus, so the arrow keys go on.
      await page.keyboard.press('ArrowLeft')
      await expect.poll(async () => (await poses()).held.tip).toEqual({ ...end!, x: end!.x - 2 })
      await undo(page).click()
      await expect.poll(async () => (await poses()).held.tip).toEqual({ ...end!, x: end!.x - 1 })
      await undo(page).click()
      await expect.poll(poses).toEqual(before)
      // 저장하는 사이에 누른 방향키와 다른 컷의 점 끌기가 모두 남는다.
      const saving = await pauseIpc(app, STAGE_IPC.setFinish)
      await button(page, tip).focus()
      await page.keyboard.press('ArrowLeft')
      await saving.wait()
      await page.keyboard.press('ArrowUp')
      const other = before.raised
      await drag(page, `${names[1]} · 끝점 끌기`, 0, (other.grip!.y > other.tip!.y ? 1 : -1) * scale, { alt: true })
      await saving.resume()
      await expect.poll(poses).toEqual({ ...before, held: { ...before.held, tip: { x: end!.x - 1, y: end!.y - 1 } },
        raised: { ...other, tip: { ...other.tip!, y: other.tip!.y + (other.grip!.y > other.tip!.y ? 1 : -1) } } })
      for (let i = 0; i < 3; i++) await undo(page).click()
      await expect.poll(poses).toEqual(before)
      // Taken off, then dropped back from beside the picture; a drop outside places nothing.
      await button(page, tip).focus()
      await button(page, '점 빼기').click()
      await expect.poll(async () => (await poses()).held.tip).toBeNull()
      await expect(page.locator('.fd-pose-state strong').first()).toHaveText('끝점 없음')
      await fits(page, '06-끝점-없음', [tip])
      await drag(page, tip, 0, 12)
      expect((await poses()).held.tip).toBeNull()
      const picture = (await page.locator('.fd-pose-picture').first().boundingBox())!
      const off = (await button(page, tip).boundingBox())!
      await drag(page, tip, picture.x + (end!.x + 0.5) * picture.width / 16 - off.x - off.width / 2, picture.y + (end!.y + 0.5) * picture.height / 16 - off.y - off.height / 2)
      await expect.poll(poses).toEqual(before)
      await write(page, tip, `${tip.replace(' · ', ' ').replace(' 끌기', '')} Y`, '', String(end!.y - 1))
      await expect.poll(async () => (await poses()).held.tip).toEqual({ ...end!, y: end!.y - 1 })
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('픽셀 이펙트의 기준점을 끌고 시간표에서 반복을 바꾼다', async () => {
  test.setTimeout(120_000)
  const { temp, root } = await library('이펙트 시험')
  try {
    const { asset } = await createKindAsset({ root, name: '불씨', request: '불씨', gameId: null, settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 3, durationMs: 120, loop: true } } })
    const image = blankImage(16, 16)
    for (let y = 5; y < 11; y++) for (let x = 5; x < 11; x++) setPixel(image, x, y, RED)
    const first = new StageStore<PixelDocument>(asset, '02-pixel')
    await first.createDraft(pixelDocument(16, 16, [RED], await asset.blobs.put(encodePng(image), 'png')), 'human')
    await first.commitVersion('human')
    const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
    await prepareEffectWorkspace(target)
    const frames = new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE)
    await frames.commitVersion('human')
    const hero = blankImage(16, 24)
    for (let y = 4; y < 23; y++) for (let x = 5; x < 11; x++) setPixel(hero, x, y, DARK)
    const png = join(temp, 'hero.png')
    await writeFile(png, encodePng(hero))
    const lib = await openLibrary(root)
    const { assetId: heroId } = await importPicture(lib, png, { name: '인형', palette: [DARK, RED] })
    const heroTouch = new StageStore<PixelDocument>(await openAsset(lib, heroId), '04-touch')
    await heroTouch.commitVersion('human')
    const { stageId: motion } = await createMotion({ root, assetId: heroId }, { name: '서기', description: '서 있습니다', frameCount: 2, loop: true })
    const heroBase = (await heroTouch.latestVersion())!.document
    await new StageStore<PixelDocument>(await openAsset(lib, heroId), motion).createDraft({ ...heroBase, frames: [...heroBase.frames, { id: 'm2', durationMs: 100 }] }, 'human')
    const store = new StageStore<PixelDocument>(asset, EFFECT_FINISH_STAGE)
    const finish = async () => {
      const saved = (await store.readDraft()).document.finish
      return saved?.kind === 'effect' ? { anchor: saved.anchor, loop: saved.loop } : null
    }
    await withApp(root, temp, async (page, app) => {
      await openAt(page, '불씨', '마무리')
      await button(page, '마무리').last().click()
      await expect(button(page, '기준점 끌기')).toBeEnabled({ timeout: 30_000 })
      const start = (await finish())!
      expect(start).toEqual({ anchor: { x: 8, y: 8 }, loop: true })
      await fits(page, '07-이펙트-기준점', ['기준점 끌기'])
      // 캐릭터의 맞은 자리에 기준점이 놓인다.
      const hit = page.getByRole('figure', { name: '맞은 자리에서 보기' })
      await expect(hit).toBeVisible()
      const offset = () => hit.evaluate((node) => {
        const mark = node.querySelector('i')!.getBoundingClientRect(), effect = node.querySelector('img[alt="맞은 자리의 이펙트"]')!.getBoundingClientRect()
        return [(mark.left + mark.width / 2 - effect.left) * 16 / effect.width, (mark.top + mark.height / 2 - effect.top) * 16 / effect.height].map(Math.round)
      })
      expect(await offset()).toEqual([8, 8])
      // 바닥 띠가 이 칸을 덮지 않는다.
      expect(await hit.evaluate((node) => {
        const r = node.getBoundingClientRect()
        const cover = document.elementsFromPoint(r.left + r.width / 2, r.bottom - 8)[0]
        return node.contains(cover)
      })).toBe(true)
      // 확대 · 축소는 그대로 듣는다.
      const wide = (await page.locator('.fx-preview-art').boundingBox())!.width
      await button(page, '축소').click()
      expect((await page.locator('.fx-preview-art').boundingBox())!.width).toBeLessThan(wide)
      await button(page, '확대').click()
      const scale = (await page.locator('.fx-preview-art').boundingBox())!.width / 16
      await drag(page, '기준점 끌기', 3 * scale, 2 * scale, { escape: true })
      expect(await finish()).toEqual(start)
      await drag(page, '기준점 끌기', 3 * scale, 2 * scale)
      await expect.poll(finish).toEqual({ anchor: { x: 11, y: 10 }, loop: true })
      expect(await offset()).toEqual([11, 10])
      // 그림을 누르면 그 자리로 옮긴다.
      const art = (await page.locator('.fx-preview-art').boundingBox())!
      await page.mouse.click(art.x + 2 * scale, art.y + 3 * scale)
      await expect.poll(finish).toEqual({ anchor: { x: 2, y: 3 }, loop: true })
      await undo(page).click()
      await expect.poll(finish).toEqual({ anchor: { x: 11, y: 10 }, loop: true })
      // The change was checked again, so the new values can be confirmed.
      await expect.poll(async () => (await openStage({ ...target, stageId: EFFECT_FINISH_STAGE })).checks?.checks.find(({ id }) => id === 'finish-run')?.ok, { timeout: 20_000 }).toBe(true)
      await undo(page).click()
      await expect.poll(finish).toEqual(start)
      await button(page, '기준점 끌기').focus()
      await page.keyboard.press('ArrowUp')
      await expect.poll(finish).toEqual({ anchor: { x: 8, y: 7 }, loop: true })
      const loop = page.getByRole('switch', { name: '반복' })
      await loop.click()
      await expect.poll(finish).toEqual({ anchor: { x: 8, y: 7 }, loop: false })
      await expect(loop).toHaveAttribute('aria-checked', 'false')
      await fits(page, '08-이펙트-한-번', ['기준점 끌기'])
      await page.locator('.fxf-loop').first().click()
      await expect.poll(finish).toEqual({ anchor: { x: 8, y: 7 }, loop: true })
      await write(page, '기준점 끌기', '기준점 X', '', '5')
      await expect.poll(finish).toEqual({ anchor: { x: 5, y: 7 }, loop: true })
      // 저장하는 사이에 누른 방향키, 반복, 그림 누르기가 모두 남는다.
      const saving = await pauseIpc(app, STAGE_IPC.setFinish)
      await button(page, '기준점 끌기').focus()
      await page.keyboard.press('ArrowUp')
      await saving.wait()
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('ArrowLeft')
      await loop.click()
      await expect(loop).toHaveAttribute('aria-checked', 'false')
      await saving.resume()
      await expect.poll(finish).toEqual({ anchor: { x: 4, y: 5 }, loop: false })
      // 되돌리는 사이에 누른 방향키는 되돌린 값에서 움직인다.
      const undoing = await pauseIpc(app, STAGE_IPC.undoFinish)
      await undo(page).click()
      await undoing.wait()
      await undo(page).click()
      await button(page, '기준점 끌기').focus()
      await page.keyboard.press('ArrowRight')
      await undoing.resume()
      await expect.poll(finish).toEqual({ anchor: { x: 6, y: 6 }, loop: true })
      await undo(page).click()
      await undo(page).click()
      await expect.poll(finish).toEqual({ anchor: { x: 5, y: 7 }, loop: true })
      // 다른 곳에서 바뀌어 저장이 거절되면 까닭과 바뀐 값이 보이고, 이어서 고칠 수 있다.
      const refused = await pauseIpc(app, STAGE_IPC.setFinish, { before: true })
      await button(page, '기준점 끌기').focus()
      await page.keyboard.press('ArrowUp')
      await refused.wait()
      const elsewhere = await openStage({ ...target, stageId: EFFECT_FINISH_STAGE })
      await setFinish({ ...target, stageId: EFFECT_FINISH_STAGE }, { kind: 'effect', anchor: { x: 9, y: 9 }, loop: true }, elsewhere.draft!.documentHash)
      await loop.click()
      await refused.resume()
      await expect(page.locator('.ws-note').first()).toHaveText('화면을 연 뒤 작업본이 바뀌었습니다. 다시 열어 주세요')
      await expect(loop).toHaveAttribute('aria-checked', 'true')
      await button(page, '기준점 끌기').focus()
      await expect(button(page, '기준점 X 직접 적기')).toHaveText('X9')
      expect(await finish()).toEqual({ anchor: { x: 9, y: 9 }, loop: true })
      await button(page, '기준점 끌기').focus()
      await page.keyboard.press('ArrowLeft')
      await expect.poll(finish).toEqual({ anchor: { x: 8, y: 9 }, loop: true })
      await expect(page.locator('.ws-note').first()).not.toContainText('작업본이 바뀌었습니다')
      await undo(page).click()
      await undo(page).click()
      await expect.poll(finish).toEqual({ anchor: { x: 5, y: 7 }, loop: true })
      // 바꾼 값은 「마무리」로 새 판이 된다.
      const before = (await store.latestVersion())!.version
      await expect(page.locator('.ws-bar').getByRole('button', { name: '마무리', exact: true }).last()).toBeEnabled({ timeout: 30_000 })
      await page.locator('.ws-bar').getByRole('button', { name: '마무리', exact: true }).last().click()
      await expect.poll(async () => (await store.latestVersion())!.version, { timeout: 20_000 }).toBe(before + 1)
      expect((await store.latestVersion())!.document.finish).toEqual({ kind: 'effect', anchor: { x: 5, y: 7 }, loop: true })
    })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
