import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import type { AssetHandle } from '../../src/core/asset'
import { blankImage, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'
import { stageContext } from '../../src/core/stages/character'
import { setGoal } from '../../src/core/stages/motionPick'
import { body, pixelDocument } from '../../src/core/stages/pictures'
import { CHARACTER_TASK_IPC } from '../../src/shared/characterTasks'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import type { AixelRunsApi, RunStartRequest, RunView } from '../../src/shared/runs'
import { RIG_STAGES } from '../../src/shared/rig'
import { PIXEL_CHARACTER_BASE, type StageCheck } from '../../src/shared/stages'
import { colorsOf } from '../fixtures/rigCharacter'
import { savePixelHandoff } from '../../src/core/stages/pixelHandoff'
import { saveStageArtifacts, versionRef } from '../../src/core/stages/state'
import { toTaskScreen } from './stageScreen'
import { pauseIpc, prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { BLUE, button, cellOf, compareOn, DESIGN_PICTURES, launchTaskApp, openPage, pictureTools, pixelReady, pythonPath, RED, shot, spirit, spiritImage, touchSplit, touchWorkspace, workDir } from './w74Tasks'
import { requirePrereqs } from './prereqs'
import { openRedo } from './w82Tabs'

requirePrereqs('python')

const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE
const [JOINTS, PARTS] = RIG_STAGES
const paintButton = (page: Page) => page.locator('.ws-tools').getByRole('button', { name: '직접 칠하기', exact: true })

async function expectTouchVersion(asset: AssetHandle, version: number): Promise<void> {
  const store = new StageStore<PixelDocument>(asset, TOUCH)
  await expect.poll(async () => (await store.latestVersion())?.version).toBe(version)
}

async function openPixelRecords(page: Page): Promise<void> {
  await pictureTools(page).getByRole('button', { name: /^판 ·/ }).click()
}

// W74 화면 시험 다시 짜기 · 픽셀 손질 (test-plan.md P02–P09). Each check starts from its own library.

test('B16a 손질과 검사 키가 같은 정리 지적은 정리 그림의 칸을 연다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('check-stage')
  try {
    const { asset } = await spirit(fixture.library.root)
    const { document } = await new StageStore<PixelDocument>(asset, PIXEL).readDraft()
    const other = pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(spiritImage([[9, 9]])), 'png'))
    expect(other.frames[0].id).toBe(document.frames[0].id)
    await new StageStore<PixelDocument>(asset, CLEAN).createDraft(other, 'human')
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      await button(page, '정령').click()
      await toTaskScreen(page, '픽셀 손질')
      const checks = page.getByRole('dialog', { name: '검사 목록' })
      await page.locator('.ws-checks-btn').click()
      await checks.locator('.ws-check').filter({ hasText: '떨어진 점' }).click()
      await expect(checks.getByText(/^고른 곳 확대/)).toContainText('(3, 3)')
      const otherStages = checks.locator('.todo-other')
      await otherStages.locator('summary').first().click()
      const row = otherStages.locator('.todo-group').filter({ hasText: /정리.*떨어진 점/ })
      await row.locator('summary').first().click()
      await row.getByRole('button', { name: /그림에서 보기/ }).click()
      await expect(page.locator('.task-screen')).toHaveAttribute('data-stage', CLEAN)
      await expect(checks.locator('.ws-check[aria-pressed=true]')).toContainText('떨어진 점')
      await expect(checks.getByText(/^고른 곳 확대/)).toContainText('(9, 9)')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('fix13 팔레트 맞춤은 두 할 일 목록에서 색 쌍을 묶고, 각 쌍의 칸을 가리킨다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('fix13-palette')
  try {
    const { asset, target } = await spirit(fixture.library.root)
    const pixel = new StageStore<PixelDocument>(asset, PIXEL)
    const draft = await pixel.readDraft()
    const { document, origin } = draft
    if (!origin) throw new Error('fix13: 픽셀 작업본에 시작 기록이 필요합니다.')
    await pixel.replaceDraft({ ...document, palette: [...document.palette, '#ffffff'] }, 'human', origin, draft)
    await pixel.commitVersion('human')
    await pixel.replaceDraft(document, 'human', origin, await pixel.readDraft())
    const pairs = [
      { from: '#c1602e', to: RED, cells: [{ x: 14, y: 19 }, { x: 14, y: 20 }] },
      { from: '#c0602f', to: RED, cells: [{ x: 15, y: 19 }] },
      { from: '#c0602d', to: RED, cells: [{ x: 16, y: 19 }] }
    ]
    const pairText = ({ from, to, cells }: typeof pairs[number]) => `디자인 ${from} → 팔레트 ${to} · ${cells.length}칸`
    const checks: StageCheck[] = pairs.map((pair) => ({
      id: `paletteMatch-${pair.from.slice(1)}-${pair.to.slice(1)}`, label: '팔레트 맞춤', level: 'notice', ok: false,
      text: `${pairText(pair)}. 맞는 색이 없으면 팔레트 편집기에서 색을 더하고 픽셀을 다시 만듭니다.`, amount: `${pair.cells.length}칸`,
      cells: pair.cells, cellCount: pair.cells.length, frameId: null, candidateId: null, proposalId: null
    }))
    const blocked: StageCheck = {
      ...checks[0], id: 'blocked-cell', label: '기준 칸 다시 확인', level: 'block',
      text: '이 칸을 확인해야 기준 그림을 확정할 수 있습니다.'
    }
    const passed = { ...blocked, id: 'passed', label: '여백 검사', ok: true, text: '여백 충분', amount: '0칸', cells: [], cellCount: 0 }
    await saveStageArtifacts(await stageContext(target(PIXEL)), document, { checks: [blocked, passed, ...checks], proposals: [] })
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      const todos = page.getByRole('region', { name: '할 일', exact: true })
      const checkRows = page.locator('.check-row .check-label').filter({ hasText: /^팔레트 맞춤$/ })
      const checkTodo = async (detail = false) => {
        const summary = todos.locator('summary').filter({ hasText: /^팔레트 맞춤/ })
        await expect(summary).toHaveCount(1)
        await expect(summary).toHaveText('팔레트 맞춤 · 많이 바뀐 색 3쌍')
        await expect(todos.getByText(pairText(pairs[0]), { exact: true })).toBeHidden()
        await summary.click()
        for (const pair of pairs) {
          const row = todos.locator('.todo-palette-pairs li').filter({ hasText: pairText(pair) })
          await expect(row).toBeVisible()
          const [{ x, y }] = pair.cells
          await row.getByRole('button', { name: `칸 (${x}, ${y}) 보기`, exact: true }).click()
          const zoom = `팔레트 맞춤 (${x}, ${y})`
          await expect(page.getByText(detail ? new RegExp(String.raw`^고른 곳 확대 · \d+ ${zoom.replace(/[()]/g, '\\$&')}$`) : `고른 곳 확대 · ${zoom}`, { exact: true })).toBeVisible()
        }
      }

      await button(page, '정령').click()
      await toTaskScreen(page, '픽셀 손질')
      const touch = new StageStore<PixelDocument>(asset, TOUCH)
      const versionBefore = (await touch.latestVersion())?.version
      await expect(page.locator('.ws-checks-btn')).toContainText('막힘 1')
      await button(page, '막힌 곳 보기').click()
      const checks = page.getByRole('dialog', { name: '검사 목록' })
      const blockedRow = checks.getByRole('button', { name: /기준 칸 다시 확인/ })
      const firstNotice = checks.getByRole('button', { name: /떨어진 점/ }).first()
      await expect(checks.getByText(blocked.text, { exact: true })).toBeVisible()
      await expect(checks.getByText('여백 충분')).toHaveCount(0)
      await checks.getByRole('button', { name: '전체', exact: true }).click()
      await expect(checks.getByText('여백 충분')).toBeVisible()
      await expect(checks.getByRole('button', { name: '다시 검사', exact: true })).toBeDisabled()
      await expect(page.locator('.ws-checks-btn')).toContainText('막힘 1')
      await checks.getByRole('button', { name: '지적', exact: true }).click()
      await expect(blockedRow).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('n')
      await expect(blockedRow).toHaveAttribute('aria-pressed', 'true')
      expect((await touch.latestVersion())?.version).toBe(versionBefore)
      await checks.getByRole('button', { name: '닫기', exact: true }).click()
      await page.keyboard.press('n')
      await page.locator('.ws-checks-btn').click()
      await expect(checks.locator('.ws-check').filter({ hasText: '팔레트 맞춤' }).first()).toHaveAttribute('aria-pressed', 'true')
      await checks.locator('summary').filter({ hasText: /팔레트 맞춤/ }).first().click()
      await checks.getByRole('button', { name: '칸 (16, 19) 보기', exact: true }).first().click()
      await expect(checks.locator('.ws-check').filter({ hasText: '팔레트 맞춤' }).last()).toHaveAttribute('aria-pressed', 'true')
      await checks.getByRole('button', { name: '닫기', exact: true }).click()
      await page.keyboard.press('n')
      await page.locator('.ws-checks-btn').click()
      await expect(firstNotice).toHaveAttribute('aria-pressed', 'true')
      await checkTodo()
      await expect(checks.locator('.ws-check').filter({ hasText: '팔레트 맞춤' })).toHaveCount(3)
      await checks.getByRole('button', { name: '검사 설정', exact: true }).click()
      await expect(checkRows).toHaveCount(3)
      await page.getByRole('dialog', { name: '검사 설정' }).getByRole('button', { name: '닫기', exact: true }).click()
      await button(page, '픽셀 다시 계산').click()
      await expect(page.locator('.stage-inspect .stage-title h1')).toHaveText('픽셀')
      await page.locator('.ws-checks-btn').click()
      await checkTodo(true)
      await expect(checks.locator('.ws-check').filter({ hasText: '팔레트 맞춤' })).toHaveCount(3)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

/** Fixes 떨어진 점 후보 `n` (the group opens first). */
async function fixDot(page: Page, n: number): Promise<void> {
  const group = page.getByRole('group', { name: '떨어진 점 후보' })
  if (!(await group.isVisible())) await button(page, /^떨어진 점 \d+개/).click()
  await group.getByRole('button', { name: `후보 ${n}`, exact: true }).click()
  await page.getByRole('group', { name: `후보 ${n} 선택` }).getByRole('button', { name: '고침', exact: true }).click()
}

// P02a · t2-04 (회귀 W2-03): the pixel task's comparison. It opens on the one picture (리드 결정, M47: 비교는 고를 때만);
// 밀어 보기 puts the original on the left without moving the picture;
// 겹쳐 보기 at 0 and 100%, 나란히 and 1배 나란히 with both pictures on one floor; pressing the mode that is on turns
// the comparison off and 「바뀐 칸만」 with it. The row keeps its places and its 36px controls throughout.
test('P02a 픽셀 손질 비교: 처음엔 그림 하나, 밀어 보기, 겹쳐 보기, 나란히, 끄기와 자리 고정', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('P02a')
  try {
    await spirit(fixture.library.root)
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      await button(page, '정령').click()
      await pixelReady(page)
      const compare = pictureTools(page).getByRole('group', { name: '비교', exact: true })
      const comparison = (name: string) => compare.getByRole('button', { name, exact: true })
      const pic = page.locator('.dw-touch-canvas > .pic')
      await expect(comparison('끔')).toHaveAttribute('aria-pressed', 'true')
      await expect(pic.locator('img.px')).toHaveCount(1)
      const control = await compare.boundingBox()
      const canvas = await pic.boundingBox()

      await comparison('밀어 보기').click()
      await expect(pic.locator('.pic-line')).toBeVisible()
      await expect(pic.locator('.pic-tag-left')).toHaveText('왼쪽 · 원본 · 게임 크기로 바꾼 그대로')
      await expect(pic.locator('.pic-tag-right')).toHaveText('오른쪽 · 기준 그림 · 작업본')
      await fixDot(page, 1)
      await expect(pic.locator('.pic-cell-marks').first()).toBeVisible()

      await comparison('겹쳐 보기').click()
      await expect(pic.locator('.pic-line')).toHaveCount(0)
      await expect(pic.locator('.pic-tag-left')).toHaveText('아래 · 원본 · 게임 크기로 바꾼 그대로')
      await expect(pic.locator('.pic-layer').nth(1)).toHaveCSS('opacity', '0.6')
      await shot(page, 'p02a-overlay')

      for (const mode of ['split', '1x'] as const) {
        await touchSplit(page, mode)
        await expect(pic.locator('.pic-half')).toHaveCount(2)
        const pictures = pic.locator('.pic-half img')
        await expect(pictures).toHaveCount(2)
        const floors = await pictures.evaluateAll((images) =>
          images.map((image) => Math.round(image.getBoundingClientRect().bottom)))
        expect(floors).toHaveLength(2)
        expect(floors[0]).toBe(floors[1])
        expect(await compare.boundingBox()).toEqual(control)
        expect(await pic.boundingBox()).toEqual(canvas)
      }
      await shot(page, 'p02a-split')
      await comparison('끔').click()
      await expect(pic.locator('img.px')).toHaveCount(1)
      await expect(pic.locator('.pic-half')).toHaveCount(0)
      expect(await compare.boundingBox()).toEqual(control)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// P02b · t2-04 보존 (compare:100): after the person moves the body, the 픽셀 단계 화면 still lays the design where the
// script placed it; a 처음부터 다시 result is compared with the edited draft until the design is picked again.
test('P02b 몸을 옮긴 작업본: 디자인은 스크립트 자리에, 다시 만든 결과는 고친 작업본과 비교', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: run the pixel script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('P02b')
  try {
    const root = fixture.library.root
    const { asset } = await createCharacter(root, { name: '기사', request: '갑옷을 입은 기사', gameId: null })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    // W166: 게임 격자에 그린 시안이다. 큰 시안은 줄이지 않으므로 스크립트가 놓을 자리도 없다.
    const drawn = blankImage(32, 52)
    for (let y = 2; y < 50; y++) for (let x = 6; x < 24; x++) setPixel(drawn, x, y, x < 14 ? RED : BLUE)
    const [candidate] = await appendDesignCandidates(target, [{ bytes: encodePng(drawn), runId: 'design', tool: 'codex' }])
    await confirmStage(target, (await pickCandidate(target, candidate.id)).draft!.documentHash)
    const app = await launchTaskApp(fixture.userData, root)
    try {
      const page = await openPage(app, 1280, 850)
      const left = page.locator('.pic-tag-left')
      const crop = page.locator('.pic-area .pic-crop')
      const upperImage = page.locator('.pic-area .pic-upper img')
      await button(page, '기사').click()
      await toTaskScreen(page, '픽셀 손질')
      await button(page, '디자인 1판으로 픽셀 원본 만들기').click()
      const pixel = new StageStore<PixelDocument>(asset, PIXEL)
      await expect.poll(() => pixel.hasDraft(), { timeout: 60_000 }).toBe(true)
      await pixel.commitVersion('human')
      const map = page.locator('.ws-map')
      const openPixel = async () => {
        await map.locator('[data-tab=design]').click()
        await map.locator('[data-tab=touch]').click()
        await button(page, '픽셀 다시 계산').click()
      }
      const useDesign = async () => {
        await button(page, /^견줄 그림 ·/).click()
        const comparisons = page.getByRole('group', { name: '견줄 그림', exact: true })
        await expect(comparisons.getByRole('button', { name: '디자인 1판', exact: true })).toBeVisible()
        await comparisons.getByRole('button', { name: '디자인 1판', exact: true }).click()
      }
      await openPixel()
      await useDesign()
      await button(page, '밀어 보기').click()
      await expect(left).toHaveText('디자인 1판')
      await expect(crop).toBeVisible()
      const placed = await crop.boundingBox()
      const firstSrc = await upperImage.getAttribute('src')

      // The person moves the whole body 3 cells to the right.
      const doc = (await pixel.readDraft()).document
      const image = await body(asset, doc)
      const layer = doc.layers.find((l) => l.kind === 'pixel')
      if (!layer) throw new Error('픽셀 레이어가 없습니다.')
      const cells: CellsChange['cells'] = []
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
        const before = pixelAt(image, x, y)
        const after = x >= 3 ? pixelAt(image, x - 3, y) : null
        if (before !== after) cells.push({ x, y, before, after })
      }
      const moved: CellsChange = { type: 'cells', layerId: layer.id, frameId: doc.frames[0].id, cells }
      await pixel.saveEdit({ author: 'human', reason: '몸을 오른쪽으로', baseHash: documentHash(doc), changes: [moved] })
      await openPixel()
      await useDesign()
      await button(page, '밀어 보기').click()
      await expect.poll(() => upperImage.getAttribute('src')).not.toBe(firstSrc)
      await expect(left).toHaveText('디자인 1판')
      await expect(crop).toBeVisible()
      expect(await crop.boundingBox()).toEqual(placed)
      await shot(page, 'p02b-moved')

      // 처음부터 다시: the result is compared with the edited draft until the design is picked.
      await openRedo(page)
      await page.getByRole('tab', { name: '처음부터 다시' }).click()
      await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|\S+ 다시 계산)$/ }).click()
      await expect(button(page, '받기')).toBeEnabled({ timeout: 60_000 })
      await expect(left).toHaveText('지금 작업본')
      await expect(crop).toHaveCount(0)
      await useDesign()
      await expect(left).toHaveText('디자인 1판')
      await expect(crop).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

const DARK = '#2a1810'

/**
 * 정령 with an outline: a rim, a double stair, a hole, two red stray dots and one dark one.
 */
async function rimmedSpirit(root: string, withStair = false) {
  const made = await spirit(root)
  const image = blankImage(48, 48)
  for (let y = 18; y < 43; y++) for (let x = 13; x < 35; x++) setPixel(image, x, y, y === 18 || y === 42 || x === 13 || x === 34 ? DARK : RED)
  setPixel(image, 27, 30, null)
  if (withStair) {
    for (const [x, y] of [[21, 15], [21, 16], [22, 15]]) setPixel(image, x, y, DARK)
  }
  for (const [x, y, color] of [[3, 3, RED], [6, 6, RED], [40, 10, DARK]] as const) setPixel(image, x, y, color)
  const pixel = new StageStore<PixelDocument>(made.asset, PIXEL)
  const draft = await pixel.readDraft()
  await pixel.replaceDraft(pixelDocument(48, 48, [RED, DARK], await made.asset.blobs.put(encodePng(image), 'png')), 'human', draft.origin!, draft)
  return { ...made, image }
}

const DOTS: [number, number][] = [[3, 3], [6, 6], [40, 10]]

/** The cells (x, y) as the confirmed 정리 version holds them. */
async function cleanCells(asset: AssetHandle, cells: [number, number][]): Promise<(string | null)[]> {
  const clean = await new StageStore<PixelDocument>(asset, CLEAN).latestVersion()
  if (!clean) throw new Error('정리 판이 없습니다.')
  const picture = await body(asset, clean.document)
  return cells.map(([x, y]) => pixelAt(picture, x, y))
}

// P03a · t2-05 (cleanupReview:24): candidates and the outline colour are picked, all reset, picked again and
// confirmed. The summary counts follow each pick, the option says which cell turns into what, and the confirmed
// 정리 version holds exactly the cells picked.
test('P03a 정리 후보와 외곽선 색 고르기, 모두 그대로 두기, 다시 골라 확정한 칸', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('P03a')
  try {
    const { asset } = await rimmedSpirit(fixture.library.root, true)
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      const review = page.getByRole('region', { name: '정리 후보', exact: true })
      const status = page.getByRole('region', { name: '정리 선택과 AI 추천' }).getByRole('status').first()
      const dots = review.getByRole('group', { name: '떨어진 점 후보' })
      const option = (n: number, name: '고침' | '그대로 둠') =>
        review.getByRole('group', { name: `후보 ${n} 선택` }).getByRole('button', { name, exact: true })
      await button(page, '정령').click()
      await button(page, '정리 후보').click()
      await expect(button(page, '정리 후보 · AI와 모델 고르기')).toHaveCount(0)
      await expect(button(page, '정리 다시 계산')).toBeDisabled()
      await expect(page.getByText('픽셀 판을 먼저 확정해야 다시 계산할 수 있습니다.')).toBeVisible()
      const cleanup = page.getByRole('region', { name: '정리 후보 검토', exact: true })
      await cleanup.getByRole('button', { name: '검사 설정', exact: true }).click()
      const settings = page.getByRole('dialog', { name: '검사 설정' })
      await settings.getByRole('button', { name: '닫기', exact: true }).click()
      await expect(status).toHaveText('0개 후보 고침 · 바뀐 픽셀 0개')
      await expect(review.getByLabel('이 색 쓰기')).not.toBeChecked()

      // The outline colour: looked at, then used; the fixes that need it open.
      const swatch = review.getByRole('button', { name: `외곽선 후보 색 ${DARK}` })
      await review.getByRole('button', { name: /^떨어진 점 3개/ }).click()
      await dots.getByRole('button', { name: '후보 1', exact: true }).click()
      await expect(option(1, '고침')).toBeEnabled()
      await review.getByRole('button', { name: /^계단 모서리 \d+개/ }).click()
      const stair = review.getByRole('group', { name: '계단 모서리 후보' }).getByRole('button').first()
      const stairFix = review.locator('.cleanup-candidate').getByRole('button', { name: '고침', exact: true })
      await stair.click()
      await expect(stairFix).toHaveAccessibleDescription(/계단 모서리 · 지움.*「이 색 쓰기」를 켜면 고칠 수 있습니다\./)
      await expect(stairFix).toBeDisabled()
      await expect(swatch).toHaveAttribute('aria-pressed', 'false')
      await expect(review).toContainText('이 색이 필요한 고침은 잠겨 있습니다.')
      // The box follows the saved selection, so it turns on once the preview comes back.
      await review.getByLabel('이 색 쓰기').click()
      await expect(review.getByLabel('이 색 쓰기')).toBeChecked()
      await expect(stair).toHaveAttribute('aria-pressed', 'true')
      await expect(review).not.toContainText('이 색이 필요한 고침은 잠겨 있습니다.')
      await expect(stairFix).toBeEnabled()
      await stairFix.click()
      await expect(stairFix).toHaveAttribute('aria-pressed', 'true')
      await review.locator('.cleanup-candidate').getByRole('button', { name: '그대로 둠', exact: true }).click()

      // Dots 1 and 2 fixed: each says its cell and what it turns into, and the counts follow.
      const where = async (): Promise<{ cell: [number, number]; after: string }> => {
        const text = await review.locator('.cleanup-candidate .hint').filter({ hasText: /^\(\d+, \d+\) · 1칸 · 원본 / }).innerText()
        const [, x, y, after] = /^\((\d+), (\d+)\) · 1칸 · 원본 #[0-9a-f]{6} → (.+)$/.exec(text) ?? []
        return { cell: [Number(x), Number(y)], after }
      }
      const dotGroup = review.getByRole('button', { name: /^떨어진 점 3개/ })
      const rimGroup = review.getByRole('button', { name: /^틈 둘레 \d+개/ })
      const otherFix = review.getByLabel('다르게 고침')
      const rimFix = `틈 둘레 · ${DARK} 색으로 바꿈`
      await dotGroup.click()
      const picked: [number, number][] = []
      for (const n of [1, 2]) {
        await dots.getByRole('button', { name: `후보 ${n}`, exact: true }).click()
        await option(n, '고침').click()
        await expect(option(n, '고침')).toHaveAttribute('aria-pressed', 'true')
        const { cell, after } = await where()
        expect(after).toBe('지움')
        picked.push(cell)
        await expect(status).toHaveText(`${n}개 후보 고침 · 바뀐 픽셀 ${n}개`)
      }
      expect(DOTS).toEqual(expect.arrayContaining(picked))
      // 틈 둘레 후보 1 is dot 1 again, seen by another rule: its other fix paints it the outline colour instead.
      await rimGroup.click()
      await review.getByRole('group', { name: '틈 둘레 후보' }).getByRole('button', { name: '후보 1', exact: true }).click()
      expect((await where()).cell).toEqual(picked[0])
      await otherFix.selectOption({ label: rimFix })
      await expect(review.locator('.cleanup-candidate')).toContainText(`지금 선택 · ${rimFix}`)
      await expect.poll(async () => (await where()).after).toBe(DARK)
      await expect(status).toHaveText('2개 후보 고침 · 바뀐 픽셀 2개')
      const gap = review.getByRole('button', { name: /^빈 틈 1 · / })
      await gap.click()
      await expect(gap).toHaveAttribute('aria-pressed', 'true')
      await shot(page, 'p03a-picked')

      // All reset, then: dot 2 removed, dot 1 painted the outline colour.
      await button(page, '모두 그대로 두기').click()
      await expect(status).toHaveText('0개 후보 고침 · 바뀐 픽셀 0개')
      if (!(await review.getByLabel('이 색 쓰기').isChecked())) await review.getByLabel('이 색 쓰기').click()
      await expect(review.getByLabel('이 색 쓰기')).toBeChecked()
      await dotGroup.click()
      await dots.getByRole('button', { name: '후보 2', exact: true }).click()
      await expect(option(2, '그대로 둠')).toHaveAttribute('aria-pressed', 'true')
      await option(2, '고침').click()
      await expect(status).toHaveText('1개 후보 고침 · 바뀐 픽셀 1개')
      await rimGroup.click()
      await review.getByRole('group', { name: '틈 둘레 후보' }).getByRole('button', { name: '후보 1', exact: true }).click()
      await expect(option(1, '그대로 둠')).toHaveAttribute('aria-pressed', 'true')
      await otherFix.selectOption({ label: rimFix })
      await expect(status).toHaveText('2개 후보 고침 · 바뀐 픽셀 2개')

      // Confirmed: dot 1 dark, dot 2 gone, the third dot and the hole as they were.
      await button(page, '픽셀 손질 확정').click()
      await expectTouchVersion(asset, 1)
      const third = DOTS.find(([x, y]) => !picked.some(([px, py]) => px === x && py === y))!
      const thirdColor = third[0] === 40 ? DARK : RED
      expect(await cleanCells(asset, [picked[0], picked[1], third, [27, 30]])).toEqual([DARK, null, thirdColor, null])
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// P03b · t2-05 (cleanupReview:24 새 추천 경로, 회귀 W2-04): advice for 떨어진 점 only. The first answer leaves one
// out and is not taken; asked again, it arrives; nothing changes until 「AI 추천 적용」, which fixes the three dots alone;
// then the check card and 「할 일」 agree.
for (const from of ['후보 검토', '다시 계산']) test(`B16a 정리 없이 넘기기는 대기 결과를 버리고 최신 픽셀 판을 쓴다 · ${from}`, async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app cleanup script')
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('b16a-skip')
  try {
    const { asset, target } = await rimmedSpirit(fixture.library.root, true)
    await setGoal(target(TOUCH), 'stand')
    const pixelStore = new StageStore<PixelDocument>(asset, PIXEL)
    await pixelStore.commitVersion('human')
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      const clean = target(CLEAN)
      const started = await page.evaluate((target) => window.aixelRuns.startRun({
        target, task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: '정리' }, seenDraftHash: null
      }), clean)
      if (!started.ok) throw new Error(started.error)
      await expect.poll(() => page.evaluate(async (id) => {
        const read = await window.aixelRuns.runResult(id)
        return read.ok && !!read.result
      }, started.run.runId)).toBe(true)
      const latest = await pixelStore.commitVersion('human')
      await saveStageArtifacts(await stageContext(target(PIXEL)), latest.document, { checks: [], proposals: [] })
      await button(page, '정령').click()
      await toTaskScreen(page, '픽셀 손질')
      await expect(button(page, '정리 결과 보기')).toBeEnabled({ timeout: 20_000 })
      await button(page, '정리 결과 보기').click()
      const review = page.getByRole('region', { name: '정리 결과 검토' })
      await expect(review).toContainText('요청 때 1판 → 최신 픽셀 2판')
      await expect(review).toContainText('기다리는 정리 결과는 버립니다')
      await new StageStore<PixelDocument>(asset, TOUCH).createDraft(latest.document, 'human')
      const before = await touchHash(asset)
      if (from === '다시 계산') {
        await button(page, '정리 다시 계산').click()
        const inline = page.locator('.stage-inspect-actions')
        await expect(inline).toContainText('최신 픽셀 2판')
        await expect(inline).toContainText('기다리는 정리 결과는 버립니다')
        await expect(inline.getByRole('button', { name: '정리 없이 넘기기' })).toBeEnabled()
      }
      await button(page, '정리 없이 넘기기').click()
      await expect(review).toBeHidden()
      await expect(button(page, '정리 결과 보기')).toHaveCount(0)
      const cleanStore = new StageStore<PixelDocument>(asset, CLEAN)
      await expect.poll(async () => (await cleanStore.latestVersion())?.inputs).toMatchObject([{ stageId: PIXEL, version: 2 }])
      expect(await touchHash(asset)).toBe(before)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('B10 이미 실행한 03 정리 결과를 손질에서 열고 선택한 칸을 받는다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app cleanup script')
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('b10-clean-run')
  try {
    const { asset, target } = await rimmedSpirit(fixture.library.root, true)
    await setGoal(target(TOUCH), 'stand')
    const pixelStore = new StageStore<PixelDocument>(asset, PIXEL)
    await pixelStore.commitVersion('human')
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      const clean = target(CLEAN)
      const started = await page.evaluate((target) => window.aixelRuns.startRun({
        target, task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: '정리' }, seenDraftHash: null
      }), clean)
      expect(started).toMatchObject({ ok: true })
      await button(page, '정령').click()
      await toTaskScreen(page, '픽셀 손질')
      await expect(button(page, '정리 결과 보기')).toBeEnabled({ timeout: 20_000 })
      await pictureTools(page).getByRole('button', { name: /^판 ·/ }).click()
      await button(page, /^실행 \d+ 정리 결과 보기$/).click()
      const review = page.getByRole('region', { name: '정리 결과 검토' })
      await review.getByRole('button', { name: '손질로 돌아가기' }).click()
      await button(page, '정리 결과 보기').click()
      await review.getByRole('button', { name: /떨어진 점 \d+개/ }).click()
      const dots = review.getByRole('group', { name: '떨어진 점 후보' })
      await dots.getByRole('button', { name: '후보 1', exact: true }).click()
      const fix = review.getByRole('button', { name: '고침', exact: true })
      await fix.click()
      await expect(fix).toHaveAttribute('aria-pressed', 'true')
      await button(page, '받기 · 손질로').click()
      await expect(review).toBeHidden()
      const label = '기준 그림'
      await expect.poll(() => pictureCell(page, label, 3, 3)).toBeNull()
      await expect.poll(() => pictureCell(page, label, 20, 25)).toBe(RED)
      await openPixelRecords(page)
      await button(page, /^실행 \d+ 정리 결과 보기$/).click()
      await expect(review.getByRole('heading', { name: /^정리 후보/ })).toBeVisible()
      await expect(review.getByRole('button', { name: '결과 버리기' })).toHaveCount(0)
      await expect(button(page, '정리 없이 넘기기')).toHaveCount(0)
      await expect(button(page, '받기 · 손질로')).toHaveCount(0)
      await button(page, '손질로 돌아가기').click()
      await expect(review).toBeHidden()
      await button(page, '픽셀 손질 확정').click()
      await expectTouchVersion(asset, 1)
      const touch = await new StageStore<PixelDocument>(asset, TOUCH).latestVersion()
      const confirmed = await body(asset, touch!.document)
      expect(pixelAt(confirmed, 3, 3)).toBeNull()
      expect(pixelAt(confirmed, 20, 25)).toBe(RED)
      await expect(touchWorkspace(page).locator('.ws-state')).toHaveText('확정 1판')
      const next = touchWorkspace(page).locator('.ws-next')
      await expect(next).toHaveText('게임에 보내기')
      await next.click()
      const plan = page.getByRole('region', { name: '보낼 것', exact: true })
      const base = plan.getByRole('button', { name: '기준 그림 · 1판 · 1컷', exact: true })
      await expect(base).toBeVisible()
      await expect(base).toHaveAttribute('aria-pressed', 'true')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('P03b AI 추천: 빠진 답, 다시 보내기, 적용 전엔 그대로, 적용 뒤 고른 범위만', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('P03b')
  try {
    const { asset } = await rimmedSpirit(fixture.library.root)
    const ai = await prepareFakeAi(workDir(fixture))
    const callsFile = join(workDir(fixture), 'calls.jsonl')
    await writeFile(callsFile, '')
    const answer = (mode: 'missing' | 'ok') => ai.setPlan({ expectedModel: 'fake-review', cleanup: { mode, callsFile } })
    await answer('missing')
    const app = await launchTaskApp(fixture.userData, fixture.library.root, ai.env)
    try {
      const page = await openPage(app)
      const choices = page.getByRole('region', { name: '정리 선택과 AI 추천' })
      const status = choices.getByRole('status').first()
      const calls = async () => (await readFile(callsFile, 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { ids: string[] })
      await button(page, '정령').click()
      await button(page, '정리 후보').click()
      await choices.getByText('AI 추천 받기', { exact: true }).click()
      await choices.getByLabel('추천 범위').selectOption({ label: '떨어진 점 · 3개' })
      await choices.getByLabel('Codex 모델').fill('fake-review')
      await choices.getByRole('button', { name: 'AI 추천 보내기' }).click()

      // One answer missing: the others are taken, the missing one is named, nothing changed yet.
      await expect(choices.getByText(/^c\d+의 답이 빠졌습니다\.$/)).toHaveCount(1, { timeout: 60_000 })
      await expect(choices.getByRole('button', { name: 'AI 추천 적용' })).toBeEnabled()
      await expect(status).toHaveText('0개 후보 고침 · 바뀐 픽셀 0개')
      expect((await calls()).map(({ ids }) => ids.length).filter(Boolean)).toEqual([3])

      // Asked again: it arrives and still changes nothing until applied.
      await answer('ok')
      const again = choices.locator('summary', { hasText: /^AI 추천 (다시 )?받기$/ })
      if (!(await choices.getByRole('button', { name: 'AI 추천 보내기' }).isVisible())) await again.click()
      await choices.getByRole('button', { name: 'AI 추천 보내기' }).click()
      await expect(choices.getByText(/의 답이 빠졌습니다\.$/)).toHaveCount(0, { timeout: 60_000 })
      await expect(choices.getByRole('button', { name: 'AI 추천 적용' })).toBeEnabled({ timeout: 60_000 })
      await expect(status).toHaveText('0개 후보 고침 · 바뀐 픽셀 0개')
      expect((await calls()).map(({ ids }) => ids.length).filter(Boolean)).toEqual([3, 3])
      await shot(page, 'p03b-advice')

      await choices.getByRole('button', { name: 'AI 추천 적용' }).click()
      await expect(status).toHaveText('3개 후보 고침 · 바뀐 픽셀 3개')
      // W2-04 (묶음 B): the check card and 「할 일」 look at the same picture, the 픽셀 stage with its 떨어진 점 notice,
      // instead of the card saying nothing was checked while 할 일 lists findings.
      await page.locator('.ws-checks-btn').click()
      await page.getByRole('dialog', { name: '검사 목록' }).getByRole('button', { name: '검사 설정', exact: true }).click()
      const checksCard = page.locator('.task-checks')
      await expect(checksCard).toContainText('픽셀 검사')
      await expect(checksCard).not.toContainText('아직 검사 없음')
      await expect(checksCard).toContainText(/떨어진 점\s*3칸/)
      await page.getByRole('dialog', { name: '검사 설정' }).getByRole('button', { name: '검사 목록', exact: true }).click()
      const checks = page.getByRole('dialog', { name: '검사 목록' })
      const todos = checks.getByRole('region', { name: '할 일', exact: true })
      await expect(todos).toContainText('확정해도 되지만 보면 좋은 것 1개')
      await expect(todos).toContainText('떨어진 점')
      await checks.getByRole('button', { name: '닫기', exact: true }).click()
      await button(page, '픽셀 손질 확정').click()
      await expectTouchVersion(asset, 1)
      expect(await cleanCells(asset, [...DOTS, [27, 30]])).toEqual([null, null, null, null])
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

const PAINTED: [number, number][] = [[3, 3], [6, 6], [9, 9]]

/**
 * Paint `cells` blue, wait for the save, and return the editor's back button. `from` selects 픽셀 손질 or the 손질 단계 화면.
 */
async function paintInEditor(page: Page, asset: AssetHandle, cells: [number, number][], from: 'task' | 'stage' = 'task'): Promise<Locator> {
  const [open, backName] = from === 'task' ? ['직접 칠하기', '픽셀 손질로 돌아가기'] : ['직접 고치기', '단계 화면으로']
  const back = button(page, backName)
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  const touchCell = async (x: number, y: number) => cellOf(asset, (await touch.readDraft()).document, x, y)
  await (from === 'task' ? paintButton(page) : button(page, open)).click()
  await expect(back).toBeVisible()
  const box = await page.locator('.ed-hit').boundingBox()
  if (!box) throw new Error('편집기 그림판이 없습니다.')
  const zoom = box.width / (await touch.readDraft()).document.width
  const at = (x: number, y: number): [number, number] => [box.x + x * zoom + zoom / 2, box.y + y * zoom + zoom / 2]
  await button(page, '연필').click()
  await page.mouse.move(...at(cells[0][0], cells[0][1]))
  await page.keyboard.press('p')
  await page.getByRole('group', { name: '마우스 옆 팔레트' }).getByRole('button', { name: BLUE, exact: true }).click()
  for (const [x, y] of cells) await page.mouse.click(...at(x, y))
  await expect.poll(async () => Promise.all(cells.map(([x, y]) => touchCell(x, y)))).toEqual(cells.map(() => BLUE))
  return back
}

type ClashChoice = '버리기' | '칸별' | '겹친 칸 모두 받은 결과로' | '고른 대로 받기'

/**
 * 정령's 손질 작업본 with (3, 3), (6, 6) and (9, 9) painted blue in the editor (직접 칠하기, then back), and
 * AI advice that removes both stray dots applied over it: 겹친 칸 at the two dots only. Then `choice` is made.
 */
async function clashCase(name: string, choice: ClashChoice) {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name)
  try {
    const { asset } = await spirit(fixture.library.root)
    const ai = await prepareFakeAi(workDir(fixture))
    const callsFile = join(workDir(fixture), 'calls.jsonl')
    await writeFile(callsFile, '')
    await ai.setPlan({ cleanup: { mode: 'ok', callsFile } })
    const app = await launchTaskApp(fixture.userData, fixture.library.root, ai.env)
    try {
      const page = await openPage(app)
      const touch = new StageStore<PixelDocument>(asset, TOUCH)
      const touchCell = async (x: number, y: number) => cellOf(asset, (await touch.readDraft()).document, x, y)
      const choices = page.getByRole('region', { name: '정리 선택과 AI 추천' })
      const status = choices.getByRole('status').first()
      await button(page, '정령').click()
      await pixelReady(page)

      const back = await paintInEditor(page, asset, PAINTED)
      await back.click()
      await pixelReady(page)
      await compareOn(page)
      await touchSplit(page)
      expect(await Promise.all(PAINTED.map(([x, y]) => touchCell(x, y)))).toEqual([BLUE, BLUE, BLUE])

      // The advice removes both dots: they clash with the painted cells, (9, 9) does not.
      await choices.locator('summary', { hasText: 'AI 추천 받기' }).click()
      await choices.getByRole('button', { name: 'AI 추천 보내기' }).click()
      await expect(choices.getByRole('button', { name: 'AI 추천 적용' })).toBeEnabled({ timeout: 60_000 })
      await choices.getByRole('button', { name: 'AI 추천 적용' }).click()
      const clash = page.getByRole('region', { name: '겹친 칸' })
      await expect(clash.locator('h3')).toHaveText('겹친 칸 2개')
      await expect(clash.getByRole('button', { name: /위치 \(\d+, \d+\)$/ })).toHaveText(['위치 (3, 3)', '위치 (6, 6)'])
      await expect(clash.locator('.overlap-list > li').first()).toContainText(`밑바탕 ${RED} · 내 칠 ${BLUE} · 받은 결과 지움`)
      await expect(button(page, '픽셀 손질 확정')).toHaveCount(0)
      await shot(page, `p04-${name}`)

      if (choice === '칸별') {
        const first = clash.locator('.overlap-list > li').first()
        await first.getByRole('button', { name: '받은 결과로' }).click()
        await expect(first).toContainText('선택 · 받은 결과로')
        await expect(clash.locator('.overlap-list > li').nth(1)).toContainText('선택 · 내 칠 유지')
      }
      if (choice === '칸별') await page.locator('.ws-next').click()
      else await page.getByRole('dialog', { name: '확인 칸' }).getByRole('button', { name: choice, exact: true }).click()
      await expect(clash).toHaveCount(0)
      await expect(button(page, '픽셀 손질 확정')).toBeEnabled()
      return {
        painted: await Promise.all(PAINTED.map(([x, y]) => touchCell(x, y))),
        status: await status.innerText(),
        pixelVersion: (await new StageStore<PixelDocument>(asset, PIXEL).latestVersion())?.version ?? null
      }
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
}

// P04 · t2-06 (pixelTask:68 보강): one input per answer to 겹친 칸. Only the two clashing cells are listed; what is
// saved is checked cell by cell, and no version is made before 확정.
test('P04 겹친 칸 버리기: 칠한 세 칸 그대로, 추천은 빠짐', async () => {
  const result = await clashCase('P04-discard', '버리기')
  expect(result).toEqual({ painted: [BLUE, BLUE, BLUE], status: '0개 후보 고침 · 바뀐 픽셀 0개', pixelVersion: null })
})

test('P04 겹친 칸 칸별로: (3, 3)은 받은 결과, (6, 6)은 내 칠', async () => {
  const result = await clashCase('P04-each', '칸별')
  expect(result).toEqual({ painted: [null, BLUE, BLUE], status: '2개 후보 고침 · 바뀐 픽셀 2개', pixelVersion: null })
})

test('P04 겹친 칸 전부 받아들이기: 두 점은 지워지고 (9, 9)는 내 칠', async () => {
  const result = await clashCase('P04-accept', '겹친 칸 모두 받은 결과로')
  expect(result).toEqual({ painted: [null, null, BLUE], status: '2개 후보 고침 · 바뀐 픽셀 2개', pixelVersion: null })
})

test('P04 겹친 칸 밑바탕으로 받기: 칠한 칸은 남고 추천은 밑바탕에만', async () => {
  const result = await clashCase('P04-underlay', '고른 대로 받기')
  expect(result).toEqual({ painted: [BLUE, BLUE, BLUE], status: '2개 후보 고침 · 바뀐 픽셀 2개', pixelVersion: null })
})

/**
 * 정령 with 픽셀 손질 1판 confirmed over one painted cell (6, 6), then a new design version whose pixel picture has no
 * dots handed over (as 디자인 확정 would). The task reopens on the 앞 판 question.
 */
async function behindDesign(name: string, run: (page: Page, asset: AssetHandle) => Promise<void>) {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name)
  try {
    const { asset, image } = await spirit(fixture.library.root)
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      await button(page, '정령').click()
      await pixelReady(page)
      const confirm = button(page, '픽셀 손질 확정')
      await expect(confirm).toBeEnabled()
      const confirmTop = () => confirm.evaluate((el) => el.getBoundingClientRect().top - el.closest('.ws-todo')!.getBoundingClientRect().top)
      const beforeRead = await confirmTop()
      const back = await paintInEditor(page, asset, [[6, 6]])
      const reading = await pauseIpc(app, CHARACTER_TASK_IPC.read, { all: true })
      try {
        await back.click()
        await reading.wait()
        await expect(confirm).toBeDisabled()
        expect(await confirmTop()).toBe(beforeRead)
      } finally {
        await reading.resume()
      }
      await expect(confirm).toBeEnabled()
      expect(await confirmTop()).toBe(beforeRead)
      await confirm.click()
      await expectTouchVersion(asset, 1)
      await expect(touchWorkspace(page).locator('.ws-state')).not.toContainText('앞 판 바뀜')
      const touch = await new StageStore<PixelDocument>(asset, TOUCH).readVersion(1)
      expect(await cellOf(asset, touch.document, 6, 6)).toBe(BLUE)

      const design = versionRef(asset, await new StageStore<PixelDocument>(asset, DESIGN).commitVersion('human'))
      setPixel(image, 3, 3, null)
      setPixel(image, 6, 6, null)
      const replacement = pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png'))
      await savePixelHandoff(asset, { design, document: replacement, before: await new StageStore<PixelDocument>(asset, PIXEL).readDraft() })
      await button(page, '라이브러리').click()
      await button(page, '정령').click()
      await toTaskScreen(page, '픽셀 손질')
      await expect(touchWorkspace(page).locator('.ws-state')).toContainText('앞 판 바뀜', { timeout: 30_000 })
      await compareOn(page)
      await expect(page.locator('.pic-tag-left')).toContainText('지금 손질 작업본 · 앞 디자인에서')
      await expect(page.locator('.pic-tag-right')).toContainText('새 디자인 · 게임 크기로 바꾼 그대로')
      await expect(button(page, '픽셀 손질 확정')).toHaveCount(0)
      await expect(paintButton(page)).toBeDisabled()
      await run(page, asset)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
}

const touchHash = async (asset: AssetHandle) => documentHash((await new StageStore<PixelDocument>(asset, TOUCH).readDraft()).document)
const pixelBasis = async (asset: AssetHandle) => (await new StageStore<PixelDocument>(asset, PIXEL).readDraft()).origin?.inputs.map(({ version }) => version)

// P05 · t2-07 (pixelTask:178 보강): 처음부터 다시 is asked and called off, then the old basis is kept. The 손질 작업본
// is the one from before the question, the task stays on design 1판, and its card says 「최신 아님」.
test('P05 확정 뒤 새 디자인: 처음부터 다시 그만두기, 이전 판 그대로 → 작업본 그대로, 최신 아님', async () => {
  await behindDesign('P05-previous', async (page, asset) => {
    const before = { touch: await touchHash(asset), basis: await pixelBasis(asset) }
    expect(before.basis).toEqual([1])
    await button(page, '처음부터 다시…').click()
    await expect(button(page, '고친 픽셀 1개 버리고 처음부터 다시')).toBeEnabled()
    await expect(page.getByText(/새 작업본에는 이전 칠이 사라집니다.*직접 칠한 픽셀 1개/)).toBeVisible()
    await button(page, '그만두기').click()
    await expect(button(page, '고친 것 유지하며 다시 만들기')).toBeVisible()
    expect(await touchHash(asset)).toBe(before.touch)

    await expect(page.getByText(/이전 판 그대로 · 새 디자인 적용 없이 손질 이어가기/)).toBeVisible()

    // Answered: the notice stays, the question goes, and the work can be painted again.
    await button(page, '이전 판 그대로').click()
    await pixelReady(page)
    await expect(button(page, '이전 판 그대로')).toHaveCount(0)
    await expect(paintButton(page)).toBeEnabled()
    await expect(page.locator('.ws-state')).toContainText('앞 판 바뀜')
    expect(await touchHash(asset)).toBe(before.touch)
    expect(await cellOf(asset, (await new StageStore<PixelDocument>(asset, TOUCH).readDraft()).document, 6, 6)).toBe(BLUE)
    expect(await pixelBasis(asset)).toEqual([1])
    await shot(page, 'p05-previous')
    // Asked once: the library round trip does not ask again.
    await button(page, '라이브러리').click()
    await button(page, '정령').click()
    await toTaskScreen(page, '픽셀 손질')
    await pixelReady(page)
    await expect(button(page, '이전 판 그대로')).toHaveCount(0)
    await expect(page.locator('.ws-state')).toContainText('앞 판 바뀜')
  })
})

// P05 (따로 입력): 처음부터 다시, confirmed — the painted cell is dropped and the task starts from design 2판.
test('P05 확정 뒤 새 디자인: 고친 칸 버리고 처음부터 다시 → 새 디자인 기준, 칠한 칸 없음', async () => {
  await behindDesign('P05-fresh', async (page, asset) => {
    await button(page, '처음부터 다시…').click()
    await button(page, '고친 픽셀 1개 버리고 처음부터 다시').click()
    await pixelReady(page)
    await expect(button(page, '이전 판 그대로')).toHaveCount(0)
    expect(await pixelBasis(asset)).toEqual([2])
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    const draft = await touch.readDraft().catch(() => null)
    if (draft) expect(await cellOf(asset, draft.document, 6, 6)).toBeNull()
    await compareOn(page)
    await touchSplit(page)
    await expect.poll(() => pictureCell(page, '기준 그림 · 작업본', 6, 6)).toBeNull()
    expect((await touch.latestVersion())?.version).toBe(1)
  })
})

/**
 * The next 확정 of any task fails once in the main process, answered the way its handler answers a save that threw
 * (`{ ok: false, error }`); the one after goes through.
 */
async function failNextConfirm(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    type Handler = (...args: unknown[]) => unknown
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers
    const real = handlers.get('character-tasks:confirm')
    if (!real) throw new Error('확정 처리기가 없습니다.')
    let failed = false
    handlers.set('character-tasks:confirm', async (...args: unknown[]) => {
      if (failed) return real(...args)
      failed = true
      return { ok: false, error: '시험: 저장 중에 멈췄습니다.' }
    })
  })
}

/** Each stage's newest version number and whether its draft is that version. */
async function savedState(asset: AssetHandle, stageIds: readonly string[]) {
  return Promise.all(stageIds.map(async (stageId) => {
    const store = new StageStore<PixelDocument>(asset, stageId)
    const latest = await store.latestVersion()
    const draft = await store.readDraft().catch(() => null)
    return { stageId, version: latest?.version ?? null, draft: draft ? documentHash(draft.document) : null }
  }))
}

/** The task's 확정 fails once: the failure is said, nothing is saved and the draft stays; the retry saves one version. */
async function confirmAfterFailure(page: Page, app: ElectronApplication, asset: AssetHandle, task: string, stageIds: readonly string[]) {
  const confirm = task === '디자인 고르기'
    ? button(page, '받기 · 손질로')
    : button(page, task === '자세 확인' ? '자세 확인 확정' : '픽셀 손질 확정')
  const openConfirm = async () => {
    if (task === '자세 확인') {
      const reason = page.getByPlaceholder('까닭', { exact: true })
      await expect(reason.or(confirm.and(page.locator(':enabled'))).first()).toBeVisible({ timeout: 120_000 })
      if (await reason.isVisible()) await reason.fill('시험 그림이라 넘어갑니다')
    }
  }
  await openConfirm()
  await expect(confirm).toBeEnabled({ timeout: 120_000 })
  const before = await savedState(asset, stageIds)
  await failNextConfirm(app)
  await confirm.click()
  const failure = task === '자세 확인'
    ? '시험: 저장 중에 멈췄습니다. · 작업본 보관됨 · 다시 확정 가능'
    : '시험: 저장 중에 멈췄습니다.'
  await expect(page.getByText(failure, { exact: true })).toBeVisible()
  await shot(page, `p06-${task}-failed`)
  expect(await savedState(asset, stageIds)).toEqual(before)
  await openConfirm()
  await expect(confirm).toBeEnabled()
  await confirm.click()
  await expect.poll(async () => (await savedState(asset, stageIds)).map(({ version }) => version)).toEqual(stageIds.map(() => 1))
  const after = await savedState(asset, stageIds)
  expect(after.map(({ version }) => version)).toEqual(stageIds.map(() => 1))
  return { before, after }
}

// P06 · t2-12: 확정 fails once in each of the three tasks and is pressed again on the same screen. What was picked
// stays through the failure; the retry adds exactly one version, and the saved stages point at each other's new version.
test('P06 디자인 고르기 확정 실패 뒤 다시: 고른 시안 그대로, 판 하나', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the preview is the app\'s pixel script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('P06-design')
  try {
    const root = fixture.library.root
    const { asset } = await createCharacter(root, { name: '기사', request: '작은 기사', gameId: null })
    const target = { root, assetId: asset.meta.assetId, stageId: DESIGN }
    const [first] = await appendDesignCandidates(target, [
      { bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')), runId: 'design-run', tool: 'codex' },
      { bytes: await readFile(join(DESIGN_PICTURES, 'cand2.png')), runId: 'design-run', tool: 'codex' }
    ])
    await pickCandidate(target, first.id)
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ style: { pixelize: {} } })
    const app = await launchTaskApp(fixture.userData, root, ai.env)
    try {
      const page = await openPage(app)
      await button(page, '기사').click()
      await expect(page.locator('[data-workspace-design]')).toBeVisible()
      await expect(button(page, '시안 1')).toHaveAttribute('aria-pressed', 'true')
      await button(page, '시안 1로 확정').click()
      await button(page, '건너뛰기').click()
      await button(page, '픽셀화 요청 · AI').click()
      await expect(button(page, '받기 · 손질로')).toBeVisible({ timeout: 60_000 })
      const { before, after } = await confirmAfterFailure(page, app, asset, '디자인 고르기', [DESIGN])
      expect(after[0].draft).toBe(before[0].draft)
      // The design version is saved before the pixel draft is handed off.
      await expect(page.locator('[data-workspace-touch]')).toBeVisible()
      expect((await new StageStore<PixelDocument>(asset, PIXEL).readDraft()).origin?.inputs.map(({ version }) => version)).toEqual([1])
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('P06 픽셀 손질 확정 실패 뒤 다시: 고친 후보 그대로, 세 단계 판 하나씩', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('P06-pixel')
  try {
    const { asset } = await spirit(fixture.library.root)
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      const status = page.getByRole('region', { name: '정리 선택과 AI 추천' }).getByRole('status').first()
      await button(page, '정령').click()
      await pixelReady(page)
      await fixDot(page, 1)
      await expect(status).toHaveText('1개 후보 고침 · 바뀐 픽셀 1개')
      await confirmAfterFailure(page, app, asset, '픽셀 손질', [PIXEL, CLEAN, TOUCH])
      // The clean and touch versions stand on the new pixel and clean versions.
      expect((await new StageStore<PixelDocument>(asset, CLEAN).readVersion(1)).inputs.map(({ stageId, version }) => `${stageId} ${version}`)).toEqual([`${PIXEL} 1`])
      expect((await new StageStore<PixelDocument>(asset, TOUCH).readVersion(1)).inputs.map(({ stageId, version }) => `${stageId} ${version}`)).toEqual([`${CLEAN} 1`])
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('P06 자세 확인 확정 실패 뒤 다시: 모형·관절·부위 판 하나씩, 서로의 새 판을 가리킴', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the joints and parts are the app\'s scripts')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('P06-pose')
  try {
    const { asset } = await createCharacter(fixture.library.root, { name: '병정', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
    const box = blankImage(64, 64)
    for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, RED)
    const fit = initialFit('humanoid', { azimuth: 270, elevation: 0 }, box)
    const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    await touch.createDraft(pixelDocument(64, 64, colorsOf(picture), await asset.blobs.put(encodePng(picture), 'png')), 'human')
    await touch.commitVersion('human')
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      await button(page, '병정').click()
      await toTaskScreen(page, '자세 확인')
      await button(page, '처음 모형 그대로 쓰기').click()
      await confirmAfterFailure(page, app, asset, '자세 확인', [MANNEQUIN_STAGE, JOINTS, PARTS])
      const inputs = async (stageId: string) => (await new StageStore<PixelDocument>(asset, stageId).readVersion(1)).inputs
        .map(({ stageId: id, version }) => `${id} ${version}`)
      expect([await inputs(MANNEQUIN_STAGE), await inputs(JOINTS), await inputs(PARTS)])
        .toEqual([[`${TOUCH} 1`], [`${TOUCH} 1`, `${MANNEQUIN_STAGE} 1`], [`${JOINTS} 1`]])
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// P07 · t2-13, t2-05 보존: 픽셀 손질 has 1판 and 2판 and an unconfirmed draft after them. 1판 is looked at, left,
// looked at again, 다시 시작 is asked and called off, and the library is visited. The draft and its picks are the
// newest ones throughout; looking saves nothing.
test('P07 픽셀 손질 옛 판 보기·돌아가기·다시 시작 그만두기·다시 열기 → 최신 작업본과 선택 그대로', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('P07')
  try {
    const { asset } = await spirit(fixture.library.root)
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      const status = page.getByRole('region', { name: '정리 선택과 AI 추천' }).getByRole('status').first()
      const records = pictureTools(page).getByRole('group', { name: '판', exact: true })
      await button(page, '정령').click()
      await pixelReady(page)
      // 1판 keeps both dots, 2판 removes dot 1, and the draft after it removes dot 2 as well.
      await button(page, '픽셀 손질 확정').click()
      await expectTouchVersion(asset, 1)
      await expect(status).toBeHidden()
      await pixelReady(page)
      await fixDot(page, 1)
      await expect(status).toHaveText('1개 후보 고침 · 바뀐 픽셀 1개')
      await button(page, '픽셀 손질 확정').click()
      await expectTouchVersion(asset, 2)
      await expect(status).toBeHidden()
      await pixelReady(page)
      await fixDot(page, 2)
      await expect(status).toHaveText('2개 후보 고침 · 바뀐 픽셀 2개')
      const stages = [PIXEL, CLEAN, TOUCH] as const
      const saved = await savedState(asset, stages)
      // 픽셀 stays on its 1판 (its picture did not change); 정리 and 손질 have 2판.
      expect(saved.map(({ version }) => version)).toEqual([1, 2, 2])

      // 1판 is looked at: the picks and 확정 step aside, and 작업본으로 돌아가기 brings the draft back.
      await openPixelRecords(page)
      await records.getByRole('button', { name: /^1판/ }).click()
      await expect(button(page, '작업본으로 돌아가기')).toBeEnabled()
      await expect(button(page, '픽셀 손질 확정')).toHaveCount(0)
      await shot(page, 'p07-old')
      await button(page, '작업본으로 돌아가기').click()
      await pixelReady(page)
      await expect(button(page, '픽셀 손질 확정')).toBeEnabled()
      await expect(status).toHaveText('2개 후보 고침 · 바뀐 픽셀 2개')

      // Again, with 다시 시작 asked and called off (the records fold up again on the way back).
      if (!(await records.getByRole('button', { name: /^1판/ }).isVisible())) await openPixelRecords(page)
      await records.getByRole('button', { name: /^1판/ }).click()
      await openPixelRecords(page)
      await records.getByRole('button', { name: '이 판으로 새 작업본' }).click()
      await expect(page.locator('.ws-next').filter({ hasText: '보관하고 1판에서 다시 시작' })).toBeVisible()
      await button(page, '그만두기').click()
      await expect(button(page, '작업본으로 돌아가기')).toBeEnabled()
      expect(await savedState(asset, stages)).toEqual(saved)

      // Reopened from the library: the newest draft and its picks, versions untouched.
      await button(page, '라이브러리').click()
      await button(page, '정령').click()
      await toTaskScreen(page, '픽셀 손질')
      await pixelReady(page)
      await expect(button(page, '픽셀 손질 확정')).toBeEnabled()
      await expect(status).toHaveText('2개 후보 고침 · 바뀐 픽셀 2개')
      expect(await savedState(asset, stages)).toEqual(saved)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

/** The asset's runs as the app lists them. */
async function assetRuns(page: Page, root: string, assetId: string) {
  return page.evaluate(async ({ root, assetId }) => {
    const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
    return aixelRuns.assetRuns(root, assetId)
  }, { root, assetId })
}

/**
 * From the 손질 단계 화면: a run to Codex with the account and model `fake-touch`, 「이유만 적고 다시」 or 「처음부터
 * 다시」; it waits until the run shows as going.
 */
async function startTouchRun(page: Page, root: string, asset: AssetHandle, account: string, kind: 'reason' | 'restart'): Promise<RunView> {
  await button(page, '손질 다시 요청').click()
  await expect(page.locator('.stage-side')).toHaveCount(0)
  // t-dp 보고서 흠 4: the request waits, off, until the stage has read its draft.
  const ask = page.getByRole('button', { name: /^Codex에 다시 요청$/ })
  if (kind === 'restart') await page.getByRole('tab', { name: '처음부터 다시' }).click()
  await page.getByRole('combobox', { name: '실행할 AI', exact: true }).selectOption('codex')
  await expect(page.getByRole('combobox', { name: '계정', exact: true })).toHaveValue(account)
  await page.getByLabel('모델', { exact: true }).fill('fake-touch')
  if (kind === 'reason') await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('몸 가운데 한 칸을 파랗게')
  await expect(ask).toBeEnabled()
  await ask.click()
  await expect(button(page, '멈추기')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('다시 요청할 작업본을 먼저 열어 주세요')).toHaveCount(0)
  const [run] = await assetRuns(page, root, asset.meta.assetId)
  expect(run.worker).toMatchObject({ type: 'cli', choice: { tool: 'codex', account, model: 'fake-touch' } })
  return run
}

/**
 * 정령 with 픽셀 손질 1판 confirmed. A 손질 run is sent from the 손질 단계 화면 to Codex with the account and model
 * picked; the AI paints (20, 25) blue and then waits. Meanwhile the person paints (9, 9) and goes back to the task
 * screen. `finish` ends the run there: 실행 취소, or waiting for it.
 */
async function touchRun(name: string, finish: 'cancel' | 'done') {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name)
  try {
    const { asset } = await spirit(fixture.library.root)
    const ai = await prepareFakeAi(workDir(fixture))
    const account = ai.env.CODEX_HOME
    const aiCell = { x: 20, y: 25 }
    await ai.setPlan({
      edits: [[{ ...aiCell, before: RED, after: BLUE }]], waitAfterFirstMs: finish === 'cancel' ? 30_000 : 15_000,
      expectedModel: 'fake-touch', expectedAccount: account
    })
    const app = await launchTaskApp(fixture.userData, fixture.library.root, ai.env, {
      runDefaults: { codex: { account, model: null }, claude: { account: null, model: null } }
    })
    try {
      const page = await openPage(app)
      const touch = new StageStore<PixelDocument>(asset, TOUCH)
      const cell = async (x: number, y: number) => cellOf(asset, (await touch.readDraft()).document, x, y)
      await button(page, '정령').click()
      await pixelReady(page)
      await button(page, '픽셀 손질 확정').click()
      await expectTouchVersion(asset, 1)

      const run = await startTouchRun(page, fixture.library.root, asset, account, 'reason')

      // Back on the task screen, which says the run, the person paints (9, 9) while it runs (t-dp 보고서 흠 3: the
      // task screen's 직접 칠하기 opens the editor as the stage's 「직접 고치기」 does).
      await button(page, '픽셀 손질로 돌아가기').click()
      await expect(touchWorkspace(page)).toBeVisible()
      await expect(button(page, '멈추기')).toBeVisible()
      const back = await paintInEditor(page, asset, [[9, 9]], 'task')
      await back.click()
      await expect(touchWorkspace(page)).toBeVisible()
      await expect(button(page, '멈추기')).toBeVisible()
      await shot(page, `p08-${finish}-running`)

      if (finish === 'cancel') {
        await expect(button(page, '멈추기')).toBeVisible()
        await button(page, '멈추기').click()
        await expect.poll(async () => (await assetRuns(page, fixture.library.root, asset.meta.assetId))
          .find(({ number }) => number === run.number)?.state, { timeout: 30_000 }).toBe('canceled')
        await expect(button(page, '멈추기')).toHaveCount(0)
        // 확정 opens again, and the cancel is no failure (t-dp 보고서 흠 5): 「취소함」 and the next thing to do.
        await expect(button(page, '픽셀 손질 확정')).toBeEnabled({ timeout: 30_000 })
        await expect(page.locator('.ws-state')).toContainText('취소함')
        await expect(page.locator('.ws-note')).toContainText('실행을 취소했습니다 (Codex · 실행 1). 작업본은 그대로입니다.')
        await expect(page.locator('.ws-state')).not.toContainText('실행 멈춤')
      } else {
        // The result comes to the task screen to be looked at; the AI's cell and the painted one do not meet.
        await expect(page.locator('.ws-state')).toContainText('결과 받기 대기', { timeout: 60_000 })
        await expect(page.getByRole('region', { name: '겹친 칸' }).locator('h3')).toHaveText('겹친 칸 없음')
        await shot(page, `p08-${finish}-result`)
        await button(page, '받기').click()
        await expect(page.locator('.ws-state')).not.toContainText('결과 받기 대기')
      }
      await shot(page, `p08-${finish}-ended`)
      const ended = (await assetRuns(page, fixture.library.root, asset.meta.assetId)).find(({ number }) => number === run.number)
      return {
        state: ended?.state,
        painted: await cell(9, 9),
        aiCell: await cell(aiCell.x, aiCell.y),
        touchVersion: (await touch.latestVersion())?.version ?? null,
        page
      }
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
}

// P08 · t2-05 보존 (m2-screens:39 실행·편집 경합): a 손질 run with Codex, account and model picked; the person paints
// on the task screen while it runs. Canceled: the run says so, the painted cell stays, 1판 is untouched.
test('P08 손질 실행 중 직접 칠하기 뒤 실행 취소: 칠한 칸 그대로, 1판 그대로', async () => {
  const result = await touchRun('P08-cancel', 'cancel')
  expect({ ...result, page: undefined }).toMatchObject({ state: 'canceled', painted: BLUE, aiCell: RED, touchVersion: 1 })
})

test('P08 손질 실행 중 직접 칠하기 뒤 실행 끝: 칠한 칸과 AI 칸 모두, 1판 그대로', async () => {
  const result = await touchRun('P08-done', 'done')
  expect({ ...result, page: undefined }).toMatchObject({ state: 'done', painted: BLUE, aiCell: BLUE, touchVersion: 1 })
})

/** 정령 with 픽셀 손질 1판 confirmed, on the task screen; the AI's run paints (20, 25) and then waits 30 s. */
async function confirmedSpirit(name: string, run: (page: Page, asset: AssetHandle, account: string, root: string) => Promise<void>,
  plan: { edits: { x: number; y: number; before: string | null; after: string | null }[][]; waitAfterFirstMs: number } = { edits: [[{ x: 20, y: 25, before: RED, after: BLUE }]], waitAfterFirstMs: 30_000 }) {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name)
  try {
    const { asset } = await spirit(fixture.library.root)
    const ai = await prepareFakeAi(workDir(fixture))
    const account = ai.env.CODEX_HOME
    await ai.setPlan({ ...plan, expectedModel: 'fake-touch', expectedAccount: account })
    const app = await launchTaskApp(fixture.userData, fixture.library.root, ai.env, {
      runDefaults: { codex: { account, model: null }, claude: { account: null, model: null } }
    })
    try {
      const page = await openPage(app)
      await button(page, '정령').click()
      await pixelReady(page)
      await button(page, '픽셀 손질 확정').click()
      await expectTouchVersion(asset, 1)
      await run(page, asset, account, fixture.library.root)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
}

test('B16a 지도 손질에서 칠한 곳만 요청하고 밑바탕으로 받는다', async () => {
  await confirmedSpirit('b16a-area', async (page, asset) => {
    await button(page, '손질 다시 요청').click()
    await expect(page.locator('.ws-map')).toBeVisible()
    await expect(page.locator('.stage-side')).toHaveCount(0)
    await page.getByRole('tab', { name: '칠한 곳만 다시' }).click()
    await page.getByRole('combobox', { name: '실행할 AI', exact: true }).selectOption('codex')
    await page.getByLabel('모델', { exact: true }).fill('fake-touch')
    const ask = button(page, 'Codex에 다시 요청')
    await expect(ask).toBeDisabled()
    const paint = page.locator('.pic-paint')
    const area = await paint.boundingBox()
    if (!area) throw new Error('칠할 그림 없음')
    await paint.click({ position: { x: area.width * 20.5 / 48, y: area.height * 25.5 / 48 } })
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('칠한 칸 다시')
    await ask.click()
    await expect(button(page, '멈추기')).toBeVisible()
    await button(page, '밑바탕으로 받기').click({ timeout: 30_000 })
    await expect(button(page, '편집기에서 따라 칠하기')).toBeVisible()
    const draft = await new StageStore<PixelDocument>(asset, TOUCH).readDraft()
    const { document } = draft
    const art = document.layers.filter(layer => layer.kind !== 'reference')
    const underlay = document.layers.filter(layer => layer.kind === 'reference')
    expect(await cellOf(asset, { ...document, layers: art }, 20, 25)).toBe(RED)
    expect(await cellOf(asset, { ...document, layers: underlay }, 20, 25)).toBe(BLUE)
    await button(page, '픽셀 손질로 돌아가기').click()
    await pixelReady(page)
  }, { edits: [[{ x: 20, y: 25, before: RED, after: BLUE }]], waitAfterFirstMs: 1500 })
})

// fix9 리뷰 2: cells painted while 처음부터 다시 works could not go into its new picture, so painting waits — on the
// 손질 단계 화면 and the task screen, with the reason in words — and opens again once the run is canceled.
test('fix9 손질 처음부터 다시 실행 중: 직접 고치기와 직접 칠하기가 꺼지고 까닭', async () => {
  await confirmedSpirit('fix9-restart', async (page, asset, account, root) => {
    const why = '처음부터 다시 그리는 동안에는 직접 칠할 수 없습니다. 칠한 칸을 새 그림에 합칠 수 없어서, 결과를 받거나 버린 뒤에 칠합니다.'
    await startTouchRun(page, root, asset, account, 'restart')
    await expect(button(page, '직접 고치기')).toBeDisabled()
    await expect(page.getByText(why)).toBeVisible()
    await button(page, '픽셀 손질로 돌아가기').click()
    await expect(touchWorkspace(page)).toBeVisible()
    const paint = paintButton(page)
    await expect(paint).toBeDisabled()
    await paint.hover()
    await expect(page.getByRole('tooltip')).toContainText(why)
    await shot(page, 'fix9-restart-running')
    await button(page, '멈추기').click()
    await expect(paint).toBeEnabled({ timeout: 30_000 })
    await expect(page.getByText(why)).toHaveCount(0)
  })
})

// fix9 리뷰 3: the candidates are worked out again while a 손질 run holds them back (here the pixel draft changed);
// 직접 칠하기 still opens the 손질 작업본 there.
test('fix9 손질 실행 중 후보를 못 찾아도 직접 칠하기로 있는 손질 작업본을 연다', async () => {
  await confirmedSpirit('fix9-unprepared', async (page, asset, account, root) => {
    await startTouchRun(page, root, asset, account, 'reason')
    const pixel = new StageStore<PixelDocument>(asset, PIXEL)
    const draft = await pixel.readDraft()
    const image = spiritImage([[3, 3], [6, 6], [12, 12]])
    await pixel.replaceDraft(pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png')), 'human', draft.origin!, draft)
    if (!(await touchWorkspace(page).isVisible())) await button(page, '픽셀 손질로 돌아가기').click()
    await expect(touchWorkspace(page)).toBeVisible()
    const preparation = touchWorkspace(page).getByRole('region', { name: '후보 준비' })
    await expect(preparation.getByRole('status')).toHaveText('바꿀 만한 칸을 찾지 못했습니다. 실행 결과를 먼저 처리해 주세요.')
    await expect(preparation.getByRole('button', { name: '다시 찾기' })).toBeEnabled()
    const label = '기준 그림 · 작업본'
    await expect.poll(() => pictureCell(page, label, 20, 25)).toBe(RED)
    // The new pixel draft alone has the extra dot. The picture must show the existing 손질 작업본.
    await expect.poll(() => pictureCell(page, label, 12, 12)).toBeNull()
    await shot(page, 'fix9-unprepared')
    const back = await paintInEditor(page, asset, [[9, 9]], 'task')
    await back.click()
    await expect(touchWorkspace(page)).toBeVisible()
    await expect.poll(() => pictureCell(page, label, 9, 9)).toBe(BLUE)
  })
})

test('B16b 실패한 픽셀 요청에서 다시 계산하고 취소한 뒤 결과를 받는다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the retry uses the pixel script')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('B16b 픽셀 다시 요청')
  try {
    const { root } = fixture.library
    const { asset, target } = await spirit(root)
    const pixel = new StageStore<PixelDocument>(asset, PIXEL)
    const confirmed = await pixel.commitVersion('human')
    const request: RunStartRequest = { target: target(PIXEL), task: { kind: 'stage' }, seenDraftHash: confirmed.documentHash,
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } }
    const now = new Date().toISOString()
    const view: RunView = { runId: 'pixel-failed', number: 1, target: request.target, task: request.task, worker: request.worker,
      state: 'failed', stopping: false, ahead: null, queuedAt: now, startedAt: now, endedAt: now, message: null,
      progress: { done: null, total: null, lastLine: '', lastLineAt: null }, failure: { reason: '픽셀 요청 시험 실패', detail: null },
      cancelReason: null, decision: null, baseHash: confirmed.documentHash, refused: [], lateResultRefused: false }
    const runDir = join(asset.dir, 'runs', view.runId)
    await mkdir(runDir, { recursive: true })
    await writeFile(join(runDir, 'run.json'), JSON.stringify({
      version: 1, view, request, aiDraft: null, fresh: false, candidateIds: [], owner: null
    }))
    await writeFile(join(root, 'runs.json'), JSON.stringify({ last: view.number }))

    const python = join(fixture.userData, 'gated-python')
    const release = join(fixture.userData, 'continue-pixel')
    const ai = await prepareFakeAi(workDir(fixture))
    await mkdir(fixture.userData, { recursive: true })
    await writeFile(join(fixture.userData, 'real-python'), pythonPath!)
    await writeFile(python, [
      '#!/bin/sh',
      'dir="$(dirname "$0")"',
      'if [ "$#" -eq 3 ] && [ "$(basename "$2")" = stage.py ] && grep -q \'^  "stageId": "02-pixel",\' "$3/input.json"; then',
      '  while [ ! -f "$dir/continue-pixel" ]; do sleep 0.1; done',
      'fi',
      'exec "$(cat "$dir/real-python")" "$@"'
    ].join('\n') + '\n', { mode: 0o755 })

    const app = await launchTaskApp(fixture.userData, root, ai.env, { pythonPath: python })
    try {
      const page = await openPage(app)
      await button(page, '정령').click()
      await toTaskScreen(page, '픽셀 손질')
      await page.locator('.ws-checks-btn').click()
      const checks = page.getByRole('dialog', { name: '검사 목록' })
      const failure = checks.locator('.todo-group').filter({ hasText: '픽셀 요청 시험 실패' })
      const other = checks.locator('.todo-other > summary')
      await expect(checks.getByText('할 일 읽는 중')).toHaveCount(0)
      await expect(failure).toHaveCount(1)
      if (!await failure.isVisible()) await other.click()
      await failure.getByRole('button', { name: /원인을 확인한 뒤 다시 하기/ }).click()
      const detail = page.locator('.stage-inspect')
      const heading = detail.locator('.stage-title h1')
      const retry = async () => {
        await detail.getByRole('tab', { name: '처음부터 다시' }).click()
        await detail.getByRole('button', { name: '픽셀 다시 계산', exact: true }).click()
      }
      const run = async (number: number) => (await assetRuns(page, root, asset.meta.assetId)).find((item) => item.number === number)

      await expect(heading).toHaveText('픽셀')
      await expect(detail.getByText('픽셀 요청 시험 실패', { exact: false }).first()).toBeVisible()
      await retry()
      await expect.poll(async () => (await run(2))?.progress.lastLine).toBe('픽셀 스크립트를 실행합니다')
      await expect(heading).toHaveText('픽셀')
      await expect(detail.getByText('픽셀 요청 시험 실패', { exact: false })).toHaveCount(0)
      await expect(page.locator('.ws-state')).toContainText('작업 중')
      await button(page, '멈추기').click()
      await expect.poll(async () => (await run(2))?.state).toBe('canceled')
      await expect(heading).toHaveText('픽셀')

      await retry()
      await writeFile(release, '')
      await expect(button(page, '받기')).toBeEnabled({ timeout: 60_000 })
      await expect(heading).toHaveText('픽셀')
      await button(page, '받기').click()
      await expect.poll(async () => (await run(3))?.decision).toBe('accepted')
      await expect(heading).toHaveText('픽셀')
      expect(await pixel.latestVersion()).toMatchObject({ version: confirmed.version, documentHash: confirmed.documentHash })
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// fix9 리뷰 5: no 손질 작업본 yet, and a 픽셀 run's result waits: 직접 칠하기 is off and says why until the result is
// taken or thrown away (making the 작업본 then would be refused).
test('fix9 손질 작업본 없이 픽셀 실행 결과가 기다리면 직접 칠하기가 꺼지고 까닭', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('fix9-waiting')
  try {
    const { asset } = await spirit(fixture.library.root)
    await new StageStore<PixelDocument>(asset, PIXEL).commitVersion('human')
    const app = await launchTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      await button(page, '정령').click()
      await toTaskScreen(page, '픽셀 손질')
      expect(await new StageStore<PixelDocument>(asset, TOUCH).hasDraft()).toBe(false)
      await button(page, '픽셀 다시 계산').click()
      await openRedo(page)
      await page.getByRole('tab', { name: '처음부터 다시' }).click()
      await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|\S+ 다시 계산)$/ }).click()
      await expect(button(page, '받기')).toBeEnabled({ timeout: 60_000 })
      await button(page, '픽셀 손질로 돌아가기').click()
      await expect(touchWorkspace(page)).toBeVisible()
      const paint = paintButton(page)
      await expect(paint).toBeDisabled()
      await paint.hover()
      await expect(paint).toHaveAccessibleDescription(/실행 결과 처리 대기/)
      expect(await new StageStore<PixelDocument>(asset, TOUCH).hasDraft()).toBe(false)
      await shot(page, 'fix9-waiting')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

/** The colour a task picture shows at one cell (`null`: clear), read from the picture the screen holds. */
const pictureCell = (page: Page, label: string, x: number, y: number) =>
  page.locator('.pic-half, .pic:not(.pic-split)', { hasText: label }).locator('img.px').evaluate(async (img: HTMLImageElement, at) => {
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return 'no canvas'
    ctx.drawImage(img, 0, 0)
    const [r, g, b, a] = ctx.getImageData(at.x, at.y, 1, 1).data
    return a === 0 ? null : `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
  }, { x, y })

// fix11 리뷰 (겹친 칸 그림): the AI clears (20, 25) while the person paints it blue on the task screen. The result
// picture is what accepting would save: the person's blue while 「내 칠 유지」 is picked, clear once 「받은 결과로」 is.
test('fix11 손질 실행 결과 그림이 겹친 칸 선택을 따른다', async () => {
  await confirmedSpirit('fix11-picture', async (page, asset, account, root) => {
    await startTouchRun(page, root, asset, account, 'reason')
    await button(page, '픽셀 손질로 돌아가기').click()
    await expect(touchWorkspace(page)).toBeVisible()
    const back = await paintInEditor(page, asset, [[20, 25]], 'task')
    await back.click()
    await expect(page.locator('.ws-state')).toContainText('결과 받기 대기', { timeout: 60_000 })
    await touchSplit(page)
    const clash = page.getByRole('region', { name: '겹친 칸' })
    await expect(clash.locator('h3')).toHaveText('겹친 칸 1개')
    await expect(button(page, '고른 대로 받기')).toBeDisabled()
    const label = '고른 대로 받은 뒤'
    await expect.poll(() => pictureCell(page, label, 20, 25)).toBe(BLUE)
    await clash.getByRole('button', { name: '받은 결과로', exact: true }).click()
    await expect.poll(() => pictureCell(page, label, 20, 25)).toBe(null)
    await shot(page, 'fix11-picture')
    // fix11b 리뷰 2: the buttons say what they take. 「고른 대로 받기」 saves the picture as shown.
    await clash.getByRole('button', { name: '내 칠 유지', exact: true }).click()
    await expect.poll(() => pictureCell(page, label, 20, 25)).toBe(BLUE)
    const received = page.getByRole('combobox', { name: '받은 뒤 그림' })
    await received.selectOption('all')
    await expect.poll(() => pictureCell(page, '모두 덮어쓴 뒤', 20, 25)).toBeNull()
    await received.selectOption('picks')
    await button(page, '고른 대로 받기').click()
    await expect(clash).toHaveCount(0)
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    expect(await cellOf(asset, (await touch.readDraft()).document, 20, 25)).toBe(BLUE)
  }, { edits: [[{ x: 20, y: 25, before: RED, after: null }]], waitAfterFirstMs: 15_000 })
})

test('한 창에서 여러 에셋을 열어도 단계와 편집기의 종료 리스너는 늘지 않는다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('watch-assets')
  try {
    const root = fixture.library.root
    const app = await launchTaskApp(fixture.userData, root)
    try {
      const page = await openPage(app)
      // Let the library register its profile watcher before counting per-asset subscriptions.
      await expect(button(page, '다른 라이브러리 열기')).toBeVisible()
      const listeners = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.listenerCount('destroyed'))
      const counts: number[] = []
      for (let i = 0; i < 12; i++) {
        const { asset, target } = await spirit(root, '정령' + i)
        const { document } = await new StageStore<PixelDocument>(asset, PIXEL).readDraft()
        await new StageStore<PixelDocument>(asset, TOUCH).createDraft(document, 'human')
        const result = await page.evaluate(async t => {
          await window.aixelStages.listStages(t)
          return window.aixelEditor.openEditor(t)
        }, target(TOUCH))
        expect(result).toMatchObject({ ok: true })
        counts.push(await listeners())
      }
      expect(counts).toEqual(Array(12).fill(counts[0]))
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
