import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { openNewAsset } from './newAsset'

// U7 (사용성 14, 16, 28, 8): the scenes a person meets.
// 1. A new pixel character: they write the request and see 「에셋 만들기」 without scrolling, with no 3D words.
// 2. They send a finished picture to the game and the screen says what to do in game-workbench, with 「폴더 열기」;
//    sending again says 「2번째 보냄」, and 「모두 보내기」 in the library says the same next step.
// 3. They open the library and the rows do not move while the states load (one sort when all are read).
// AIXEL_E2E_SHOTS: save screenshots. AIXEL_E2E_BEFORE: take the same shots on the app before U7, skipping U7's checks.
const before = !!process.env.AIXEL_E2E_BEFORE
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

const DARK = '#14121a'
const RED = '#c0602e'

async function picture(dir: string, name: string): Promise<string> {
  const image = blankImage(64, 64)
  for (let y = 16; y < 64 - 1; y++) for (let x = 20; x < 44; x++) setPixel(image, x, y, x === 20 || x === 43 ? DARK : RED)
  const path = join(dir, `${name}.png`)
  await writeFile(path, encodePng(image))
  return path
}

const row = (page: Page, name: string) => page.locator('tr.asset-row', { hasText: name })

test('U7: new character form, send and its next step, library rows that stay put', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-u7-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    })
    // By name the confirmed ones come first; by what is left to do the drafts do. Before U7 each state that
    // arrives moved its row; now the rows keep the name order until every state is read, then sort once.
    const assets: Record<string, string> = {}
    for (const [name, confirm] of [['가방', true], ['나무', true], ['다리', false], ['라임', false], ['마차', false], ['바위', true]] as const) {
      const made = await importPicture(lib, await picture(temp, name), { name, palette: [DARK, RED] })
      assets[name] = made.assetId
      if (confirm) await new StageStore(await openAsset(lib, made.assetId), '04-touch').commitVersion('human')
    }

    const other = await createLibrary(join(temp, 'other'), '다른')
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    // 「폴더 열기」 would open Finder: the test keeps the path instead.
    if (!before) await app.evaluate(({ shell }) => {
      const kept = globalThis as unknown as { opened: string[] }
      kept.opened = []
      shell.openPath = async (path: string) => { kept.opened.push(path); return '' }
    })

    // ── 3. 라이브러리 줄 순서: every order the table shows from the first row on ──
    // A page script (the test's types have no DOM): note each new row order.
    await app.context().addInitScript(`
      window.rowOrders = []
      const note = () => {
        const names = [...document.querySelectorAll('tr.asset-row .name-link')].map((cell) => cell.textContent ?? '').join(',')
        if (names && window.rowOrders.at(-1) !== names) window.rowOrders.push(names)
      }
      new MutationObserver(note).observe(document, { subtree: true, childList: true, characterData: true })
    `)
    await page.reload()
    await expect(page.locator('tr.asset-row')).toHaveCount(6)
    await expect(row(page, '다리')).toContainText('내 차례', { timeout: 15_000 })
    await expect(row(page, '가방')).toContainText('할 일 없음')
    await page.waitForTimeout(1500)
    const orders = await page.evaluate('window.rowOrders') as string[]
    if (before) console.log('row orders', orders)
    await shot(page, 'U7-3-library-loaded')
    if (!before) {
      // The name order while loading, then one sort: the drafts first.
      expect(orders).toEqual(['가방,나무,다리,라임,마차,바위', '다리,라임,마차,가방,나무,바위'])
    }

    // ── 1. 새 픽셀 캐릭터 양식 ──
    await openNewAsset(page)
    const side = page.locator('.new-screen')
    await expect(side.getByRole('button', { name: '픽셀', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.locator('#new-request').fill('횃불을 든 고블린 정찰병')
    await shot(page, 'U7-1-new-character')
    const make = side.getByRole('button', { name: /^에셋 만들기 · / })
    const box = await make.boundingBox()
    const scrolled = await page.locator('.new-screen-scroll').evaluate((el) => el.scrollTop)
    if (!before) {
      expect(scrolled).toBe(0)
      expect(box && box.y + box.height).toBeLessThanOrEqual(900)
      await expect(side).not.toContainText('GLB')
      await expect(side).not.toContainText('2D 그림은 색과 투명도')
      await expect(side.getByLabel('몸 틀', { exact: true })).toHaveValue('')
      await expect(side.locator('#new-part-rig option').first()).toHaveText('몸 틀 없음 (나중에 더할 수 있음)')
      await expect(side).toContainText('모형 단계 넣기 (몸 틀을 먼저 고르세요)')
      await side.getByLabel('몸 틀', { exact: true }).selectOption({ label: '사람형 (두발)' })
      await expect(side).toContainText('손질 단계 다음에 3D 모형을 그림에 맞춥니다')
      await side.getByLabel('몸 틀', { exact: true }).selectOption({ index: 0 })
      // 3D still says what it does once it is picked.
      await side.getByRole('button', { name: '3D', exact: true }).click()
      await expect(side).toContainText('3D는 GLB 모델을 방향마다 렌더해')
      await side.getByRole('button', { name: '픽셀', exact: true }).click()
    }
    await side.getByRole('button', { name: '그만두기', exact: true }).click()

    // ── 2. 게임에 보내기 (단계 화면) ──
    await row(page, '가방').getByRole('button', { name: '가방' }).click()
    const send = page.getByRole('button', { name: '게임에 보내기' })
    await expect(send).toBeEnabled({ timeout: 15_000 })
    await send.click()
    await expect(page.getByRole('button', { name: '보냄', exact: true })).toBeDisabled({ timeout: 15_000 })
    await shot(page, 'U7-2-sent')
    if (!before) {
      const card = page.locator('.todo-next')
      await expect(card).toContainText('보냈습니다. game-workbench의 「aixel에서 가져오기」에서 설치하세요')
      await expect(card).not.toContainText('게임에 넣으려면 game-workbench에서')
      await expect(page.locator('.asset-line')).toContainText('내보내기: 1번째 보냄')
      await card.getByRole('button', { name: '폴더 열기' }).click()
      await expect.poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual([libraryPaths.export(lib.root, assets['가방'])])
    }
    // The same v1 again, after 보낼 때 외곽선 changed: the count, not a second version number.
    const effect = page.locator('.asset-finish')
    if (!before) await expect(effect.locator('summary')).toHaveText('보낼 때 덧그리기: 꺼짐')
    await effect.locator('summary').click()
    await effect.getByRole('checkbox', { name: '외곽선', exact: true }).check()
    await page.getByRole('button', { name: '게임에 보내기' }).click()
    await expect(page.getByRole('button', { name: '보냄', exact: true })).toBeDisabled({ timeout: 15_000 })
    await effect.locator('summary').click()
    await shot(page, 'U7-2-sent-again')
    if (!before) {
      await expect(page.locator('.todo-next')).toContainText('보냈습니다. game-workbench의 「aixel에서 가져오기」에서 설치하세요')
      await expect(page.locator('.asset-line')).toContainText('내보내기: 2번째 보냄')
    }

    // ── 2. 모두 보내기 (라이브러리) ──
    await page.getByRole('button', { name: '라이브러리' }).click()
    await page.getByRole('tab', { name: '내보내기', exact: true }).click()
    const exportCard = page.locator('.export-card')
    await exportCard.getByRole('button', { name: '안 보낸 판 2개 보내기' }).click()
    await expect(exportCard).toContainText('보냈습니다. game-workbench의 「aixel에서 가져오기」에서 설치하세요', { timeout: 15_000 })
    await shot(page, 'U7-2-library-sent')
    if (!before) {
      await expect(exportCard).not.toContainText('게임에 넣으려면 game-workbench에서')
      await exportCard.getByRole('button', { name: '폴더 열기' }).click()
      await expect.poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened.at(-1))).toBe(libraryPaths.exports(lib.root))
      await page.getByRole('tab', { name: /^에셋/ }).click()
      await expect(row(page, '나무')).toContainText('1번째 보냄')
      // U7 리뷰 중간 1: in another library the card no longer says what was sent from this one, and has no
      // 「폴더 열기」 that would open the other library's exports/.
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, other.root)
      await page.getByRole('button', { name: '다른 라이브러리 열기' }).click()
      await expect(page.locator('.page-head h1')).toContainText('다른 라이브러리')
      await page.getByRole('tab', { name: '내보내기', exact: true }).click()
      await expect(exportCard).not.toContainText('보냈습니다. game-workbench의')
      await expect(exportCard.getByRole('button', { name: '폴더 열기' })).toHaveCount(0)
    }
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
