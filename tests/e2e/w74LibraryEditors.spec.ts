import { expect, test, type Locator } from '@playwright/test'
import { listPaths, readPath, savePath } from '../../src/core/effectPaths'
import { listEffectSets, readEffectSetVersion } from '../../src/core/effectSets'
import { listAssetIds } from '../../src/core/library'
import { createPalette } from '../../src/core/palette'
import { button, expectHitHeight, lnFixture, onboarding, tab } from './w74LnFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

async function movePoint(canvas: Locator, from: [number, number], to: [number, number]) {
  const page = canvas.page()
  const bounds = await canvas.boundingBox()
  if (!bounds) throw new Error('경로 캔버스가 보이지 않습니다.')
  await page.mouse.move(bounds.x + bounds.width * from[0], bounds.y + bounds.height * from[1])
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * to[0], bounds.y + bounds.height * to[1], { steps: 12 })
  await page.mouse.up()
}

test('L10 팔레트 취소 다음에 경로를 그리고 점 이동을 되돌린 뒤 저장한다', async () => {
  const fixture = await lnFixture('투사체 경로', onboarding)
  try {
    const palette = await createPalette(fixture.library, '길잡이 색')
    await fixture.run(async (page) => {
      await tab(page, '팔레트').click()
      await button(page, palette.name).click()
      await page.getByLabel('팔레트 이름').fill('취소할 색')
      page.once('dialog', (dialog) => void dialog.accept())
      await button(page, '취소').click()
      await tab(page, '경로').click()
      await page.getByLabel('새 경로의 쓰임').selectOption('projectile')
      await button(page, '새 경로 그리기').click()
      const canvas = page.getByTestId('path-canvas')
      const time = page.getByLabel('시간', { exact: true })
      const save = button(page, '판으로 저장')
      await expect(canvas).toBeInViewport({ ratio: 1 })
      await expect(save).toBeDisabled()
      await page.getByLabel('경로 이름').fill('투사체 곡선')
      await page.getByLabel('경로 뜻').fill('불덩이가 위로 휘어 날아가는 길')
      await expectHitHeight(save)
      const position = (control: Locator) => control.evaluate((node) => {
        const { x, y, width, height } = node.getBoundingClientRect()
        const editor = node.closest('.path-page')?.getBoundingClientRect()
        return { x: x - (editor?.x ?? 0), y: y - (editor?.y ?? 0), width, height }
      })
      const canvasPosition = await position(canvas)
      const savePosition = await position(save)
      await movePoint(canvas, [0.55, 0.3], [0.68, 0.6])
      await expect(save).toBeEnabled()
      await time.press('Home')
      await button(page, '점 끌어 옮기기').click()
      await expect(page.getByText('점 이동 켬 · 그린 점을 끌어 옮김')).toBeVisible()
      const before = await canvas.screenshot()
      await movePoint(canvas, [0.55, 0.3], [0.55, 0.43])
      await expect.poll(() => canvas.screenshot()).not.toEqual(before)
      await button(page, '되돌리기').click()
      await expect.poll(() => canvas.screenshot()).toEqual(before)
      await button(page, '재생').click()
      await expect(time).not.toHaveValue('0')
      await time.press('Home')
      expect(await position(canvas)).toEqual(canvasPosition)
      expect(await position(save)).toEqual(savePosition)
      await save.click()
      await expect(page.getByTestId('path-saved')).toContainText('1판 저장됨')
      await page.getByRole('dialog', { name: '이 경로 사용' }).getByRole('button', { name: '닫기' }).click()
      await button(page, '돌아가기').click()
      await expect(tab(page, '경로')).toHaveAttribute('aria-selected', 'true')
      const path = (await listPaths(fixture.library.root)).paths.find(({ name }) => name === '투사체 곡선')
      expect(path).toMatchObject({ revision: 1, use: 'projectile' })
      expect(await readPath(fixture.library.root, path!)).toMatchObject({ meaning: '불덩이가 위로 휘어 날아가는 길' })
      await button(page, '투사체 곡선').click()
      await expect(page.getByLabel('경로 뜻')).toHaveValue('불덩이가 위로 휘어 날아가는 길')
      await expect(page.getByTestId('path-saved')).toContainText('1판 저장됨')
      await expect(button(page, '이 경로 사용')).toBeEnabled()
    })
  } finally {
    await fixture.dispose()
  }
})

test('L11 불덩이 묶음의 생성 개수, 날아감 길과 사라짐의 판별 입력', async () => {
  const fixture = await lnFixture('스킬 그림 묶음')
  try {
    const lib = fixture.library
    const path = await savePath(lib.root, null, {
      kind: 'timed', name: '포물선', view: 'side', meaning: '투사체가 날아가는 길', use: 'projectile', anchor: 'actorFeet',
      backdrop: { width: 128, height: 64 }, points: [{ x: 0, y: 0, tMs: 0 }, { x: 40, y: -20, tMs: 250 }, { x: 80, y: 0, tMs: 500 }]
    })
    await fixture.run(async (page) => {
      await tab(page, '스킬 그림 묶음').click()
      await button(page, '새 묶음 만들기').click()
      await page.getByRole('radio', { name: '불덩이', exact: true }).click()
      await page.getByLabel('이름', { exact: true }).fill('불덩이 시험')
      await expect(page.getByLabel('만들어질 것')).toContainText('값 이펙트 3개와 묶음 1개')
      await button(page, '만들고 묶음 열기').click()
      const head = page.getByTestId('set-head')
      await expect(head).toContainText('1판')
      expect(await listAssetIds(lib)).toHaveLength(3)
      const sets = await listEffectSets(lib)
      expect(sets).toHaveLength(1)
      const id = sets[0].setId
      const save = button(page, '판으로 저장')
      const straight = page.getByTestId('travel-path')
      const travel = page.getByRole('region', { name: '날아감', exact: true })
      const end = page.getByRole('region', { name: '사라짐', exact: true })
      await expectHitHeight(save)
      const savePosition = await save.boundingBox()
      await expect(save).toBeDisabled()
      await test.step('날아감 길 교체와 실행 취소', async () => {
        await button(page, '날아감').click()
        await travel.getByRole('button', { name: '길 고르기', exact: true }).click()
        await travel.getByLabel('날아감 길').selectOption({ label: '포물선 · 1판 · 투사체' })
        await travel.getByRole('button', { name: '이 길 쓰기', exact: true }).click()
        await expect(straight).toHaveText('길 · 포물선 1판')
        await expect(save).toBeEnabled()
        await button(page, '되돌리기').click()
        await expect(straight).toHaveText('길 · 곧게')
        await expect(save).toBeDisabled()
        await button(page, '다시 하기').click()
        await expect(straight).toHaveText('길 · 포물선 1판')
        expect(await save.boundingBox()).toEqual(savePosition)
        await save.click()
        await expect(head).toContainText('2판')
        await expect(save).toBeDisabled()
        expect((await readEffectSetVersion(lib, id, 1)).phases.travel?.path).toBeUndefined()
        expect((await readEffectSetVersion(lib, id, 2)).phases.travel?.path).toEqual({ pathId: path.id, revision: 1 })
      })
      await test.step('사라짐 교체', async () => {
        await button(page, '사라짐').click()
        await end.getByRole('button', { name: '새로', exact: true }).click()
        await end.getByLabel('사라짐 시작 모양').selectOption({ label: '바닥 먼지' })
        await end.getByRole('button', { name: '만들어 넣기', exact: true }).click()
        await expect(button(page, '사라짐')).toContainText('불덩이 시험 사라짐')
        expect(await save.boundingBox()).toEqual(savePosition)
        await save.click()
        await expect(head).toContainText('3판')
        expect((await readEffectSetVersion(lib, id, 2)).phases.end).toBeNull()
        expect((await readEffectSetVersion(lib, id, 3)).phases.end?.version).toBe(1)
        expect(await listAssetIds(lib)).toHaveLength(4)
      })
      await button(page, '라이브러리').click()
      await tab(page, '스킬 그림 묶음').click()
      await button(page, '불덩이 시험').click()
      await expect(head).toContainText('3판')
      await button(page, '날아감').click()
      await expect(straight).toHaveText('길 · 포물선 1판')
      await expect(button(page, '사라짐')).toContainText('불덩이 시험 사라짐')
    })
  } finally {
    await fixture.dispose()
  }
})
