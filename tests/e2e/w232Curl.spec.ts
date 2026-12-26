// W232: a part made able to curl, curled by dragging on the pose screens, played and undone.
import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { listBodyPlans, loadLibraryBodyPlans } from '../../src/core/bodyPlanLibrary'
import { createLibrary } from '../../src/core/library'
import { listMannequinLibrary, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { bodyPlan } from '../../src/shared/bodyPlan'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { confirmTestStage, seedTouch } from '../fixtures/rigCharacter'
import { writeTestSettings } from './taskFixture'

/** Pulls a handle by (dx, dy) CSS pixels; `during` looks while it is held. */
async function pull(page: Page, handle: Locator, dx: number, dy: number, during?: () => Promise<void>): Promise<void> {
  const box = (await handle.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 8 })
  await during?.()
  await page.mouse.up()
}

test('W232 고른 부위의 벤드를 켜고, 끌어서 휘고, 재생하고, 되돌린다', async ({}, info) => {
  test.setTimeout(150_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w232-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), 'W232 벤드')
    const { asset } = await createCharacter(lib.root, { name: '사람', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
    const image = blankImage(64, 64)
    for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
    await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
    await seedTouch(asset, image)
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
    await openStage(target)
    await confirmTestStage(target)
    const fit = async () => mannequinLayer((await new StageStore<PixelDocument>(await openAsset(lib, asset.meta.assetId), MANNEQUIN_STAGE).readDraft()).document)!.layer.mannequin
    const motions = async () => (await listMannequinLibrary(lib)).filter(({ kind }) => kind === 'motion')
    const motion = async (id: string) => (await openLibraryDoc(lib, 'motion', id)).document as MotionDoc

    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      page.on('dialog', (dialog) => void dialog.accept())
      await page.setViewportSize({ width: 1280, height: 800 })
      const shot = async (name: string): Promise<void> => {
        await page.screenshot({ path: process.env.W232_SHOTS ? join(process.env.W232_SHOTS, `${name}.png`) : info.outputPath(`${name}.png`) })
      }
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const curl = page.locator('.mq-curl-handle')
      const value = page.locator('[data-tag=curl]')
      const straight = /앞으로\s*0°\s*왼쪽으로\s*0°/
      const part = (name: string) => page.locator('.mq-part').filter({ hasText: name }).first()
      const toggle = page.getByRole('button', { name: /^벤드/ })

      // 1. The character's 모형: the trunk of a new person already curls; off says what happens, and one undo brings it back.
      await page.getByRole('button', { name: '사람', exact: true }).first().click()
      await page.locator('.ws-map [data-tab=blocks]').click()
      await page.getByRole('group', { name: '만드는 방법' }).getByRole('button', { name: '모형 맞추기', exact: true }).click()
      await expect(button('모형 칸으로')).toBeVisible({ timeout: 30_000 })
      await part('몸통').click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      await shot('01-model-torso-on')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'false')
      await expect(page.locator('.mq-props')).toContainText('다시 켜면 돌아옵니다')
      expect((await fit()).templateVersion).toBe(1)
      await shot('02-model-torso-off')
      await button('되돌리기').first().click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      // Another box: the character gets its own body.
      await part('왼 위팔').click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'false')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.mq-props')).toContainText('이 캐릭터용 몸 틀')
      await shot('03-model-arm-on')
      await loadLibraryBodyPlans(lib)
      const own = await fit()
      expect(bodyPlan(own.template, own.templateVersion)!.parts.filter((p) => p.curl).map(({ id }) => id)).toEqual(['torso', 'arm_l_up', 'arm_r_up'])
      await button('모형 칸으로').click()
      await expect(button('모형 칸으로')).toHaveCount(0)

      // 2. A person's motion in the library: one drag is one edit, the value stays beside the handle.
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await page.getByLabel('기본 동작').selectOption('humanoid-stand')
      await button('복사해 새 동작 만들기').click()
      await expect(page.locator('.ed-title')).toHaveText('내 동작 · 편집기')
      const id = (await motions())[0].id
      await button('옆모습').click()
      await part('몸통').click()
      await curl.focus()
      await expect(value).toHaveText(straight)
      await shot('04-pose-straight')
      await pull(page, curl, 80, 0, async () => {
        await expect(value).not.toHaveText(straight)
        await shot('05-pose-dragging')
      })
      const bent = async (): Promise<number> => (await motion(id)).keys.c1.pose['torso.curl'] ?? 0
      await expect.poll(bent).toBeGreaterThan(30)
      const first = await bent()
      expect((await motion(id)).keys.c1.pose['torso.curl_side'] ?? 0).toBe(0)
      await shot('06-pose-curled')
      await button('되돌리기').click()
      await expect.poll(bent).toBe(0)
      await button('다시 하기').click()
      await expect.poll(bent).toBe(first)
      await curl.focus()
      await page.keyboard.press('Shift+ArrowRight')
      await expect.poll(bent).toBe(first + 15)
      await expect(curl).toHaveAttribute('aria-disabled', 'false')
      await page.keyboard.press('ArrowUp')
      await expect.poll(async () => Math.abs((await motion(id)).keys.c1.pose['torso.curl_side'] ?? 0)).toBe(5)
      await expect(curl).toHaveAttribute('aria-disabled', 'false')
      // W233: keys pressed while the one before is being saved are added too.
      for (const [key, sum] of [['ArrowLeft', first - 5], ['ArrowRight', first + 15]] as const) {
        for (let i = 0; i < 4; i++) await page.keyboard.press(key)
        await expect.poll(bent).toBe(sum)
        await expect(curl).toHaveAttribute('aria-disabled', 'false')
      }
      // Esc drops a drag.
      await pull(page, curl, -60, 0, async () => { await page.keyboard.press('Escape') })
      expect(await bent()).toBe(first + 15)

      // Hold the list refresh after both the immediate save and the deferred save.
      // A key pressed during either refresh still belongs to this cut.
      await app.evaluate(({ ipcMain }) => {
        const channel = 'mannequin-library:list'
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]> })._invokeHandlers
        const list = handlers.get(channel)!
        const control = { count: 0, release: () => {} }
        Object.assign(globalThis, { curlList: control })
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, async (...args) => {
          if (control.count < 2) await new Promise<void>((resolve) => {
            control.count++
            control.release = resolve
          })
          return list(...args)
        })
      })
      await curl.focus()
      await page.keyboard.press('ArrowLeft')
      for (const count of [1, 2]) {
        await expect.poll(() => app.evaluate(() => (globalThis as unknown as { curlList: { count: number } }).curlList.count)).toBe(count)
        await expect(curl).toHaveAttribute('aria-disabled', 'true')
        try {
          await page.keyboard.press('ArrowLeft')
        } finally {
          await app.evaluate(() => (globalThis as unknown as { curlList: { release: () => void } }).curlList.release())
        }
      }
      await expect.poll(bent).toBe(first)
      await button('쿼터뷰').click()
      await shot('07-pose-quarter')
      await page.getByRole('button', { name: /재생/ }).first().click()
      await page.waitForTimeout(300)
      await shot('08-pose-playing')
      await page.getByRole('button', { name: /멈춤|정지/ }).first().click()

      // 3. A body with a tail, made able to curl in the 몸 틀 editor.
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      const card = page.locator('.mannequin-card')
      await card.getByLabel('새 몸 틀의 시작').selectOption({ label: '네발짐승 2판' })
      await card.getByRole('button', { name: '복사해 새 몸 틀 만들기', exact: true }).click()
      await expect(page.locator('h1:visible')).toHaveText('몸 틀 · 편집기')
      for (const name of ['꼬리 1', '꼬리 2', '꼬리 3']) {
        await page.locator('.bp-tree .mq-part', { hasText: name }).first().click()
        await toggle.click()
        await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      }
      await shot('09-body-tail-on')
      await button('판 확정').click()
      await expect(page.locator('.ed-state').first()).toHaveText('이미 확정한 판입니다.')
      await loadLibraryBodyPlans(lib)
      const body = (await listBodyPlans(lib)).items.find(({ builtIn, id: plan }) => !builtIn && bodyPlan(plan, 1)?.parts.some(({ id: p, curl: on }) => p === 'tail_1' && on))!
      const tail = await startMotion(lib, { template: body.id, templateVersion: 1 })
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await card.getByRole('button', { name: (await motion(tail)).name, exact: true }).click()
      await button('옆모습').click()
      for (const name of ['꼬리 1', '꼬리 2', '꼬리 3']) {
        await part(name).click()
        await pull(page, curl, 0, -60)
        await expect(value).not.toHaveText(/위로\s*0°/)
      }
      await expect.poll(async () => Object.keys((await motion(tail)).keys.a.pose).filter((key) => key.endsWith('.curl'))).toHaveLength(3)
      await shot('10-tail-curled')

      // 4. The character's own pose screen has the same handle.
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await page.getByRole('button', { name: '사람', exact: true }).first().click()
      await page.locator('.ws-map [data-tab=new]').click()
      const picker = page.getByLabel('동작 고르기')
      await picker.getByRole('button', { name: '구르기', exact: true }).first().click()
      await picker.getByRole('button', { name: '이 동작으로 자세 만들기' }).click()
      const pose = page.locator('.motion-pose')
      await expect(pose.locator('header')).toContainText('구르기 / 자세')
      const copies = async () => (await motions()).filter(({ name }) => name.startsWith('구르기'))
      await pose.getByRole('button', { name: '몸통', exact: true }).click()
      // The rings and the 벤드 handle never cover each other, whichever way the character faces.
      const directions = pose.locator('nav > button').filter({ hasText: /^(오른쪽|왼쪽|아래쪽|위쪽)/ })
      for (let n = 0; n < await directions.count(); n++) {
        await directions.nth(n).click()
        await expect(directions.nth(n)).toHaveAttribute('aria-pressed', 'true')
        await expect(curl).toBeVisible()
        const middles = await pose.locator('.mp-knob, .mq-curl-handle').evaluateAll((all) => all.map((one) => {
          const { x, y, width, height } = one.getBoundingClientRect()
          return { x: x + width / 2, y: y + height / 2, curl: one.matches('.mq-curl-handle') }
        }))
        const hook = middles.find((one) => one.curl)!
        expect(middles.length).toBe(4)
        for (const knob of middles) if (!knob.curl) expect(Math.hypot(knob.x - hook.x, knob.y - hook.y), `방향 ${n}`).toBeGreaterThanOrEqual(18)
        await shot(`13-character-direction-${n}`)
      }
      await directions.first().click()
      await pull(page, curl, 70, 0, async () => {
        expect((await value.boundingBox())!.height).toBeLessThan(30)
        await shot('11-character-dragging')
      })
      await expect.poll(async () => {
        const [{ id: copy }] = await copies()
        return Object.values((await motion(copy)).keys).some(({ pose: p }) => Math.abs(p['torso.curl'] ?? 0) > 20)
      }).toBe(true)
      await expect(pose.getByText('모형 시트 그리는 중')).toHaveCount(0)
      await expect(pose.locator('.mp-model').first()).toBeVisible()
      await page.waitForTimeout(1500)
      await shot('12-character-curled')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
