import { expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash } from '../../src/core/stage'
import { oldPlan, planCuts } from '../fixtures/oldPlan'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, openStage } from './w82Tabs'

requirePrereqs('python', 'onboarding')

const names = (page: Page) => page.locator('.sq-name')
const undo = (page: Page) => page.locator('.ws-status').getByRole('button', { name: /^되돌리기/ })

async function dragTo(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 5 })
  await page.mouse.up()
}

test('W201: 동작을 이어 보며 튀는 컷을 옮기면 작업본에만 들어가고 되돌릴 수 있다', async () => {
  test.setTimeout(150_000)
  const { fixture, assetId, open } = await tallCopy('W201 이어 보기')
  const root = join(fixture.library.root, '..')
  // The game this character goes to: one side room with a floor, known to the app only through Workbench's list.
  const room = join(root, 'game', 'assets/characters/ruin')
  await mkdir(room, { recursive: true })
  const ground = blankImage(320, 160)
  for (let y = 128; y < 160; y++) for (let x = 0; x < 320; x++) setPixel(ground, x, y, '#604030')
  await writeFile(join(room, 'map-ground.png'), encodePng(ground))
  await writeFile(join(room, 'asset.json'), JSON.stringify({ displayName: '노을 폐허' }))
  await writeFile(join(room, 'map.json'), JSON.stringify({ kind: 'map', view: 'side', size: [20, 10], tileSize: 16,
    pass: Array.from({ length: 10 }, (_, y) => (y < 8 ? '.' : '#').repeat(20)), actors: [{ tag: 'player', at: [160, 128] }], pictures: [] }))
  await writeFile(join(root, 'game', 'project.godot'), '[display]\nwindow/size/viewport_width=480\nwindow/size/viewport_height=270\nwindow/stretch/mode="viewport"\n')
  await writeFile(join(root, 'workbench.json'), JSON.stringify({ games: [{ id: 'w201', path: join(root, 'game'), name: '등불' }] }))
  const metaPath = join(fixture.library.root, 'assets', assetId, 'meta.json')
  const { stage: idle } = await oldPlan(fixture.library, assetId, { name: '대기', cuts: planCuts(2), loop: true })
  const { stage: hit } = await oldPlan(fixture.library, assetId, { name: '공격', cuts: planCuts(3) })
  await idle.commitVersion('human')
  await hit.commitVersion('human')
  await writeFile(metaPath, JSON.stringify({ ...JSON.parse(await readFile(metaPath, 'utf8')), profile: { gameId: 'w201', version: 1 } }))
  const before = documentHash((await hit.readVersion(1)).document)
  const draft = async () => documentHash((await hit.readDraft()).document)
  try {
    await open(async (page, app) => {
      await app.evaluate((_electron, path) => { process.env.AIXEL_WORKBENCH_CONFIG = path }, join(root, 'workbench.json'))
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^공격/)
      await expectMotion(page, '공격', 30_000)
      await page.getByRole('button', { name: '이어 보기', exact: true }).click()
      const canvas = page.locator('.sq-canvas')
      await expect(names(page)).toHaveText(['대기', '공격', '대기'], { timeout: 20_000 })
      await expect(page.getByLabel('뒤에 깔 방')).toHaveValue('ruin')
      // Cuts without a 모형 pose cannot be measured: no number is made up.
      await expect(page.locator('.sq-say')).toHaveText(/공격 3 → 대기 1\s+잴 수 없음/)
      await expect(page.locator('.sq-cut[data-loop]')).toHaveCount(3)

      await page.getByRole('button', { name: '공격 컷 3', exact: true }).click()
      const zoom = page.getByLabel('확대')
      const gameSize = await page.evaluate(() => Math.max(1, Math.floor(Math.min(screen.availWidth * devicePixelRatio * 0.85 / 480, screen.availHeight * devicePixelRatio * 0.85 / 270))) / devicePixelRatio)
      await expect(zoom).toHaveValue(gameSize < 2 ? '2' : 'game')
      await zoom.selectOption('game')
      await expect(zoom).toHaveValue('game')
      await zoom.selectOption('2')
      const label = await canvas.getAttribute('aria-label')
      expect(label).toBe('공격 컷 3 · 노을 폐허')
      const box = (await canvas.boundingBox())!
      // The room is 640 wide at 2배, in the middle of the canvas; the person stands in the middle of the room.
      const body = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      await dragTo(page, body, { x: body.x + 4, y: body.y })
      await expect(page.locator('.sq-fix')).toContainText('옮긴 거리 2, 0px')
      await expect.poll(draft).not.toBe(before)
      const moved = await draft()
      expect(documentHash((await hit.readVersion(1)).document)).toBe(before)

      await undo(page).click()
      await expect.poll(draft).toBe(before)
      await expect(page.locator('.sq-fix')).not.toContainText('옮긴 거리')
      await page.keyboard.press('ControlOrMeta+Shift+z')
      await expect.poll(draft).toBe(moved)
      await page.getByRole('button', { name: '원래대로' }).click()
      await expect.poll(draft).toBe(before)

      // Right after, while that move may still be saving: the steps keep the order they were made in.
      await names(page).nth(1).press('ArrowLeft')
      await expect(names(page)).toHaveText(['공격', '대기', '대기'])
      await page.locator('.sq-tray').getByRole('button', { name: '공격' }).click()
      await expect(names(page)).toHaveText(['공격', '대기', '대기', '공격'])
      await page.locator('.sq-remove').first().click()
      await expect(names(page)).toHaveText(['대기', '대기', '공격'])
      await undo(page).click()
      await undo(page).click()
      await undo(page).click()
      await expect(names(page)).toHaveText(['대기', '공격', '대기'])

      const handle = page.getByRole('slider', { name: '되풀이할 앞쪽 컷 수' })
      await page.locator('.sq-boundary').last().click()
      await handle.press('ArrowLeft')
      await expect(page.locator('.sq-cut[data-loop]')).toHaveCount(4)
      await page.screenshot({ path: test.info().outputPath('sequence.png') })

      await page.getByRole('button', { name: '공격 컷 2', exact: true }).click()
      await page.getByRole('button', { name: '픽셀 고치기' }).click()
      await expectMotion(page, '공격', 30_000)
      await expect(page.locator('.wt-cut[aria-pressed="true"]')).toContainText('컷 2')
    })
    expect(documentHash((await hit.readVersion(1)).document)).toBe(before)
  } finally {
    await fixture.dispose()
  }
})
