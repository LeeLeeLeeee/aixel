import { expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, readdir, rename, stat, utimes, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { readCheckSettings, readLibraryCheckDefaults } from '../../src/core/checkSettings'
import { previewCleanup } from '../../src/core/cleanup'
import { savePath } from '../../src/core/effectPaths'
import { createEffectSet } from '../../src/core/effectSets'
import { writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import { libraryPaths, listAssetIds } from '../../src/core/library'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import { importScene } from '../../src/core/methods/scene/import'
import { createPalette, readPalette, readPaletteFile } from '../../src/core/palette'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, createCharacter, openStage, pickCandidate } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { RunStartRequest, RunView } from '../../src/shared/runs'
import type { PaintDocument, PaintStageId } from '../../src/shared/paint'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import { STAGE_IPC } from '../../src/shared/stages'
import { openNewAsset } from './newAsset'
import { waitForTaskScreen } from './stageScreen'
import { currentStage } from './w82Tabs'
import { backToLibrary, button, chooseFile, expectHitHeight, lnFixture, onboarding, rows, tab } from './w74LnFixture'

import { pictureTools } from './w74Tasks'
import { requirePrereqs } from './prereqs'
import { pauseIpc } from './taskFixture'

requirePrereqs('onboarding', 'python')

type Fixture = Awaited<ReturnType<typeof lnFixture>>
const names = (page: Page) => rows(page).locator('.name-link')
const row = (page: Page, name: string) => rows(page).filter({ has: button(page, name) })
const colors = ['#14121a', '#c0602e']
const fox = resolve('tests/fixtures/m9-3d/Fox.glb')

async function picture(fixture: Fixture, name: string, confirm: boolean) {
  const image = blankImage(48, 48)
  for (let y = 3; y < 45; y++) {
    for (let x = 10; x < 38; x++) setPixel(image, x, y, colors[x < 24 ? 0 : 1])
  }
  const file = join(fixture.dir, name + '.png')
  await writeFile(file, encodePng(image))
  const { assetId } = await importPicture(fixture.library, file, { name, palette: colors })
  const asset = await openAsset(fixture.library, assetId)
  if (confirm) await new StageStore(asset, '04-touch').commitVersion('human')
  return asset
}

/** A 48px tall figure already drawn on the character's 64×64 grid. */
function gridSoldier(): Buffer {
  const image = blankImage(64, 64)
  for (let y = 15; y < 63; y++) for (let x = 24; x < 40; x++) setPixel(image, x, y, colors[x < 32 ? 0 : 1])
  return encodePng(image)
}

async function onboardingAsset(fixture: Fixture, name: string) {
  for (const id of await listAssetIds(fixture.library)) {
    const asset = await openAsset(fixture.library, id)
    if (asset.meta.name === name) return asset
  }
  throw new Error('온보딩 에셋을 찾을 수 없습니다. ' + name)
}

test('L01 라이브러리 탭, 폴더 취소, 검색과 상태 거르기', async () => {
  const fixture = await lnFixture('라이브러리 탭', onboarding)
  try {
    await fixture.run(async (page, app) => {
      await expect(rows(page)).toHaveCount(9)
      await expect(tab(page, '경로')).toHaveCount(0)
      await expect(tab(page, '스킬 그림 묶음')).toHaveCount(0)
      const header = page.locator('.page-head .sub')
      await expect(header).toHaveText(basename(fixture.library.root) + ' 폴더 · 에셋 9개')
      await expect(header).toHaveAttribute('title', fixture.library.root)
      await chooseFile(app)
      const open = button(page, '다른 라이브러리 열기')
      await open.click()
      await expect(open).toBeEnabled()
      await expect(header).toHaveAttribute('title', fixture.library.root)
      for (const [label, heading] of [['내보내기', '내보내기'], ['팔레트', '팔레트'], ['몸 틀', '몸 틀'], ['정리', '라이브러리 정리']]) {
        await tab(page, label).click()
        await expect(tab(page, label)).toHaveAttribute('aria-selected', 'true')
        await expect(page.getByRole('tabpanel', { name: label, exact: true }).getByRole('heading', { name: heading, exact: true })).toBeVisible()
      }
      await tab(page, '에셋 9').click()
      const search = page.getByPlaceholder('이름으로 찾기')
      await search.fill('톨')
      await expect(names(page)).toHaveText(['톨'])
      await button(page, /^내 차례 [1-9]/).click()
      await expect(names(page)).toHaveText(['톨'])
      await expect(row(page, '톨')).toContainText('걷기 확정 전')
      await search.fill('없는 에셋')
      await expect(rows(page)).toHaveCount(0)
      await button(page, '모든 에셋 보기').click()
      await expect(search).toHaveValue('')
      await expect(button(page, '모두 9')).toHaveAttribute('aria-pressed', 'true')
      await expect(rows(page)).toHaveCount(9)
      await page.setViewportSize({ width: 850, height: 900 })
      await expect(open).toBeInViewport({ ratio: 1 })
      await expect(button(page, '새 에셋 만들기')).toBeInViewport({ ratio: 1 })
      await expect(search).toBeInViewport({ ratio: 1 })
      await expectHitHeight(open)
      await expectHitHeight(button(page, '새 에셋 만들기'))
      await expect(page.getByRole('tablist', { name: '라이브러리' })).toBeInViewport({ ratio: 1 })
    })
  } finally {
    await fixture.dispose()
  }
})

test('L02 에셋 이름과 줄을 열고 돌아오면 단계와 줄 위치가 같다', async () => {
  const fixture = await lnFixture('목록 진입', onboarding)
  try {
    await fixture.settings()
    await fixture.run(async (page) => {
      await expect(rows(page)).toHaveCount(9)
      await expect(row(page, '녹 병정')).toContainText('내 차례')
      const order = await names(page).allTextContents()
      for (const name of ['톨', '녹 병정', '벽 횃불']) {
        const initial = await row(page, name).boundingBox()
        for (const gesture of ['이름 누르기', '줄 두 번 누르기']) {
          await test.step(name + ' · ' + gesture, async () => {
            if (gesture === '이름 누르기') await button(page, name).click()
            else await row(page, name).dblclick()
            if (name === '톨') await waitForTaskScreen(page, '자세 확인')
            if (name === '녹 병정') {
              await waitForTaskScreen(page, '픽셀 손질')
              await expect(button(page, '디자인 1판으로 픽셀 원본 만들기')).toBeVisible()
            }
            if (name === '벽 횃불') {
              await expect(currentStage(page)).toHaveText('시안')
              await expect(page.locator('.dw-candidates figure')).toHaveCount(3)
            }
            await backToLibrary(page)
            await expect(names(page)).toHaveText(order.map((name) => name.trim()))
            expect((await row(page, name).boundingBox())?.y).toBe(initial?.y)
          })
        }
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('W211 · 단계를 읽는 동안과 읽은 뒤에 에셋 줄의 자리가 같다', async () => {
  const fixture = await lnFixture('줄 자리', onboarding)
  try {
    await fixture.settings()
    await fixture.run(async (page, app) => {
      await expect(row(page, '톨')).toContainText('디자인 확정')
      const lists = await pauseIpc(app, STAGE_IPC.list, { all: true })
      await page.reload()
      await expect(rows(page)).toHaveCount(9)
      await lists.wait()
      await expect(row(page, '톨')).not.toContainText('디자인 확정')
      const reading = (await row(page, '톨').boundingBox())!
      await lists.resume()
      await expect(row(page, '톨')).toContainText('디자인 확정')
      await expect(row(page, '녹 병정')).toContainText('내 차례')
      const read = (await row(page, '톨').boundingBox())!
      // A line coming in was 18px a character above it, 53px in all, and moved the name from under a press.
      expect(read.y).toBe(reading.y)
    })
  } finally {
    await fixture.dispose()
  }
})

test('L03 보낼 수 있는 확정 판을 확인한 뒤 에셋별로 보낸다', async () => {
  const fixture = await lnFixture('내보내기 한 건')
  try {
    const tol = await picture(fixture, '톨', true)
    const sent = await picture(fixture, '이미 보낸 그림', true)
    const scene = await importScene(fixture.library, { file: fox, name: '3D 여우' })
    const model = await new StageStore<SceneDocument>(scene, SCENE_STAGES.model).commitVersion('human')
    const versions = join(new StageStore(scene, SCENE_STAGES.render).dir, 'versions')
    await mkdir(versions, { recursive: true })
    await writeFile(join(versions, 'v1.json'), JSON.stringify({ ...model, stageId: SCENE_STAGES.render }))
    await sendToGame(fixture.library, sent.meta.assetId, 1, { pythonPath: process.env.AIXEL_TEST_PYTHON })
    const exports = libraryPaths.exports(fixture.library.root)
    const before = await readdir(exports)
    await fixture.run(async (page) => {
      await tab(page, '내보내기').click()
      const card = page.locator('.export-card')
      await card.getByText('내보내기 폴더 펼쳐 보기', { exact: true }).click()
      await expect(card).toContainText(exports)
      await expect(card).toContainText('톨 · 보낼 확정 판 있음')
      await expect(card).not.toContainText('3D 여우 · 보낼 확정 판 있음')
      await button(page, '안 보낸 판 1개 보내기').click()
      await expect(button(page, '1개 보내기 확인')).toBeVisible()
      expect(await readdir(exports)).toEqual(before)
      const shots = process.env.W97_WALK_SHOTS
      if (shots) await page.screenshot({ path: join(shots, 's1-f02-confirm.png') })
      await button(page, '취소').click()
      expect(await readdir(exports)).toEqual(before)
      await button(page, '안 보낸 판 1개 보내기').click()
      await button(page, '1개 보내기 확인').click()
      await expect(card).toContainText('보냈습니다. game-workbench의 「aixel에서 가져오기」에서 설치하세요', { timeout: 20_000 })
      await expect(button(page, '안 보낸 판 없음')).toBeDisabled()
      expect((await readdir(exports)).filter((entry) => !before.includes(entry))).toEqual([tol.meta.assetId])
      expect(await readdir(fixture.bundleDir(tol.meta.assetId))).toContain('asset.json')
      await test.step('대기 두 건이 서로 다른 묶음으로 나간다', async () => {
        const a = await picture(fixture, '다음 그림 하나', true)
        const b = await picture(fixture, '다음 그림 둘', true)
        const previous = await readdir(exports)
        await page.reload()
        await tab(page, '내보내기').click()
        await button(page, '안 보낸 판 2개 보내기').click()
        await button(page, '2개 보내기 확인').click()
        await expect(button(page, '안 보낸 판 없음')).toBeDisabled({ timeout: 20_000 })
        await expect(card.locator('.export-facts dd').nth(1)).toHaveText('없음')
        if (shots) await page.screenshot({ path: join(shots, 's1-f02-sent.png') })
        expect((await readdir(exports)).filter((entry) => !previous.includes(entry)).sort()).toEqual([a.meta.assetId, b.meta.assetId].sort())
        for (const { meta } of [a, b]) expect(await readdir(fixture.bundleDir(meta.assetId))).toContain('asset.json')
      })
    })
  } finally {
    await fixture.dispose()
  }
})

test('L04 도구별 계정과 모델은 저장한 값만 다음 요청에 전달된다', async () => {
  const fixture = await lnFixture('실행 기본값')
  try {
    const previous = {
      codex: { account: join(fixture.dir, 'codex-previous'), model: 'codex-previous' },
      claude: { account: join(fixture.dir, 'claude-previous'), model: 'claude-previous' }
    }
    await Promise.all(Object.values(previous).map(({ account }) => mkdir(account)))
    await fixture.settings({ runDefaults: previous })
    const saved = {
      codex: { account: fixture.ai.env.CODEX_HOME, model: 'codex-saved' },
      claude: { account: fixture.ai.env.CLAUDE_CONFIG_DIR, model: 'claude-saved' }
    }
    await fixture.run(async (page) => {
      const dialog = page.getByRole('dialog', { name: '설정' })
      await button(page, '설정').click()
      for (const tool of ['Codex', 'Claude']) {
        const group = dialog.getByRole('group', { name: tool, exact: true })
        await group.getByLabel('기본 모델').fill(tool.toLowerCase() + '-discard')
        await group.getByLabel('기본 계정').selectOption(saved[tool === 'Codex' ? 'codex' : 'claude'].account)
      }
      await dialog.getByRole('button', { name: '닫기', exact: true }).click()
      await expect(dialog).toBeHidden()
      await button(page, '설정').click()
      for (const tool of ['codex', 'claude'] as const) {
        const group = dialog.getByRole('group', { name: tool === 'codex' ? 'Codex' : 'Claude', exact: true })
        await expect(group.getByLabel('기본 모델')).toHaveValue(previous[tool].model)
        await expect(group.getByLabel('기본 계정')).toHaveValue(previous[tool].account)
        await group.getByLabel('기본 모델').fill(saved[tool].model)
        await group.getByLabel('기본 계정').selectOption(saved[tool].account)
      }
      await dialog.getByRole('button', { name: '저장', exact: true }).click()
      await expect(dialog.getByText('저장됨', { exact: true })).toBeVisible()
      await dialog.getByRole('button', { name: '닫기', exact: true }).click()
      for (const [i, tool] of (['codex', 'claude'] as const).entries()) {
        await openNewAsset(page)
        await button(page, 'AI와 모델 고르기').click()
        await page.locator('#new-tool').selectOption(tool)
        await expect(page.locator('.run-options .run-choice select:not(#new-tool)')).toHaveValue(saved[tool].account)
        await expect(page.locator('.run-options .run-choice input')).toHaveValue(saved[tool].model)
        await page.keyboard.press('Escape')
        await page.locator('#new-name').fill(tool + ' 그림')
        await page.getByLabel('요청 글', { exact: true }).fill(tool + ' 기사')
        await button(page, '시안 요청 · AI').click()
        await expect.poll(fixture.calls).toHaveLength(i + 1)
        const call = (await fixture.calls())[i]
        expect(call).toMatchObject({ account: saved[tool].account, codex: tool === 'codex' })
        expect(call.args).toContain(saved[tool].model)
        await backToLibrary(page)
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('L05 그림 도구 없는 Python 안내에서 설정을 복원하고 원본을 준비한다', async () => {
  const fixture = await lnFixture('Python 다시 시도', onboarding)
  try {
    const noPillow = join(fixture.dir, 'python-no-pillow')
    await writeFile(noPillow, '#!/bin/sh\necho "ModuleNotFoundError: No module named \'PIL\'" >&2\nexit 1\n', { mode: 0o755 })
    await fixture.settings({ pythonPath: noPillow })
    const python = process.env.AIXEL_TEST_PYTHON
    if (!python) throw new Error('AIXEL_TEST_PYTHON에 Pillow와 NumPy가 있는 Python 경로가 필요합니다')
    await fixture.run(async (page) => {
      const notice = button(page, 'Python 도구 필요 · 설정 열기')
      await expect(notice).toBeVisible({ timeout: 15_000 })
      await notice.click()
      const dialog = page.getByRole('dialog', { name: '설정' })
      await expect(dialog).toContainText('사용 불가')
      await dialog.locator('#python-path').fill(python)
      await dialog.getByRole('button', { name: '저장', exact: true }).click()
      await expect(dialog).toContainText('사용 가능')
      await dialog.getByRole('button', { name: '닫기', exact: true }).click()
      await expect(notice).toBeHidden()
      await button(page, '녹 병정').click()
      await waitForTaskScreen(page, '픽셀 손질')
      const soldier = await onboardingAsset(fixture, '녹 병정')
      const pixel = new StageStore(soldier, '02-pixel')
      // The confirmed 시안 is a large picture: it is never scaled down, and the screen says to draw it at the game's size.
      await button(page, '디자인 1판으로 픽셀 원본 만들기').click()
      await expect(page.getByText('「픽셀화」로 게임 크기에 새로 그려 주세요.')).toBeVisible()
      expect(await pixel.hasDraft()).toBe(false)
      const design = { root: fixture.library.root, assetId: soldier.meta.assetId, stageId: '01-design' }
      const [drawn] = await appendDesignCandidates(design, [{ bytes: gridSoldier() }])
      await confirmStage(design, (await pickCandidate(design, drawn.id)).draft!.documentHash)
      await backToLibrary(page)
      await button(page, '녹 병정').click()
      await waitForTaskScreen(page, '픽셀 손질')
      await button(page, '디자인 2판으로 픽셀 원본 만들기').click()
      await expect.poll(() => pixel.hasDraft(), { timeout: 30_000 }).toBe(true)
      const comparison = (name: string) => pictureTools(page).getByRole('button', { name, exact: true })
      await expect(comparison('끔')).toHaveAttribute('aria-pressed', 'true')
      const grip = button(page, '전후 비교 선')
      await expect(grip).toHaveCount(0)
      await comparison('밀어 보기').click()
      await expect(comparison('밀어 보기')).toHaveAttribute('aria-pressed', 'true')
      await expect(grip).toBeVisible()
      await expect(button(page, '픽셀 손질 확정')).toBeVisible()
      await expect(button(page, '디자인 2판으로 픽셀 원본 만들기')).toBeHidden()
      await button(page, '직접 칠하기').click()
      await button(page, '픽셀 손질로 돌아가기').click()
      await waitForTaskScreen(page, '픽셀 손질')
    })
  } finally {
    await fixture.dispose()
  }
})

async function createEdgeProp(lib: Fixture['library']) {
  const { asset } = await createKindAsset({
    root: lib.root, name: '가장자리 등불', request: '그림 가장자리에 닿은 등불',
    gameId: null, method: 'paint', settings: { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side',
      light: null, exitFrame: false
    } }
  })
  const store = (id: PaintStageId) => new StageStore<PaintDocument>(asset, id)
  const refineTarget = { root: lib.root, assetId: asset.meta.assetId, stageId: '02-refine' }
  const sample = blankImage(16, 16)
  for (let y = 3; y < 14; y++) for (let x = 0; x < 8; x++) setPixel(sample, x, y, '#dc8d40')
  const doc = await paintDocumentFromPng(encodePng(sample), asset.blobs, '등불')
  await store('01-design').createDraft(doc, 'human')
  await store('01-design').commitVersion('human')
  await confirmStage(refineTarget, (await openStage(refineTarget)).draft!.documentHash)
  const refined = await store('02-refine').readVersion(1)
  const input = { assetId: asset.meta.assetId, stageId: '02-refine', version: 1, hash: refined.documentHash }
  await store('03-remove-background').createDraft(doc, 'human', { inputs: [input], startedFrom: input })
  const picked = await store('03-remove-background').commitVersion('human')
  const fitSource = { assetId: asset.meta.assetId, stageId: '03-remove-background', version: 1, hash: picked.documentHash }
  await store('04-fit').createDraft({
    ...doc, layout: { kind: 'prop', anchor: [4, 14], collision: { x: 0, y: 3, width: 8, height: 11 }, lightAt: null }
  }, 'human', { inputs: [fitSource], startedFrom: fitSource })
}

test('L06 그림 검사 전체와 개별 토글, 잠금 이유와 다음 에셋 기본값', async () => {
  const fixture = await lnFixture('검사 설정', onboarding)
  try {
    await fixture.settings()
    const prop = await onboardingAsset(fixture, '벽 횃불')
    await createEdgeProp(fixture.library)
    await fixture.run(async (page) => {
      await button(page, '벽 횃불').click()
      await button(page, '보기').click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
      const summary = page.locator('.asset-checks > summary')
      await summary.click()
      const pop = page.locator('.asset-checks-pop')
      await pop.locator('.asset-checks-locked summary').click()
      await expect(pop.locator('.asset-checks-locked')).toContainText(/ · 끄면 /)
      await button(page, '그림 품질 알림 모두 끄기').click()
      await expect(summary).toContainText('꺼 둠')
      await button(page, '그림 품질 알림 모두 켜기').click()
      await expect(summary).toContainText('모두 켬')
      await pop.locator('.asset-checks-rules > summary').click()
      const clusters = pop.getByRole('checkbox', { name: /^색 덩어리/ })
      await expect(clusters).toBeChecked()
      await clusters.click()
      await expect(clusters).not.toBeChecked()
      await button(page, '이 설정을 새 에셋 기본으로').click()
      await expect.poll(() => readLibraryCheckDefaults(fixture.library.root)).toEqual(['clusters'])
      const { asset: next } = await createCharacter(fixture.library.root, { name: '다음 에셋', request: '기사', gameId: null })
      expect(JSON.parse(await readFile(join(next.dir, 'check-settings.json'), 'utf8')).off).toEqual(['clusters'])
      await clusters.click()
      await expect(summary).toContainText('모두 켬')
      await expect.poll(() => readCheckSettings(prop)).toEqual([])
      await button(page, '이 설정을 새 에셋 기본으로').click()
      await expect.poll(() => readLibraryCheckDefaults(fixture.library.root)).toEqual([])

      await backToLibrary(page)
      await button(page, '가장자리 등불').click()
      await button(page, '보기').click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
      await page.locator('button.strip-box[title="배경 지우기"]').click()
      const edge = page.locator('.check-row').filter({ hasText: '그림 확인' })
      await expect(edge).toBeVisible()
      await summary.click()
      await pop.locator('.asset-checks-rules > summary').click()
      const edgeRule = pop.getByRole('checkbox', { name: /^그림이 가장자리에 닿음/ })
      await expect(edgeRule).toBeChecked()
      await edgeRule.click()
      await expect(edgeRule).not.toBeChecked()
      await summary.click()
      await expect(edge).toHaveCount(0)
      await page.locator('button.strip-box[title="크기 맞춤"]').click()
      await expect(edge).toBeVisible()
      await summary.click()
      await pop.locator('.asset-checks-locked > summary').click()
      await expect(pop.getByText('크기 맞춤에서 그림이 가장자리에 닿음', { exact: true })).toBeVisible()
    })
  } finally {
    await fixture.dispose()
  }
})

const swatches = (page: Page) => page.getByRole('region', { name: '색 목록', exact: true }).locator('button.ed-swatch:not(.pal-add)')
const swatchNames = (page: Page) => swatches(page).evaluateAll((list) => list.map((node) => node.getAttribute('aria-label')))
const paletteCard = (page: Page) => page.getByRole('region', { name: '팔레트', exact: true })

test('L07 그림과 빈 팔레트에서 시작하고 끌어서 고친 판을 보존한다', async () => {
  const fixture = await lnFixture('팔레트 시작')
  try {
    const confirmed = await picture(fixture, '확정 그림', true)
    await picture(fixture, '미확정 그림', false)
    await createEdgeProp(fixture.library)
    await importScene(fixture.library, { file: fox, name: '3D 여우' })
    await fixture.run(async (page) => {
      await tab(page, '팔레트').click()
      const card = paletteCard(page)
      const source = card.getByLabel('새 팔레트의 시작')
      const name = card.getByLabel('새 팔레트 이름')
      await expect(source.locator('option')).toHaveText(['빈 팔레트 · 흑백 2색', '확정 그림'])
      await source.selectOption(confirmed.meta.assetId)
      const stage = new StageStore(confirmed, '04-touch').dir
      const savedStage = join(fixture.dir, 'saved-touch')
      await rename(stage, savedStage)
      try {
        await name.fill('원본에서 시작')
        await button(page, '만들기').click()
        await expect(card.getByRole('status')).toContainText('확정한 픽셀 그림이 없어')
        await source.selectOption('')
        await expect(card.getByRole('status')).not.toContainText('확정한 픽셀 그림이 없어')
        const shots = process.env.W97_WALK_SHOTS
        if (shots) await page.screenshot({ path: join(shots, 's1-f04-palette.png') })
      } finally {
        await rename(savedStage, stage)
      }
      await source.selectOption(confirmed.meta.assetId)
      await name.fill('그림 색')
      await button(page, '만들기').click()
      await expect(page.locator('h1:visible')).toHaveText('그림 색')
      await expect.poll(() => swatchNames(page)).toEqual(colors)
      await button(page, '취소').click()
      await tab(page, '팔레트').click()
      await source.selectOption('')
      await name.fill('빈 색')
      await button(page, '만들기').click()
      await expect(swatches(page)).toHaveCount(2)
      const initial = await swatchNames(page)
      expect(initial).toEqual(['#000000', '#ffffff'])
      await button(page, '색 더하기').click()
      await page.getByLabel('색 값').fill('#3a7a3a')
      const earlier = button(page, '앞으로')
      const later = button(page, '뒤로')
      await expectHitHeight(earlier)
      await expectHitHeight(later)
      await expect(later).toBeDisabled()
      await earlier.click()
      await expect.poll(() => swatchNames(page)).toEqual(['#000000', '#3a7a3a', '#ffffff'])
      await expect(button(page, '#3a7a3a')).toHaveAttribute('aria-pressed', 'true')
      await later.click()
      await expect.poll(() => swatchNames(page)).toEqual([...initial, '#3a7a3a'])
      await button(page, '#3a7a3a').dragTo(button(page, '#000000'))
      const edited = ['#3a7a3a', ...initial]
      await expect.poll(() => swatchNames(page)).toEqual(edited)
      await expect(earlier).toBeDisabled()
      const save = button(page, '2판 저장')
      await save.click()
      await expect(page.locator('.pal-note')).toContainText('1판 → 2판')
      await button(page, '확정 · 2판').click()
      await expect(page.locator('.sub:visible')).toContainText('2판 · 3색')
      await page.getByLabel('팔레트 이름').fill('취소할 이름')
      page.once('dialog', (dialog) => void dialog.accept())
      await button(page, '취소').click()
      await tab(page, '팔레트').click()
      await button(page, '빈 색').click()
      await expect(page.locator('.sub:visible')).toContainText('2판 · 3색')
      await expect.poll(() => swatchNames(page)).toEqual(edited)
      await expect(page.getByLabel('팔레트 이름')).toHaveValue('빈 색')
    })
  } finally {
    await fixture.dispose()
  }
})

test('L08 GPL 왕복에서 색 순서를 보존하고 독립 사본만 지운다', async () => {
  const fixture = await lnFixture('GPL 팔레트')
  try {
    const { asset } = await createCharacter(fixture.library.root, { name: '참조 기사', request: '기사', gameId: null })
    const source = join(fixture.dir, '원본.gpl')
    const destination = join(fixture.dir, '독립 사본.gpl')
    await writeFile(source, 'GIMP Palette\n10 20 30\n40 50 60\n70 80 90\n')
    await fixture.run(async (page, app) => {
      await chooseFile(app, source)
      await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }) }, destination)
      await tab(page, '팔레트').click()
      await button(page, '가져오기').click()
      await button(page, '원본').click()
      await expect.poll(() => swatchNames(page)).toEqual(['#0a141e', '#28323c', '#46505a'])
      await button(page, '#28323c').click()
      await page.getByLabel('색 값').fill('#123456')
      await button(page, '2판 저장').click()
      await button(page, '확정 · 2판').click()
      await expect(page.locator('.sub:visible')).toContainText('2판 · 3색')
      const expected = ['#0a141e', '#123456', '#46505a']
      await button(page, /\.gpl.*내보내기|내보내기.*\.gpl/).click()
      await expect.poll(() => readPaletteFile(destination).catch(() => null)).toEqual(expected)
      const specPath = join(asset.dir, 'character-request.json')
      const spec = JSON.parse(await readFile(specPath, 'utf8')) as Record<string, unknown>
      await writeFile(specPath, JSON.stringify({ ...spec, palette: { paletteId: '원본', version: 2, colors: expected } }))
      await button(page, '취소').click()
      await tab(page, '팔레트').click()
      await chooseFile(app, destination)
      await button(page, '가져오기').click()
      await button(page, '독립 사본').click()
      await expect.poll(() => swatchNames(page)).toEqual(expected)
      await button(page, '취소').click()
      await tab(page, '팔레트').click()
      const original = paletteCard(page).locator('.pal-row').filter({ has: button(page, '원본') })
      await original.getByRole('button', { name: '지우기', exact: true }).click()
      await expect(paletteCard(page)).toContainText('에셋 1개 사용 중')
      await expect(original).toHaveCount(1)
      const copy = paletteCard(page).locator('.pal-row').filter({ has: button(page, '독립 사본') })
      await copy.getByRole('button', { name: '독립 사본', exact: true }).click()
      await button(page, '팔레트 지우기').click()
      await expect(page.locator('.pal-note')).toContainText('되돌릴 수 없음')
      await button(page, '취소').click()
      await tab(page, '팔레트').click()
      await expect(copy).toHaveCount(1)
      await copy.getByRole('button', { name: '지우기', exact: true }).click()
      await expect(copy).toHaveCount(1)
      await expect(paletteCard(page)).toContainText('되돌릴 수 없음')
      await expect(readPalette(fixture.library, '독립-사본')).resolves.toMatchObject({ colors: expected })
      await copy.getByRole('button', { name: '모든 판 지우기', exact: true }).click()
      await expect(copy).toHaveCount(0)
      await expect(original).toHaveCount(1)
    })
  } finally {
    await fixture.dispose()
  }
})

test('팔레트를 쓰는 게임을 구분하고 편집기를 연 채 다시 읽어 지운다', async () => {
  const fixture = await lnFixture('팔레트 사용처 다시 읽기')
  try {
    const { paletteId, version } = await createPalette(fixture.library, '게임 색')
    const profiles = [
      { gameId: 'a1b2c3d4-1111-4111-8111-111111111111' },
      { gameId: 'd4e5f6ab-2222-4222-8222-222222222222', folderName: '별빛 폴더' },
      { gameId: 'abcdef12-3333-4333-8333-333333333333', name: '달빛 게임', folderName: '달빛 폴더' }
    ].map((game) => ({
      ...game, schemaVersion: 1, version: 1, view: 'side', tileSize: null,
      palette: null, style: null, referenceHeight: null, characters: [], items: []
    }))
    const profilePath = (id: string) => join(libraryPaths.profiles(fixture.library.root), `${id}.json`)
    for (const profile of profiles) await writeJsonAtomic(profilePath(profile.gameId), { ...profile, paletteRef: { paletteId, version } })

    await fixture.run(async (page) => {
      await tab(page, '팔레트').click()
      await paletteCard(page).getByRole('button', { name: '지우기', exact: true }).click()
      const names = ['「이름 없는 게임 · a1b2c3」', '「별빛 폴더」', '「달빛 게임」']
      for (const name of names) await expect(paletteCard(page).getByRole('status')).toContainText(name)
      await button(page, '게임 색').click()
      const title = page.getByRole('heading', { name: '게임 색', exact: true })
      const note = page.locator('.pal-note')
      const refresh = button(page, '쓰는 곳 다시 확인')
      await expect(refresh).toHaveCount(0)
      await button(page, '팔레트 지우기').click()
      await expect(refresh).toBeEnabled()
      for (const name of names) await expect(note).toContainText(name)
      if (process.env.W102_SHOTS) await page.screenshot({ path: join(process.env.W102_SHOTS, 'a-palette-delete.png') })

      const [first, ...remaining] = profiles
      await writeJsonAtomic(profilePath(first.gameId), { ...first, paletteRef: null })
      await expect(note).not.toContainText(names[0])
      // Exercise the explicit refresh even when profile change events are unavailable.
      await page.evaluate(() => window.aixelStageSetup.watchProfiles(null))
      const name = page.getByLabel('팔레트 이름')
      await name.fill('아직 저장하지 않은 이름')
      for (const profile of remaining) await writeJsonAtomic(profilePath(profile.gameId), { ...profile, paletteRef: null })
      await expect(note).toContainText(names[1])
      await refresh.click()
      await expect(refresh).toHaveCount(0)
      await expect(note).not.toContainText('지울 수 없음')
      await expect(title).toBeVisible()
      await expect(name).toHaveValue('아직 저장하지 않은 이름')
      await name.fill('게임 색')
      await button(page, '팔레트 지우기').click()
      await expect(note).toContainText('되돌릴 수 없음')
      await button(page, '모든 판 지우기').click()
      await expect(paletteCard(page)).toBeVisible()
      await expect(button(page, '게임 색')).toHaveCount(0)
    })
  } finally {
    await fixture.dispose()
  }
})

test('L09 기준을 바꾸면 이전 미리보기가 잠기고 오래된 미사용 그림만 지운다', async () => {
  const fixture = await lnFixture('오래된 그림 정리', onboarding)
  try {
    await fixture.settings()
    const tol = await onboardingAsset(fixture, '톨')
    const image = blankImage(9, 7)
    setPixel(image, 4, 3, '#abc901')
    const unused = await tol.blobs.put(encodePng(image), 'png')
    const file = join(tol.dir, 'blobs', unused.hash + '.png')
    const old = new Date(Date.now() - 45 * 86_400_000)
    await utimes(file, old, old)
    const { preview } = await previewCleanup(fixture.library.root, { olderThanDays: 7 })
    expect(preview.blocked).toEqual([])
    expect(preview.targets).toEqual([expect.objectContaining({ path: expect.stringContaining(unused.hash) })])
    await fixture.run(async (page) => {
      await tab(page, '정리').click()
      const card = page.locator('.cleanup-card')
      const remove = card.getByRole('button', { name: /지우기/ })
      await button(page, '미리보기').click()
      await expect(remove).toHaveText(/1개 파일 지우기/, { timeout: 30_000 })
      await expect(remove).toBeEnabled()
      await card.getByText('지울 파일 펼쳐 보기').click()
      await expect(card.locator('.cleanup-list li')).toHaveText([/^톨 · 어느 에셋도 쓰지 않는 그림 파일/])
      await button(page, '30일').click()
      await expect(remove).toBeDisabled()
      await expect(button(page, '30일')).toHaveAttribute('aria-pressed', 'true')
      await button(page, '미리보기').click()
      await expect(card.locator('.cleanup-fact').filter({ hasText: '쓰는 곳 없는 그림 파일' })).toContainText('1개')
      await remove.click()
      await expect(card.getByRole('status')).toContainText(/파일 1개 · .* 지움/)
      await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
      await button(page, '미리보기').click()
      await expect(card).toContainText(/0\s*B/)
      await expect(remove).toBeDisabled()
      await tab(page, '에셋 9').click()
      await button(page, '톨').click()
      await waitForTaskScreen(page, '자세 확인')
    })
  } finally {
    await fixture.dispose()
  }
})

test('L14 만든 순과 이름순은 다시 읽어도 자리를 지키고 할 일 순은 기억한다', async () => {
  const fixture = await lnFixture('목록 정렬')
  try {
    const lib = fixture.library
    await picture(fixture, '가방', true)
    await picture(fixture, '다리', false)
    await createEffectSet(lib, { template: 'empty', name: '나무 묶음' })
    await fixture.run(async (page) => {
      const order = page.getByLabel('목록 순서')
      const kind = page.getByLabel('에셋 종류')
      const search = page.getByPlaceholder('이름으로 찾기')
      await expect(tab(page, '에셋 3')).toBeVisible()
      await expect(order).toHaveValue('created')
      await expect(names(page)).toHaveText(['나무 묶음', '다리', '가방'])
      await expect(row(page, '다리')).toContainText('내 차례')
      await page.reload()
      await expect(names(page)).toHaveText(['나무 묶음', '다리', '가방'])
      if (process.env.W102_SHOTS) await page.screenshot({ path: join(process.env.W102_SHOTS, 'a-library.png') })

      await order.selectOption('name')
      await expect(names(page)).toHaveText(['가방', '나무 묶음', '다리'])
      await page.reload()
      await expect(order).toHaveValue('name')
      await expect(names(page)).toHaveText(['가방', '나무 묶음', '다리'])

      await order.selectOption('todo')
      await expect(names(page)).toHaveText(['다리', '가방', '나무 묶음'])
      await page.reload()
      await expect(order).toHaveValue('todo')
      await expect(names(page)).toHaveText(['다리', '가방', '나무 묶음'])

      await createEffectSet(lib, { template: 'fireball', name: '불덩이 묶음' })
      await page.reload()
      await tab(page, '내보내기').click()
      await button(page, '묶음 화면으로').click()
      const assetTab = page.getByRole('tab', { name: /^에셋 / })
      await expect(assetTab).toHaveAttribute('aria-selected', 'true')
      await expect(kind.locator('option:checked')).toHaveText('스킬 그림 묶음')
      await expect(names(page)).toHaveText(['나무 묶음', '불덩이 묶음'])
      await search.fill('없는 묶음')
      await expect(rows(page)).toHaveCount(0)
      await expect(page.getByText('맞는 에셋 없음')).toBeVisible()
      await search.fill('나무')
      await button(page, '나무 묶음').click()
      await expect(page.getByTestId('set-head')).toContainText('1판')
      if (process.env.W102_SHOTS) await page.screenshot({ path: join(process.env.W102_SHOTS, 'a-effect-set.png') })
      await expect(assetTab).toBeVisible()
      await tab(page, '팔레트').click()
      await expect(tab(page, '팔레트')).toHaveAttribute('aria-selected', 'true')
    })
  } finally {
    await fixture.dispose()
  }
})

test('L15 정리에서 경로를 고치고 지우며 기존 에셋의 할 일 순을 지킨다', async () => {
  const fixture = await lnFixture('정리와 할 일 순')
  try {
    await picture(fixture, '가방', true)
    const bridge = await picture(fixture, '다리', false)
    await savePath(fixture.library.root, null, { name: '푸른 테두리', meaning: '불꽃의 테두리', kind: 'shape', use: 'effectShape',
      view: 'side', anchor: 'canvasCenter', backdrop: { width: 48, height: 48 }, closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] })
    await fixture.run(async (page) => {
      const order = page.getByLabel('목록 순서')
      const kind = page.getByLabel('에셋 종류')
      await expect(kind.locator('option', { hasText: '스킬 그림 묶음' })).toHaveCount(0)
      await order.selectOption('todo')
      await expect(names(page)).toHaveText(['다리', '가방'])
      await new StageStore(bridge, '04-touch').commitVersion('human')
      await picture(fixture, '새로 만든 그림', true)
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(names(page)).toHaveText(['새로 만든 그림', '다리', '가방'])
      await expect(row(page, '다리')).not.toContainText('내 차례')

      const cleanup = tab(page, '정리')
      await cleanup.click()
      const paths = page.getByRole('region', { name: '경로', exact: true })
      await paths.getByRole('button', { name: '푸른 테두리 경로 고치기', exact: true }).click()
      await expect(page.getByTestId('path-canvas')).toBeVisible()
      await button(page, '돌아가기').click()
      await expect(cleanup).toHaveAttribute('aria-selected', 'true')
      page.once('dialog', (dialog) => dialog.accept())
      await paths.getByRole('button', { name: '푸른 테두리 경로 지우기', exact: true }).click()
      await expect(paths.getByText('경로 없음')).toBeVisible()

      await tab(page, '에셋 3').click()
      await expect(names(page)).toHaveText(['새로 만든 그림', '다리', '가방'])
      await order.selectOption('name')
      await order.selectOption('todo')
      await expect(names(page)).toHaveText(['가방', '다리', '새로 만든 그림'])
    })
  } finally {
    await fixture.dispose()
  }
})

test('같은 이름의 캐릭터 시안을 선택 상태와 마지막 저장 시각으로 구별한다', async () => {
  const fixture = await lnFixture('같은 이름 시안')
  try {
    const { root } = fixture.library
    const create = () => createCharacter(root, { name: '소라', request: '기사', gameId: null })
    const { asset: failed } = await create()
    const { asset: picked } = await create()
    const target = (assetId: string) => ({ root, assetId, stageId: '01-design' })
    const at = '2026-12-19T08:15:00.000Z'
    const saved = '2026-12-20T09:21:00.000Z'
    const request: RunStartRequest = { target: target(failed.meta.assetId), task: { kind: 'stage' }, seenDraftHash: null,
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } }
    const view: RunView = { runId: 'design-failed', number: 1, target: request.target, task: request.task, worker: request.worker,
      state: 'failed', stopping: false, ahead: null, queuedAt: at, startedAt: at, endedAt: at, message: null,
      progress: { done: null, total: null, lastLine: '', lastLineAt: null }, failure: { reason: '시안 실행 시험 실패', detail: null },
      cancelReason: null, decision: null, baseHash: null, refused: [], lateResultRefused: false }
    const runDir = join(failed.dir, 'runs', view.runId)
    await mkdir(runDir, { recursive: true })
    await writeJsonAtomic(join(runDir, 'run.json'), { version: 1, view, request, aiDraft: null, fresh: false, candidateIds: [], owner: null })
    await writeJsonAtomic(join(root, 'runs.json'), { last: view.number })
    const image = blankImage(48, 48)
    for (let y = 5; y < 43; y++) for (let x = 12; x < 36; x++) setPixel(image, x, y, colors[0])
    const [candidate] = await appendDesignCandidates(target(picked.meta.assetId), [{ bytes: encodePng(image) }])
    await pickCandidate(target(picked.meta.assetId), candidate.id)
    await utimes(join(picked.dir, 'stages', '01-design', 'draft.json'), new Date(saved), new Date(saved))

    await fixture.run(async (page) => {
      const sameName = row(page, '소라')
      await expect(sameName).toHaveCount(2)
      const nameCells = sameName.locator('td:nth-child(2)')
      await expect(nameCells.filter({ hasText: '시안 실패' }).locator('time')).toHaveAttribute('datetime', at)
      await expect(nameCells.filter({ hasText: '시안 선택함' }).locator('time')).toHaveAttribute('datetime', saved)
    })
  } finally {
    await fixture.dispose()
  }
})

for (const scenario of ['confirmed', 'new failure', 'same minute'] as const) {
  test(`캐릭터 시안 목록 표시 · ${scenario}`, async () => {
    const fixture = await lnFixture('시안 저장 순서')
    try {
      const { root } = fixture.library
      const firstTime = '2026-12-20T09:21:01.000Z'
      const secondTime = '2026-12-20T09:21:59.000Z'
      const image = blankImage(48, 48)
      for (let y = 5; y < 43; y++) for (let x = 12; x < 36; x++) setPixel(image, x, y, colors[0])
      const bytes = encodePng(image)
      async function picked(name: string, savedAt: string) {
        const { asset } = await createCharacter(root, { name, request: '기사', gameId: null })
        const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
        const [candidate] = await appendDesignCandidates(target, [{ bytes }])
        await pickCandidate(target, candidate.id)
        await utimes(join(asset.dir, 'stages', '01-design', 'draft.json'), new Date(savedAt), new Date(savedAt))
        return { asset, target }
      }
      const first = await picked('소라', firstTime)
      let confirmedAt: string | undefined
      let failedAt: string | undefined
      if (scenario === 'same minute') {
        await picked('소라', secondTime)
      } else {
        const version = await new StageStore(first.asset, '01-design').commitVersion('human')
        confirmedAt = version.committedAt
        if (scenario === 'new failure') {
          failedAt = new Date(Date.parse(confirmedAt) + 60_000).toISOString()
          const request: RunStartRequest = { target: first.target, task: { kind: 'stage' }, seenDraftHash: null,
            worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } }
          const view: RunView = { runId: 'later-failure', number: 1, target: request.target, task: request.task, worker: request.worker,
            state: 'failed', stopping: false, ahead: null, queuedAt: failedAt, startedAt: failedAt, endedAt: failedAt, message: null,
            progress: { done: null, total: null, lastLine: '', lastLineAt: null }, failure: { reason: '새 시안 실패', detail: null },
            cancelReason: null, decision: null, baseHash: null, refused: [], lateResultRefused: false }
          const runDir = join(first.asset.dir, 'runs', view.runId)
          await mkdir(runDir, { recursive: true })
          await writeJsonAtomic(join(runDir, 'run.json'), { version: 1, view, request, aiDraft: null, fresh: false, candidateIds: [], owner: null })
          await writeJsonAtomic(join(root, 'runs.json'), { last: view.number })
        }
      }

      await fixture.run(async (page) => {
        const names = row(page, '소라').locator('td:nth-child(2)')
        if (scenario === 'same minute') {
          await expect(names.locator(`time[datetime="${firstTime}"]`)).toHaveText(/:01$/)
          await expect(names.locator(`time[datetime="${secondTime}"]`)).toHaveText(/:59$/)
          return
        }
        await expect(names).toContainText(failedAt ? '시안 실패' : '디자인 확정')
        await expect(names.locator('time')).toHaveAttribute('datetime', failedAt ?? confirmedAt!)
      })
    } finally {
      await fixture.dispose()
    }
  })
}
