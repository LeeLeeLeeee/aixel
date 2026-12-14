import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary, listAssetIds, openLibrary } from '../../src/core/library'
import { openAsset } from '../../src/core/asset'
import { registerBuiltinMethods } from '../../src/core/methods'
import { readCandidates } from '../../src/core/stages/state'
import { openNewAsset } from './newAsset'
import { toStageScreen } from './stageScreen'

// M12e: one 「시안 받기」 asks Codex and agy (stand-ins on PATH: tests/fixtures/fake-cli.mjs and fake-agy.mjs); each
// candidate says which AI drew it, one side failing still lets the other's in, an agy without a login is stopped
// with the login help, and a picked agy candidate is confirmed. AIXEL_E2E_SHOTS: save screenshots.
const SRC = resolve('tests/fixtures/m2-design')

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

test('M12e: 01 시안을 Codex와 agy 둘에게 받아 고르기', async () => {
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m12e-'))
  const bin = join(temp, 'bin')
  const brain = join(temp, 'agy-brain')
  await mkdir(bin)
  await mkdir(brain)
  await writeFile(join(bin, 'codex'), '#!/bin/sh\nFAKE_PLAN="$(cat "$AIXEL_FAKE_PLAN_FILE")" exec node "$AIXEL_FAKE_CLI" "$@"\n')
  await writeFile(join(bin, 'agy'), '#!/bin/sh\nexec node "$AIXEL_FAKE_AGY" "$@"\n')
  await chmod(join(bin, 'codex'), 0o755)
  await chmod(join(bin, 'agy'), 0o755)
  const codexPlan = join(temp, 'codex-plan.json')
  const agyPlan = join(temp, 'agy-plan.json')
  await writeFile(codexPlan, JSON.stringify({ designFile: join(SRC, 'cand1.png') }))
  await writeFile(agyPlan, JSON.stringify({ pictures: [join(SRC, 'cand2.png'), join(SRC, 'cand3.png')] }))
  const userData = join(temp, 'settings')
  let app: ElectronApplication | undefined
  try {
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath: join(temp, 'missing-python') }))
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: {
        ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}`, CODEX_HOME: join(temp, 'codex-account'),
        AIXEL_FAKE_PLAN_FILE: codexPlan, AIXEL_FAKE_CLI: resolve('tests/fixtures/fake-cli.mjs'),
        AIXEL_FAKE_AGY_PLAN: agyPlan, AIXEL_FAKE_AGY: resolve('tests/fixtures/fake-agy.mjs'), AIXEL_AGY_BRAIN: brain
      }
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })

    // 둘 다 is the default; agy has no account or model fields.
    await openNewAsset(page)
    await expect(page.locator('#new-tool')).toHaveValue('both')
    await expect(page.locator('#new-tool option')).toHaveText(['Codex와 agy 둘 다', 'Codex만', 'agy만', 'Claude'])
    await page.locator('#new-request').fill('칼과 방패를 든 기사. 옆모습')
    await shot(page, '1-new-asset-both')
    await page.getByRole('button', { name: '에셋 만들기' }).click()
    await toStageScreen(page, '디자인')

    // Codex leaves one picture in out/, agy two in its own folder; all three come in, each with its AI in words.
    const batch = page.getByRole('region', { name: '시안 요청' })
    await expect(batch).toContainText('시안 요청 · Codex와 agy')
    await expect(page.locator('.cand')).toHaveCount(3, { timeout: 60_000 })
    await expect(batch).toContainText('Codex · 실행 1 · 끝남 · 시안 1장 받음')
    await expect(batch).toContainText('agy · 실행 2 · 끝남 · 시안 2장 받음')
    const [assetId] = await listAssetIds(lib)
    const asset = await openAsset(await openLibrary(lib.root), assetId)
    expect((await readCandidates(asset)).map(({ tool }) => tool).sort()).toEqual(['agy', 'agy', 'codex'])
    await expect(page.locator('.cand', { hasText: '첫 요청 · agy' })).toHaveCount(2)
    await expect(page.locator('.cand', { hasText: '첫 요청 · Codex' })).toHaveCount(1)
    // agy's pictures stay where agy put them; the app only copied them.
    expect((await readdir(brain)).length).toBe(1)
    await shot(page, '2-both-arrived')

    // agy fails: Codex's 시안 still comes in, and the failure is said in words.
    await writeFile(agyPlan, JSON.stringify({ fail: '가짜 agy가 그림 생성에 실패했습니다' }))
    await page.getByLabel('시안 수').selectOption('1')
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('방패를 더 크게')
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|앱에서 다시 만들기)$/ }).click()
    await expect(page.locator('.cand')).toHaveCount(4, { timeout: 60_000 })
    await expect(batch).toContainText('Codex · 실행 3 · 끝남 · 시안 1장 받음')
    await expect(batch).toContainText('agy · 실행 4 · 실패')
    await expect(batch).toContainText('가짜 agy가 그림 생성에 실패했습니다')
    await shot(page, '3-agy-failed')

    // agy without a login is stopped at once and gets the login help.
    await writeFile(agyPlan, JSON.stringify({ login: true }))
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('칼을 더 길게')
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|앱에서 다시 만들기)$/ }).click()
    await expect(batch).toContainText('agy · 실행 6 · 실패', { timeout: 30_000 })
    await expect(batch).toContainText('agy를 열고 로그인하세요')
    await expect(page.locator('.cand')).toHaveCount(5, { timeout: 60_000 })
    await shot(page, '4-agy-login')

    // Both logged out: each AI is logged in to and run again in turn, and the other's help stays until it is.
    await writeFile(codexPlan, JSON.stringify({ loginRequired: true }))
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('망토를 더하기')
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|앱에서 다시 만들기)$/ }).click()
    await expect(batch).toContainText('Codex · 실행 7 · 실패', { timeout: 30_000 })
    await expect(batch).toContainText('agy · 실행 8 · 실패', { timeout: 30_000 })
    await writeFile(codexPlan, JSON.stringify({ designFile: join(SRC, 'cand1.png') }))
    await batch.locator('li', { hasText: 'Codex · 실행 7' }).getByRole('button', { name: '다시 하기' }).click()
    await expect(page.locator('.cand')).toHaveCount(6, { timeout: 60_000 })
    await expect(batch).toContainText('Codex · 실행 9 · 끝남 · 시안 1장 받음')
    await expect(batch).toContainText('agy · 실행 8 · 실패')
    await shot(page, '5-codex-retried')
    await writeFile(agyPlan, JSON.stringify({ pictures: [join(SRC, 'cand2.png')] }))
    await batch.locator('li', { hasText: 'agy · 실행 8' }).getByRole('button', { name: '다시 하기' }).click()
    await expect(page.locator('.cand')).toHaveCount(7, { timeout: 60_000 })
    await expect(batch).toContainText('agy · 실행 10 · 끝남 · 시안 1장 받음')

    // agy만: one run, no second AI.
    await writeFile(agyPlan, JSON.stringify({ pictures: [join(SRC, 'cand3.png')] }))
    await page.getByLabel('실행할 AI').selectOption('agy')
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('색을 더 밝게')
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|앱에서 다시 만들기)$/ }).click()
    await expect(page.locator('.cand')).toHaveCount(8, { timeout: 60_000 })
    await expect(page.locator('.cand').nth(7)).toContainText('다시 요청 · agy')

    // Pick an agy 시안 and confirm it.
    // Eight 시안 scroll inside the picture area and the first row sits half under its top edge: press the card's words.
    await page.locator('.cand', { hasText: '첫 요청 · agy' }).first().getByText('첫 요청 · agy').click()
    const confirm = page.getByRole('button', { name: /^시안 \d+로 확정$/ })
    await expect(confirm).toBeEnabled()
    await confirm.click()
    await expect(page.locator('.versions')).toContainText('1판으로 확정함')

    // At 900 px the Python notice fits and the header controls stay aligned.
    const notice = page.getByRole('button', { name: /그림 도구.*Python이 필요합니다/ })
    await expect(notice).toBeVisible()
    const controls = [page.locator('.top-runs'), page.locator('.top').getByRole('button', { name: '설정', exact: true })]
    const positions = async (viewportWidth: number) => await Promise.all(controls.map(async (control) => {
      const box = await control.boundingBox()
      if (!box) throw new Error('상단 단추가 보이지 않습니다.')
      return { y: box.y, right: viewportWidth - box.x - box.width }
    }))
    const desktop = await positions(1440)
    await page.setViewportSize({ width: 900, height: 900 })
    expect(await page.evaluate(() => {
      const root = (globalThis as unknown as { document: { documentElement: { scrollWidth: number; clientWidth: number } } }).document.documentElement
      return root.scrollWidth - root.clientWidth
    })).toBe(0)
    await expect(notice).toBeVisible()
    expect((await notice.boundingBox())?.height).toBe(36)
    expect(await notice.locator('span').evaluate((text) => text.scrollHeight - text.clientHeight)).toBe(0)
    expect(await positions(900)).toEqual(desktop)
    await shot(page, '6-confirmed-900')
    await notice.click()
    await expect(page.getByRole('dialog', { name: '설정' })).toBeVisible()
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
