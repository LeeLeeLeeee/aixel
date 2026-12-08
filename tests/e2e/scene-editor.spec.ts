import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { importScene } from '../../src/core/methods/scene/import'
import { blankImage, encodePng, setPixel } from '../../src/core/png'

const FIXTURES = join(__dirname, '..', 'fixtures', 'm9-3d')

async function y(page: Page, name: string): Promise<number> {
  const box = await page.getByRole('button', { name, exact: true }).boundingBox()
  if (!box) throw new Error(`${name} 단추가 보이지 않습니다`)
  return box.y
}

test('3D editor edits 01–03 in the pixel editor frame without moving its buttons', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-scene-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  try {
    const lib = await createLibrary(join(temp, 'lib'), '3D 시험')
    await importScene(lib, { file: join(FIXTURES, 'Kenney-character-a.glb'), name: '블록 캐릭터' })
    // A pixel asset in the same library, opened at the end for a side-by-side screenshot of the two editors.
    const sample = blankImage(24, 16)
    for (let i = 4; i < 12; i++) setPixel(sample, i, 8, '#14121a')
    await writeFile(join(temp, '생쥐.png'), encodePng(sample))
    await importPicture(lib, join(temp, '생쥐.png'), { name: '픽셀 생쥐' })

    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.setViewportSize({ width: 1280, height: 800 })

      // 라이브러리: 3D can be chosen for a character; the import button says why it waits.
      await button('3D').click()
      await expect(page.locator('.why-slot').last()).toHaveText('GLB 파일을 골라 주세요.')
      await expect(page.getByText('3D 렌더는 픽셀이나 2D 에셋의 디자인 입력으로 고른 뒤 그 에셋에서 게임에 보냅니다.')).toBeVisible()

      await button('블록 캐릭터').click()
      await expect(page.locator('.asset-line')).toContainText('캐릭터 · 3D')
      await expect(page.locator('.asset-line')).toContainText('내보내기: 다른 에셋을 거쳐 보냄')
      await button('직접 고치기').click()

      await expect(page.locator('h1')).toHaveText('01 모델 · 손질 화면')
      await expect(page.locator('.sc-props h2')).toHaveText('01 모델 · 모델')
      await expect(page.locator('.sc-view-note')).toHaveText('끌어서 돌리고 휠로 확대합니다.')
      await expect(page.locator('.sc-view-label')).toHaveText('자유 보기 · 저장 안 함')
      await expect(page.getByText('GLB 파일을 가져와 주세요.')).toBeVisible()
      await expect(button('모델 생성기 · 아직 고르지 않음')).toBeDisabled()
      // Until M9-tools answers sceneRender:preview, the stored preview's failure is in words in its fixed place.
      await expect(page.locator('.sc-preview-words')).toContainText('저장 미리보기')
      await expect(page.locator('.sc-png-facts').first()).toContainText('동 · 컷 1/1 · 128×128px')

      const undoY = await y(page, '되돌리기')
      const commitY = await y(page, '판 확정')
      const pngBox = await page.locator('.sc-png-box').boundingBox()
      const still = async (): Promise<void> => {
        expect(await y(page, '되돌리기')).toBe(undoY)
        expect(await y(page, '판 확정')).toBe(commitY)
        expect(await page.locator('.sc-png-box').boundingBox()).toEqual(pngBox)
        expect(await page.locator('.sc-props').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
        expect(await page.locator('.ed-side').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
      }

      await button('렌더 카메라').click()
      await expect(page.locator('.sc-view-label')).toHaveText('렌더 카메라 동')
      for (const id of ['s', 'n', 'w']) {
        await button(id).click()
        await expect(page.locator('.sc-png-facts').first()).toContainText(' · 컷 1/1 · ')
        await still()
      }
      await button('e 기준').click()
      await button('1배 보기 끔').click()
      await expect(page.locator('.sc-png-facts').first()).toContainText('1배')
      await button('바닥선 켬').click()
      await expect(button('바닥선 끔')).toBeVisible()
      await still()
      await expect(button('재생 끔')).toBeDisabled()
      await expect(page.locator('.sc-footer-why')).toHaveText('정지 계획은 컷이 하나입니다.')

      // One typed value is one edit; undo and redo keep their place.
      await expect(page.locator('.sc-history-why')).toHaveText('되돌릴 편집이 없습니다. · 다시 할 편집이 없습니다.')
      const scale = page.getByLabel('배율', { exact: true })
      await scale.fill('1.5')
      await expect(page.locator('.sc-status')).toContainText('모델 값을 미리 보는 중')
      await expect(page.locator('.ed-state')).toHaveText('고치던 값을 저장하거나 Esc로 되돌려 주세요.')
      await scale.press('Enter')
      await expect(page.locator('.sc-history-why')).toHaveText('다시 할 편집이 없습니다.')
      await still()
      await button('되돌리기').click()
      await expect(scale).toHaveValue('1')
      await button('다시 하기').click()
      await expect(scale).toHaveValue('1.5')
      await scale.fill('0')
      await expect(page.locator('.sc-problem')).toHaveText('배율은 0.0001–10000로 적어 주세요.')
      await scale.press('Escape')
      await expect(page.locator('.sc-problem')).toHaveText('')
      await button('되돌리기').click()
      await expect(scale).toHaveValue('1')
      await expect(page.locator('.ed-state')).not.toHaveText(/읽는 중/)
      if (shots) await page.screenshot({ path: join(shots, 'scene-editor-01-1280.png') })

      await expect(page.locator('.ed-state')).toHaveText('확정한 판 없음 · 지금 작업본을 확정할 수 있습니다')
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')

      // 02 재질 and 03 조명과 카메라 open the same frame with their own items.
      await button('단계 보기').click()
      await page.getByRole('button', { name: /02 재질/ }).click()
      await button('직접 고치기').click()
      await expect(page.locator('.sc-props h2')).toHaveText('02 재질 · 재질')
      await expect(page.locator('.sc-view-note')).toHaveText('끌어서 돌리고 휠로 확대합니다.')
      await expect(page.getByText(/고른 재질: .* · 가져온 값 그대로/)).toBeVisible()
      await expect(button('가져온 값으로')).toBeDisabled()
      await expect(page.getByText('덮어쓴 값이 없습니다.')).toBeVisible()
      // Kenney's material is unlit: roughness and metalness say why they are off; colour still works.
      await expect(page.getByText('무조명 재질이라 거칠기와 금속성이 그림에 영향을 주지 않습니다.')).toBeVisible()
      await expect(page.getByLabel('거칠기', { exact: true })).toBeDisabled()
      await page.getByLabel('기본색', { exact: true }).fill('#c86432')
      await page.getByLabel('기본색', { exact: true }).blur()
      await expect(page.getByText(/고른 재질: .* · 덮어쓴 값/)).toBeVisible()
      await expect(button('가져온 값으로')).toBeEnabled()
      await button('가져온 값으로').click()
      await expect(page.getByText(/고른 재질: .* · 가져온 값 그대로/)).toBeVisible()
      await expect(page.locator('.ed-state')).not.toHaveText(/읽는 중/)
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')

      await button('단계 보기').click()
      await page.getByRole('button', { name: /03 조명과 카메라/ }).click()
      await button('직접 고치기').click()
      await expect(page.locator('.sc-view-note')).toHaveText('끌어서 돌리고 휠로 확대합니다.')
      const undo03 = await y(page, '되돌리기')
      const commit03 = await y(page, '판 확정')
      const checks03 = (await page.getByRole('heading', { name: '검사' }).boundingBox())!.y
      for (const name of ['조명', '카메라', '캔버스', '컷 계획']) {
        await button(name).click()
        await expect(page.locator('.sc-props h2')).toHaveText(`03 조명과 카메라 · ${name}`)
        expect(await y(page, '되돌리기')).toBe(undo03)
        expect(await y(page, '판 확정')).toBe(commit03)
        expect((await page.getByRole('heading', { name: '검사' }).boundingBox())!.y).toBe(checks03)
        expect(await page.locator('.sc-props').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
        if (shots) await page.screenshot({ path: join(shots, `scene-editor-03-${name}-1280.png`) })
      }
      await button('캔버스').click()
      await button('외곽선 끔').click()
      await expect(button('외곽선 켬')).toBeVisible()
      await expect(page.locator('.sc-history-why')).toHaveText('다시 할 편집이 없습니다.')
      await button('컷 계획').click()
      await expect(page.locator('.sc-line').filter({ hasText: /정지 계획은 04 렌더에 필요해 지울 수 없습니다|동작 클립이 없는 모델입니다/ })).toBeVisible()
      expect(await page.locator('.ed-side').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
      await expect(page.locator('.ed-state')).not.toHaveText(/읽는 중/)
      if (shots) await page.screenshot({ path: join(shots, 'scene-editor-1280.png') })

      if (shots) {
        await page.getByRole('button', { name: '라이브러리' }).first().click()
        await button('픽셀 생쥐').click()
        await button('직접 고치기').click()
        await expect(page.locator('h1')).toContainText('손질 화면')
        await page.screenshot({ path: join(shots, 'pixel-editor-1280.png') })
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
