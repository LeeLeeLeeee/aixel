import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { importPicture } from '../../src/core/importPicture'
import { createAsset, openAsset, saveAssetMeta } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { CLEAN, JOINTS, PIXEL, TOUCH, readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { versionRef } from '../../src/core/stages/state'
import { seedTouch } from '../fixtures/rigCharacter'
import { backToTaskScreen, openTaskMotion, toStageScreen, toTaskScreen } from './stageScreen'
import { backToLibrary, button, expectHitHeight, lnFixture, onboarding } from './w74LnFixture'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const tolId = '00723f12-9a8b-412b-bc1b-18983ca3c78c'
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

test('W100 B3 · 지도에서 부위 리그 메뉴를 열고 모형과 방향을 더한다', async () => {
  const f = await lnFixture('단계 더하기')
  try {
    await f.settings()
    const { asset } = await createCharacter(f.library.root, { name: '몸 없음', request: '새 캐릭터', gameId: null })
    const spec = await readCharacterSpec(asset)
    await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, view: 'top', camera: 'top-down' } })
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

test('W100 B3 · 이름과 검사 설정, 내부 단계, 방향, 보내기를 한 틀에서 연다', async () => {
  const f = await lnFixture('지도 메뉴', onboarding)
  try {
    await f.settings()
    await f.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await button(page, '톨').click()
      const map = page.locator('.ws-map')
      await map.locator('[data-tab=touch]').click()
      await page.locator('.ws-character-name').click()
      await expect(page.getByRole('dialog', { name: '캐릭터 정보' })).toContainText('캐릭터 · 픽셀')
      await page.keyboard.press('Escape')
      await page.locator('.ws-checks-btn').click()
      await button(page, '검사 설정').click()
      const settings = page.getByRole('dialog', { name: '검사 설정' })
      await expect(settings).toContainText('외곽선')
      await expect(settings).toContainText('검사')
      await page.keyboard.press('Escape')
      await toStageScreen(page, '손질')
      await toStageScreen(page, '픽셀')
      await expect(map).toBeVisible()
      const directions = map.locator('[data-tab=directions]')
      await directions.click()
      const add = page.getByRole('dialog', { name: '단계 더하기' })
      await expect(add.getByRole('button', { name: /방향 그림 더하기/ })).toBeDisabled()
      await expect(add.locator('#add-directions-why')).toContainText('옆모습 게임')
      await add.getByRole('button', { name: '닫기' }).click()
      await map.locator('[data-tab=send]').click()
      await expect(page.getByRole('table', { name: '보낼 판' })).toBeVisible()
      await expect(map).toBeVisible()
    })
  } finally {
    await f.dispose()
  }
})

test('W100 B3 · 없는 부위 판을 가리킨 걷기 작업본만 열기 실패', async () => {
  const f = await lnFixture('앞 판이 없는 동작', onboarding)
  try {
    await f.settings()
    const asset = await openAsset(f.library, tolId)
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
    const tol = new StageStore<PixelDocument>(await openAsset(f.library, tolId), TOUCH)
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
  const f = await lnFixture('옛 단계 결과 왕복', onboarding)
  try {
    await f.settings({ pythonPath })
    const asset = await openAsset(f.library, tolId)
    const pixel = new StageStore<PixelDocument>(asset, PIXEL)
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    const pixelBefore = await pixel.latestVersion()
    const jointsBefore = await joints.latestVersion()
    await f.run(async (page) => {
      await button(page, '톨').click()
      await toTaskScreen(page, '픽셀 손질')
      await toStageScreen(page, '픽셀')
      await button(page, '픽셀 다시 계산').click()
      await expect(button(page, '받기')).toBeEnabled({ timeout: 60_000 })
      await backToTaskScreen(page, '픽셀 손질')
      await expect(page.getByRole('status', { name: '확인 필요' })).toBeVisible()
      await button(page, '결과 보기 · 단계 화면').click()
      await expect(page.locator('.stage-title h1')).toHaveText('픽셀')
      await button(page, '받기').click()
      await expect(button(page, '받기')).toHaveCount(0)
      await expect(page.locator('.stage-title h1')).toHaveText('픽셀')
      expect(await pixel.latestVersion()).toEqual(pixelBefore)
      await backToTaskScreen(page, '픽셀 손질')

      await toTaskScreen(page, '자세 확인')
      await toStageScreen(page, '관절')
      const initialJointsDraft = await joints.readDraft()
      await button(page, '관절 다시 계산').click()
      await expect(button(page, '버리기')).toBeEnabled({ timeout: 60_000 })
      await button(page, '버리기').click()
      await expect(button(page, '버리기')).toHaveCount(0)
      await expect(page.locator('.stage-title h1')).toHaveText('관절')
      expect(await joints.latestVersion()).toEqual(jointsBefore)
      expect((await joints.readDraft()).document).toEqual(initialJointsDraft.document)
      await toStageScreen(page, '부위')
      await expectHitHeight(button(page, '픽셀 손질로 돌아가기'))
      await backToTaskScreen(page, '픽셀 손질')
      await toTaskScreen(page, '자세 확인')
      await expect(page.getByRole('banner')).toContainText('톨')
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
    const asset = await openAsset(f.library, tolId)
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
      await toStageScreen(page, '정리')
      await button(page, '정리 다시 계산').click()
      await expect(button(page, '받기')).toBeEnabled({ timeout: 60_000 })
      await button(page, '정리 없이 넘기기').click()
      await expect(page.locator('.stage-title h1')).toHaveText('손질')
      await expect(page.getByText(`정리 ${cleanBefore.version + 1}판 확정`, { exact: true })).toBeVisible()
      const skipped = await clean.readVersion(cleanBefore.version + 1)
      expect(skipped.inputs).toEqual([versionRef(asset, base)])
      expect(skipped.documentHash).toBe(base.documentHash)
      expect(await readFile(versionFile)).toEqual(bytes)
      expect(await touch.latestVersion()).toEqual(before)
    })
  } finally {
    await f.dispose()
  }
})
