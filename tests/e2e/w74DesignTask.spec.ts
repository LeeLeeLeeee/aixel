import { expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { listAssetIds, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'
import { pixelDocument, preview } from '../../src/core/stages/pictures'
import { readCandidates, versionRef } from '../../src/core/stages/state'
import { CHARACTER_TASK_IPC } from '../../src/shared/characterTasks'
import { RUN_IPC, type AixelRunsApi } from '../../src/shared/runs'
import { toTaskScreen } from './stageScreen'
import { pauseIpc, prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { action, button, compareOn, DESIGN_PICTURES, launchClassicTaskApp, ONBOARDING, openPage, pixelReady, pythonPath, RED, shot, spiritImage, taskCard, taskHead, workDir } from './w74Tasks'

// W74 화면 시험 다시 짜기 · 디자인 고르기 (test-plan.md D01–D04). Each check starts from its own library copy.

async function assetNamed(library: Library, name: string) {
  for (const id of await listAssetIds(library)) {
    const asset = await openAsset(library, id)
    if (asset.meta.name === name) return asset
  }
  throw new Error(`${name} 에셋이 없습니다.`)
}

// D01 · t2-01 (회귀 W1-02, W2-01): a character with only its design confirmed makes its pixel original from that very
// design version. The design keeps its version and picture; the pixel draft names design 1판 as its input.
test('D01 디자인만 확정한 캐릭터: 같은 디자인 판으로 픽셀 원본을 만들고 디자인은 그대로', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the pixel original is the app\'s pixel script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('D01', ONBOARDING)
  try {
    const asset = await assetNamed(fixture.library, '녹 병정')
    const design = new StageStore<PixelDocument>(asset, '01-design')
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    const before = await design.latestVersion()
    if (!before) throw new Error('녹 병정에 디자인 확정 판이 없습니다.')
    const designDraft = documentHash((await design.readDraft()).document)
    expect(await pixel.latestVersion()).toBeNull()

    const app = await launchClassicTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      await button(page, '녹 병정').click()
      await expect(taskHead(page)).toHaveText('픽셀 손질')
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 1판')
      const make = button(page, '디자인 1판으로 픽셀 원본 만들기')
      await expect(make).toBeEnabled()
      await shot(page, 'd01-before')
      const making = await pauseIpc(app, CHARACTER_TASK_IPC.pixelAction, { before: true })
      try {
        await make.click()
        await making.wait()
        await expect(page.locator('.task-message')).toHaveText(/픽셀 원본을 만드는 중 · [1-9]\d*초/)
      } finally {
        await making.resume()
      }
      await pixelReady(page)
      await expect(make).toHaveCount(0)
      await compareOn(page)
      await expect(page.locator('.task-compare-line')).toContainText('원본 · 게임 크기로 바꾼 그대로')
      await shot(page, 'd01-made')

      // The design is untouched: still 1판, the same picture, the same draft.
      const after = await design.latestVersion()
      expect(after?.version).toBe(1)
      expect(after?.documentHash).toBe(before.documentHash)
      expect(documentHash((await design.readDraft()).document)).toBe(designDraft)
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 1판')
      // The pixel original is made from design 1판.
      const made = await pixel.readDraft()
      expect(made.origin?.inputs).toEqual([expect.objectContaining({ stageId: '01-design', version: 1, hash: before.documentHash })])
      expect(made.document.width).toBeGreaterThan(0)

      // Opening it again shows the same pixel task, not the button again.
      await button(page, '라이브러리').click()
      await button(page, '녹 병정').click()
      await pixelReady(page)
      await expect(make).toHaveCount(0)
      expect(await pixel.latestVersion()).toBeNull()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

/** The design runs of the asset as the app lists them, oldest first. */
async function designRuns(page: Page, root: string, assetId: string) {
  return page.evaluate(async ({ root, assetId }) => {
    const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
    return (await aixelRuns.assetRuns(root, assetId)).filter((run) => run.target.stageId === '01-design').sort((a, b) => a.number - b.number)
  }, { root, assetId })
}

// D02a · t2-02: the first 시안 request fails (Codex not logged in) and is sent again; a later request is stopped while it
// draws. The 시안 already in stay, a stopped or failed request adds none, and only a good answer adds one.
test('D02a 시안 요청: 로그인 실패 뒤 다시, 그리는 중 취소, 정상 응답에만 새 시안', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('D02a')
  try {
    const { asset } = await createCharacter(fixture.library.root, { name: '기사', request: '작은 기사', gameId: null })
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({ loginRequired: true })
    const app = await launchClassicTaskApp(fixture.userData, fixture.library.root, ai.env)
    try {
      const page = await openPage(app)
      const cards = page.locator('.design-card')
      await button(page, '기사').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await expect(page.getByRole('heading', { name: '시안 받기' })).toBeVisible()
      await expect(page.getByLabel('실행할 AI')).toHaveCSS('color-scheme', 'dark')
      await page.getByLabel('실행할 AI').selectOption('codex')
      await page.getByLabel('시안 수').selectOption('1')

      // Not logged in: the run fails with the login help, and no 시안 comes in.
      const firstSend = button(page, '시안 요청')
      const firstStatus = page.locator('.card', { has: firstSend }).locator('.why-slot')
      const sending = await pauseIpc(app, RUN_IPC.start, { before: true })
      await firstSend.click()
      try {
        await sending.wait()
        await expect(firstSend).toBeDisabled()
        await expect(firstStatus).toHaveText('보내는 중입니다…')
      } finally {
        await sending.resume()
      }
      await expect(action(page)).toContainText('Codex · 실행 1 ·', { timeout: 60_000 })
      await expect(action(page)).toContainText('실행 멈춤')
      const todos = page.getByRole('region', { name: '할 일', exact: true })
      await expect(todos).toContainText('Codex · 기본 계정 · 다시 로그인 필요')
      await expect(cards).toHaveCount(0)
      await shot(page, 'd02a-login-failed')

      // 다시 하기 once logged in: one 시안.
      await ai.setPlan({ designFile: join(DESIGN_PICTURES, 'cand1.png') })
      await todos.getByRole('button', { name: '다시 하기', exact: true }).click()
      await expect(cards).toHaveCount(1, { timeout: 60_000 })
      await expect(todos).not.toContainText('다시 로그인 필요')
      const firstPicture = await cards.nth(0).locator('.design-card-big img').getAttribute('src')

      // Picking a candidate refreshes the drafts without sending any AI request.
      const resend = button(page, 'Codex에 다시 요청')
      const resendStatus = page.locator('.card', { has: resend }).locator('.why-slot')
      const pick = cards.first().getByRole('button', { name: '이 시안 고르기' })
      await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('방패를 더 크게')
      await expect(resend).toBeEnabled()
      await pick.scrollIntoViewIfNeeded()
      const statusAt = await resendStatus.boundingBox()
      const reading = await pauseIpc(app, CHARACTER_TASK_IPC.read, { all: true })
      try {
        await pick.click()
        await reading.wait()
        await expect(resend).toBeDisabled()
        await expect(pick).toBeDisabled()
        await expect(resendStatus).toHaveText('작업본을 읽는 중입니다…')
        expect(await resendStatus.boundingBox()).toEqual(statusAt)
      } finally {
        await reading.resume()
      }
      await expect(resend).toBeEnabled()

      // A request stopped while drawing adds nothing and leaves the first 시안 as it was.
      await ai.setPlan({ designFile: join(DESIGN_PICTURES, 'cand2.png'), waitBeforeOutputMs: 30_000 })
      await button(page, /^Codex에 다시 요청$/).click()
      const cancel = button(page, '실행 취소')
      await expect(cancel).toBeVisible({ timeout: 30_000 })
      await cancel.click()
      await expect(cancel).toHaveCount(0, { timeout: 30_000 })
      // A cancel is no failure (t-dp 보고서 흠 5): 「취소함」, not 「실행 멈춤」.
      await expect(action(page)).toContainText('취소함')
      await expect(action(page)).toContainText('실행을 취소했습니다 (Codex · 실행 3)')
      await expect(action(page)).not.toContainText('실행 멈춤')
      await expect(cards).toHaveCount(1)
      expect(await cards.nth(0).locator('.design-card-big img').getAttribute('src')).toBe(firstPicture)
      await shot(page, 'd02a-canceled')

      // A good answer adds the second 시안 after the first.
      await ai.setPlan({ designFile: join(DESIGN_PICTURES, 'cand2.png') })
      await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('방패를 더 크게')
      await button(page, /^Codex에 다시 요청$/).click()
      await expect(cards).toHaveCount(2, { timeout: 60_000 })
      expect(await cards.nth(0).locator('.design-card-big img').getAttribute('src')).toBe(firstPicture)
      expect(await cards.nth(1).locator('.design-card-big img').getAttribute('src')).not.toBe(firstPicture)
      expect((await readCandidates(asset)).map(({ runId }) => runId)).toHaveLength(2)
      expect((await designRuns(page, fixture.library.root, asset.meta.assetId)).map(({ state }) => state)).toEqual(['failed', 'done', 'canceled', 'done'])
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// D02b · t2-02: one request to Codex and agy (둘 다) on the design task. Each run keeps the tool, account, model and
// count it was asked with; each 시안 says which AI drew it, and the two different answers are both kept and pickable.
test('D02b 시안 요청: Codex와 agy 둘에게 받아 도구별로 남기고 각각 고르기', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('D02b')
  try {
    const { asset } = await createCharacter(fixture.library.root, { name: '기사', request: '작은 기사', gameId: null })
    const ai = await prepareFakeAi(workDir(fixture))
    const account = ai.env.CODEX_HOME
    await ai.setPlan({ designFile: join(DESIGN_PICTURES, 'cand1.png'), expectedModel: 'fake-design', expectedAccount: account })
    const agyPlan = join(workDir(fixture), 'agy-plan.json')
    const brain = join(workDir(fixture), 'agy-brain')
    await mkdir(brain)
    await writeFile(agyPlan, JSON.stringify({ pictures: [join(DESIGN_PICTURES, 'cand2.png')] }))
    await writeFile(join(ai.env.PATH.split(':')[0], 'agy'), '#!/bin/sh\nexec node "$AIXEL_FAKE_AGY" "$@"\n', { mode: 0o755 })
    const app = await launchClassicTaskApp(fixture.userData, fixture.library.root, {
      ...ai.env, AIXEL_FAKE_AGY_PLAN: agyPlan, AIXEL_FAKE_AGY: resolve('tests/fixtures/fake-agy.mjs'), AIXEL_AGY_BRAIN: brain
    }, { runDefaults: { codex: { account, model: 'fake-design' }, claude: { account: null, model: null } } })
    try {
      const page = await openPage(app)
      const cards = page.locator('.design-card')
      const batch = page.getByRole('region', { name: '시안 요청' })
      await button(page, '기사').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await page.getByLabel('실행할 AI').selectOption('both')
      await page.getByLabel('시안 수').selectOption('2')
      await expect(page.getByLabel('모델', { exact: true })).toHaveValue('fake-design')
      await button(page, '시안 요청').click()
      await expect(batch).toContainText('시안 요청 · Codex와 agy')
      await expect(cards).toHaveCount(2, { timeout: 60_000 })
      await expect(batch).toContainText(/Codex · 실행 \d+ · 끝남 · 시안 1장 받음/)
      await expect(batch).toContainText(/agy · 실행 \d+ · 끝남 · 시안 1장 받음/)
      await shot(page, 'd02b-both')

      // Each run was asked with its own tool; Codex with the account, model and count picked.
      const runs = await designRuns(page, fixture.library.root, asset.meta.assetId)
      expect(runs.map(({ worker }) => worker.type === 'cli' ? worker.choice.tool : worker.type).sort()).toEqual(['agy', 'codex'])
      const codexRun = runs.find(({ worker }) => worker.type === 'cli' && worker.choice.tool === 'codex')
      expect(codexRun?.worker).toMatchObject({ type: 'cli', choice: { tool: 'codex', account, model: 'fake-design' } })
      expect(codexRun?.task).toMatchObject({ kind: 'stage', design: { count: 2 } })

      // Each 시안 says who drew it, and the two answers differ.
      const candidates = await readCandidates(asset)
      expect(candidates.map(({ tool }) => tool).sort()).toEqual(['agy', 'codex'])
      const sources = await cards.locator('.design-card-big img').evaluateAll((images) => images.map((image) => image.getAttribute('src')))
      expect(new Set(sources).size).toBe(2)

      // Each can be picked; picking one leaves the other in place.
      for (const n of [0, 1]) {
        await cards.nth(n).getByRole('button', { name: '이 시안 고르기' }).click()
        await expect(cards.nth(n).getByRole('button', { name: '선택됨 · 다시 누르면 취소' })).toBeVisible()
        await expect(cards.nth(1 - n).getByRole('button', { name: '이 시안 고르기' })).toBeVisible()
        await expect(cards).toHaveCount(2)
      }
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

/** The cells of a data-URL PNG as `#rrggbbaa` words, row by row (two encodings of one picture compare equal). */
function pixelsOf(src: string | null): string[] {
  if (!src?.startsWith('data:image/png;base64,')) throw new Error('PNG 그림이 아닙니다.')
  const image = decodePng(Buffer.from(src.slice('data:image/png;base64,'.length), 'base64'))
  const cells: string[] = []
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) cells.push(pixelAt(image, x, y) ?? 'clear')
  return cells
}

/** 기사 (as characterTasks.spec): 시안 1 and 3 are drawings, 시안 2 one dot whose game-size preview fails. */
async function knight(root: string) {
  const { asset } = await createCharacter(root, { name: '기사', request: '작은 기사', gameId: null })
  const dot = blankImage(64, 64)
  setPixel(dot, 30, 30, RED)
  await appendDesignCandidates({ root, assetId: asset.meta.assetId, stageId: '01-design' }, [
    { bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')), runId: 'design-run', tool: 'codex' },
    { bytes: encodePng(dot), runId: 'design-run', tool: 'codex' },
    { bytes: await readFile(join(DESIGN_PICTURES, 'cand2.png')), runId: 'design-run', tool: 'codex' }
  ])
  return asset
}

// D03 · t2-03: pick, unpick and pick again; a new 그림 칸 크기 works the picked preview out again while 확정 waits in its
// place; the pick is still there after the library; 확정 hands the size picked over to 픽셀 손질 as the pixel draft.
test('D03 시안 고르기와 취소, 격자 크기 바꾸기, 확정한 크기가 픽셀 손질로', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the preview is the app\'s pixel script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('D03')
  try {
    const asset = await knight(fixture.library.root)
    const app = await launchClassicTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      const cards = page.locator('.design-card')
      const first = cards.nth(0)
      const third = cards.nth(2)
      const picked = (card: typeof first) => card.getByRole('button', { name: '선택됨 · 다시 누르면 취소' })
      const pick = (card: typeof first) => card.getByRole('button', { name: '이 시안 고르기' })
      await button(page, '기사').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await expect(first).toContainText('계산 끝', { timeout: 60_000 })

      // Pick 시안 1, take it back, pick 시안 3, then 시안 1 again: one pick at a time.
      await pick(first).click()
      await expect(picked(first)).toBeVisible()
      await picked(first).click()
      await expect(pick(first)).toBeVisible()
      await expect(button(page, '시안을 고른 뒤 확정')).toBeDisabled()
      await expect(third).toContainText('계산 끝', { timeout: 60_000 })
      await pick(third).click()
      await expect(picked(third)).toBeVisible()
      await pick(first).click()
      await expect(picked(first)).toBeVisible()
      await expect(pick(third)).toBeVisible()
      const confirm = button(page, '시안 1로 확정 · 게임 크기 미리보기')
      await expect(confirm).toBeEnabled({ timeout: 60_000 })
      const gamePicture = () => first.locator('img.design-card-fit').getAttribute('src')
      const autoPicture = await gamePicture()
      // t-dp 보고서 흠 1: 확정 sits in one place on every visit. Clicking a card scrolls the task body a little (the
      // way a person scrolls to reach it), so the place is read in the body's content, not on the screen.
      const placeInBody = () => confirm.evaluate((el) => {
        const body = el.closest('.task-body')
        if (!body) throw new Error('일 화면 본문이 없습니다.')
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y + body.scrollTop, scrolled: body.scrollTop }
      })
      const visitAt = await placeInBody()

      // 48 칸 wide: the picked 시안 is worked out again; 확정 waits in the same place, then opens on a new picture.
      const summary = page.locator('.card', { has: page.getByRole('heading', { name: /^게임에서 보이는 값/ }) })
      const size = summary.getByRole('group', { name: '그림 칸 크기' })
      // `watch`: see 확정 wait in its place while the preview is worked out (a size asked before comes back at once).
      const pickSize = async (name: string | RegExp, watch: boolean): Promise<void> => {
        const confirmAt = await confirm.boundingBox()
        await summary.locator('summary', { hasText: '격자와 크기 다시 잡기' }).click()
        await summary.getByRole('button', { name: '시안 격자 검사' }).click()
        await expect(summary.locator('.pixel-grid-options .hint')).not.toHaveText('시안의 픽셀 격자를 검사합니다…', { timeout: 60_000 })
        await size.getByRole('button', { name, exact: typeof name === 'string' }).click()
        if (watch) {
          await expect(first).toContainText('계산 중')
          await expect(confirm).toBeDisabled()
          expect(await confirm.boundingBox()).toEqual(confirmAt)
        }
        await expect(first).toContainText('계산 끝', { timeout: 60_000 })
        await expect(confirm).toBeEnabled()
        expect(await confirm.boundingBox()).toEqual(confirmAt)
      }
      await pickSize(/^48×\d+$/, true)
      const sized = (await size.getByRole('button', { name: /^48×\d+$/ }).innerText()).trim()
      const sizedPicture = await gamePicture()
      expect(sizedPicture).not.toBe(autoPicture)
      await shot(page, 'd03-sized')

      // The pick stays across the library; the size belongs to this visit and is picked again.
      await button(page, '라이브러리').click()
      await button(page, '기사').click()
      await expect(picked(first)).toBeVisible()
      await expect(pick(third)).toBeVisible()
      await expect(first).toContainText('계산 끝', { timeout: 60_000 })
      await expect(confirm).toBeEnabled()
      const again = await placeInBody()
      expect({ x: again.x, y: again.y }).toEqual({ x: visitAt.x, y: visitAt.y })
      await pickSize(sized, false)
      expect(await gamePicture()).toBe(sizedPicture)

      // 확정 hands over the very picture seen at that size.
      await confirm.click()
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 1판', { timeout: 60_000 })
      const handed = await new StageStore<PixelDocument>(asset, '02-pixel').readDraft()
      const handedPixels = pixelsOf(await preview(asset, handed.document))
      expect(handedPixels).not.toEqual(pixelsOf(autoPicture))
      expect(handedPixels).toEqual(pixelsOf(sizedPicture))
      const design = await new StageStore<PixelDocument>(asset, '01-design').latestVersion()
      expect(handed.origin?.inputs).toEqual([expect.objectContaining({ stageId: '01-design', version: 1, hash: design?.documentHash })])

      // W2-06 (묶음 B): with 1판 confirmed, 「확정 판과 견주기」 keeps the confirmed 시안 1 as its base. With 시안 1 still
      // picked it shows that one alone; picking 시안 3 puts it over the base, and the card does not move.
      const versus = page.getByRole('region', { name: '확정 판과 견주기' })
      const versusLine = versus.locator('.task-compare-line')
      const wipe = versus.getByRole('button', { name: /^밀어 보기 · / })
      await expect(wipe).toBeDisabled()
      const wipeInCard = async () => {
        const [control, card] = await Promise.all([wipe.boundingBox(), versus.boundingBox()])
        if (!control || !card) throw new Error('비교 도구가 보이지 않습니다')
        return { x: control.x - card.x, y: control.y - card.y, width: control.width, height: control.height }
      }
      const wipeAt = await wipeInCard()
      await expect(versus.locator('.pic-layer img')).toHaveCount(1)
      const versusAt = await versus.boundingBox()
      await pick(third).click()
      await expect(picked(third)).toBeVisible()
      await expect(versusLine).toContainText('비교: 확정 1판 · 시안 1 ↔ 고른 시안 3', { timeout: 60_000 })
      await expect(wipe).toBeEnabled()
      await expect(wipe).toHaveAttribute('aria-pressed', 'true')
      expect(await wipeInCard()).toEqual(wipeAt)
      await expect(versus.locator('.pic-tag-left')).toHaveText('왼쪽 · 확정 1판 · 시안 1')
      await expect(versus.locator('.pic-tag-right')).toHaveText('오른쪽 · 고른 시안 3')
      const versusNow = await versus.boundingBox()
      expect([versusNow?.x, versusNow?.height]).toEqual([versusAt?.x, versusAt?.height])
      await shot(page, 'd03-versus')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// D03 (따로 입력): the preview of 시안 2 fails; 다시 계산 asks again and fails the same way, and 확정 says why.
test('D03 게임 크기 미리보기 실패와 다시 계산', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the preview is the app\'s pixel script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('D03b')
  try {
    await knight(fixture.library.root)
    const app = await launchClassicTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      const second = page.locator('.design-card').nth(1)
      await button(page, '기사').click()
      await expect(second).toContainText('실패', { timeout: 60_000 })
      await second.getByRole('button', { name: '다시 계산' }).click()
      await expect(second).toContainText('계산 중')
      await expect(second).toContainText('실패', { timeout: 60_000 })
      await second.getByRole('button', { name: '이 시안 고르기' }).click()
      await expect(button(page, '시안 2로 확정 · 게임 크기 미리보기 없음')).toBeDisabled()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

// D04 · t2-13: an old design version is looked at, 다시 시작 is asked and called off, and the library is visited. The
// design task comes back on its newest draft; the old version, the newest one and what 픽셀 손질 started from are as
// they were.
test('D04 디자인 옛 판 보기, 다시 시작 그만두기, 라이브러리 왕복 뒤 최신 작업본과 뒤 일의 입력 그대로', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('D04')
  try {
    const root = fixture.library.root
    const { asset } = await createCharacter(root, { name: '기사', request: '작은 기사', gameId: null })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const [one, two] = await appendDesignCandidates(target, [
      { bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')), runId: 'design-run', tool: 'codex' },
      { bytes: await readFile(join(DESIGN_PICTURES, 'cand2.png')), runId: 'design-run', tool: 'codex' }
    ])
    await confirmStage(target, (await pickCandidate(target, one.id)).draft!.documentHash)
    await confirmStage(target, (await pickCandidate(target, two.id)).draft!.documentHash)
    const design = new StageStore<PixelDocument>(asset, '01-design')
    const latest = (await design.latestVersion())!
    expect(latest.version).toBe(2)
    // 픽셀 손질 started from design 2판.
    const designRef = versionRef(asset, latest)
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    await pixel.createDraft(pixelDocument(48, 48, [RED], await asset.blobs.put(encodePng(spiritImage()), 'png')), 'human', { inputs: [designRef], startedFrom: designRef })
    const before = {
      design: documentHash((await design.readDraft()).document),
      pixel: documentHash((await pixel.readDraft()).document),
      origin: (await pixel.readDraft()).origin
    }
    const app = await launchClassicTaskApp(fixture.userData, root)
    try {
      const page = await openPage(app)
      const records = page.locator('.task-records')
      await button(page, '기사').click()
      await toTaskScreen(page, '디자인 고르기')
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 2판')

      // 1판 is looked at; 다시 시작 is asked, then called off.
      await page.locator('summary', { hasText: '안에 남은 기록' }).click()
      await records.getByRole('button', { name: /^1판/ }).click()
      await expect(action(page).getByRole('button', { name: '작업본으로 돌아가기' })).toBeEnabled()
      await button(page, '이 판에서 다시 시작…').click()
      await expect(button(page, '보관하고 1판에서 다시 시작')).toBeVisible()
      await button(page, '그만두기').click()
      await expect(button(page, '이 판에서 다시 시작…')).toBeVisible()
      await expect(action(page).getByRole('button', { name: '작업본으로 돌아가기' })).toBeEnabled()
      await shot(page, 'd04-old-version')

      // Back from the library: the newest draft, 시안 2 picked and confirmed.
      await button(page, '라이브러리').click()
      await button(page, '기사').click()
      await toTaskScreen(page, '디자인 고르기')
      await expect(action(page).getByRole('button', { name: '작업본으로 돌아가기' })).toHaveCount(0)
      await expect(page.locator('.design-card')).toHaveCount(2)
      await expect(page.locator('.design-card').nth(1).getByRole('button', { name: '선택됨 · 다시 누르면 취소' })).toBeVisible()
      await expect(button(page, '시안 2 확정함')).toBeDisabled()

      // Nothing was saved by looking: the versions, the design draft and what 픽셀 손질 started from are the same.
      expect((await design.latestVersion())?.version).toBe(2)
      expect(documentHash((await design.readDraft()).document)).toBe(before.design)
      expect(documentHash((await pixel.readDraft()).document)).toBe(before.pixel)
      expect((await pixel.readDraft()).origin).toEqual(before.origin)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

const CRATE_DARK = '#3a2418'

/** 격자 기사 (stageSnapshot:387): a 96px crate drawn in 3px blocks, picked as 시안 1 and not confirmed yet. */
async function gridKnight(root: string) {
  const { asset } = await createCharacter(root, { name: '격자 기사', request: '작은 기사', gameId: null })
  const image = blankImage(96, 96)
  for (let y = 12; y < 90; y++) for (let x = 10; x < 86; x++) setPixel(image, x, y, x < 16 || y < 18 || x >= 80 || y >= 84 ? CRATE_DARK : RED)
  const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
  const [candidate] = await appendDesignCandidates(target, [{ bytes: encodePng(image), runId: 'design-grid', tool: 'codex' }])
  await pickCandidate(target, candidate.id)
  return asset
}

type GridInput = '직접' | '추천' | '취소'

/**
 * P09: 격자 기사's design task, 「더 보기 · 격자와 크기 다시 잡기」, one way to set the size; then 확정. Returns the
 * game-size picture shown (its canvas and cells), the pixel draft handed over, and the design version it stands on.
 * The canvas stays the character's (64×64); the size picked is the grid the design is redrawn on, seen in the cells.
 */
async function gridCase(name: string, input: GridInput) {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the grid check and the preview are the app\'s scripts')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name)
  try {
    const asset = await gridKnight(fixture.library.root)
    const app = await launchClassicTaskApp(fixture.userData, fixture.library.root)
    try {
      const page = await openPage(app)
      const card = page.locator('.design-card').first()
      const confirm = button(page, '시안 1로 확정 · 게임 크기 미리보기')
      const summary = page.locator('.card', { has: page.getByRole('heading', { name: /^게임에서 보이는 값/ }) })
      const size = summary.getByRole('group', { name: '그림 칸 크기' })
      const hint = summary.locator('.pixel-grid-options .hint')
      const gamePicture = () => card.locator('img.design-card-fit').getAttribute('src')
      const shownSize = async () => {
        const [, w, h] = /실제크기(\d+)×(\d+)px/.exec((await card.innerText()).replace(/\s+/g, '')) ?? []
        return [Number(w), Number(h)]
      }
      await button(page, '격자 기사').click()
      await expect(taskHead(page)).toHaveText('디자인 고르기')
      await expect(card).toContainText('계산 끝', { timeout: 60_000 })
      await expect(confirm).toBeEnabled()
      const auto = { picture: await gamePicture() }
      await summary.locator('summary', { hasText: '격자와 크기 다시 잡기' }).click()
      await expect(size.getByRole('button', { name: '자동', exact: true })).toHaveAttribute('aria-pressed', 'true')

      const recompute = async (): Promise<void> => {
        await expect(card).toContainText('계산 중')
        await expect(card).toContainText('계산 끝', { timeout: 60_000 })
        await expect(confirm).toBeEnabled()
      }
      if (input === '직접') {
        // Typed: a wrong width says so and keeps 확정 shut; 24×24 is worked out and handed over.
        await summary.getByRole('button', { name: '직접 적기' }).click()
        await summary.getByLabel('가로', { exact: true }).fill('0')
        await expect(button(page, '시안 1로 확정 · 게임 크기 미리보기 없음')).toBeDisabled()
        await shot(page, 'p09-typed-wrong')
        await summary.getByLabel('가로', { exact: true }).fill('24')
        await summary.getByLabel('세로', { exact: true }).fill('24')
        await recompute()
        expect(pixelsOf(await gamePicture())).not.toEqual(pixelsOf(auto.picture))
      } else if (input === '추천') {
        // The grid check offers the size that fits the 기준 키; picked, it is worked out and handed over.
        await summary.getByRole('button', { name: '시안 격자 검사' }).click()
        await expect(hint).toContainText('기준 키', { timeout: 60_000 })
        const fit = size.getByRole('button', { name: /^기준 키 맞춤 \d+×\d+$/ })
        const [, w, h] = /(\d+)×(\d+)$/.exec(await fit.innerText()) ?? []
        await fit.click()
        await expect(fit).toHaveAttribute('aria-pressed', 'true')
        await recompute()
        expect([Number(w), Number(h)].every((n) => n > 0)).toBe(true)
      } else {
        // A size picked and taken back: 자동 again, with the same picture as before.
        await summary.getByRole('button', { name: '시안 격자 검사' }).click()
        await expect(hint).toContainText('기준 키', { timeout: 60_000 })
        await size.getByRole('button', { name: /^32×\d+$/ }).click()
        await recompute()
        expect(pixelsOf(await gamePicture())).not.toEqual(pixelsOf(auto.picture))
        await size.getByRole('button', { name: '자동', exact: true }).click()
        await expect(size.getByRole('button', { name: '자동', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await expect(card).toContainText('계산 끝', { timeout: 60_000 })
        await expect.poll(async () => pixelsOf(await gamePicture())).toEqual(pixelsOf(auto.picture))
      }
      const shown = { size: await shownSize(), pixels: pixelsOf(await gamePicture()) }
      await shot(page, `p09-${input}`)
      await confirm.click()
      await expect(taskCard(page, '디자인 고르기')).toContainText('확정함 · 1판', { timeout: 60_000 })
      const handed = await new StageStore<PixelDocument>(asset, '02-pixel').readDraft()
      return {
        shown,
        handed: { size: [handed.document.width, handed.document.height], pixels: pixelsOf(await preview(asset, handed.document)) },
        basis: handed.origin?.inputs.map(({ stageId, version }) => `${stageId} ${version}`)
      }
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
}

// P09 · t2-03 보존 (stageSnapshot:387의 캐릭터 격자): each way to set the size is its own input. The picture worked
// out at that size is the picture 픽셀 손질 gets, from design 1판.
for (const input of ['직접', '추천', '취소'] as const) {
  test(`P09 격자와 크기: ${input === '직접' ? '직접 적기 (틀린 값 뒤 24×24)' : input === '추천' ? '격자 검사 뒤 기준 키 맞춤' : '크기 골랐다가 자동으로'} → 픽셀 손질에 그 크기로 그린 그림`, async () => {
    const { shown, handed, basis } = await gridCase(`P09-${input}`, input)
    expect(handed).toEqual(shown)
    expect(handed.size).toEqual([64, 64])
    expect(basis).toEqual(['01-design 1'])
  })
}
