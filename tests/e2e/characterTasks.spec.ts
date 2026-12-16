import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'

// W74 1차 B: a character opens on 디자인 고르기. Each 시안 works out its game-size picture (one fails and is tried
// again), the pick and unpick, the summary of the picked one, 확정 with what was seen, the 픽셀 손질 card opening, an
// old version and back, and another kind keeping its stage screen. 900px and 1440px: the pick buttons and 「지금 할 일」
// stay where they are while the pictures are worked out. AIXEL_E2E_SHOTS: save screenshots.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const SRC = resolve('tests/fixtures/m2-design')

function dot(): ReturnType<typeof blankImage> {
  const image = blankImage(64, 64)
  setPixel(image, 30, 30, '#c0602e')
  return image
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `tasks-${name}.png`) })
}

test('W74: 디자인 고르기 · 게임 크기 미리보기, 고르기와 취소, 확정, 옛 판 보기', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the preview is the app\'s pixel script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w74-tasks-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '작은 기사', gameId: null })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
    await appendDesignCandidates(target, [
      { bytes: await readFile(join(SRC, 'cand1.png')), runId: 'design-run', tool: 'codex' },
      // One dot: the conversion finds no body to size, so its preview fails.
      { bytes: encodePng(dot()), runId: 'design-run', tool: 'codex' },
      { bytes: await readFile(join(SRC, 'cand2.png')), runId: 'design-run', tool: 'codex' }
    ])
    await createKindAsset({
      root: lib.root, name: '등불', request: '등불', gameId: null, method: 'paint', settings: { kind: 'prop', prop: {
        footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side', shadow: false, light: null, exitFrame: false
      } }
    })
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      const cards = page.locator('.design-card')
      const first = cards.nth(0)
      const second = cards.nth(1)
      const action = page.getByRole('region', { name: '지금 할 일' })
      const taskCard = (name: string) => page.locator('.task-card', { has: page.locator('.task-card-name', { hasText: new RegExp(`^${name}`) }) })

      // Another kind keeps its stage screen.
      await button('등불').click()
      await expect(page.locator('.stage-title h1')).toBeVisible()
      await expect(page.locator('.task-screen')).toHaveCount(0)
      await button('라이브러리').click()

      // The character opens on 디자인 고르기; the 픽셀 손질 card waits for it.
      await button('기사').click()
      await expect(page.locator('.task-head h1')).toHaveText('디자인 고르기')
      await expect(taskCard('디자인 고르기 · 보는 중')).toHaveAttribute('aria-current', 'page')
      await expect(cards).toHaveCount(3)
      const pickAt = await first.getByRole('button', { name: '이 시안 고르기' }).boundingBox()
      const actionAt = await action.boundingBox()
      await expect(first).toContainText('계산 끝', { timeout: 60_000 })
      await expect(first).toContainText(/\d+×\d+px · 키 \d+px · 팔레트 색 \d+개 사용/)
      await expect(second).toContainText('실패', { timeout: 60_000 })
      // The card keeps its size whether it counts, shows or failed: nothing moves.
      expect(await first.getByRole('button', { name: '이 시안 고르기' }).boundingBox()).toEqual(pickAt)
      expect(await action.boundingBox()).toEqual(actionAt)
      await shot(page, '1-design-previews')

      // 다시 계산 asks again: 계산 중, then the same failure.
      await second.getByRole('button', { name: '다시 계산' }).click()
      await expect(second).toContainText('실패', { timeout: 60_000 })

      // Nothing picked: 확정 waits, and says why.
      await expect(button('시안을 고른 뒤 확정')).toBeDisabled()

      // Pick the failing one, then press it again: unpicked.
      await second.getByRole('button', { name: '이 시안 고르기' }).click()
      await expect(second.getByRole('button', { name: '선택됨 · 다시 누르면 취소' })).toBeVisible()
      await expect(button('시안 2로 확정 · 게임 크기 미리보기 없음')).toBeDisabled()
      await second.getByRole('button', { name: '선택됨 · 다시 누르면 취소' }).click()
      await expect(second.getByRole('button', { name: '이 시안 고르기' })).toBeVisible()

      // Pick the good one: the summary fills, 확정 opens with the 시안's number.
      await first.getByRole('button', { name: '이 시안 고르기' }).click()
      const summary = page.locator('.card', { has: page.getByRole('heading', { name: /^게임에서 보이는 값/ }) })
      await expect(summary).toContainText('캐릭터 키')
      await expect(summary).toContainText(/팔레트 \d+색 가운데 \d+색/)
      const confirm = button(/^시안 \d+(로|으로) 확정 · 게임 크기 미리보기$/)
      await expect(confirm).toBeEnabled({ timeout: 60_000 })
      await shot(page, '2-design-picked')
      await confirm.click()
      await expect(page.locator('.task-message')).toContainText(/확정|인계/)
      await expect(taskCard('디자인 고르기')).toContainText('확정함 · 1판')
      await expect(taskCard('픽셀 손질')).toBeEnabled()

      // Another 시안 makes 2판; 1판 from the records is an old version, and back to the draft.
      await cards.nth(2).getByRole('button', { name: '이 시안 고르기' }).click()
      await expect(button('시안 3으로 확정 · 게임 크기 미리보기')).toBeEnabled({ timeout: 60_000 })
      const compare = page.getByRole('region', { name: '확정 판과 견주기' })
      await expect(compare.getByRole('button', { name: '밝은', exact: true })).toHaveCSS('height', '36px')
      await expect(compare.getByRole('button', { name: /^밀어 보기/ })).toHaveCSS('height', '36px')
      await button('시안 3으로 확정 · 게임 크기 미리보기').click()
      await expect(taskCard('디자인 고르기')).toContainText('확정함 · 2판')
      await expect(button('시안 3 확정함')).toBeDisabled()
      await page.locator('summary', { hasText: '안에 남은 기록' }).click()
      const firstVersion = page.locator('.task-records').getByRole('button', { name: /^1판/ })
      await firstVersion.click()
      await expect(action.getByRole('status')).toContainText('디자인 고르기 1판')
      await expect(action.getByRole('button', { name: '작업본으로 돌아가기' })).toBeEnabled()
      await expect(cards).toHaveCount(0)
      await shot(page, '3-design-old-version')
      await button('작업본으로 돌아가기').click()
      await expect(cards).toHaveCount(3)

      // 리뷰 11: a record's picture, and back from it (리뷰 2).
      const records = async () => {
        if (await page.locator('.task-records[open]').count() === 0) await page.locator('summary', { hasText: '안에 남은 기록' }).click()
      }
      await records()
      await page.locator('.task-records').getByRole('button', { name: '이 그림 보기' }).first().click()
      await expect(cards).toHaveCount(0)
      await button('그림 보기 끝내기').click()
      await expect(cards).toHaveCount(3)

      // 리뷰 11: 1판에서 다시 시작 keeps the draft it replaces among the attempts, and picks 1판's 시안 again.
      const attempts = async () => (await readdir(join(new StageStore(asset, '01-design').dir, 'attempts')).catch(() => [])).length
      const before = await attempts()
      await records()
      await page.locator('.task-records').getByRole('button', { name: /^1판/ }).click()
      await button('이 판에서 다시 시작…').click()
      await button('보관하고 1판에서 다시 시작').click()
      await expect(page.locator('.task-message')).toContainText('디자인 고르기 1판에서 다시 시작합니다. 전 작업본은 기록에 보관했습니다.')
      await expect(cards).toHaveCount(3)
      await expect(first.getByRole('button', { name: '선택됨 · 다시 누르면 취소' })).toBeVisible()
      expect(await attempts()).toBe(before + 1)

      // 900px: the side goes first, under 1000px; the buttons keep 36px.
      await page.setViewportSize({ width: 900, height: 900 })
      expect((await action.boundingBox())?.y ?? 0).toBeLessThan((await cards.first().boundingBox())?.y ?? 0)
      expect((await first.getByRole('button', { name: /선택됨|이 시안 고르기/ }).boundingBox())?.height).toBe(36)
      await shot(page, '4-design-900')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
