import { expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { listAssetIds, libraryPaths } from '../../src/core/library'
import { importPictureSet } from '../../src/core/methods/pictureSet/import'
import { PICTURE_SET_STAGE } from '../../src/core/methods/pictureSet'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { readAssetInputs } from '../../src/core/stages/assetInputs'
import { readCharacterSpec } from '../../src/core/stages/character'
import { readCandidates } from '../../src/core/stages/state'
import { DIRECTION_WORDS } from '../../src/shared/rig'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import type { PictureSet } from '../../src/shared/assetInputs'
import type { AixelRunsApi } from '../../src/shared/runs'
import { openNewAsset } from './newAsset'
import { waitForTaskScreen } from './stageScreen'
import { backToLibrary, button, chooseFile, expectHitHeight, lnFixture, rows } from './w74LnFixture'

const more = (page: Page) => page.locator('.new-screen .new-more > summary')
const settings = (page: Page) => page.locator('#new-create-settings > summary')
const make = (page: Page) => button(page, /^(에셋 만들기|시안 요청 · AI$)/)
const request = (page: Page) => page.locator('#new-request')
const namedRow = (page: Page, name: string) => rows(page).filter({ has: button(page, name) })
const workspacePicture = (page: Page) => page.getByRole('region', { name: '그림', exact: true })
const designChoices = (page: Page) => workspacePicture(page).getByRole('button', { name: /^시안 \d+$/ })

test('N01 캐릭터 키와 몸 틀, 아이템, 소품의 입력과 취소', async () => {
  const fixture = await lnFixture('종류별 양식')
  try {
    await writeFile(join(libraryPaths.profiles(fixture.library.root), 'quarter.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'quarter', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48,
      tileSize: { width: 24, height: 32 }, palette: null, style: null, characters: [], items: []
    }))
    await fixture.run(async (page, app) => {
      await openNewAsset(page)
      const form = page.locator('.new-screen')
      await request(page).fill('초록 경비병')
      await expect(make(page)).toBeInViewport({ ratio: 1 })
      await expectHitHeight(make(page))
      const footer = await make(page).boundingBox()
      const bodies = page.getByRole('group', { name: '몸 틀 모양' })
      await expect(bodies.getByRole('button')).toHaveCount(5)
      await expect(button(page, '팔 벌리기')).toHaveAttribute('aria-pressed', 'true')
      await expect(form.locator('[data-tab="stand"]')).toHaveAttribute('data-status', '필요')
      await form.locator('[data-tab="joints"]').click()
      await expect(form.locator('.ws-todo')).toContainText('캐릭터를 만든 뒤')
      await button(page, '서 있기만').click()
      await expect(form.getByLabel('이 캐릭터의 목표')).toHaveValue('stand')
      await expect(button(page, '팔 내리기')).toHaveAttribute('aria-pressed', 'true')
      await expect(form.locator('[data-tab="stand"]')).toHaveAttribute('data-status', '해당 없음')
      await button(page, '팔 내리기').click()
      await form.getByLabel('이 캐릭터의 목표').selectOption('move')
      await expect(button(page, '팔 내리기')).toHaveAttribute('aria-pressed', 'true')
      await bodies.getByRole('button', { name: '직접 설명' }).click()
      await expect(form).toContainText('모형 단계에는 몸 틀이 필요')
      await expect(button(page, '팔 벌리기')).toHaveCount(0)
      await button(page, '사람형 (두발)').click()
      await expect(button(page, '움직임까지')).toHaveAttribute('aria-pressed', 'true')
      await expect(form.locator('.s01-preview').getByRole('img')).toBeVisible()
      await settings(page).click()
      await more(page).click()
      await page.locator('#new-name').fill('키 시험')
      await page.getByLabel('이 캐릭터만 키 따로 정하기').check()
      const height = page.getByLabel('캐릭터 키 (px)', { exact: true })
      await height.fill('99999')
      await expect(make(page)).toBeDisabled()
      await expect(form).toContainText(/8.{0,4}512/)
      await height.fill('56')
      await expect(page.getByLabel('캐릭터 키 (칸)')).toHaveValue('1.75')
      await page.getByRole('button', { name: '2×2칸', exact: true }).click()
      const width = page.getByLabel('캔버스 가로 (px)')
      const widthCells = page.getByLabel('캔버스 가로 (칸)')
      await expect(width).toHaveValue('48')
      await width.fill('36')
      await expect(widthCells).toHaveValue('1.5')
      await widthCells.fill('2.5')
      await expect(width).toHaveValue('60')
      await page.getByLabel('캔버스 세로 (칸)').fill('2.5')
      await expect(page.getByLabel('캔버스 세로 (px)')).toHaveValue('80')
      await expect(form.locator('[data-size-grid="game"]')).toBeVisible()
      await expect(make(page)).toBeEnabled()
      expect(await make(page).boundingBox()).toEqual(footer)
      await button(page, '3D').click()
      await expect(button(page, 'GLB 파일 고르기')).toBeVisible()
      await expect(page.getByRole('group', { name: '몸 틀 모양' })).toBeHidden()
      await button(page, '픽셀').click()

      await button(page, '아이템').click()
      await expect(form.getByText('캔버스 크기', { exact: true })).toBeVisible()
      await expect(form.getByText('긴 변 최대 30px · 가로 1.25칸 · 세로 0.9375칸')).toBeVisible()
      const held = page.getByLabel('들 캐릭터')
      await button(page, '손에 듦 (칼, 횃불)').click()
      await expect(held).toBeEnabled()
      await button(page, '들지 않음 (물약, 열쇠)').click()
      await expect(held).toBeDisabled()
      await expect(height).toBeHidden()
      await button(page, '소품').click()
      await expect(held).toBeHidden()
      await page.getByLabel('가로 칸').fill('3')
      await expect(page.getByLabel(/방 출구 문틀/)).toBeDisabled()
      await expect(form).toContainText('바닥 1×1칸일 때만')
      await button(page, '따뜻한 색').click()
      await page.getByLabel('빛 범위').selectOption({ label: '넓게' })
      await page.getByLabel('가로 칸').fill('1')
      await page.getByLabel('세로 칸').fill('1')
      await page.getByLabel(/방 출구 문틀/).check()
      const cancel = button(page, '그만두기')
      const initialScale = await page.evaluate(() => window.devicePixelRatio)
      const appWindow = await app.browserWindow(page)
      await appWindow.evaluate((browserWindow) => browserWindow.webContents.setZoomFactor(1.25))
      await expect.poll(() => page.evaluate(() => globalThis.devicePixelRatio)).toBeCloseTo(initialScale * 1.25)
      await expect(cancel).toBeInViewport({ ratio: 1 })
      await expect(make(page)).toBeInViewport({ ratio: 1 })
      await page.getByLabel(/방 출구 문틀/).press('Tab')
      for (const label of ['문틀 방향', '문틀 상태', '문틀 벌 이름']) {
        await expect(page.getByLabel(label)).toBeFocused()
        await page.keyboard.press('Tab')
      }
      await expect(button(page, '하나만')).toBeFocused()
      for (let step = 0; step < 12 && await cancel.evaluate((node) => node !== document.activeElement); step++) {
        await page.keyboard.press('Tab')
      }
      await expect(cancel).toBeFocused()
      await cancel.press('Enter')
      await expect(page.locator('.lib-main')).toBeVisible()
      await expect(rows(page)).toHaveCount(0)
      expect(await listAssetIds(fixture.library)).toEqual([])
    }, 900)
  } finally {
    await fixture.dispose()
  }
})

test('W75 예시 몸 틀을 새 에셋에서 고르고 바로 만든다', async () => {
  const fixture = await lnFixture('예시 몸 틀')
  try {
    await fixture.run(async (page) => {
      await openNewAsset(page)
      await page.getByRole('group', { name: '몸 틀 모양' }).getByRole('button', { name: '직접 설명' }).click()
      for (const [label, feature] of [['용', '날개'], ['고릴라', '긴 팔'], ['고래', '꼬리지느러미'], ['물개', '앞지느러미']]) {
        const choice = button(page, `${label} (예시)`)
        const preview = choice.getByRole('img')
        await expect(preview).toBeVisible()
        await expect.poll(() => preview.evaluate((canvas: HTMLCanvasElement) => {
          const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data
          return pixels?.some((value, index) => index % 4 === 3 && value > 0) ?? false
        })).toBe(true)
        await choice.click()
        await expect(page.locator('#new-part-rig-hint')).toContainText(feature)
        await expect(page.getByText('모형 단계를 넣습니다.')).toBeVisible()
      }
      await request(page).fill('바닷가 물개')
      await expect(page.locator('#new-name')).toHaveAttribute('placeholder', '비우면 「물개 1」로 지음')
      await make(page).click()
      await expect.poll(async () => (await listAssetIds(fixture.library)).length).toBe(1)
      const [id] = await listAssetIds(fixture.library)
      const asset = await openAsset(fixture.library, id)
      expect(asset.meta).toMatchObject({ name: '물개 1', mannequin: true, partRig: 'custom', bodyPlan: { id: 'seal', version: 1 } })
      await backToLibrary(page)
      await openNewAsset(page)
      await page.getByRole('group', { name: '몸 틀 모양' }).getByRole('button', { name: '직접 설명' }).click()
      await button(page, '물개 (예시)').click()
      await request(page).fill('바위 위에 누운 물개')
      await expect(page.locator('#new-name')).toHaveAttribute('placeholder', '비우면 「물개 2」로 지음')
      await button(page, '여러 개 한꺼번에').click()
      await fillBatch(page, 1, '', '바위 위에 누운 물개')
      await fillBatch(page, 2, '물개 2', '물속에 있는 물개')
      await button(page, '줄 더하기').click()
      await fillBatch(page, 3, '', '해변에 있는 물개')
      await expect(page.getByLabel('1번째 이름')).toHaveAttribute('placeholder', '자동: 물개 3')
      await expect(page.getByLabel('3번째 이름')).toHaveAttribute('placeholder', '자동: 물개 4')
    }, 900)
  } finally {
    await fixture.dispose()
  }
})

test('W82 I4 · 몸 틀에 키 배수가 있어도 직접 입력한 크기로 만든다', async () => {
  const fixture = await lnFixture('직접 정한 캐릭터 크기')
  try {
    const { library } = fixture
    await writeFile(join(libraryPaths.profiles(library.root), 'side.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'side', name: '옆모습 게임', version: 1, view: 'side', referenceHeight: 48,
      tileSize: { width: 32, height: 32 }, palette: null, style: null, characters: [], items: []
    }))
    const id = await startBodyPlan(library, { example: 'gorilla' }, '큰 고릴라')
    const { hash } = await actBodyPlan(library, id, { type: 'edit', hash: (await openBodyPlan(library, id)).hash,
      edit: { type: 'gameSize', size: { measure: 'height', times: 1.5 } } })
    await actBodyPlan(library, id, { type: 'confirm', hash })
    await fixture.run(async (page) => {
      await openNewAsset(page)
      await settings(page).click()
      await page.getByLabel('게임 프로필').selectOption('side')
      await page.getByRole('group', { name: '몸 틀 모양' }).getByRole('button', { name: '직접 설명' }).click()
      await button(page, '큰 고릴라 1판 (라이브러리)').click()
      await more(page).click()
      await expect(page.getByRole('group', { name: '게임 크기' })).toContainText('72칸')
      await request(page).fill('회색 고릴라')
      await page.getByLabel('이 캐릭터만 키 따로 정하기').check()
      await page.getByLabel('캔버스 가로 (px)').fill('64')
      await page.getByLabel('캔버스 세로 (px)').fill('64')
      await page.getByLabel('캐릭터 키 (px)').fill('40')
      await expect(more(page)).toContainText('키 40px · 캔버스 64×64px')
      await expect(page.getByRole('group', { name: '게임 크기' })).toBeHidden()
      await make(page).click()
      await expect.poll(async () => (await listAssetIds(library)).length).toBe(1)
      const [assetId] = await listAssetIds(library)
      const { defaults } = await readCharacterSpec(await openAsset(library, assetId))
      expect(defaults).toMatchObject({ canvas: { width: 64, height: 64 }, characterHeight: 40, personSize: true })
      expect(defaults.bodySize).toBeUndefined()
    }, 900)
  } finally {
    await fixture.dispose()
  }
})

test('N02 재질, 흐르는 물 타일셋, 벽 세트의 전용 입력과 취소', async () => {
  const fixture = await lnFixture('재질과 벽')
  try {
    await fixture.run(async (page) => {
      await openNewAsset(page)
      await button(page, '재질').click()
      await expect(page.getByLabel('반복 방향')).toBeVisible()
      await page.getByRole('group', { name: '한 칸 크기' }).getByRole('button', { name: '32px', exact: true }).click()
      await expect(page.getByRole('group', { name: '한 칸 크기' })).toContainText('한 칸 32×32px')
      await button(page, '타일셋').click()
      await expect(page.getByLabel('반복 방향')).toBeHidden()
      await page.getByLabel('타일 구성').selectOption('16')
      await page.getByLabel('위 재질 설명').fill('회색 돌')
      await page.getByLabel('아래쪽', { exact: true }).selectOption('material')
      await page.getByLabel('아래 재질 설명').fill('물')
      const motion = page.getByRole('group', { name: '움직임' })
      const still = motion.getByRole('button', { name: '없음' })
      const flowing = motion.getByRole('button', { name: '흐르는 물' })
      await expectHitHeight(still)
      await expectHitHeight(flowing)
      await expect(still.getByText('선택')).toBeVisible()
      await flowing.click()
      await expect(flowing).toHaveAttribute('aria-pressed', 'true')
      await expect(still).toHaveAttribute('aria-pressed', 'false')
      await expect(flowing.getByText('선택')).toBeVisible()
      await expect(still.getByText('선택')).toBeHidden()
      await button(page, '벽 세트').click()
      await expect(button(page, '흐르는 물')).toBeHidden()
      await button(page, '기존 조각').click()
      await page.getByLabel('높이 (칸)').selectOption('4')
      await page.getByLabel('조각 수').selectOption('10')
      await expect(page.getByLabel('높이 (칸)')).toHaveValue('4')
      await expect(page.getByLabel('조각 수')).toHaveValue('10')
      await expect(page.getByLabel('견본 방의 캐릭터')).toBeVisible()
      await button(page, '그만두기').click()
      await expect(page.locator('.lib-main')).toBeVisible()
      expect(await listAssetIds(fixture.library)).toEqual([])
    })
  } finally {
    await fixture.dispose()
  }
})

test('게임 프로필 읽기 오류의 원인을 펼쳐 보고 복구 뒤 다시 읽는다', async () => {
  const fixture = await lnFixture('게임 프로필 읽기 오류')
  try {
    const invalid = join(libraryPaths.profiles(fixture.library.root), 'broken.json')
    await writeFile(invalid, '{')
    await fixture.run(async (page) => {
      await openNewAsset(page)
      await settings(page).click()
      const common = page.getByRole('region', { name: '공통 설정' })
      const error = common.getByText('게임 프로필 읽기 실패')
      const detail = page.locator('.new-profile-error')
      await expect(error).toBeVisible()
      await expect(detail.locator('p')).toBeHidden()
      await detail.getByText('오류 상세').click()
      await expect(detail.locator('p')).toContainText(/JSON/)
      await rm(invalid)
      await common.getByRole('button', { name: '다시 시도', exact: true }).click()
      await expect(error).toBeHidden()
      await expect(page.getByLabel('게임 프로필')).toHaveValue('')
    })
  } finally {
    await fixture.dispose()
  }
})

async function pictureFiles(dir: string, baseDirection: 'sw' | 'ne' = 'sw') {
  const folder = join(dir, '갈래 그림')
  await mkdir(folder)
  const ids = ['se', 'sw', 'nw', 'ne']
  const png = (x: number, y: number) => {
    const image = blankImage(32, 32)
    setPixel(image, x, y, '#6031aa')
    return encodePng(image)
  }
  const single = join(dir, '한 장.png')
  await writeFile(single, png(8, 9))
  const directions = await Promise.all(ids.map(async (id, i) => ({
    id, frames: await Promise.all([0, 1, 2].map(async (frame) => {
      const file = id + '-' + frame + '.png'
      await writeFile(join(folder, file), png(i + 3, frame + 3))
      return { file, durationMs: 100 + frame * 20 }
    }))
  })))
  await writeFile(join(folder, 'set.json'), JSON.stringify({
    schemaVersion: 1, view: 'quarter', baseDirection, anchor: null, loop: true, directions
  }))
  return { single, folder }
}

test('N03a PNG와 네 방향 12컷을 가져와 확정하고 다시 열기', async () => {
  const fixture = await lnFixture('가져오기')
  try {
    const files = await pictureFiles(fixture.dir)
    await fixture.run(async (page, app) => {
      for (const [path, name, picker, counts, base] of [
        [files.single, '한 장', 'PNG 한 장 고르기', [1], 'single'],
        [files.folder, '갈래 그림', '그림 세트 폴더 고르기', [3, 3, 3, 3], 'sw']
      ] as const) {
        await test.step(name, async () => {
          await chooseFile(app, path)
          await openNewAsset(page)
          await button(page, '내 그림 가져오기').click()
          await button(page, picker).click()
          await expect(page.locator('.new-screen')).toContainText(path.split('/').at(-1)!)
          await button(page, '그림 세트 가져오기').click()
          await expect(page.locator('.stage-title h1')).toBeVisible()
          await expect(page.locator('.pic-area img').first()).toBeVisible()
          const cuts = counts.reduce<number>((total, count) => total + count, 0)
          const importStatus = page.locator('.stage-side').getByRole('status').filter({ hasText: /^가져온 그림 · / })
          await expect(importStatus).toHaveText(`가져온 그림 · 방향 ${counts.length} · 컷 ${cuts}장`)
          if (name === '한 장') {
            if (process.env.W102_SHOTS) await page.screenshot({ path: join(process.env.W102_SHOTS, 'picture-set-draft.png') })
            await app.evaluate(({ dialog }) => {
              dialog.showOpenDialog = async () => { throw new Error('교체를 거절한 뒤 파일 선택 창을 열었습니다') }
            })
            for (const replacement of ['PNG 고르기', '폴더 고르기']) {
              const asking = page.waitForEvent('dialog')
              const clicking = button(page, replacement).click()
              const dialog = await asking
              expect(dialog.type()).toBe('confirm')
              expect(dialog.message()).toContain('작업본의 그림을 바꿀까요?')
              await dialog.dismiss()
              await clicking
              await expect(importStatus).toHaveText('가져온 그림 · 방향 1 · 컷 1장')
            }
            await chooseFile(app, files.folder)
            page.once('dialog', (dialog) => void dialog.accept())
            await button(page, '폴더 고르기').click()
            await expect(importStatus).toHaveText('가져온 그림 · 방향 4 · 컷 12장')
            await chooseFile(app, files.single)
            page.once('dialog', (dialog) => void dialog.accept())
            await button(page, 'PNG 고르기').click()
            await expect(importStatus).toHaveText('가져온 그림 · 방향 1 · 컷 1장')
          }
          const confirm = button(page, /1판.*확정|확정.*1판/)
          await expect(confirm).toBeEnabled()
          await confirm.click()
          const asset = await assetByName(fixture.library, name)
          const store = new StageStore<PictureSet>(asset, PICTURE_SET_STAGE)
          await expect.poll(() => store.listVersions()).toEqual([1])
          const { document } = await store.readVersion(1)
          expect(document.canvas).toEqual({ width: 32, height: 32 })
          expect(document.directions.map(({ frames }) => frames.length)).toEqual(counts)
          expect(document.baseDirection).toBe(base)
          const first = document.directions.find(({ id }) => id === base)!.frames[0].blob
          const preview = 'data:image/png;base64,' + (await asset.blobs.get(first)).toString('base64')
          await backToLibrary(page)
          await button(page, name).click()
          await expect(page.locator('.stage-title h1')).toHaveText('가져오기')
          await expect(page.locator('.pic-area img').first()).toHaveAttribute('src', preview)
          await backToLibrary(page)
        })
      }
    })
  } finally {
    await fixture.dispose()
  }
})

async function assetByName(lib: Parameters<typeof listAssetIds>[0], name: string) {
  const found = (await Promise.all((await listAssetIds(lib)).map((id) => openAsset(lib, id)))).find((asset) => asset.meta.name === name)
  if (!found) throw new Error('에셋을 찾을 수 없습니다. ' + name)
  return found
}

async function expectDesignFrom(page: Page, lib: Parameters<typeof listAssetIds>[0], name: string, assetId: string, stageId: string, direction: string, frame: number, blob: string) {
  await waitForTaskScreen(page, '디자인 고르기')
  await expect(designChoices(page)).toHaveCount(1)
  const asset = await assetByName(lib, name)
  await expect.poll(async () => (await readCandidates(asset)).map((candidate) => candidate.blob)).toEqual([blob])
  expect(await readAssetInputs(asset)).toMatchObject([{ slot: 'design', version: { assetId, stageId, version: 1 }, pick: { design: { direction, frame } } }])
}

test('N03b 확정 PNG와 세트의 선택 컷으로 빈 요청과 글 있는 요청 시작', async () => {
  const fixture = await lnFixture('선택 컷')
  try {
    await fixture.settings()
    const { single, folder } = await pictureFiles(fixture.dir)
    const alternateDir = join(fixture.dir, '다른 기준 방향')
    await mkdir(alternateDir)
    const alternate = await pictureFiles(alternateDir, 'ne')
    const inputs = await Promise.all([[single, '단일'], [folder, '남서 기준'], [alternate.folder, '북동 기준']].map(async ([path, name]) => {
      const asset = await importPictureSet(fixture.library, path, { name, kind: 'character' })
      return { asset, version: await new StageStore<PictureSet>(asset, PICTURE_SET_STAGE).commitVersion('human') }
    }))
    await fixture.run(async (page) => {
      for (const { asset, version } of inputs) {
        for (const words of ['', '선택한 그림을 그대로 사용']) {
          const name = asset.meta.name + (words ? ' 요청 있음' : ' 요청 공란')
          await test.step(name, async () => {
            const direction = version.document.baseDirection
            const frame = direction === 'single' ? 0 : 1
            const frames = version.document.directions.find(({ id }) => id === direction)!.frames
            const png = async (cut: number) => `data:image/png;base64,${(await asset.blobs.get(frames[cut].blob)).toString('base64')}`
            await openNewAsset(page)
            await button(page, '픽셀').click()
            await page.locator('#new-name').fill(name)
            await page.getByLabel('시작할 그림', { exact: true }).selectOption({ label: asset.meta.name + ' · 1판' })
            const preview = page.getByAltText('시작할 그림 미리 보기')
            await expect(preview).toHaveAttribute('src', await png(0))
            const directionName = direction === 'single' ? '한 방향' : DIRECTION_WORDS[direction]
            await page.getByLabel(`시안으로 넣을 컷 · ${directionName}`).selectOption(String(frame))
            await expect(preview).toHaveAttribute('src', await png(frame))
            const blob = frames[frame].blob.hash
            await request(page).fill(words)
            await expect(make(page)).toBeEnabled()
            await make(page).click()
            await expectDesignFrom(page, fixture.library, name, asset.meta.assetId, PICTURE_SET_STAGE, direction, frame, blob)
            await backToLibrary(page)
            await button(page, name).click()
            await expectDesignFrom(page, fixture.library, name, asset.meta.assetId, PICTURE_SET_STAGE, direction, frame, blob)
            await backToLibrary(page)
            expect(await fixture.calls()).toEqual([])
          })
        }
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('N04 GLB의 렌더 판에서 고른 방향을 새 픽셀 캐릭터로 보낸다', async () => {
  const fixture = await lnFixture('GLB 렌더 인계')
  try {
    await fixture.settings()
    await fixture.run(async (page, app) => {
      const glb = resolve('tests/fixtures/m9-3d/Kenney-character-a.glb')
      await chooseFile(app, glb)
      await openNewAsset(page)
      await button(page, '3D').click()
      await button(page, 'GLB 파일 고르기').click()
      await expect(page.getByText('Kenney-character-a.glb', { exact: true })).toBeVisible()
      await expect(button(page, 'GLB 가져오기')).toBeInViewport({ ratio: 1 })
      const footer = await button(page, 'GLB 가져오기').boundingBox()
      await more(page).click()
      await expect(page.locator('#new-3d-view')).toHaveCSS('color-scheme', 'dark')
      await page.locator('#new-3d-view').selectOption('quarter')
      await page.locator('#new-3d-view').selectOption('top-down')
      await page.locator('#new-3d-base').selectOption('e')
      expect(await button(page, 'GLB 가져오기').boundingBox()).toEqual(footer)
      await button(page, 'GLB 가져오기').click()
      await expect(page.locator('.stage-title h1')).toHaveText('모델')
      const model = await assetByName(fixture.library, 'Kenney-character-a')
      const modelStage = new StageStore<SceneDocument>(model, SCENE_STAGES.model)
      const shortcut = button(page, '기본값으로 렌더까지')
      await button(page, '3D 모델 편집').click()
      await button(page, '바닥 기준점 X').press('ArrowRight')
      await expect.poll(async () => (await modelStage.readDraft()).history.done.length).toBe(1)
      await button(page, '단계 화면으로').click()
      await shortcut.click()
      await expect(page.locator('.stage-title h1')).toHaveText('모델')
      await expect(page.locator('.stage-message')).toHaveText('기본값 진행 멈춤 · 고친 모델 있음 · 확인 후 확정')
      expect(await modelStage.listVersions()).toEqual([])
      await button(page, '3D 모델 편집').click()
      await button(page, '되돌리기').click()
      await expect.poll(async () => (await modelStage.readDraft()).history.done.length).toBe(0)
      await button(page, '단계 화면으로').click()
      await shortcut.click()
      await expect(button(page, '받기')).toBeEnabled({ timeout: 30_000 })
      await button(page, '받기').click()
      await button(page, '1판으로 확정').click()
      await expect(page.locator('.ws-state')).toHaveText('1판 확정')
      const render = new StageStore<SceneDocument>(model, SCENE_STAGES.render)
      const version = await render.readVersion(1)
      const settings = button(page, '렌더 설정')
      await settings.click()
      const input = page.getByLabel('입력 판')
      await expect(input).toBeVisible()
      await expect(input).toHaveCSS('color-scheme', 'dark')
      await settings.click()
      await page.getByRole('group', { name: '방향', exact: true }).getByRole('button', { name: '서', exact: true }).click()
      const picture = workspacePicture(page)
      await expect(picture.locator('.pic-tag')).toContainText('서 · 컷 1/1')
      const src = await picture.locator('.pic img').getAttribute('src')
      for (const id of [SCENE_STAGES.model, SCENE_STAGES.materials, SCENE_STAGES.camera]) {
        expect(await new StageStore(model, id).listVersions()).toEqual([1])
      }
      expect(version.document).toMatchObject({
        renderSettings: {
          canvas: { width: 128, height: 128 }, margin: { top: 4, right: 4, bottom: 4, left: 4 },
          anchor: { x: 64, y: 100 }
        },
        camera: { view: 'top-down', baseDirection: 'e' },
        render: { pictureSet: { baseDirection: 'e' } }
      })
      for (const value of Object.values(version.document.model.ground)) expect(value).toBeCloseTo(0, 5)
      await button(page, '픽셀 캐릭터 만들기').click()
      await expect(page.getByAltText('고른 렌더 그림')).toHaveAttribute('src', src!)
      await expect(request(page)).toHaveValue('')
      await expect(request(page)).toHaveCSS('color-scheme', 'dark')
      await make(page).click()
      await waitForTaskScreen(page, '디자인 고르기')
      const pixel = await assetByName(fixture.library, 'Kenney-character-a 픽셀')
      const [candidate] = await readCandidates(pixel)
      await expect(designChoices(page)).toHaveCount(1)
      expect(await pixel.blobs.get({ hash: candidate.blob, ext: 'png' })).toEqual(Buffer.from(src!.split(',')[1], 'base64'))
      expect((await readCharacterSpec(pixel)).request).toBe('')
      expect(await readAssetInputs(pixel)).toMatchObject([{
        slot: 'design',
        version: { assetId: model.meta.assetId, stageId: SCENE_STAGES.render, version: 1, hash: version.documentHash },
        pick: { design: { direction: 'w', frame: 0 } }
      }])
      expect(await fixture.calls()).toEqual([])
    })
  } finally {
    await fixture.dispose()
  }
})

async function startBatch(page: Page) {
  await openNewAsset(page)
  await button(page, /여러 개 한꺼번에/).click()
}

async function fillBatch(page: Page, n: number, name: string, words: string) {
  await page.getByLabel(n + '번째 이름', { exact: true }).fill(name)
  await page.getByLabel(n + '번째 요청 글', { exact: true }).fill(words)
}

const batchSubmit = (page: Page) => button(page, /^\d+개 만들기/)

async function assetRuns(page: Page, asset: Awaited<ReturnType<typeof assetByName>>) {
  return page.evaluate(({ root, id }) => {
    const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
    return aixelRuns.assetRuns(root, id)
  }, { root: asset.lib.root, id: asset.meta.assetId })
}

test('N05 여러 줄 요청의 오류, 빈 줄 제외, 실행 두 건의 연결', async () => {
  const fixture = await lnFixture('여러 줄')
  try {
    const hold = join(fixture.dir, 'submit-done')
    await fixture.ai.setPlan({ holdFile: hold })
    await fixture.run(async (page) => {
      try {
        await startBatch(page)
        await fillBatch(page, 1, '빨강 기사', '빨간 망토')
        await fillBatch(page, 2, '빨강 기사', '파란 망토')
        await expect(page.locator('.new-screen')).toContainText('1, 2번 줄 · 이름 같음')
        await fillBatch(page, 2, '파랑 기사', '')
        await expect(batchSubmit(page)).toBeDisabled()
        await expect(page.getByLabel('2번째 요청 글')).toHaveValue('')
        await fillBatch(page, 2, '파랑 기사', '파란 망토')
        await button(page, '줄 더하기').click()
        await expect(batchSubmit(page)).toContainText('2개 만들기')
        await batchSubmit(page).click()
        await page.locator('.top-runs button').first().click()
        const running = page.getByRole('list', { name: '도는 실행' }).getByRole('listitem')
        await expect(running).toHaveCount(2)
        for (const name of ['빨강 기사', '파랑 기사']) {
          await expect(running.filter({ hasText: name })).toContainText('실행 중')
        }
        await expect.poll(fixture.calls).toHaveLength(2)
        for (const name of ['빨강 기사', '파랑 기사']) {
          const asset = await assetByName(fixture.library, name)
          expect(await assetRuns(page, asset)).toMatchObject([{ target: { assetId: asset.meta.assetId, stageId: '01-design' } }])
        }
      } finally {
        await writeFile(hold, '')
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('N06 실패 두 건 중 선택한 요청만 다시 보내 세 시안을 받는다', async () => {
  const fixture = await lnFixture('한 줄 재시도')
  try {
    await fixture.settings()
    await fixture.ai.setPlan({ exitCode: 7 })
    await fixture.run(async (page) => {
      await startBatch(page)
      await fillBatch(page, 1, '다시 그릴 기사', '보라 망토')
      await fillBatch(page, 2, '실패를 남길 기사', '초록 망토')
      await batchSubmit(page).click()
      await button(page, /^막힘 2/).click()
      await expect(rows(page)).toHaveCount(2)
      const other = await assetByName(fixture.library, '실패를 남길 기사')
      const original = await assetRuns(page, other)
      await namedRow(page, '다시 그릴 기사').getByRole('button', { name: '다시 그릴 기사', exact: true }).click()
      await waitForTaskScreen(page, '디자인 고르기')
      await fixture.ai.setPlan({ noEnd: true })
      await button(page, '시안 요청 · AI').click()
      await expect(page.getByRole('textbox', { name: '요청 글', exact: true })).toHaveValue('보라 망토')
      await button(page, '시안 요청 보내기').click()
      const failed = page.getByRole('contentinfo').getByRole('status').filter({ hasText: '끝 보고 없이 끝났습니다' })
      await expect(failed).toBeVisible()
      await fixture.ai.setPlan({ designFiles: [1, 2, 3].map((i) => resolve('tests/fixtures/m2-design/cand' + i + '.png')) })
      await button(page, '시안 요청 · AI').click()
      await expect(page.getByRole('textbox', { name: '요청 글', exact: true })).toHaveValue('보라 망토')
      await button(page, '시안 요청 보내기').click()
      await expect(designChoices(page)).toHaveCount(3, { timeout: 20_000 })
      const selected = await assetByName(fixture.library, '다시 그릴 기사')
      expect(await readCandidates(selected)).toHaveLength(3)
      expect(await readCandidates(other)).toEqual([])
      expect(await assetRuns(page, other)).toEqual(original)
      expect(await fixture.calls()).toHaveLength(4)
    })
  } finally {
    await fixture.dispose()
  }
})

async function writeCameraProfile(fixture: Awaited<ReturnType<typeof lnFixture>>, camera: string) {
  await writeFile(join(libraryPaths.profiles(fixture.library.root), `${camera}.json`), JSON.stringify({
    schemaVersion: 1, gameId: camera, version: 1, view: camera === 'side' ? 'side' : 'top', camera,
    referenceHeight: 48, tileSize: null, palette: null, style: null, characters: [], items: []
  }))
}

async function openCamera(page: Page, camera: string) {
  await openNewAsset(page)
  await settings(page).click()
  await more(page).click()
  await page.locator('#new-profile').selectOption(camera)
  if (camera !== 'side') await page.locator('#new-directions').selectOption(camera)
}

test('Codex가 저장하지 않고 끝낸 시안을 되살려 메모와 함께 고르기 화면에 보여 준다', async () => {
  const fixture = await lnFixture('되살린 시안')
  const reason = '방향이 조금 달라 저장하지 않았습니다.'
  const restored = 'AI가 저장하지 않은 그림을 되살렸습니다.'
  try {
    await fixture.ai.setPlan({
      generatedOriginals: [1, 2].map((i) => resolve(`tests/fixtures/m2-design/cand${i}.png`)),
      codexEvents: [
        ...['1', '2'].map((id) => ({ event: { type: 'item.completed', item: { type: 'tool_call', tool: 'image_generation', id } } })),
        { event: { type: 'item.completed', item: { type: 'agent_message', text: reason } } }, { event: { type: 'turn.completed' } }
      ]
    })
    await writeCameraProfile(fixture, 'side')
    await fixture.run(async (page) => {
      await openCamera(page, 'side')
      await page.getByLabel('시안 수', { exact: true }).selectOption('2')
      await request(page).fill('망토를 입은 여행자')
      await make(page).click()
      await waitForTaskScreen(page, '디자인 고르기')
      await expect(designChoices(page)).toHaveCount(2, { timeout: 10_000 })
      const notes = page.locator('.dw-candidates figcaption')
      await expect(notes).toHaveCount(2)
      await expect(notes.first()).toContainText(restored)
      await expect(notes.first()).toHaveAttribute('title', new RegExp(reason))
      await expect(page.getByRole('contentinfo')).toContainText(restored)
      await page.screenshot({ path: test.info().outputPath('restored-design.png') })
    })
  } finally {
    await fixture.dispose()
  }
})

for (const camera of ['side', 'top-down', 'quarter']) {
  test(`${camera} 시안 3장 요청에서 후보 2장과 남은 한 장의 사유를 보여 준다`, async () => {
    const fixture = await lnFixture('시안 상한')
    const image = (id: number, type = 'item.completed') => ({ event: { type, item: { type: 'tool_call', tool: 'image_generation', id: String(id) } } })
    const reason = '시점이 다른 한 장을 뺐습니다.'
    const filtered = camera === 'top-down'
    const late = camera === 'quarter'
    try {
      await fixture.ai.setPlan({
        designFiles: [1, 2].map((i) => resolve(`tests/fixtures/m2-design/cand${i}.png`)),
        codexEvents: [
          ...(late ? [] : [image(1, 'item.started'), image(1, 'item.started')]),
          image(1), image(1), ...(late ? [] : [image(2, 'item.started'), image(3, 'item.started')]), image(2), image(3),
          ...(filtered ? [{ event: { type: 'item.completed', item: { type: 'agent_message', text: reason } } }, { event: { type: 'turn.completed' } }]
            : [image(4, late ? 'item.completed' : 'item.started')])
        ],
        holdMs: filtered ? 0 : 30_000
      })
      await writeCameraProfile(fixture, camera)
      await fixture.run(async (page) => {
        await openCamera(page, camera)
        await page.getByLabel('시안 수', { exact: true }).selectOption('3')
        await request(page).fill('망토를 입은 여행자')
        await make(page).click()
        await waitForTaskScreen(page, '디자인 고르기')
        await expect(designChoices(page)).toHaveCount(2, { timeout: 10_000 })
        const status = page.getByRole('contentinfo')
        await expect(status).toContainText('요청 3장 중 2장')
        await expect(status).toContainText(filtered ? reason : '초과 생성 시도를 멈췄습니다')
        if (late) await expect(status).toContainText('이미 4장을 생성해')
        if (camera === 'side') {
          await expect(status).toContainText('추가 생성이 시작돼 비용이 들었을 수 있습니다.')
          await expect(status).toContainText('3장까지 완료를 확인했습니다.')
        }
        const [id] = await listAssetIds(fixture.library)
        const asset = await openAsset(fixture.library, id)
        expect(await readCandidates(asset)).toHaveLength(2)
        const [run] = await assetRuns(page, asset)
        expect(run).toMatchObject({ state: 'done', decision: 'accepted', failure: null,
          progress: { done: 2, total: 3, generation: { count: late ? 4 : 3, limit: 3, started: late ? 0 : filtered ? 3 : 4, attempted: filtered ? 3 : 4 } } })
        expect(await readFile(join(asset.dir, 'runs', run.runId, 'work', 'prompt.txt'), 'utf8')).toContain('요청한 시안 장수 안에서만 고릅니다')
      })
    } finally {
      await fixture.dispose()
    }
  })

  test(`${camera} 첫 시안 0장 뒤 요청 글을 고쳐도 이전 실행의 글과 선택한 장수를 보존한다`, async () => {
    const fixture = await lnFixture('첫 요청 글')
    try {
      await fixture.ai.setPlan({ noEnd: true })
      await writeCameraProfile(fixture, camera)
      await fixture.run(async (page) => {
        await openCamera(page, camera)
        await page.getByLabel('시안 수', { exact: true }).selectOption('1')
        await request(page).fill('보라 망토 여행자')
        await make(page).click()
        await waitForTaskScreen(page, '디자인 고르기')
        await expect(page.getByRole('contentinfo')).toContainText('끝 보고 없이 끝났습니다')
        const [id] = await listAssetIds(fixture.library)
        const asset = await openAsset(fixture.library, id)
        const prompt = (runId: string) => readFile(join(asset.dir, 'runs', runId, 'work', 'prompt.txt'), 'utf8')
        const [first] = await assetRuns(page, asset)
        const before = await prompt(first.runId)
        expect(before).toContain('보라 망토 여행자')
        expect(await readCandidates(asset)).toEqual([])

        await button(page, '시안 요청 · AI').click()
        const text = page.getByRole('textbox', { name: '요청 글', exact: true })
        const count = page.getByLabel('시안 수', { exact: true })
        await expect(text).toHaveValue('보라 망토 여행자')
        await expect(text).toBeEditable()
        await expect(count).toHaveValue('1')
        await text.fill('   ')
        await expect(button(page, '시안 요청 보내기')).toBeDisabled()
        const changed = '초록 망토를 입은 여행자'
        await text.fill(changed)
        expect((await readCharacterSpec(asset)).request).toBe('보라 망토 여행자')
        await fixture.ai.setPlan({ designFiles: [resolve('tests/fixtures/m2-design/cand1.png')] })
        await button(page, '시안 요청 보내기').click()
        await expect(designChoices(page)).toHaveCount(1)
        const [second, prior] = await assetRuns(page, asset)
        expect(second.task).toMatchObject({ kind: 'stage', design: { count: 1 } })
        const after = await prompt(second.runId)
        expect(after).toContain(changed)
        expect(after).not.toContain('보라 망토 여행자')
        expect((await readCharacterSpec(asset)).request).toBe(changed)
        expect(prior).toEqual(first)
        expect(await prompt(first.runId)).toBe(before)

        await designChoices(page).first().click()
        await button(page, '시안 다시 요청 · AI').click()
        await expect(text).toBeEditable()
        await page.getByLabel('처음부터 다시').check()
        await expect(text).toHaveValue(changed)
        await expect(text).not.toBeEditable()
        await expect(count).toHaveValue('1')
      })
    } finally {
      await fixture.dispose()
    }
  })
}

test('B8 세 시점, 몸 틀과 자세, 마네킹 우선순위와 단축키', async () => {
  const fixture = await lnFixture('초기 자세')
  try {
    await fixture.ai.setPlan({ designFiles: [1, 2].map((i) => resolve('tests/fixtures/m2-design/cand' + i + '.png')) })
    for (const camera of ['side', 'top-down', 'quarter']) {
      await writeFile(join(libraryPaths.profiles(fixture.library.root), `${camera}.json`), JSON.stringify({
        schemaVersion: 1, gameId: camera, version: 1, view: camera === 'quarter' ? 'top' : 'side', camera,
        referenceHeight: 48, tileSize: null, palette: null, style: null, characters: [], items: []
      }))
    }
    await fixture.run(async (page) => {
      await openNewAsset(page)
      await expect(page.locator('.new-bar')).toContainText('막힘 1')
      await page.locator('#new-asset-why a').click()
      await expect(request(page)).toBeFocused()
      const preview = page.locator('.s01-preview')
      const profile = page.locator('#new-profile')
      const directions = page.locator('#new-directions')
      const standing = page.locator('.s01-map [data-tab="stand"]')
      await settings(page).click()
      await more(page).click()
      await profile.selectOption('side')
      await expect(preview).toContainText('옆모습 · 오른쪽')
      await expect(button(page, '앞뒤로 조금 벌리기')).toHaveAttribute('aria-pressed', 'true')
      await expect(standing).toHaveAttribute('data-status', '해당 없음')
      await expect(directions).toBeDisabled()
      await profile.selectOption('top-down')
      await expect(button(page, '앞뒤로 조금 벌리기')).toHaveCount(0)
      await expect(button(page, '팔 벌리기')).toHaveAttribute('aria-pressed', 'true')
      await directions.selectOption('top-down')
      await expect(preview).toContainText('탑뷰 · 아래쪽')
      await button(page, '네발짐승 (네발)').click()
      await expect(preview).toContainText('탑뷰 · 오른쪽')
      await expect(page.locator('#new-directions-hint')).toContainText('기준 오른쪽')
      await button(page, '사람형 (두발)').click()
      const posePixels = () => preview.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
      const armsOut = await posePixels()
      await button(page, '팔 내리기').click()
      await expect.poll(posePixels).not.toBe(armsOut)
      await button(page, '팔 벌리기').click()
      await expect.poll(posePixels).toBe(armsOut)
      await expect(directions.locator('[value="quarter"]')).toBeDisabled()
      await profile.selectOption('quarter')
      await directions.selectOption('quarter')
      await expect(preview).toContainText('쿼터뷰 · 오른쪽 아래')
      await button(page, '서 있기만').click()
      await expect(directions.locator('[value="quarter"]')).toBeDisabled()
      await expect(directions).toHaveValue('')
      await button(page, '움직임까지').click()
      await directions.selectOption('quarter')
      await more(page).click()
      const reference = page.getByLabel('마네킹 자세 참고')
      await reference.check()
      await expect(standing).toHaveAttribute('data-status', '해당 없음')
      await expect(preview).toContainText('마네킹 자세')
      await reference.uncheck()
      await expect(standing).toHaveAttribute('data-status', '필요')
      for (const [body, feature] of [['네발', '네 발'], ['물고기', '지느러미'], ['탈것', '바퀴']]) {
        await page.getByRole('group', { name: '몸 틀 모양' }).getByText(body, { exact: true }).click()
        const help = page.locator('.new-pose-help')
        if (await help.getAttribute('open') === null) await help.locator('summary').click()
        await expect(help.getByText(feature, { exact: false })).toBeVisible()
        await help.locator('summary').click()
        await expect(preview.getByRole('img')).toBeVisible()
        await expect(button(page, '팔 벌리기')).toHaveCount(0)
      }
      await button(page, '사람형 (두발)').click()
      await page.getByRole('group', { name: '초기 자세' }).getByRole('button', { name: '직접 설명' }).click()
      await page.getByLabel('자세 설명').fill('오른손으로 인사')
      await page.getByLabel('시안 수', { exact: true }).selectOption('2')
      await request(page).fill('여행자')
      await request(page).press('Control+Enter')
      await expect(make(page)).toBeEnabled()
      await button(page, '설정').click()
      const close = page.getByRole('dialog', { name: '설정' }).getByRole('button', { name: '닫기' })
      await close.focus()
      await page.keyboard.press('Meta+Enter')
      await page.keyboard.press('Control+Enter')
      await expect(close).toBeFocused()
      await close.click()
      await expect(make(page)).toBeEnabled()
      expect(await listAssetIds(fixture.library)).toHaveLength(0)
      await make(page).focus()
      await page.keyboard.press('Control+Enter')
      await waitForTaskScreen(page, '디자인 고르기')
      const ids = await listAssetIds(fixture.library)
      expect(ids).toHaveLength(1)
      const asset = await openAsset(fixture.library, ids[0])
      expect(asset.meta).toMatchObject({
        partRig: 'biped', initialPose: { description: '오른손으로 인사' }, goal: 'move', directionSet: 'quarter'
      })
      const tasks = await page.evaluate((target) => window.aixelStages.readCharacterTasks(target),
        { root: fixture.library.root, assetId: ids[0] })
      expect(tasks).toMatchObject({ ok: true, view: { initialPose: { description: '오른손으로 인사' }, goal: 'move' } })
      await expect.poll(async () => (await readCandidates(asset)).length).toBe(2)
    })
  } finally {
    await fixture.dispose()
  }
})

test('B8 옛 탑뷰 프로필에서 쿼터뷰와 마네킹 자세 참고를 함께 선택해 생성한다', async () => {
  const fixture = await lnFixture('쿼터뷰 마네킹')
  try {
    await fixture.ai.setPlan({ designFiles: [resolve('tests/fixtures/m2-design/cand1.png')] })
    await writeFile(join(libraryPaths.profiles(fixture.library.root), 'old.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'old', version: 1, view: 'top', referenceHeight: 48,
      tileSize: null, palette: null, style: null, characters: [], items: []
    }))
    await fixture.run(async (page) => {
      await openNewAsset(page)
      await settings(page).click()
      await more(page).click()
      await page.locator('#new-profile').selectOption('old')
      await page.locator('#new-directions').selectOption('quarter')
      await more(page).click()
      await page.getByLabel('마네킹 자세 참고').check()
      await expect(page.locator('.s01-preview')).toContainText('쿼터뷰 · 오른쪽 아래')
      await page.getByLabel('시안 수', { exact: true }).selectOption('1')
      await request(page).fill('여행자')
      await make(page).click()
      await waitForTaskScreen(page, '디자인 고르기')
      const ids = await listAssetIds(fixture.library)
      expect(ids).toHaveLength(1)
      const asset = await openAsset(fixture.library, ids[0])
      expect(asset.meta.directionSet).toBe('quarter')
      expect(asset.meta.initialPose).toBeUndefined()
      expect((await readCharacterSpec(asset)).mannequinReference).toBe(true)
      await expect.poll(async () => (await readCandidates(asset)).length).toBe(1)
    })
  } finally {
    await fixture.dispose()
  }
})
