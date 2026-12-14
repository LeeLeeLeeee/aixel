import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { CHARACTER_TASK_IPC } from '../../src/shared/characterTasks'
import { quarterBiped } from '../fixtures/quarterBiped'
import { pauseIpc } from './taskFixture'

// M51 「들고 있는 팔」: 동작 고르기 shows the arm holding something (없음 here, since the request holds nothing), the person
// picks 오른팔, the line under the chips says the arm stays as drawn, the choice is kept on the character, and the
// build button does not move. AIXEL_E2E_SHOTS: save a screenshot.
const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

test('M51 동작 고르기에서 들고 있는 팔을 고르면 캐릭터에 남고 화면은 움직이지 않는다', async () => {
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m51-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '든 팔 시험')
    const { assetId } = await quarterBiped(lib, pythonPath!)
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      const motion = page.getByRole('button', { name: '동작', exact: true }).first()
      await expect(motion).toBeVisible()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      const build = picker.getByRole('button', { name: '이 캐릭터에 만들기' })
      const strip = page.getByRole('navigation', { name: '하는 일', exact: true })
      const reading = await pauseIpc(app, CHARACTER_TASK_IPC.read, { all: true })
      let firstY: number
      try {
        await motion.click()
        await reading.wait()
        await expect(build).toBeVisible()
        await expect(strip).toBeHidden()
        firstY = await build.evaluate((button) => button.getBoundingClientRect().y)
      } finally {
        await reading.resume()
      }
      await expect(strip).toBeVisible()
      expect(await build.evaluate((button) => button.getBoundingClientRect().y)).toBe(firstY)

      const arms = picker.getByRole('group', { name: '들고 있는 팔' })
      await expect(arms.getByRole('button', { name: '없음' })).toHaveAttribute('aria-pressed', 'true')
      await expect(picker.locator('.pick-held-line')).toContainText('들고 있는 팔이 없어 걷기와 뛰기에서 두 팔 모두 동작의 팔 흔들기대로 흔들립니다.')
      const before = await build.boundingBox()
      await arms.getByRole('button', { name: '오른팔' }).click()
      await expect(arms.getByRole('button', { name: '오른팔' })).toHaveAttribute('aria-pressed', 'true')
      await expect(picker.locator('.pick-held-line')).toContainText('들고 있는 오른팔은 기본 걷기, 뛰기, 대기에서 그린 자세 그대로 두고 흔들지 않습니다.')
      expect(await build.boundingBox()).toEqual(before)
      const meta = JSON.parse(await readFile(join(lib.root, 'assets', assetId, 'meta.json'), 'utf8'))
      expect(meta.heldArm).toBe('right')
      if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, 'm51-held-arm.png') })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

// W75final: in a 900px window the strip wraps to two rows; the space kept while it is read must be as tall, or the
// motion screen jumps down when the strip arrives (pickMotion 「옛 기준 동작을 다시 지을 때…」 caught it under load).
test('W75final 좁은 창에서도 일 줄을 읽는 동안 동작 화면이 움직이지 않는다', async () => {
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-strip-space-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '일 줄 자리 시험')
    await quarterBiped(lib, pythonPath!)
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 900, height: 900 })
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      const motion = page.getByRole('button', { name: '동작', exact: true }).first()
      await expect(motion).toBeVisible()
      const build = page.getByRole('region', { name: '기본 동작으로 만들기' }).getByRole('button', { name: '이 캐릭터에 만들기' })
      const strip = page.getByRole('navigation', { name: '하는 일', exact: true })
      const reading = await pauseIpc(app, CHARACTER_TASK_IPC.read, { all: true })
      let firstY: number
      try {
        await motion.click()
        await reading.wait()
        await expect(build).toBeVisible()
        await expect(strip).toBeHidden()
        firstY = await build.evaluate((button) => button.getBoundingClientRect().y)
      } finally {
        await reading.resume()
      }
      await expect(strip).toBeVisible()
      // The strip really wraps here (two rows of cards), so the check is not passed by a one-row strip.
      const rows = await strip.locator('.task-card').evaluateAll((cards) => new Set(cards.map((card) => card.getBoundingClientRect().y)).size)
      expect(rows).toBeGreaterThan(1)
      expect(await build.evaluate((button) => button.getBoundingClientRect().y)).toBe(firstY)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
