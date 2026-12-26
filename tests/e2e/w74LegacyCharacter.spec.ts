import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { importPicture } from '../../src/core/importPicture'
import { createAsset, openAsset, saveAssetMeta } from '../../src/core/asset'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { setJoints } from '../../src/core/methods/pixel/rigChanges'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, chooseUpstream, confirmStage, createCharacter, openStage, pickCandidate } from '../../src/core/stages'
import { CLEAN, DESIGN, JOINTS, PARTS, PIXEL, TOUCH, stageContext } from '../../src/core/stages/character'
import { body } from '../../src/core/stages/pictures'
import { readMotion, recordMotionReview, settingsPath } from '../../src/core/stages/motions'
import { EDITOR_IPC } from '../../src/shared/api'
import { CHARACTER_TASK_IPC } from '../../src/shared/characterTasks'
import { DESIGN_REDRAW_IPC } from '../../src/shared/stages'
import { saveStageArtifacts, versionRef } from '../../src/core/stages/state'
import { runTestRigStage, seedTouch } from '../fixtures/rigCharacter'
import { pauseIpc } from './taskFixture'
import { backToTaskScreen, openTaskMotion, toStageScreen, toTaskScreen } from './stageScreen'
import { backToLibrary, button, expectHitHeight, lnFixture, onboarding, tolId } from './w74LnFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('python', 'onboarding')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const blue = '#0044cc'

async function seedQuarter(f: Awaited<ReturnType<typeof lnFixture>>) {
  const { asset } = await createCharacter(f.library.root, {
    name: '쿼터 두발', request: '쿼터 방향의 두발', gameId: null, partRig: 'biped', mannequin: true
  })
  asset.meta.directionSet = 'quarter'
  asset.meta.directionParts = ['ne']
  await saveAssetMeta(asset)
  const picture = blankImage(32, 32)
  for (let y = 8; y < 27; y++) for (let x = 11; x < 22; x++) setPixel(picture, x, y, '#ecb572')
  await seedTouch(asset, picture, ['#ecb572', blue])
  return asset
}

test('B16b 관절 작업본만 있는 옛 리그를 보기 메뉴에서 검사하고 확정한다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: prepare and check the joint draft')
  const f = await lnFixture('관절 작업본만 있는 옛 리그')
  try {
    await f.settings({ pythonPath })
    const { asset } = await createCharacter(f.library.root, { name: '옛 두발 리그', request: '두발 캐릭터',
      gameId: null, partRig: 'biped', mannequin: false })
    const picture = blankImage(32, 32)
    for (let y = 8; y < 27; y++) for (let x = 11; x < 22; x++) setPixel(picture, x, y, blue)
    await seedTouch(asset, picture, [blue])
    const pixel = new StageStore<PixelDocument>(asset, PIXEL)
    const touch = await new StageStore<PixelDocument>(asset, TOUCH).readDraft()
    await pixel.createDraft(touch.document, 'human', { inputs: [], startedFrom: null })
    await pixel.commitVersion('human')
    const target = { root: f.library.root, assetId: asset.meta.assetId, stageId: JOINTS }
    await runTestRigStage(target, pythonPath, '스크립트')
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    const { document } = await joints.readDraft()
    await saveStageArtifacts(await stageContext(target), document, { checks: [], proposals: [] })
    expect(await joints.latestVersion()).toBeNull()
    expect(await parts.hasDraft()).toBe(false)
    await f.run(async (page) => {
      await button(page, '옛 두발 리그').click()
      await page.locator('button[data-tab=joints]').click()
      await button(page, '보기').click()
      await page.getByRole('menuitem', { name: '부위 검사와 확정' }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('관절')
      await expect(page.getByText(/필수 검사 [1-9][0-9]*개 통과/)).toBeVisible()
      await expect(page.getByText('알림 0개')).toBeVisible()
      await button(page, '펼치기').click()
      await expect(page.getByText('알림 통과 · 떨어진 점 0칸')).toBeVisible()
      const confirm = button(page, '1판으로 확정')
      await expect(confirm).toBeEnabled({ timeout: 20_000 })
      await confirm.click()
      await expect.poll(async () => (await joints.latestVersion())?.documentHash).toBe(documentHash(document))
      expect(await parts.latestVersion()).toBeNull()
    })
  } finally {
    await f.dispose()
  }
})

test('W100 B3 · 지도에서 부위 리그 메뉴를 열고 모형과 방향을 더한다', async () => {
  const f = await lnFixture('단계 더하기')
  try {
    await f.settings()
    await createCharacter(f.library.root, { name: '몸 없음', request: '새 캐릭터', gameId: null, viewpoint: 'top-down' })
    await f.run(async (page) => {
      await button(page, '몸 없음').click()
      const add = page.getByRole('dialog', { name: '단계 더하기' })
      await page.locator('[data-tab=joints]').click()
      await expect(add.getByRole('button', { name: '몸 틀 없이 부위 리그 더하기' })).toBeVisible()
      await add.getByRole('button', { name: '닫기' }).click()
      await page.locator('[data-tab=directions]').click()
      await expect(add.getByRole('button', { name: /방향 그림 더하기/ })).toBeVisible()
      await add.getByRole('button', { name: '닫기' }).click()
      const blocks = page.locator('[data-tab=blocks]')
      await blocks.click()
      await expect(add.getByRole('combobox', { name: '모형 몸 틀' })).toBeVisible()
      await add.getByRole('button', { name: '모형 단계 더하기' }).click()
      await expect(add).toHaveCount(0)
      await expect(blocks).toHaveAttribute('aria-current', 'step')
      await expect(blocks).not.toContainText('더하기')
      const directions = page.locator('[data-tab=directions]')
      await directions.click()
      await add.getByRole('button', { name: /방향 그림 더하기/ }).click()
      await expect(directions).toHaveAttribute('aria-current', 'step')
      await expect(page.locator('.ws-todo')).toContainText('방향')
    })
  } finally { await f.dispose() }
})

test('편집기를 복원하는 동안 고른 모형 몸 틀이 유지된다', async () => {
  const f = await lnFixture('복원 중 몸 틀', onboarding)
  try {
    const asset = await openAsset(f.library, await tolId(f.library))
    delete asset.meta.mannequin
    delete asset.meta.partRig
    delete asset.meta.bodyPlan
    await saveAssetMeta(asset)
    await f.run(async (page, app) => {
      await button(page, '톨').click()
      const map = page.locator('.ws-map')
      await map.locator('[data-tab=touch]').click()
      const loading = await pauseIpc(app, EDITOR_IPC.open, { all: true })
      const loadingFrame = page.locator('.ws').filter({ has: page.locator('.ed-open-note') })
      const add = page.getByRole('dialog', { name: '단계 더하기' })
      const body = add.getByRole('combobox', { name: '모형 몸 틀' })
      try {
        await button(page, '직접 칠하기').click()
        await loading.wait()
        await expect(page.getByText('작업본 읽는 중…', { exact: true })).toBeVisible()
        await loadingFrame.locator('[data-tab=blocks]').click()
        await body.locator('option').filter({ hasText: '네발짐승' }).waitFor({ state: 'attached' })
        await body.selectOption({ label: '네발짐승' })
        await expect(body.locator('option:checked')).toHaveText('네발짐승')
      } finally {
        await loading.resume()
      }
      await expect(page.locator('.ed-hit')).toBeVisible()
      await expect(body.locator('option:checked')).toHaveText('네발짐승')
      await add.getByRole('button', { name: '모형 단계 더하기' }).click()
      await expect.poll(async () => (await openAsset(f.library, asset.meta.assetId)).meta.bodyPlan?.id).toBe('quadruped')
    })
  } finally { await f.dispose() }
})

test('W100 B3 · 2D 그림과 PNG 한 장으로 시작한 캐릭터는 단계 화면을 유지한다', async () => {
  const f = await lnFixture('지도 예외')
  try {
    await f.settings()
    await createAsset(f.library, { name: '이차원', kind: 'character', method: 'paint' })
    const picture = blankImage(32, 32)
    for (let y = 8; y < 27; y++) for (let x = 11; x < 22; x++) setPixel(picture, x, y, blue)
    const path = join(f.dir, 'picture.png')
    await writeFile(path, encodePng(picture))
    await importPicture(f.library, path, { name: '한 장' })
    await f.run(async (page) => {
      for (const name of ['한 장', '이차원']) {
        await button(page, name).click()
        await expect(page.locator('.stage-title h1')).toBeVisible()
        await expect(page.locator('.ws-map')).toHaveCount(0)
        await backToLibrary(page)
      }
    })
  } finally {
    await f.dispose()
  }
})

test('W100 B3 · 이름과 검사 설정, 손질, 방향, 보내기를 한 틀에서 연다', async () => {
  const f = await lnFixture('지도 메뉴', onboarding)
  try {
    await f.settings()
    const { asset: sendable } = await createCharacter(f.library.root, { name: '보낼 캐릭터', request: '작은 캐릭터', gameId: null })
    const picture = blankImage(32, 32)
    for (let y = 8; y < 27; y++) for (let x = 11; x < 22; x++) setPixel(picture, x, y, blue)
    await seedTouch(sendable, picture, ['#14121a', blue])
    const touch = await new StageStore<PixelDocument>(sendable, TOUCH).readVersion(1)
    const pixel = new StageStore<PixelDocument>(sendable, PIXEL)
    await pixel.createDraft(touch.document, 'human', { inputs: [], startedFrom: null })
    await pixel.commitVersion('human')
    await f.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await button(page, '톨').click()
      const map = page.locator('.ws-map')
      await map.locator('[data-tab=touch]').click()
      await page.locator('.ws-character-name').click()
      await expect(page.getByRole('dialog', { name: '캐릭터 정보' })).toContainText('캐릭터 · 픽셀')
      await page.keyboard.press('Escape')
      await map.locator('[data-tab=pose]').click()
      await expect(button(page, '부위 검토 · AI ▾')).toBeVisible()
      await page.locator('.ws-status .ws-checks-btn').click()
      const checks = page.getByRole('dialog', { name: '검사 목록' })
      await checks.getByRole('button', { name: '검사 설정', exact: true }).press('Enter')
      const settings = page.getByRole('dialog', { name: '검사 설정' })
      await expect(settings).toContainText('외곽선')
      await settings.locator('.asset-checks > summary').click()
      const review = settings.getByRole('button', { name: /다른 모델의 검토 모두/ })
      await expect(review).toHaveAccessibleName('다른 모델의 검토 모두 끄기')
      await review.press('Space')
      await expect(review).toHaveAccessibleName('다른 모델의 검토 모두 켜기')
      await settings.getByRole('button', { name: '검사 목록', exact: true }).click()
      const row = page.getByRole('dialog', { name: '검사 목록' }).locator('.ws-check').first()
      // The list closes and the check's own card takes its place on the picture.
      await row.click()
      await expect(row).toBeHidden()
      await expect(page.getByRole('region', { name: '고른 부위' })).toBeVisible()
      await button(page, '부위 검토 · AI ▾').click()
      await expect(page.getByRole('dialog', { name: '부위 검토' }).locator('.stage-review-status')).toContainText('꺼 둠')
      await page.keyboard.press('Escape')
      await map.locator('[data-tab=touch]').click()
      await expect(page.locator('[data-workspace-touch]')).toBeVisible()
      await expect(page.locator('.ws-internal-stages')).toHaveCount(0)
      await expect(map).toBeVisible()
      const directions = map.locator('[data-tab=directions]')
      await directions.click()
      const add = page.getByRole('dialog', { name: '단계 더하기' })
      await expect(add.getByRole('button', { name: /방향 그림 더하기/ })).toBeDisabled()
      await expect(add.locator('#add-directions-why')).toContainText('옆모습 캐릭터')
      await add.getByRole('button', { name: '닫기' }).click()
      await map.locator('[data-tab=send]').click()
      const send = page.getByRole('region', { name: '게임에 보내기' })
      await expect(send.getByRole('region', { name: '보낼 것' })).toBeVisible()
      await expect(map).toBeVisible()
      await backToLibrary(page)
      await button(page, '보낼 캐릭터').click()
      await map.locator('[data-tab=send]').click()
      await expect(page.locator('.ws-next')).toHaveText('보내기')
      await page.locator('.ws-next').click()
      await expect(send.getByRole('region', { name: '보낸 묶음' })).toContainText('1번째 묶음')
      const bundle = JSON.parse(await readFile(join(f.bundleDir(sendable.meta.assetId), 'export.json'), 'utf8'))
      expect(bundle).toMatchObject({ name: '보낼 캐릭터', exportVersion: 1 })
    })
  } finally {
    await f.dispose()
  }
})

test('W100 B3 · 목표 메뉴에서 삭제 키를 막고 떠난 편집기의 저장 실패를 알린다', async () => {
  const f = await lnFixture('단계 이동 중 저장 실패', onboarding)
  try {
    const asset = await openAsset(f.library, await tolId(f.library))
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    await f.run(async (page, app) => {
      await button(page, '톨').click()
      const map = page.locator('.ws-map')
      await map.locator('[data-tab=touch]').click()
      await button(page, '직접 칠하기').click()
      const canvas = page.locator('.ed-hit')
      await expect(canvas).toBeVisible()
      await button(page, '사각형 선택').click()
      const box = (await canvas.boundingBox())!
      await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.1)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.9)
      await page.mouse.up()
      await expect(page.locator('.ed-region')).toBeVisible()
      const before = documentHash((await touch.readDraft()).document)
      const goal = map.getByRole('button', { name: '이 캐릭터의 목표 움직임까지', exact: true })
      await goal.click()
      const goalMenu = map.getByRole('menu')
      await expect(goalMenu).toBeVisible()
      await page.keyboard.press('Delete')
      await page.keyboard.press('Backspace')
      await expect(goalMenu).toBeVisible()
      expect(documentHash((await touch.readDraft()).document)).toBe(before)
      await page.keyboard.press('Escape')
      await expect(goalMenu).toHaveCount(0)
      const pending = await pauseIpc(app, 'editor:act', { before: true, error: '편집 저장 충돌 시험' })
      await page.keyboard.press('Delete')
      await pending.wait(3000)
      await map.getByRole('button', { name: '시안 끝', exact: true }).click()
      await expect(page.locator('[data-workspace-design]')).toBeVisible()
      await pending.resume()
      await expect(page.getByRole('status').filter({ hasText: '떠난 화면의 편집 저장 안 됨' })).toContainText('편집 저장 충돌 시험')
    })
  } finally {
    await f.dispose()
  }
})

test('W100 B3 · 앞선 디자인 판 열기를 취소하면 지운 곳과 되돌리기가 남는다', async () => {
  const f = await lnFixture('지우개 작업 보호')
  try {
    const { asset } = await createCharacter(f.library.root, { name: '지우개 시험', request: '작은 캐릭터', gameId: null })
    const target = { root: f.library.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const picture = blankImage(32, 32)
    for (let y = 8; y < 27; y++) for (let x = 11; x < 22; x++) setPixel(picture, x, y, blue)
    const [original, alternate] = await appendDesignCandidates(target, [{ bytes: encodePng(picture) }, { bytes: encodePng(picture) }])
    await confirmStage(target, (await pickCandidate(target, original.id)).draft!.documentHash)
    await pickCandidate(target, alternate.id)
    await f.run(async (page) => {
      await button(page, '지우개 시험').click()
      await page.locator('[data-tab=design]').click()
      await button(page, '지우개').click()
      const canvas = page.getByLabel('시안 2 지우개')
      const centerAlpha = () => canvas.evaluate((element: HTMLCanvasElement) => {
        const x = Math.floor(element.width / 2)
        const y = Math.floor(element.height / 2)
        return element.getContext('2d')!.getImageData(x, y, 1, 1).data[3]
      })
      await expect.poll(centerAlpha).toBe(255)
      const box = (await canvas.boundingBox())!
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      const undo = button(page, '되돌리기')
      const next = page.locator('.ws-next')
      await expect(undo).toBeEnabled()
      await expect.poll(centerAlpha).toBe(0)
      const tools = page.getByRole('toolbar', { name: '그림 도구' })
      await tools.getByRole('button', { name: /^판 ·/ }).click()
      let warning = ''
      page.once('dialog', async (dialog) => {
        warning = dialog.message()
        await dialog.dismiss()
      })
      await tools.getByRole('group', { name: '판', exact: true })
        .getByRole('button', { name: '디자인 1판', exact: true }).click()
      expect(warning).toContain('붓으로 고친 곳이 남아 있습니다')
      await expect(canvas).toBeVisible()
      await expect.poll(centerAlpha).toBe(0)
      await expect(next).toBeEnabled()
      await undo.click()
      await expect.poll(centerAlpha).toBe(255)
      await expect(undo).toBeDisabled()
      await expect(next).toHaveText('막힌 곳 보기')
    })
  } finally {
    await f.dispose()
  }
})

test('W100 B3 · 할 일에서 연 기본·방향별 걷기 편집기는 지도에서 해당 동작을 고른다', async () => {
  const f = await lnFixture('할 일에서 걷기 열기', onboarding)
  try {
    const asset = await openAsset(f.library, await tolId(f.library))
    const stageId = `motion-${asset.meta.motions['걷기']}`
    const walk = new StageStore<PixelDocument>(asset, stageId)
    const { document, origin } = await walk.readDraft()
    const settings = await readMotion(walk)
    const directionId = 'bdbf970d-e673-4b24-94c9-856b09464d35'
    const direction = new StageStore<PixelDocument>(asset, `motion-${directionId}`)
    await direction.createDraft(document, 'human', origin)
    await writeFile(settingsPath(direction), JSON.stringify({
      ...settings, request: { ...settings.request, name: '위쪽 걷기' }, dir: 'n', of: '걷기'
    }))
    asset.meta.motions['위쪽 걷기'] = directionId
    await saveAssetMeta(asset)
    const findings = [[walk, '기본 걷기 지적'], [direction, '위쪽 걷기 지적']] as const
    for (const [stage, issue] of findings) {
      await recordMotionReview(stage, documentHash(document), settings.source,
        'codex', `1번째 보기 · 확인\n- 1번 컷 · ${issue} (작은 문제)`, [])
    }
    await f.run(async (page) => {
      await button(page, '톨').click()
      const map = page.locator('.ws-map')
      for (const [stage, issue] of findings) {
        await map.locator('[data-tab=touch]').click()
        await page.locator('.ws-status .ws-checks-btn').click()
        const finding = page.getByRole('dialog', { name: '검사 목록' })
          .getByRole('region', { name: '할 일', exact: true }).locator('.todo-group').filter({ hasText: issue })
        await expect(finding).toBeAttached()
        const other = finding.locator('xpath=ancestor::details[contains(@class, "todo-other") and not(@open)]/summary')
        if (await other.count()) await other.click()
        const fold = finding.locator(':scope > details > summary')
        if (await fold.count()) await fold.click()
        await finding.getByRole('button', { name: '편집기에서 컷을 확인한 뒤 다시 검토', exact: true }).click()
        await expect(page.locator('.ed-hit')).toBeVisible()
        await expect(map.locator(`[data-tab="${stage.stageId}"]`)).toHaveAttribute('aria-current', 'step')
      }
    })
  } finally {
    await f.dispose()
  }
})

test('W100 B3 · 없는 부위 판을 가리킨 걷기 작업본만 열기 실패', async () => {
  const f = await lnFixture('앞 판이 없는 동작', onboarding)
  try {
    await f.settings()
    const asset = await openAsset(f.library, await tolId(f.library))
    const walk = new StageStore<PixelDocument>(asset, `motion-${asset.meta.motions['걷기']}`)
    const draft = await walk.readDraft()
    const source = draft.origin!.inputs[0]
    expect(source.stageId).toBe('06-parts')
    source.version = 9999
    await writeFile(join(walk.dir, 'draft.json'), JSON.stringify(draft))
    await f.run(async (page) => {
      await button(page, '톨').click()
      const map = page.locator('.ws-map')
      await map.locator('[data-tab^=motion-]').click()
      await expect(page.getByRole('alert').filter({ hasText: '걷기 작업본' })).toContainText(/9999|부위/)
      await map.locator('[data-tab=touch]').click()
      await expect(page.locator('[data-workspace-touch]')).toBeVisible()
      await expect(page.getByText(/걷기 작업본을 열지/)).toHaveCount(0)
      await map.locator('[data-tab=design]').click()
      await expect(page.locator('[data-workspace-design]')).toBeVisible()
    })
    expect((await walk.readDraft()).origin).toEqual(draft.origin)
  } finally {
    await f.dispose()
  }
})

test('K01a · 톨과 픽셀 없는 쿼터 두발의 일 화면, 동작 진입과 방향 이름', async () => {
  const f = await lnFixture('옛 캐릭터 왕복', onboarding)
  try {
    await f.settings()
    const quarter = await seedQuarter(f)
    await f.run(async (page) => {
      await button(page, '톨').click()
      await openTaskMotion(page)
      await button(page, '걷기').click()
      await expect(page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: '걷기', exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await toTaskScreen(page, '픽셀 손질')
      await expect(page.getByRole('banner')).toContainText('톨')
      await expect(button(page, '직접 칠하기')).toBeEnabled()
      await backToLibrary(page)

      await button(page, '쿼터 두발').click()
      await toTaskScreen(page, '픽셀 손질')
      await expect(page.getByRole('banner')).toContainText('쿼터 두발')
      const toTouch = button(page, '손질 단계 화면에서 이어 하기')
      await expectHitHeight(toTouch)
      await toTouch.click()
      await expect(page.locator('.stage-title h1')).toHaveText('손질')
      await expect(page.locator('.strip-box[title="부위(오른쪽 위)"]')).toContainText('오른쪽 위 부위')
      await expect(page.locator('.strip-box[title="부위(오른쪽 위)"]')).not.toContainText('08')
      await expect(page.locator('.strip-box[title="손질"]')).toContainText('1판 확정')
      await expect(page.getByRole('button', { name: '동작', exact: true })).toHaveCount(0)
      expect(await new StageStore(quarter, '06-parts').latestVersion()).toBeNull()
      await backToLibrary(page)

      await button(page, '톨').click()
      await toTaskScreen(page, '자세 확인')
      await expect(page.getByRole('banner')).toContainText('톨')
      expect(await new StageStore(quarter, PIXEL).latestVersion()).toBeNull()
    })
  } finally {
    await f.dispose()
  }
})

test('K01b · 픽셀 원본 없는 쿼터 두발의 손질 2판과 출처', async () => {
  const f = await lnFixture('옛 손질 판', onboarding)
  try {
    await f.settings()
    const quarter = await seedQuarter(f)
    const touch = new StageStore<PixelDocument>(quarter, TOUCH)
    const first = await touch.readVersion(1)
    const tol = new StageStore<PixelDocument>(await openAsset(f.library, await tolId(f.library)), TOUCH)
    const tolBefore = await tol.latestVersion()
    await f.run(async (page) => {
      await button(page, '쿼터 두발').click()
      await toTaskScreen(page, '픽셀 손질')
      await expect(button(page, '손질 단계 화면에서 이어 하기')).toBeEnabled()
      await button(page, '손질 단계 화면에서 이어 하기').click()
      await expect(page.locator('.stage-title h1')).toHaveText('손질')
      await button(page, '직접 고치기').click()
      await button(page, '연필').click()
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('편집기 그림이 없습니다')
      const zoom = box.width / first.document.width
      const x = box.x + 6.5 * zoom
      const y = box.y + 6.5 * zoom
      await page.mouse.move(x, y)
      await page.keyboard.press('p')
      await page.getByRole('group', { name: '마우스 옆 팔레트' }).getByRole('button', { name: blue, exact: true }).click()
      await page.mouse.click(x, y)
      const leave = button(page, '단계 화면으로')
      await expectHitHeight(leave)
      await leave.click()
      await button(page, '2판으로 확정').click()
      await expect(page.locator('.strip-box[title="손질"]')).toContainText('2판 확정')
      const second = await touch.readVersion(2)
      expect(second.inputs).toEqual([])
      const cells = (doc: PixelDocument) => layerGrid(doc, { blobs: quarter.blobs }, doc.layers[0], doc.frames[0].id)
      const before = await cells(first.document)
      const after = await cells(second.document)
      const n = 6 * before.width + 6
      expect(before.cells[n]).toBeNull()
      before.cells[n] = blue
      expect(after.cells).toEqual(before.cells)
      expect(await touch.readVersion(1)).toEqual(first)
      expect(await tol.latestVersion()).toEqual(tolBefore)
      await expect(page.locator('.stage-title h1')).toHaveText('모형')
      await expect(page.getByText('손질 2판에서 시작', { exact: false }).first()).toBeVisible()
      await toStageScreen(page, '손질')
      await expect(page.getByRole('button', { name: /^2판 앞 판을 직접 고침/ })).toBeVisible()
    })
  } finally {
    await f.dispose()
  }
})

test('K02 · 톨의 픽셀 결과를 받고 관절 결과를 버린 뒤 부위에서 복귀', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(120_000)
  const f = await lnFixture('지도 요청 상세 왕복', onboarding)
  try {
    await f.settings({ pythonPath })
    const asset = await openAsset(f.library, await tolId(f.library))
    const pixel = new StageStore<PixelDocument>(asset, PIXEL)
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    const pixelBefore = (await pixel.latestVersion())!
    const jointsBefore = await joints.latestVersion()
    const doc = (await pixel.readDraft()).document
    const layer = doc.layers.find((entry) => entry.kind === 'pixel')!
    const grid = await layerGrid(doc, { blobs: asset.blobs }, layer, doc.frames[0].id)
    const color = grid.cells[0] === null ? doc.palette[0] : null
    const change: CellsChange = { type: 'cells', layerId: layer.id, frameId: doc.frames[0].id,
      cells: [{ x: 0, y: 0, before: grid.cells[0], after: color }] }
    const edited = await pixel.saveEdit({
      author: 'human', reason: '픽셀 한 칸 고침', baseHash: documentHash(doc), changes: [change]
    })
    expect(edited).not.toBeNull()
    const handHash = documentHash((await pixel.readDraft()).document)
    expect(handHash).not.toBe(documentHash(doc))
    // W166: 게임 크기에 그린 디자인 2판에서만 다시 계산할 수 있다. 1판은 큰 시안이다.
    const design = { root: f.library.root, assetId: await tolId(f.library), stageId: DESIGN }
    const [drawn] = await appendDesignCandidates(design, [{ bytes: encodePng(await body(asset, doc)) }])
    await confirmStage(design, (await pickCandidate(design, drawn.id)).draft!.documentHash)
    const { upstream } = await openStage({ ...design, stageId: PIXEL })
    await chooseUpstream({ ...design, stageId: PIXEL }, upstream[0].key ?? upstream[0].stageId, 'keep')
    await f.run(async (page) => {
      await button(page, '톨').click()
      await toTaskScreen(page, '픽셀 손질')
      await button(page, '픽셀 다시 계산').click()
      await expect(page.locator('.ws-map')).toBeVisible()
      await expect(page.locator('.ws-internal-stages')).toHaveCount(0)
      await expect(page.locator('.stage-title h1')).toHaveText('픽셀')
      await expect(page.getByText('같은 규칙으로 다시 계산 · 결과를 받으면 작업본 변경')).toBeVisible()
      const version = page.getByRole('combobox', { name: '쓸 디자인 판' })
      const tooBig = page.getByText('그림 1254×1254px가 게임 크기 64×64px보다 큽니다. 「픽셀화」로 게임 크기에 새로 그려 주세요.')
      await version.selectOption('1')
      await expect(button(page, '픽셀 다시 계산')).toBeDisabled()
      await expect(tooBig.first()).toBeVisible()
      await version.selectOption('2')
      await expect(tooBig).toHaveCount(0)
      await button(page, '픽셀 다시 계산').click()
      await expect(button(page, '받기')).toBeEnabled({ timeout: 60_000 })
      expect(documentHash((await pixel.readDraft()).document)).toBe(handHash)
      await backToTaskScreen(page, '픽셀 손질')
      await expect(page.locator('.ws-next')).toHaveText('결과 보기')
      await page.locator('.ws-next').click()
      await expect(page.locator('.stage-title h1')).toHaveText('픽셀')
      await button(page, '받기').click()
      await expect(button(page, '받기')).toHaveCount(0)
      await expect(page.locator('.stage-title h1')).toHaveText('픽셀')
      expect(await pixel.latestVersion()).toEqual(pixelBefore)
      expect(documentHash((await pixel.readDraft()).document)).not.toBe(handHash)
      await backToTaskScreen(page, '픽셀 손질')

      const before = (await joints.readDraft()).document
      const rig = before.layers.find((entry) => entry.kind === 'rig-part' && entry.skeleton)!
      if (rig.kind !== 'rig-part' || !rig.skeleton) throw new Error('관절 리그 필요')
      const bone = rig.skeleton.bones[0]
      const after = { ...bone.pivot, x: bone.pivot.x === before.width - 1 ? bone.pivot.x - 1 : bone.pivot.x + 1 }
      expect(await joints.saveEdit({
        author: 'human', reason: '관절 한 칸 옮김', baseHash: documentHash(before),
        changes: setJoints(before, rig.id, { pivots: { [bone.id]: { before: bone.pivot, after } } })
      })).not.toBeNull()
      const initialJointsDraft = await joints.readDraft()
      expect(documentHash(initialJointsDraft.document)).not.toBe(documentHash(before))
      await page.locator('.ws-map [data-tab="joints"]').click()
      await button(page, '관절 다시 계산').click()
      await expect(page.locator('.ws-map')).toBeVisible()
      await expect(page.locator('.ws-internal-stages')).toHaveCount(0)
      await expect(page.locator('.stage-title h1')).toHaveText('관절')
      await expect(page.getByText('같은 규칙으로 다시 계산 · 결과를 받으면 작업본 변경')).toBeVisible()
      await button(page, '관절 다시 계산').click()
      await expect(button(page, '버리기')).toBeEnabled({ timeout: 60_000 })
      expect((await joints.readDraft()).document).toEqual(initialJointsDraft.document)
      await button(page, '버리기').click()
      await expect(button(page, '버리기')).toHaveCount(0)
      await expect(page.locator('.stage-title h1')).toHaveText('관절')
      expect(await joints.latestVersion()).toEqual(jointsBefore)
      expect((await joints.readDraft()).document).toEqual(initialJointsDraft.document)
      await page.locator('.ws-map [data-tab="pose"]').click()
      const touchTab = page.locator('.ws-map [data-tab="touch"]')
      await expectHitHeight(touchTab)
      await toTaskScreen(page, '픽셀 손질')
      await toTaskScreen(page, '자세 확인')
      await expect(page.getByRole('banner')).toContainText('톨')
    })
  } finally {
    await f.dispose()
  }
})

test('W211 · 톨의 파일이 한 번 바뀌면 단계 수만큼이 아니라 한 번만 다시 읽는다', async () => {
  const f = await lnFixture('바뀜 한 번', onboarding)
  try {
    const meta = join((await openAsset(f.library, await tolId(f.library))).dir, 'meta.json')
    await f.run(async (page, app) => {
      await button(page, '톨').click()
      await toTaskScreen(page, '픽셀 손질')
      await expect(button(page, '정리 후보')).toBeVisible()
      // The candidates just worked out are the last change of opening it.
      await page.waitForTimeout(1500)
      await app.evaluate(({ ipcMain }, channels) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const counts: Record<string, number> = {}
        for (const channel of channels) {
          const read = handlers.get(channel)!
          counts[channel] = 0
          handlers.set(channel, (...args) => { counts[channel]++; return read(...args) })
        }
        ipcMain.on('test:reads', (_event, tell: (counts: Record<string, number>) => void) => tell(counts))
      }, [CHARACTER_TASK_IPC.read, DESIGN_REDRAW_IPC.read])
      const reads = () => app.evaluate(({ ipcMain }) => {
        let counts: Record<string, number> = {}
        ipcMain.emit('test:reads', null, (now: Record<string, number>) => { counts = now })
        return counts
      })
      await writeFile(meta, await readFile(meta))
      await expect.poll(async () => (await reads())[DESIGN_REDRAW_IPC.read], { timeout: 8_000 }).toBeGreaterThan(0)
      await page.waitForTimeout(1000)
      // The map and the task screen each read the tasks; the asset line and the task each read the design state.
      const { [CHARACTER_TASK_IPC.read]: tasks, [DESIGN_REDRAW_IPC.read]: designs } = await reads()
      expect(tasks).toBeLessThanOrEqual(3)
      expect(designs).toBeLessThanOrEqual(4)
    })
  } finally {
    await f.dispose()
  }
})

test('K03 · 톨에서 정리 없이 넘기면 기존 손질 판을 보존하고 손질로 이동', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(120_000)
  const f = await lnFixture('정리에서 손질로', onboarding)
  try {
    await f.settings({ pythonPath })
    const asset = await openAsset(f.library, await tolId(f.library))
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    const clean = new StageStore<PixelDocument>(asset, CLEAN)
    const pixel = new StageStore<PixelDocument>(asset, PIXEL)
    const before = (await touch.latestVersion())!
    const cleanBefore = (await clean.latestVersion())!
    const base = (await pixel.latestVersion())!
    const versionFile = join(asset.dir, 'stages', TOUCH, 'versions', `v${before.version}.json`)
    const bytes = await readFile(versionFile)
    await f.run(async (page) => {
      await button(page, '톨').click()
      await toTaskScreen(page, '픽셀 손질')
      await button(page, '정리 후보').click()
      await page.getByRole('region', { name: '정리 후보 검토' }).getByRole('button', { name: '정리 다시 계산' }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('정리')
      await button(page, '정리 다시 계산').click()
      await expect(button(page, '받기')).toBeEnabled({ timeout: 60_000 })
      await button(page, '정리 없이 넘기기').click()
      await expect(page.locator('[data-workspace-touch]')).toBeVisible()
      await expect(page.locator('.ws-map [data-tab="touch"]')).toHaveAttribute('aria-current', 'step')
      // 톨's 정리 판 is already the 픽셀 판 as it is, so it stays (a new one: w66bFlow.test.ts).
      expect(cleanBefore.documentHash).toBe(base.documentHash)
      expect(cleanBefore.inputs).toEqual([versionRef(asset, base)])
      expect(await clean.latestVersion()).toEqual(cleanBefore)
      expect((await clean.readDraft()).origin?.pending).toBeUndefined()
      expect(await readFile(versionFile)).toEqual(bytes)
      expect(await touch.latestVersion()).toEqual(before)
    })
  } finally {
    await f.dispose()
  }
})
