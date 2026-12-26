// W233: poses an AI read come back with their movement put right, what is left is shown on the way of the body's middle,
// and 「고치기」, 되돌리기 and the drawing go on from there. With a stand-in AI.
import { _electron as electron, expect, test } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { openLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { motionLength, type MotionDoc } from '../../src/shared/mannequinMotion'
import type { PoseCopy } from '../../src/shared/motionPose'
import { confirmTestStage, seedTouch } from '../fixtures/rigCharacter'
import { writeTestSettings } from './taskFixture'

test('요청한 자세의 움직임을 앱이 맞추고, 남은 컷을 고치고 되돌린 뒤 그린다', async ({}, info) => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w233-'))
  const shot = (name: string): string => process.env.W233_SHOTS ? join(process.env.W233_SHOTS, `${name}.png`) : info.outputPath(`${name}.png`)
  try {
    const lib = await createLibrary(join(temp, 'lib'), '움직임 시험')
    const { asset } = await createCharacter(lib.root, { name: '도약', request: '도약', gameId: null, partRig: 'biped', mannequin: true })
    const picture = blankImage(64, 64)
    for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(picture, x, y, '#c0602e')
    await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
    await seedTouch(asset, picture)
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
    await openStage(target)
    await confirmTestStage(target)

    await writeTestSettings(join(temp, 'electron'), { agyDraw: false })
    const bin = join(temp, 'bin')
    await mkdir(bin)
    await mkdir(join(temp, 'codex-account'))
    const answer = async (plan: unknown): Promise<void> => {
      await writeFile(join(bin, 'plan.json'), JSON.stringify(plan))
      await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN="$(cat '${join(bin, 'plan.json')}')" exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"\n`)
      await chmod(join(bin, 'codex'), 0o755)
    }
    const files = await Promise.all(['sheet', 'cut'].map(async (name) => {
      const file = join(temp, `${name}.png`)
      const image = name === 'cut' ? picture : blankImage(192, 128)
      if (name === 'sheet') for (let y = 0; y < 128; y++) for (let x = 0; x < 192; x++) setPixel(image, x, y, '#a0a040')
      await writeFile(file, encodePng(image))
      return file
    }))
    // The poses a real AI read, on a body that does not curl.
    const flip = JSON.parse(await readFile('tests/fixtures/real-front-flip.json', 'utf8')) as MotionDoc
    const modelPose = flip.cuts.flatMap(({ id }) => {
      const values = Object.fromEntries(Object.entries(flip.keys[id].pose).filter(([key]) => !key.endsWith('.curl')).map(([key, after]) => [key, { before: 0, after }]))
      return id === 'c1' || id === 'c5' || !Object.keys(values).length ? [] : [{ cut: id, values, reason: '시안의 자세' }]
    })
    const moments = flip.cuts.map(({ label, ms, air }) => ({ label, time: ms, air: !!air }))
    const copy = async (): Promise<PoseCopy> => (JSON.parse(await readFile(join(asset.dir, 'motion-look.json'), 'utf8')) as { copies: PoseCopy[] }).copies[0]
    const motion = async (): Promise<MotionDoc> => (await openLibraryDoc(lib, 'motion', (await copy()).id)).document as MotionDoc

    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root,
      PATH: `${bin}:${process.env.PATH ?? ''}`, CODEX_HOME: join(temp, 'codex-account'), AIXEL_FAKE_STYLE_CALLS: join(temp, 'calls.jsonl'), QUIET_WINDOW: '1' } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      page.on('dialog', (dialog) => void dialog.accept())
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      await page.getByRole('button', { name: '도약', exact: true }).first().click()
      await page.locator('.ws-map [data-tab=new]').click()
      await page.getByLabel('동작 고르기').getByRole('button', { name: 'AI 그림 8컷으로 시작' }).click()
      const work = page.getByLabel('AI 그림 8컷', { exact: true })
      await work.getByLabel('동작 이름').fill('공중제비')
      await work.getByLabel('한 줄 설명').fill('제자리에서 뛰어올라 앞으로 한 바퀴 돌고 착지한다')
      await work.getByLabel('도는 방향').selectOption('forward')
      await answer({ sketch: [{ png: files[0] }], moments })
      const todo = page.locator('.ws-todo')
      await todo.getByRole('button', { name: /^8컷 시안 받기/ }).click()
      const cuts = work.locator('ol li')
      await expect(cuts).toHaveCount(8, { timeout: 30_000 })
      await cuts.nth(4).getByRole('button', { name: '사이 컷으로' }).click()
      await answer({ modelPose, movementCheck: true })
      await todo.getByRole('button', { name: /^자세 읽기/ }).click()

      // 1. The app put right what it can; the AI heard the rest once.
      const pose = page.locator('.motion-pose')
      const status = pose.locator('div[role=status]')
      await expect(status).toContainText('자세 잡기 끝', { timeout: 40_000 })
      await status.getByText('AI 답').click()
      await expect(status).toContainText('움직임 검사(한 번만 알려 드립니다)')
      await expect(status).toContainText('움직임에 맞춰 앱이 고침')
      await status.getByText('AI 답').click()
      const read = await motion()
      expect(Object.keys(read.keys)).not.toContain('c5')

      // 2. The cut filled in between two keys is still off: it says why when pressed.
      const path = pose.getByRole('group', { name: '몸 중심이 지나는 길' })
      const wrong = path.getByRole('button', { name: /컷 어긋남$/ })
      const before = await wrong.count()
      expect(before).toBeGreaterThan(0)
      await expect(pose.locator('.mp-left')).toHaveText(`어긋난 컷 ${before}`)
      await wrong.last().click()
      await expect(pose.locator('.mp-reasons')).toContainText('·')
      // On the sheet, not on the model beside it.
      await expect(pose.locator('.mp-model .mp-path')).toHaveCount(0)
      await page.screenshot({ path: shot('1-wrong') })
      await pose.getByText(/^움직임 · 중력 /).click()
      await expect(pose.locator('.mp-checks section')).toContainText('끝과 처음 · 해당 없음 (반복하지 않는 동작)')
      await page.screenshot({ path: shot('2-checks') })
      await pose.getByText(/^움직임 · 중력 /).click()

      // 3. One press puts it right, one undo takes it back.
      const fix = pose.getByRole('button', { name: '고치기', exact: true })
      await fix.click()
      await expect(status).toContainText('고침 · ')
      await expect.poll(() => wrong.count()).toBeLessThan(before)
      const fixed = await motion()
      expect(Object.keys(fixed.keys)).toContain('c5')
      await page.screenshot({ path: shot('3-fixed') })
      await pose.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect.poll(motion).toEqual(read)
      await expect(wrong).toHaveCount(before)
      await pose.getByRole('button', { name: '다시', exact: true }).click()
      await expect.poll(motion).toEqual(fixed)

      // The feet still come down all at once: the cut says so, and takes more after it.
      const cards = pose.locator('article')
      const total = fixed.cuts.length
      await expect(pose.locator('.mp-left')).toHaveText('어긋난 컷 1')
      await expect(fix).toHaveCount(0)
      await path.getByRole('button', { name: '6번 컷 어긋남', exact: true }).click()
      await expect(cards.nth(5).locator('.mp-why')).toHaveText('6→7컷 · 발이 한꺼번에 떨어집니다. 착지 전에 발을 내리는 사이 컷을 더해 보세요.')
      await page.screenshot({ path: shot('3b-gap') })
      await cards.nth(5).getByRole('button', { name: '다음 컷 사이에 컷 더하기' }).click()
      await expect(cards).toHaveCount(total + 1)
      await fix.click()
      await expect(fix).toHaveCount(0)
      await expect(wrong).toHaveCount(0)
      await page.screenshot({ path: shot('3c-added-6') })
      for (const count of [1, 0]) {
        await pose.getByRole('button', { name: '되돌리기', exact: true }).click()
        await expect(cards).toHaveCount(total + count)
      }
      await expect.poll(motion).toEqual(fixed)

      // 4. The top of the leap goes up, and its time with it.
      const top = path.getByRole('button', { name: '뛰는 높이' })
      const at = (await top.boundingBox())!
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
      await page.mouse.down()
      await page.mouse.move(at.x + at.width / 2, at.y - 30, { steps: 4 })
      await expect(status).toContainText('떠 있는 시간')
      await page.screenshot({ path: shot('4-lift') })
      await page.mouse.up()
      await expect(pose).toHaveAttribute('aria-busy', 'false')
      await expect(status).toContainText('떠 있는 시간')
      await expect.poll(async () => motionLength((await motion()).cuts)).toBeGreaterThan(motionLength(fixed.cuts))
      await pose.getByText(/^움직임 · 중력 /).click()
      await pose.getByLabel('느낌').selectOption('big')
      await expect.poll(async () => (await copy()).feel).toBe('big')

      await pose.getByText(/^움직임 · 중력 /).click()

      // 5. What is left does not stop the drawing.
      await answer({ directCuts: flip.cuts.map(() => files[1]) })
      await pose.getByText('▶ 원래 속도').click()
      const draw = pose.getByRole('button', { name: /자세 정하고 그리기/ })
      await expect(draw).toBeEnabled({ timeout: 20_000 })
      await page.screenshot({ path: shot('5-draw') })
      await draw.click()
      const take = page.locator('.motion-compare').getByRole('button', { name: '8컷 받기' })
      await expect(take).toBeEnabled({ timeout: 60_000 })
      await take.click()
      await expect(page.locator('.motion-compare')).toHaveCount(0, { timeout: 30_000 })
      await expect(page.locator('body')).toContainText('자세보다', { timeout: 30_000 })
      await page.screenshot({ path: shot('6-drawn') })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
