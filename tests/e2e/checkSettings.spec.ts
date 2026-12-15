// M19b 검사 켜고 끄기 화면: 에셋 줄 「검사」 펼침, 편집기의 검사 설정과 되돌리기, 꺼 둔 검사 끝 줄, 확정 안내와 판 기록,
// 새 에셋 기본. 라이브러리는 임시 폴더. AIXEL_E2E_BEFORE=1이면 이 기능이 없는 빌드에서 같은 장면만 찍고 끝냅니다(전후 캡처).
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { addFrame } from '../../src/core/methods/pixel/frameChanges'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { openNewAsset } from './newAsset'
import { toStageScreen } from './stageScreen'

const DARK = '#14121a'
const LIGHT = '#f0c09a'

async function smallPicture(path: string): Promise<void> {
  const image = blankImage(40, 40)
  for (let y = 4; y < 38; y++) for (let x = 10; x < 30; x++) setPixel(image, x, y, x === 10 || x === 29 || y === 4 || y === 37 ? DARK : LIGHT)
  await writeFile(path, encodePng(image))
}

test('M19b: 검사 켜고 끄기 화면', async () => {
  test.setTimeout(150_000)
  registerBuiltinMethods()
  const before = process.env.AIXEL_E2E_BEFORE === '1'
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m19b-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, '기준그림.png')
    await smallPicture(png)
    const { assetId } = await importPicture(lib, png, { name: '검사 시험', palette: [DARK, LIGHT] })
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    await stage.commitVersion('human')
    // A second cut after v1, so the draft can be confirmed as v2 from the screen.
    const doc = (await stage.readDraft()).document
    const layer = doc.layers[0]
    const cel = layer.kind === 'pixel' ? layer.cels[doc.frames[0].id] : undefined
    if (!cel) throw new Error('no picture')
    await stage.applyEdit({ author: 'tool:test', reason: '2컷', baseHash: documentHash(doc), changes: addFrame(doc, { durationMs: 100, cels: { [layer.id]: { image: cel.image, x: cel.x, y: cel.y } } }).changes })
    // Saved results for the draft: two notices that may be turned off and a block that may not.
    const draft = await stage.readDraft()
    const judged = documentHash(draft.document)
    const row = (id: string, label: string, level: 'block' | 'notice', cells: { x: number; y: number }[]) => ({
      id, label, level, ok: level === 'block' || cells.length === 0, text: label, amount: cells.length ? `${cells.length}칸` : '0칸', cells, cellCount: cells.length,
      frameId: draft.document.frames[0].id, candidateId: null, proposalId: null
    })
    await mkdir(join(stage.dir, 'checks'), { recursive: true })
    await writeFile(join(stage.dir, 'checks', `${judged}.json`), JSON.stringify({ documentHash: judged, proposals: [], checks: [
      row('clusters', '색 덩어리', 'notice', [{ x: 12, y: 12 }, { x: 13, y: 12 }]),
      row('density', '원본 격자', 'notice', [{ x: 20, y: 20 }]),
      row('padding', '투명 여백', 'block', [])
    ] }))

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.editor.popKeysIntro', '1'))
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      await button('검사 시험').click()
      await toStageScreen(page)
      const checksCard = page.locator('.card', { has: page.getByRole('heading', { name: /^검사/ }) }).first()
      const unfold = checksCard.getByRole('button', { name: '펼치기' })
      if (await unfold.isVisible()) await unfold.click()
      await shot(page, 'stage-checks')
      if (before) {
        await page.getByRole('button', { name: '직접 고치기' }).first().click()
        await expect(page.locator('.ed-hit')).toBeVisible()
        await page.getByRole('button', { name: /^검사/ }).click()
        await expect(page.locator('.ed-drawer')).toBeVisible()
        await shot(page, 'editor-checks')
        return
      }

      // 1. 「검사: 모두 켬」 → 그림 품질 알림 모두 끄기: the asset line says how many, the list ends with them, nothing moves.
      const summary = page.locator('.asset-checks > summary')
      await expect(summary).toHaveText('검사: 모두 켬')
      // M20 9: with nothing off, the checks card already has 「검사 설정」, and the asset line's summary is a button.
      await expect(checksCard.locator('.checks-off-line').getByRole('button', { name: '검사 설정' })).toBeVisible()
      await expect(summary).toHaveClass(/\bbtn\b/)
      await shot(page, 'm20-9-settings-entry')
      const body = page.locator('.stage-body')
      const top = (await body.boundingBox())?.y
      await summary.click()
      const pop = page.locator('.asset-checks-pop')
      await expect(pop).toBeVisible()
      await expect(pop.getByText('끌 수 없는 검사', { exact: false })).toBeVisible()
      await shot(page, 'settings-open')
      const rules = pop.locator('.asset-checks-rules > summary')
      const stageClusters = pop.getByRole('checkbox', { name: /^색 덩어리/ })
      await expect(stageClusters).toHaveCount(0)
      await rules.click()
      await expect(stageClusters).toBeChecked()
      await rules.click()
      // M20 10: a character's locked list has no tile checks, no 「시험을 마친 뒤」, and says what the game would get.
      const locked = pop.locator('.asset-checks-locked')
      await locked.locator('summary').click()
      await expect(locked).not.toContainText('타일')
      await expect(locked).not.toContainText('시험을 마친 뒤')
      await expect(locked).toContainText('동작 그림 검사 · 끄면 컷마다 키나 자리가 흔들리는 동작이 게임에 그대로 갑니다.')
      await expect(locked).toContainText('보낼 그림 파일')
      await expect(page.getByRole('checkbox', { name: '외곽선 필수' })).toBeVisible()
      await shot(page, 'm20-10-locked')
      await locked.locator('summary').click()
      await pop.getByRole('button', { name: '그림 품질 알림 모두 끄기' }).click()
      await expect(summary).toHaveText('검사: 캐릭터 키 외 9개 꺼 둠')
      await expect(pop.getByRole('button', { name: '그림 품질 알림 모두 켜기' })).toBeVisible()
      expect((await body.boundingBox())?.y, '펼침이 아래 화면을 밀지 않아야 합니다').toBe(top)
      await shot(page, 'settings-group-off')
      const stored = JSON.parse(await readFile(join(asset.dir, 'check-settings.json'), 'utf8')) as { off: string[] }
      expect(stored.off).toContain('clusters')
      await summary.click()
      await expect(pop).toBeHidden()
      await expect(checksCard.locator('.checks-off-line')).toContainText('꺼 둔 검사')
      await expect(checksCard.getByText('색 덩어리', { exact: true })).toHaveCount(0)
      await shot(page, 'stage-checks-off')

      // 3 (first half). This setting becomes the library's default, then the group goes back on for this asset.
      await page.locator('.checks-off-line').getByRole('button', { name: '검사 설정' }).click()
      await expect(pop).toBeVisible()
      await pop.getByRole('button', { name: '이 설정을 새 에셋 기본으로' }).click()
      await expect(pop).toContainText('라이브러리 기본 저장됨 · 캐릭터 키 외 9개 꺼 둠')
      await pop.getByRole('button', { name: '그림 품질 알림 모두 켜기' }).click()
      await expect(summary).toHaveText('검사: 모두 켬')
      await summary.click()
      await expect(checksCard.getByText('색 덩어리', { exact: true })).toBeVisible()

      // 2. In the editor, the checklist controls advisory rules and supports undo.
      await page.getByRole('button', { name: '직접 고치기' }).first().click()
      await expect(page.locator('.ed-hit')).toBeVisible()
      await page.getByRole('button', { name: /^검사/ }).click()
      const drawer = page.locator('.ed-drawer')
      await expect(drawer).toBeVisible()
      await expect(drawer.getByRole('button', { name: /이 검사 끄기/ })).toHaveCount(0)
      await shot(page, 'editor-checks')
      const settings = drawer.locator('.ed-check-settings')
      const openSettings = settings.getByRole('button', { name: '검사 설정', exact: true })
      const clusters = settings.getByRole('checkbox', { name: '색 덩어리', exact: true })
      await expect(clusters).toHaveCount(0)
      await openSettings.click()
      await expect(settings.getByRole('checkbox', { name: '바닥 닿음' })).toHaveCount(0)
      await expect(clusters).toBeChecked()
      await clusters.click()
      await expect(clusters).not.toBeChecked()
      await expect(page.locator('.ed-msg')).toHaveText('색 덩어리 끔')
      await expect(drawer.locator('.ed-check-label', { hasText: '색 덩어리' })).toHaveCount(0)
      await expect(drawer.locator('.ed-check-off')).toContainText('꺼 둔 검사 1개 · 색 덩어리')
      await shot(page, 'editor-check-off')
      await page.keyboard.press('Escape')
      await page.locator('.ed-status').getByRole('button', { name: '되돌리기' }).click()
      await expect(page.locator('.ed-msg')).toHaveText('색 덩어리 다시 켬')
      await expect(drawer.locator('.ed-check-label', { hasText: '색 덩어리' })).toBeVisible()
      await expect(drawer.locator('.ed-check-off')).toHaveCount(0)
      await openSettings.click()
      await expect(clusters).toBeChecked()
      await clusters.click()
      await expect(clusters).not.toBeChecked()
      await expect(drawer.locator('.ed-check-off')).toContainText('색 덩어리')
      await clusters.click()
      await expect(clusters).toBeChecked()
      await expect(drawer.locator('.ed-check-label', { hasText: '색 덩어리' })).toBeVisible()
      // Off again, to confirm v2 with it off.
      await clusters.click()
      await expect(clusters).not.toBeChecked()
      await expect(page.locator('.ed-msg')).toHaveText('색 덩어리 끔')
      await page.getByRole('button', { name: '단계 화면으로' }).first().click()

      // 3 (second half). The confirm line names what this version records; the version list shows it after.
      await expect(page.getByText('꺼 둔 검사 1개(색 덩어리)', { exact: false }).first()).toBeVisible()
      await shot(page, 'confirm-note')
      await page.getByRole('button', { name: '2판으로 확정' }).first().click()
      await expect(page.locator('button.ver-card', { hasText: /^2판/ })).toContainText('꺼 둔 검사 색 덩어리')
      await shot(page, 'version-off')
      const v2 = JSON.parse(await readFile(join(stage.dir, 'versions', 'v2.json'), 'utf8')) as { checksOff?: string[] }
      expect(v2.checksOff).toEqual(['clusters'])

      // A new asset starts from the library default: the new-asset form says so, and its asset line too.
      await importPicture(lib, png, { name: '두번째', palette: [DARK, LIGHT] })
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await openNewAsset(page)
      const more = page.locator('.new-more')
      await more.locator('summary').click()
      await expect(more).toContainText('검사: 라이브러리 기본으로 시작 · 캐릭터 키 외 9개 꺼 둠')
      await more.getByText('검사: 라이브러리 기본으로 시작', { exact: false }).scrollIntoViewIfNeeded()
      await shot(page, 'new-asset-defaults')
      await page.getByRole('button', { name: '그만두기', exact: true }).click()
      await button('두번째').click()
      await toStageScreen(page)
      await expect(page.locator('.asset-checks > summary')).toHaveText('검사: 캐릭터 키 외 9개 꺼 둠')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
