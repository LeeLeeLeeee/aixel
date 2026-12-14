import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { createLibrary, listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { decodePng, pixelAt } from '../../src/core/png'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates } from '../../src/core/stages'
import type { AixelRunsApi } from '../../src/shared/runs'
import { STAGE_IPC } from '../../src/shared/stages'
import { openNewAsset } from './newAsset'
import { toStageScreen } from './stageScreen'

// The M2 screens on a real app, from an empty library to 04 손질: new character, 01 candidates, 02 and 03 by the
// Python scripts, an AI run whose cell the person also changed (overlap), a canceled run, 02 again (앞이 바뀜),
// and 03 again from the chosen 02 v1. A stand-in `codex` (tests/fixtures/fake-cli.mjs) makes the AI edits.
// The design pictures are tests/fixtures/m2-design/cand1-3.png. AIXEL_E2E_SHOTS: save screenshots.
const SRC = resolve('tests/fixtures/m2-design')

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

const box = (page: Page, label: string) => page.locator('.strip-box', { hasText: label })

/** The colour the right-hand picture of the slider shows at a cell (the result as accepting would leave it). */
async function shownColor(page: Page, cell: { x: number; y: number }): Promise<string | null> {
  const src = await page.locator('.pic-area .pic-layer').nth(1).locator('img').getAttribute('src')
  if (!src?.startsWith('data:image/png;base64,')) return 'no picture'
  return pixelAt(decodePng(Buffer.from(src.slice('data:image/png;base64,'.length), 'base64')), cell.x, cell.y)
}

test('M2: a new character through 01–04, runs, overlap, cancel, upstream change', async () => {
  test.setTimeout(600_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m2-'))
  // Stand-in `codex` on PATH: the fake CLI with the plan file of the moment.
  const bin = join(temp, 'bin')
  await mkdir(bin)
  await writeFile(join(bin, 'codex'), '#!/bin/sh\nFAKE_PLAN="$(cat "$AIXEL_FAKE_PLAN_FILE")" exec node "$AIXEL_FAKE_CLI" "$@"\n')
  await chmod(join(bin, 'codex'), 0o755)
  const plan = join(temp, 'plan.json')
  const account = join(temp, 'codex-account')
  const settingsDir = join(temp, 'settings')
  await mkdir(account)
  await writeFile(plan, '{"edits":[]}')
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${settingsDir}`],
      env: { ...process.env, CODEX_HOME: account, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}`, AIXEL_FAKE_PLAN_FILE: plan, AIXEL_FAKE_CLI: resolve('tests/fixtures/fake-cli.mjs') }
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })

    // CLI defaults are saved per tool, and apply immediately to an open new-asset form.
    expect(await realpath(await app.evaluate(({ app }) => app.getPath('userData')))).toBe(await realpath(settingsDir))
    await page.getByRole('button', { name: '설정', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '설정' })
    await settings.getByRole('group', { name: 'Claude' }).getByLabel('기본 모델').fill('test-claude-model')
    const codex = settings.getByRole('group', { name: 'Codex' })
    await codex.getByLabel('기본 계정').selectOption(account)
    await codex.getByLabel('기본 모델').fill('test-default-model')
    await settings.getByRole('button', { name: '저장' }).click()
    await expect(settings.getByText('저장한 그대로입니다')).toBeVisible()
    expect(JSON.parse(await readFile(join(settingsDir, 'stage-settings.json'), 'utf8')).runDefaults).toEqual({
      claude: { account: null, model: 'test-claude-model' },
      codex: { account, model: 'test-default-model' }
    })
    await settings.getByRole('button', { name: '닫기' }).click()
    await openNewAsset(page)
    // W66g 리뷰 12: 계정과 모델은 접힌 「더 정하기」 안에 있습니다.
    await page.locator('.new-screen details.new-more > summary', { hasText: '더 정하기' }).first().click()
    await page.locator('#new-tool').selectOption('claude')
    await expect(page.getByLabel('모델', { exact: true })).toHaveValue('test-claude-model')
    await page.locator('#new-tool').selectOption('codex')
    await expect(page.getByRole('combobox', { name: '계정', exact: true })).toHaveValue(account)
    await expect(page.getByLabel('모델', { exact: true })).toHaveValue('test-default-model')
    expect(await page.locator('.new-screen-scroll').evaluate((side) => side.scrollWidth - side.clientWidth)).toBe(0)

    // 빈 라이브러리: 요청 글이 없으면 만들 수 없고, 까닭이 버튼 밑에 있습니다.
    await expect(page.locator('.lib-main h1')).toContainText('시험 라이브러리')
    await expect(page.getByRole('button', { name: '에셋 만들기' })).toBeDisabled()
    await expect(page.getByText('요청 글을 적어야 만들 수 있습니다.')).toBeVisible()
    await shot(page, '1b-library-empty-request')
    await page.getByLabel('요청 글', { exact: true }).fill('칼과 방패를 든 기사. 옆모습이고 꼭 남길 것은 빨간 깃털')
    await page.locator('#new-tool').selectOption('codex')
    await shot(page, '1-library-request')
    await page.getByRole('button', { name: '에셋 만들기' }).click()
    await toStageScreen(page, '디자인')

    // The stand-in codex leaves no pictures, so the first design run fails and says why.
    await expect(page.locator('.card', { hasText: '실행 1 실패' })).toBeVisible({ timeout: 60_000 })
    await expect(page.locator('.stage-message')).toContainText('실행 1 실패')
    await shot(page, '2-0x-design-run-failed')

    // Three candidates arrive (as a design run would leave them).
    const [assetId] = await listAssetIds(lib)
    const design = { root: lib.root, assetId, stageId: '01-design' }
    const workers = (stageId: string) => page.evaluate(async ({ root, assetId, stageId }) => {
      const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
      return (await aixelRuns.assetRuns(root, assetId)).filter((run) => run.target.stageId === stageId).map((run) => run.worker)
    }, { root: lib.root, assetId, stageId })
    const chosenWorker = (account: string | null, model: string) => ({ type: 'cli', choice: { tool: 'codex', account, model, effort: null } })
    expect((await workers(design.stageId))[0]).toEqual(chosenWorker(account, 'test-default-model'))
    await expect(page.locator('.card', { hasText: '실행 1 실패' })).toContainText(`계정 ${account} · 모델 test-default-model`)
    await appendDesignCandidates(design, [
      { file: join(SRC, 'cand1.png'), tool: 'codex' },
      { file: join(SRC, 'cand2.png'), tool: 'codex' },
      { file: join(SRC, 'cand3.png'), tool: 'codex', note: '꼬리를 길게 하고 눈을 키웠습니다' }
    ])
    await expect(page.locator('.cand')).toHaveCount(3, { timeout: 15_000 })
    // An unpicked candidate has no source ID, even when it comes from a redo.
    await writeFile(plan, JSON.stringify({ designFile: join(SRC, 'cand1.png') }))
    await page.getByLabel('시안 수').selectOption('1')
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('깃털을 더 크게 그려 주세요')
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|\S+ 다시 계산)$/ }).click()
    await expect(page.locator('.cand')).toHaveCount(4, { timeout: 60_000 })
    await expect(page.locator('.cand').nth(3)).toContainText('다시 요청 · Codex')
    await expect(page.locator('.cand').nth(3)).toContainText('요청 이유 「깃털을 더 크게 그려 주세요」')
    await expect(page.locator('.pic-summary')).toHaveText('시안 4장 · 첫 요청 3장, 다시 요청 1장')
    await page.locator('.cand').nth(1).click()
    await expect(page.getByRole('button', { name: '시안 2로 확정' })).toBeEnabled()
    await shot(page, '2-0-stage-design')
    await page.getByRole('button', { name: '시안 2로 확정' }).click()
    await expect(box(page, '디자인')).toContainText('1판 확정')
    // M20 3: confirmed, nothing to confirm: no card fixed at the bottom, so 다시 요청's AI fields are all in view.
    await expect(page.locator('.todo-next')).toContainText('디자인 1판을 확정했습니다')
    await expect(page.locator('.confirm-card')).toHaveCount(0)
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|\S+ 다시 계산)$/ }).scrollIntoViewIfNeeded()
    await expect(page.locator('.card', { hasText: '다시 요청' }).locator('.run-choice')).toBeInViewport({ ratio: 1 })
    await shot(page, 'm20-3-design-confirmed')
    // Right after confirming, the picked candidate is that version, not 확정 전.
    await expect(page.locator('.versions')).toContainText('1판으로 확정함')

    // 02 픽셀: the Python script, then accept and confirm; 03 is queued by itself.
    await box(page, '픽셀').click()
    await expect(page.locator('.card', { hasText: '픽셀 실행' })).toBeVisible()
    // M15c: the size is picked from chips (자동 first); typing waits behind 「직접 적기」.
    const size = page.getByRole('group', { name: '그림 칸 크기' })
    await expect(size.getByRole('button', { name: '자동', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: '시안 격자 검사' }).click()
    await expect(page.locator('.pixel-grid-options .hint')).not.toHaveText('시안의 픽셀 격자를 검사합니다…')
    await shot(page, '2-x-pixel-start')
    await page.getByRole('button', { name: '실행', exact: true }).click()
    await expect(page.getByRole('button', { name: '받아들이기' })).toBeEnabled({ timeout: 180_000 })
    await expect(page.locator('.stage-title')).toContainText('스크립트 결과')
    await expect(page.locator('.pic-tag-left')).toHaveText('디자인 1판')
    await expect(page.locator('.pic-area .pic-layer').first().locator('img')).toHaveCount(1)
    await expect(page.getByText('바뀐 칸 0개', { exact: true })).toHaveCount(0)
    await expect(page.locator('.pic-summary')).not.toContainText('AI가 받은 작업본')
    await shot(page, '2-3x-pixel-result')
    await page.getByRole('button', { name: '받아들이기' }).click()
    await page.getByRole('button', { name: '1판으로 확정' }).click()
    await expect(box(page, '픽셀')).toContainText('1판 확정')
    // M20 4: after confirming, 「할 일」 holds no finding of this stage, so the folded checks say what they hold.
    await expect(page.locator('.checks-folded')).not.toContainText('지적은 위 할 일에 묶어 두었습니다')
    await expect(page.locator('.checks-folded')).toContainText(/확정 (가능|막는 검사 \d+개) · 알림 \d+개|모두 통과/)
    await shot(page, 'm20-4-pixel-confirmed')

    await box(page, '정리').click()
    await expect(page.getByRole('button', { name: '받아들이기' })).toBeEnabled({ timeout: 180_000 })
    await page.getByRole('button', { name: '받아들이기' }).click()
    await page.getByRole('button', { name: '1판으로 확정' }).click()
    await expect(box(page, '정리')).toContainText('1판 확정')
    // M20 16: 정리 is the app's script too, so 다시 요청 starts at 처음부터 다시. W66 U12: a reason alone would not
    // change the script's result, so 「이유만 적고 다시」 is not offered there.
    await expect(page.getByRole('tab', { name: '처음부터 다시' })).toHaveAttribute('aria-selected', 'true')
    await shot(page, 'm20-16-clean-redo-default')
    await expect(page.getByRole('tab', { name: '이유만 적고 다시' })).toHaveCount(0)

    // 04 손질 starts from 03 v1.
    await box(page, '손질').click()
    await expect(page.locator('.stage-title')).toContainText('정리 1판에서 시작')
    await shot(page, '2-1-stage-review')
    // A check row marks its cells on the picture and shows the first one enlarged.
    // U2 (27): a character's checks card is folded to a line; 펼치기 shows the rows.
    await page.locator('.checks-folded').getByRole('button', { name: '펼치기' }).first().click()
    await page.locator('.check-row', { hasText: '둘레와 색이 다른 칸' }).click()
    await expect(page.locator('.zoom-card')).toContainText('둘레와 색이 다른 칸')
    await shot(page, '2-1f-check-marks')

    // 칠한 곳만 다시: paint a few cells; the count shows under the picture.
    await page.getByRole('tab', { name: '칠한 곳만 다시' }).click()
    const paint = page.locator('.pic-paint')
    const area = await paint.boundingBox()
    if (!area) throw new Error('no paint layer')
    await page.mouse.move(area.x + area.width * 0.45, area.y + area.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(area.x + area.width * 0.6, area.y + area.height * 0.55, { steps: 8 })
    await page.mouse.up()
    await expect(page.locator('.pic-summary')).toContainText('칠한 곳')
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('눈이 점으로만 보여요')
    await shot(page, '2-1b-paint')
    await page.getByRole('button', { name: '다 지우기' }).click()
    await page.getByRole('tab', { name: '이유만 적고 다시' }).click()

    // An AI run changes one cell and waits; the person changes the same cell meanwhile (겹친 칸).
    const asset = await openAsset(lib, assetId)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const gridOf = async (d: PixelDocument) => {
      const body = d.layers.find((l) => l.id === 'body')
      if (!body) throw new Error('no body layer')
      return layerGrid(d, { blobs: asset.blobs }, body, 'f1')
    }
    const doc = (await touch.readDraft()).document
    const grid = await gridOf(doc)
    const filled = grid.cells.findIndex((c) => c !== null)
    const cell = { x: filled % grid.width, y: Math.floor(filled / grid.width) }
    const before = grid.cells[filled]
    const others = doc.palette.filter((c) => c !== before)
    await writeFile(plan, JSON.stringify({ edits: [[{ ...cell, before, after: others[0] }]], waitAfterFirstMs: 6000 }))
    // Every run form: AI, 계정 and 모델 on one line, the button under them, and the why slot keeps the button in place.
    const redoButton = page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|\S+ 다시 계산)$/ })
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('')
    await expect(page.getByText('무엇이 아쉬운지 적어야 보낼 수 있습니다.')).toBeVisible()
    const toolBox = (await page.getByRole('combobox', { name: '실행할 AI', exact: true }).boundingBox())!
    const accountBox = (await page.getByRole('combobox', { name: '계정', exact: true }).boundingBox())!
    const modelBox = (await page.getByLabel('모델', { exact: true }).boundingBox())!
    const redoBox = (await redoButton.boundingBox())!
    expect(accountBox.y).toBe(toolBox.y)
    expect(modelBox.y).toBe(toolBox.y)
    expect(redoBox.y).toBeGreaterThan(modelBox.y + modelBox.height)
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('눈을 한 칸 넓혀 주세요')
    await expect(redoButton).toBeEnabled()
    expect(await redoButton.boundingBox()).toEqual(redoBox)
    // Another AI or a long model name changes only the 범위 line's words; the fields and the button stay put.
    const tool = page.getByRole('combobox', { name: '실행할 AI', exact: true })
    const firstTool = await tool.inputValue()
    const tools = await tool.locator('option').evaluateAll((options) => options.map((o) => o.getAttribute('value') ?? ''))
    const otherTool = tools.find((v) => v !== firstTool) ?? firstTool
    await tool.selectOption(otherTool)
    // W65: the button names the AI, so its width follows the name; where it stands, its height (one line) does not
    // change, and its right edge stays inside the window.
    const otherBox = (await redoButton.boundingBox())!
    expect(otherBox).toMatchObject({ x: redoBox.x, y: redoBox.y, height: redoBox.height })
    expect(otherBox.x + otherBox.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    await tool.selectOption(firstTool)
    await page.getByRole('tab', { name: '처음부터 다시' }).click()
    await expect(page.getByText(/^쓸 .+ 판$/)).toBeVisible()
    expect((await tool.boundingBox())?.y).toBe(toolBox.y)
    expect(await redoButton.boundingBox()).toEqual(redoBox)
    await page.getByRole('tab', { name: '이유만 적고 다시' }).click()
    await page.getByLabel('모델', { exact: true }).fill('a-very-long-model-name-that-keeps-going-past-the-field-width-2026-12')
    expect(await redoButton.boundingBox()).toEqual(redoBox)
    expect((await page.getByLabel('모델', { exact: true }).boundingBox())?.y).toBe(modelBox.y)
    await page.getByLabel('모델', { exact: true }).fill('test-default-model')
    await expect(page.getByLabel('모델', { exact: true })).toHaveValue('test-default-model')
    await page.getByRole('combobox', { name: '계정', exact: true }).selectOption('')
    await page.getByLabel('모델', { exact: true }).fill('test-redo-model')
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|\S+ 다시 계산)$/ }).click()
    await expect(page.getByRole('button', { name: '실행 취소' })).toBeVisible({ timeout: 30_000 })
    // U2 (12): a character's running run shows in 「할 일」 with its time and 실행 취소.
    await expect(page.getByRole('region', { name: '할 일' })).toContainText('기본 계정 · 모델 test-redo-model')
    expect((await workers('04-touch'))[0]).toEqual(chosenWorker(null, 'test-redo-model'))
    const now = await touch.readDraft()
    const mine: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ ...cell, before, after: others[1] }] }
    await touch.applyEdit({ author: 'human', reason: '손으로 고침', baseHash: documentHash(now.document), changes: [mine] })
    await shot(page, '2-2-stage-running')
    await expect(page.getByText('겹친 칸 1개를 먼저 고르세요 · 실행 중에 내가 고친 칸입니다')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole('button', { name: '받아들이기' })).toBeDisabled()
    // The right-hand picture is what accepting leaves: the person's colour until the overlap is picked.
    await expect.poll(() => shownColor(page, cell)).toBe(others[1])
    await shot(page, '2-3-stage-result')
    await expect(page.locator('.overlap-list')).toHaveCSS('overflow-y', 'visible')
    await expect(page.locator('.overlap-state')).toHaveCSS('white-space', 'nowrap')
    await page.getByRole('button', { name: '모두 AI 것' }).click()
    await expect.poll(() => shownColor(page, cell)).toBe(others[0])
    await page.getByRole('button', { name: '모두 내 것' }).click()
    await expect.poll(() => shownColor(page, cell)).toBe(others[1])
    await expect(page.getByRole('button', { name: '받아들이기' })).toBeEnabled()
    await shot(page, '2-3a-overlap-mine')

    // Suppress stage watcher updates until a redo begins. Its hash must come from accepting.
    await page.locator('.overlap-row').getByRole('button', { name: /AI 것/ }).click()
    await app.evaluate(({ BrowserWindow }, stageChannel) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      const send = contents.send
      contents.send = function (channel, ...args) {
        if (channel !== stageChannel) send.call(this, channel, ...args)
      }
      const scope = globalThis as typeof globalThis & { resumeStageUpdates?: () => void }
      scope.resumeStageUpdates = () => {
        contents.send = send
        delete scope.resumeStageUpdates
      }
    }, STAGE_IPC.changed)
    await page.getByRole('button', { name: '받아들이기' }).click()
    await expect(page.getByRole('button', { name: '받아들이기' })).toHaveCount(0)
    expect((await gridOf((await touch.readDraft()).document)).cells[filled]).toBe(others[0])

    // A run canceled while it waits: the draft stays, a late result is refused.
    await writeFile(plan, JSON.stringify({ edits: [[{ ...cell, before: others[0], after: others[1] }], [{ ...cell, before: others[1], after: others[0] }]], waitAfterFirstMs: 15_000 }))
    await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('다시 한 번')
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|\S+ 다시 계산)$/ }).click()
    await expect(page.getByRole('button', { name: '실행 취소' })).toBeVisible({ timeout: 30_000 })
    await app.evaluate(() => {
      const scope = globalThis as typeof globalThis & { resumeStageUpdates?: () => void }
      scope.resumeStageUpdates?.()
    })
    await page.getByRole('button', { name: '실행 취소' }).click({ timeout: 30_000 })
    await expect(page.locator('.stage-message')).toContainText('취소했습니다', { timeout: 30_000 })
    await shot(page, '2-1h-canceled')

    // The editor: checks, the stage button in the header.
    await page.getByRole('button', { name: '직접 고치기' }).click()
    await expect(page.locator('h1')).toContainText('손질 · 편집기')
    await expect(page.getByRole('button', { name: '단계 화면으로' })).toBeVisible()
    await page.getByRole('button', { name: /^검사/ }).click()
    await expect(page.locator('.ed-checks')).toBeVisible()
    await expect(page.locator('.ed-ground-tag')).toContainText('바닥선')
    await shot(page, '3-1-editor-touch')
    await page.locator('.ed-check-row').first().click()
    await shot(page, '3-1a-editor-check')
    // 정리 제안 from 03: open it from its own button, take one cell, then the next cell is the one after it.
    const offer = page.locator('.ed-proposal').getByRole('button', { name: /둘레와 색이 다른 칸 \d+칸/ })
    await page.locator('.ed-check-row').first().click()
    await offer.click()
    const remaining = async () => Number((await page.locator('.ed-proposal-text').textContent())?.match(/남은 (\d+)칸/)?.[1])
    const left = await remaining()
    expect(left).toBeGreaterThan(1)
    await shot(page, '3-1a-proposal')
    await page.getByRole('button', { name: '이 칸 받기' }).click()
    await expect.poll(remaining).toBe(left - 1)
    await page.getByRole('button', { name: '건너뛰기' }).click()
    await expect.poll(remaining).toBe(left - 2)
    await page.getByRole('button', { name: '이 칸 받기' }).click()
    await expect.poll(remaining).toBe(left - 3)
    await expect(page.locator('.ed-history')).toContainText('둘레에서 가장 많은 색으로 맞춥니다')
    await shot(page, '3-1b-proposal-taken2')

    // The editor submits its own choice; the selected model and account reach the CLI and the result card.
    await app.evaluate(() => { delete process.env.CODEX_HOME })
    await writeFile(plan, JSON.stringify({ edits: [], expectedModel: 'test-editor-model', expectedAccount: account }))
    await page.getByRole('button', { name: 'AI에게 다시 요청' }).click()
    const editorRun = page.getByRole('dialog', { name: 'AI에게 다시 요청' })
    await expect(editorRun.getByRole('combobox', { name: '계정', exact: true })).toHaveValue(account)
    await expect(editorRun.getByLabel('모델', { exact: true })).toHaveValue('test-default-model')
    await editorRun.getByLabel('고칠 이유').fill('손질 작업본을 한 번 확인해 주세요')
    await editorRun.getByLabel('모델', { exact: true }).fill('test-editor-model')
    await editorRun.getByRole('button', { name: '다시 요청', exact: true }).click()
    await expect(editorRun).toHaveCount(0)
    await page.getByRole('button', { name: '단계 화면으로' }).click()
    await expect(page.locator('.stage-title h1')).toHaveText('손질')
    await expect(page.getByRole('button', { name: '받아들이기' })).toBeEnabled({ timeout: 30_000 })
    // U2 (4): 받아들이기 moved up into 「할 일」; the result card still says who ran it.
    await expect(page.locator('.card', { has: page.getByRole('heading', { name: /^실행 \d+ 결과/ }) })).toContainText(`계정 ${account} · 모델 test-editor-model`)
    expect((await workers('04-touch'))[0]).toEqual(chosenWorker(account, 'test-editor-model'))
    await page.getByRole('button', { name: '버리기' }).click()
    await expect(page.getByRole('button', { name: '받아들이기' })).toHaveCount(0)
    // 다시 검사: the notices judged on 03 get values for the edited draft; no version is made.
    // U2 (27): the checks card is folded to a line and its recheck row.
    const checksCard = page.locator('.checks-folded')
    await expect(checksCard.getByRole('button', { name: '다시 검사', exact: true })).toBeEnabled()
    await shot(page, '2-1i-recheck-needed')
    await checksCard.getByRole('button', { name: '다시 검사', exact: true }).click()
    await expect(checksCard.getByRole('button', { name: '다시 검사', exact: true })).toBeDisabled({ timeout: 60_000 })
    await checksCard.getByRole('button', { name: '펼치기' }).click()
    await expect(page.locator('.card', { hasText: '알리기만 하는 검사' })).not.toContainText('다시 검사 필요')
    await expect(box(page, '손질')).not.toContainText('1판 확정')
    await shot(page, '2-1j-rechecked')
    await page.getByRole('button', { name: '1판으로 확정' }).click()
    await expect(box(page, '손질')).toContainText('1판 확정')

    // The deterministic result keeps 02 v1 and does not enqueue another 03.
    await box(page, '픽셀').click()
    // M20 16: the app's script stage opens 다시 요청 at 처음부터 다시, where a reason may be left out. W66 U12: no
    // 「이유만 적고 다시」 there, and the button says the app works it out again (「픽셀 다시 계산」).
    await expect(page.getByRole('tab', { name: '처음부터 다시' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('tab', { name: '이유만 적고 다시' })).toHaveCount(0)
    await page.getByPlaceholder('이유 (적지 않아도 됩니다)').fill('외곽선을 정리해 주세요')
    await page.getByRole('button', { name: '픽셀 다시 계산', exact: true }).click()
    await expect(page.getByRole('button', { name: '받아들이기' })).toBeEnabled({ timeout: 180_000 })
    await page.getByRole('button', { name: '받아들이기' }).click()
    // M20 3: nothing to confirm, so the reason is a card in the flow, not a button fixed at the bottom.
    await expect(page.locator('.confirm-note')).toContainText('같은 결과라 새 판을 만들지 않았습니다.')
    await expect(page.locator('.confirm-card')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '2판으로 확정' })).toHaveCount(0)
    expect(await workers('03-clean')).toHaveLength(1)
    await expect(box(page, '손질')).toContainText('1판 확정')

    // A different 02 version flows into 03, and 04 says 앞이 바뀜.
    await box(page, '디자인').click()
    await page.locator('.cand').first().click()
    await page.getByRole('button', { name: '시안 1로 확정' }).click()
    await expect(box(page, '디자인')).toContainText('2판 확정')
    await box(page, '픽셀').click()
    await page.getByRole('button', { name: /디자인 2판에서 다시 시작/ }).click()
    await page.getByRole('tab', { name: '처음부터 다시' }).click()
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|\S+ 다시 계산)$/ }).click()
    await expect(page.getByRole('button', { name: '받아들이기' })).toBeEnabled({ timeout: 180_000 })
    await page.getByRole('button', { name: '받아들이기' }).click()
    await page.getByRole('button', { name: '2판으로 확정' }).click()
    await box(page, '정리').click()
    await expect(page.getByRole('button', { name: '받아들이기' })).toBeEnabled({ timeout: 180_000 })
    await page.getByRole('button', { name: '받아들이기' }).click()
    await page.getByRole('button', { name: '2판으로 확정' }).click()
    await box(page, '손질').click()
    await expect(page.locator('.card', { hasText: '앞 단계가 바뀜' })).toBeVisible({ timeout: 15_000 })
    // The picture compares the two 03 versions; the summary and the message speak of the same two.
    await expect(page.locator('.pic-summary')).toContainText('정리 1판과 2판이 다른 칸')
    await expect(page.locator('.stage-message')).toContainText('정리에 새 2판이 생겼습니다')
    await expect(page.getByRole('button', { name: '밀어 보기' })).toBeDisabled()
    await shot(page, '2-5-stage-changed')

    // 02를 고른 채 03만 다시: 03 처음부터 다시 from 02 v1.
    await box(page, '정리').click()
    await page.getByRole('tab', { name: '처음부터 다시' }).click()
    await page.locator('select', { has: page.locator('option', { hasText: '최신 판' }) }).selectOption('1')
    await expect(page.locator('.card', { hasText: '다시 요청' })).toContainText('픽셀 1판에서 새로')
    await shot(page, '2-x-clean-restart-from-v1')
    await page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|\S+ 다시 계산)$/ }).click()
    await expect(page.getByRole('button', { name: '받아들이기' })).toBeEnabled({ timeout: 180_000 })
    await page.getByRole('button', { name: '받아들이기' }).click()
    await page.getByRole('button', { name: '3판으로 확정' }).click()
    await expect(box(page, '정리')).toContainText('3판 확정')
    const clean = new StageStore<PixelDocument>(await openAsset(lib, assetId), '03-clean')
    const v3 = await clean.readVersion(3)
    expect(v3.inputs.map((i) => `${i.stageId} v${i.version}`)).toEqual(['02-pixel v1'])

    await page.getByRole('button', { name: '라이브러리' }).click()
    await expect(page.locator('table.assets')).toContainText('손질')
    await expect(page.locator('.lib-state .chip')).toHaveText('앞 단계가 바뀜', { timeout: 15_000 })
    await expect(page.getByRole('button', { name: '앞 단계가 바뀜 1' })).toBeVisible()
    await shot(page, '1-library')
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
