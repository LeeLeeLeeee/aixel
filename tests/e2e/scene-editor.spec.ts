import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { importScene } from '../../src/core/methods/scene/import'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import { SCENE_IPC } from '../../src/shared/sceneEditor'
import { openNewAsset, pickMethod } from './newAsset'
import { toStageScreen } from './stageScreen'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'

const FIXTURES = join(__dirname, '..', 'fixtures', 'm9-3d')

async function y(page: Page, name: string): Promise<number> {
  const box = await page.getByRole('button', { name, exact: true }).boundingBox()
  if (!box) throw new Error(`${name} 단추가 보이지 않습니다`)
  return box.y
}

async function dragGrip(page: Page, grip: Locator, dx: number, dy: number, during?: () => Promise<void>, across = 0.5) {
  await grip.scrollIntoViewIfNeeded()
  const box = await grip.boundingBox()
  if (!box) throw new Error('끌 손잡이를 찾을 수 없습니다.')
  const x = box.x + box.width * across
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
  await during?.()
  await page.mouse.up()
}

test('3D editor edits 01–03 in the pixel editor frame without moving its buttons', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-scene-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  try {
    const lib = await createLibrary(join(temp, 'lib'), '3D 시험')
    const asset = await importScene(lib, { file: join(FIXTURES, 'Kenney-character-a.glb'), name: '블록 캐릭터' })
    // A pixel asset in the same library, opened at the end for a side-by-side screenshot of the two editors.
    const sample = blankImage(24, 16)
    for (let i = 4; i < 12; i++) setPixel(sample, i, 8, '#14121a')
    await writeFile(join(temp, '생쥐.png'), encodePng(sample))
    await importPicture(lib, join(temp, '생쥐.png'), { name: '픽셀 생쥐' })

    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.setViewportSize({ width: 1280, height: 800 })

      // 라이브러리: 3D can be chosen for a character; the import button says why it waits.
      await openNewAsset(page)
      await pickMethod(page, '3D')
      await expect(button('GLB 가져오기')).toBeDisabled()
      await expect(button('GLB 파일 고르기')).toBeEnabled()
      // W67a 리뷰 2: the new-asset screen shows the export route while the asset row is hidden.
      await button('그림 방식').click()
      await expect(page.locator('.new-screen').getByText('3D 렌더 → 픽셀 에셋 → 게임에 보내기', { exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await button('그만두기').click()

      await button('블록 캐릭터').click()
      await expect(page.locator('.asset-line')).toContainText('캐릭터 · 3D')
      await expect(page.locator('.asset-line')).toContainText('내보내기: 다른 에셋을 거쳐 보냄')
      // The stage picture of 01 is the off-screen preview: drawn once when missing, then shown without words.
      await expect(page.locator('.pic-area .pic-tag').first()).toHaveText('작업본', { timeout: 20_000 })
      await expect(page.locator('.pic-area .pic-empty')).toHaveCount(0)
      await expect(page.getByRole('region', { name: '할 일' }).getByRole('button', { name: '3D 모델 편집', exact: true })).toBeVisible()
      await button('3D 모델 편집').click()

      await expect(page.locator('h1')).toHaveText('모델 · 편집기')
      await expect(page.locator('.sc-props h2')).toHaveText('모델 · 모델')
      const live = page.getByLabel('3D 보기')
      await expect(live).toBeVisible()
      await expect(page.locator('.sc-view-label')).toHaveText('자유 보기 · 보기만 바뀜')
      // U6: the existing GLB and its replacement action are visible.
      await expect(page.getByText('GLB 파일을 가져와 주세요.')).toHaveCount(0)
      await expect(page.getByText('가져온 GLB')).toBeVisible()
      // Until M9-tools answers sceneRender:preview, the stored preview's failure is in words in its fixed place.
      await expect(page.locator('.sc-preview-words')).toContainText('저장 미리보기')
      await expect(page.locator('.sc-png-facts').first()).toContainText('동 · 컷 1/1 · 128×128px')

      const modelDraft = new StageStore<SceneDocument>(asset, SCENE_STAGES.model)
      const freeDraft = await modelDraft.readDraft()
      const pngPreview = page.getByLabel('렌더 PNG 미리보기')
      const fixedRender = await pngPreview.screenshot()
      const originalView = await live.screenshot()
      await dragGrip(page, live, 64, -30, undefined, 0.35)
      await expect.poll(() => live.screenshot()).not.toEqual(originalView)
      const rotatedView = await live.screenshot()
      await live.hover()
      await page.mouse.wheel(0, -120)
      await expect.poll(() => live.screenshot()).not.toEqual(rotatedView)
      expect(await pngPreview.screenshot()).toEqual(fixedRender)
      const afterFreeView = await modelDraft.readDraft()
      expect(afterFreeView.document).toEqual(freeDraft.document)
      expect(afterFreeView.history).toEqual(freeDraft.history)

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
      for (const id of ['남', '북', '서']) {
        await button(id).click()
        await expect(page.locator('.sc-png-facts').first()).toContainText(' · 컷 1/1 · ')
        await still()
      }
      await button('동 기준').click()
      await button('1배 보기 끔').click()
      await expect(page.locator('.sc-png-facts').first()).toContainText('1배')
      await page.evaluate(() => {
        const read = WebGL2RenderingContext.prototype.readPixels
        WebGL2RenderingContext.prototype.readPixels = function () {
          WebGL2RenderingContext.prototype.readPixels = read
          throw new Error('PNG 시험 오류')
        }
      })
      await button('바닥선 켬').click()
      await expect(button('바닥선 끔')).toBeVisible()
      await expect(page.getByText(/PNG 시험 오류/)).toBeVisible()
      await expect(page.getByText('이전 설정 그림', { exact: true })).toBeVisible()
      await button('PNG 다시 그리기').click()
      await expect(page.locator('.sc-png-facts').first()).toContainText('128×128px')
      await still()
      await expect(button('재생 끔')).toBeDisabled()
      await expect(page.locator('.sc-footer-why')).toHaveText('정지 · 1컷')

      // One drag is one edit, with a live preview and an Escape path.
      const model = (await modelDraft.readDraft()).document.model
      const scale = button('모델 배율 모서리')
      expect((await scale.boundingBox())?.height).toBe(36)
      await expect(page.getByText('파란 선 바닥선 · 주황 십자 기준점')).toBeVisible()
      await expect(button('렌더 카메라')).toHaveAttribute('aria-pressed', 'true')
      await dragGrip(page, scale, 16, 12, async () => {
        await expect(page.locator('.sc-status')).toContainText('모델 미리 보는 중')
        await expect(button('판 확정')).toBeDisabled()
        await expect(page.locator('.ed-state')).toHaveText('저장 또는 Esc 먼저')
        expect((await modelDraft.readDraft()).document.model.scale).toBe(model.scale)
      })
      await expect.poll(async () => (await modelDraft.readDraft()).history.done.length).toBe(1)
      const enlarged = (await modelDraft.readDraft()).document.model.scale
      expect(enlarged).toBeGreaterThan(model.scale)
      await still()
      await button('되돌리기').click()
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.scale).toBe(model.scale)
      await button('다시 하기').click()
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.scale).toBe(enlarged)
      await dragGrip(page, scale, -10, -10, () => scale.press('Escape'))
      await expect(page.locator('.sc-status')).toHaveText('작업본')
      expect((await modelDraft.readDraft()).history.done.length).toBe(1)
      await button('되돌리기').click()
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.scale).toBe(model.scale)
      await button('모델 X축 회전').press('ArrowRight')
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.rotation.x).toBe(model.rotation.x + 1)
      await button('되돌리기').click()
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.rotation.x).toBe(model.rotation.x)
      await button('바닥 기준점 X').press('ArrowRight')
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.ground.x).toBeCloseTo(model.ground.x + 0.01)
      await button('되돌리기').click()
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.ground.x).toBe(model.ground.x)
      await expect(page.locator('.ed-state')).not.toHaveText(/읽는 중/)
      if (shots) await page.screenshot({ path: join(shots, 'scene-editor-01-1280.png') })

      await expect(page.locator('.ed-state')).toHaveText('확정한 판 없음 · 확정 가능')
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')

      // 02 재질 and 03 조명과 카메라 open the same frame with their own items.
      await button('단계 화면으로').click()
      await page.getByRole('button', { name: /재질/ }).first().click()
      await button('직접 고치기').click()
      await expect(page.locator('.sc-props h2')).toHaveText('재질 · 재질')
      await expect(page.getByLabel('3D 보기')).toBeVisible()
      await expect(page.getByText(/고른 재질 · .* · 가져온 값 그대로/)).toBeVisible()
      await expect(button('가져온 값으로')).toBeDisabled()
      await expect(page.getByText('덮어쓴 값 없음')).toBeVisible()
      // Kenney's material is unlit: roughness and metalness say why they are off; colour still works.
      await expect(page.getByText('무조명 · 거칠기·금속성 영향 없음')).toBeVisible()
      await expect(page.getByRole('group', { name: '거칠기', exact: true }).getByRole('button', { name: '매끈하게' })).toBeDisabled()
      if (shots) await page.screenshot({ path: join(shots, 'scene-editor-02-1280.png') })
      await page.getByLabel('기본색', { exact: true }).fill('#c86432')
      await page.getByLabel('기본색', { exact: true }).blur()
      await expect(page.getByText(/고른 재질 · .* · 덮어쓴 값/)).toBeVisible()
      await expect(button('가져온 값으로')).toBeEnabled()
      await button('가져온 값으로').click()
      await expect(page.getByText(/고른 재질 · .* · 가져온 값 그대로/)).toBeVisible()
      await expect(page.locator('.ed-state')).not.toHaveText(/읽는 중/)
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')

      await button('단계 화면으로').click()
      await page.getByRole('button', { name: /조명과 카메라/ }).first().click()
      await button('직접 고치기').click()
      await expect(page.getByLabel('3D 보기')).toBeVisible()
      const undo03 = await y(page, '되돌리기')
      const commit03 = await y(page, '판 확정')
      const checks03 = (await page.getByRole('heading', { name: '검사' }).boundingBox())!.y
      for (const name of ['조명', '카메라', '캔버스', '컷 계획']) {
        await button(name).click()
        await expect(page.locator('.sc-props h2')).toHaveText(`조명과 카메라 · ${name}`)
        expect(await y(page, '되돌리기')).toBe(undo03)
        expect(await y(page, '판 확정')).toBe(commit03)
        expect((await page.getByRole('heading', { name: '검사' }).boundingBox())!.y).toBe(checks03)
        if (shots) await page.screenshot({ path: join(shots, `scene-editor-03-${name}-1280.png`) })
        const panel = page.locator('.sc-props')
        expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), name).toBe(true)
        if (name !== '캔버스') {
          expect(await panel.evaluate((el) => el.scrollHeight <= el.clientHeight), name).toBe(true)
          continue
        }
        // Expanded size controls put the last setting below the fold.
        const directSizes = panel.getByText('직접 적기', { exact: true })
        const toon = panel.getByRole('button', { name: /^툰 셰이딩/ })
        await directSizes.first().click()
        await directSizes.last().click()
        await expect(toon).not.toBeInViewport({ ratio: 1 })
        const scrollStart = await panel.evaluate((el) => el.scrollTop)
        await panel.hover({ position: { x: 20, y: 150 } })
        await page.mouse.wheel(0, 400)
        await expect.poll(() => panel.evaluate((el) => el.scrollTop)).toBeGreaterThan(scrollStart)
        await expect(toon).toBeInViewport({ ratio: 1 })
        expect(await y(page, '되돌리기')).toBe(undo03)
        expect(await y(page, '판 확정')).toBe(commit03)
        expect((await page.getByRole('heading', { name: '검사' }).boundingBox())!.y).toBe(checks03)
        await directSizes.last().click()
        await directSizes.first().click()
      }
      const cameraDraft = new StageStore<SceneDocument>(asset, SCENE_STAGES.camera)
      await button('조명').click()
      const cameraStart = (await cameraDraft.readDraft()).document
      await dragGrip(page, button('주 조명 방향'), 8, 5)
      await expect.poll(async () => (await cameraDraft.readDraft()).document.lighting.key).toMatchObject({
        azimuthDeg: cameraStart.lighting.key.azimuthDeg + 16, elevationDeg: cameraStart.lighting.key.elevationDeg - 10
      })
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.lighting).toEqual(cameraStart.lighting)
      await button('카메라').click()
      await expect(page.locator('.sc-view-label')).toContainText('렌더 카메라')
      await button('바라보는 점 X').press('ArrowRight')
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera.target.x).toBeCloseTo(cameraStart.camera.target.x + 0.01)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera).toEqual(cameraStart.camera)
      await dragGrip(page, button('렌더 카메라 구도'), 20, 8, undefined, 0.25)
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera.directions).not.toEqual(cameraStart.camera.directions)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera).toEqual(cameraStart.camera)
      await page.locator('.sc-live').hover({ position: { x: 50, y: 50 } })
      await page.mouse.wheel(0, -100)
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera.projection).not.toEqual(cameraStart.camera.projection)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera).toEqual(cameraStart.camera)

      await button('캔버스').click()
      await button('PNG 바닥 기준점').press('ArrowLeft')
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings.anchor.x).toBe(cameraStart.renderSettings.anchor.x - 1)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings).toEqual(cameraStart.renderSettings)
      await dragGrip(page, button('위 여백'), 0, 6)
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings.margin.top).toBeGreaterThan(cameraStart.renderSettings.margin.top)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings).toEqual(cameraStart.renderSettings)
      await page.getByRole('group', { name: '가로', exact: true }).getByRole('button', { name: '96' }).click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings.canvas.width).toBe(96)
      const direct = page.locator('.sc-size-choices').first().locator('input[type="number"]')
      await expect(direct).toBeHidden()
      await page.getByText('직접 적기', { exact: true }).first().click()
      await direct.fill('97')
      await direct.press('Enter')
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings.canvas.width).toBe(97)
      await page.getByText('직접 적기', { exact: true }).first().click()
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings.canvas.width).toBe(96)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings).toEqual(cameraStart.renderSettings)
      await button('외곽선 끔').click()
      await expect(button('외곽선 켬')).toBeVisible()
      await expect(page.locator('.sc-history-why')).toHaveText('다시 할 편집 없음')
      await button('컷 계획').click()
      await expect(page.locator('.sc-line').filter({ hasText: /렌더에 정지 계획 1개 필요/ })).toBeVisible()
      expect(await page.locator('.ed-side').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
      await expect(page.locator('.ed-state')).not.toHaveText(/읽는 중/)
      if (shots) await page.screenshot({ path: join(shots, 'scene-editor-1280.png') })
      await button('동작 계획 더하기').click()
      const cutPicker = page.getByRole('group', { name: '컷 고르기' })
      await cutPicker.getByRole('button', { name: '2', exact: true }).click()
      const added = await cameraDraft.readDraft()
      const take = added.document.takes.find(({ kind }) => kind === 'motion')!
      expect(take.frames).toHaveLength(4)
      await dragGrip(page, button('컷 시간 끝'), 25, 0)
      await expect.poll(async () => (await cameraDraft.readDraft()).history.done.length).toBe(added.history.done.length + 1)
      const changed = (await cameraDraft.readDraft()).document.takes.find(({ id }) => id === take.id)!
      expect(changed.frames[1].durationMs).toBeGreaterThan(take.frames[1].durationMs)
      expect(changed.frames.filter((_, i) => i !== 1)).toEqual(take.frames.filter((_, i) => i !== 1))
      await expect(page.getByText(`클립을 바꾸면 컷 4개의 찍는 시각을 다시 계산하고 재생 시간을 첫 컷의 ${changed.frames[0].durationMs}ms로 맞춥니다.`)).toBeVisible()
      const clip = page.getByLabel('클립', { exact: true })
      const priorClip = await clip.inputValue()
      const another = await clip.locator('option').evaluateAll((options, previous) =>
        options.map((option) => (option as HTMLOptionElement).value).find((value) => value !== previous), priorClip)
      if (!another) throw new Error('바꿔 볼 동작 클립이 없습니다')
      await clip.selectOption(another)
      const readMotion = async () => (await cameraDraft.readDraft()).document.takes.find(({ id }) => id === take.id)!
      await expect.poll(async () => (await readMotion()).frames.map((frame) => frame.durationMs))
        .toEqual(Array(4).fill(changed.frames[0].durationMs))
      await button('되돌리기').click()
      await expect.poll(readMotion).toEqual(changed)
      await page.getByRole('group', { name: '컷 수' }).getByRole('button', { name: '6' }).click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.takes.find(({ id }) => id === take.id)?.frames.length).toBe(6)
      if (shots) await page.screenshot({ path: join(shots, 'scene-editor-motion-1280.png') })

      if (shots) {
        await page.getByRole('button', { name: '라이브러리' }).first().click()
        await button('픽셀 생쥐').click()
        await button('직접 고치기').click()
        await expect(page.locator('h1')).toContainText('편집기')
        await page.screenshot({ path: join(shots, 'pixel-editor-1280.png') })
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('32px PNG에서 각 여백과 기준점 손잡이를 독립적으로 잡는다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('작은 PNG 시험')
  try {
    const asset = await importScene(fixture.library, { file: join(FIXTURES, 'Kenney-character-a.glb'), name: '작은 캐릭터' })
    const { document: model } = await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()
    const camera = new StageStore<SceneDocument>(asset, SCENE_STAGES.camera)
    const margin = { top: 4, right: 4, bottom: 4, left: 4 }
    const anchor = { x: 16, y: 16 }
    await camera.createDraft({ ...model, renderSettings: {
      ...model.renderSettings, canvas: { width: 32, height: 32 }, margin, anchor
    } }, 'human')

    await writeTestSettings(fixture.userData)
    const app = await electron.launch(fixture.launch)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('작은 캐릭터').click()
      await toStageScreen(page, '조명과 카메라')
      await button('직접 고치기').click()
      await button('캔버스').click()
      await button('1배 보기 끔').click()
      await expect(page.locator('.sc-png-facts').first()).toContainText('32×32px · 1배')

      for (const label of ['위 여백', '오른쪽 여백', '아래 여백', '왼쪽 여백', 'PNG 바닥 기준점']) {
        const grip = button(label)
        await expect(grip).toBeEnabled()
        expect(await grip.evaluate((element) => {
          const { left, right, top, bottom, width, height } = element.getBoundingClientRect()
          return width === 36 && height === 36 && [left + 4, right - 4].every((x) =>
            [top + 4, bottom - 4].every((y) => element.contains(document.elementFromPoint(x, y))))
        })).toBe(true)
      }
      for (const [label, side, dx, dy] of [
        ['위 여백', 'top', 0, 6], ['오른쪽 여백', 'right', -6, 0],
        ['아래 여백', 'bottom', 0, -6], ['왼쪽 여백', 'left', 6, 0]
      ] as const) {
        await dragGrip(page, button(label), dx, dy)
        await expect.poll(async () => (await camera.readDraft()).document.renderSettings.margin[side]).toBe(10)
      }
      expect((await camera.readDraft()).document.renderSettings.anchor).toEqual(anchor)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('256px PNG의 기준점 손잡이를 끌면 놓은 좌표가 저장된다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('PNG 기준점 시험')
  try {
    const asset = await importScene(fixture.library, { file: join(FIXTURES, 'Kenney-character-a.glb'), name: '기준점 캐릭터' })
    const { document: model } = await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()
    const camera = new StageStore<SceneDocument>(asset, SCENE_STAGES.camera)
    await camera.createDraft({ ...model, renderSettings: {
      ...model.renderSettings, canvas: { width: 256, height: 256 }, anchor: { x: 128, y: 240 },
      margin: { top: 127, right: 127, bottom: 127, left: 127 }
    } }, 'human')

    await writeTestSettings(fixture.userData)
    const app = await electron.launch(fixture.launch)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('기준점 캐릭터').click()
      await toStageScreen(page, '조명과 카메라')
      await button('직접 고치기').click()
      await button('캔버스').click()
      await button('1배 보기 끔').click()
      await expect(page.locator('.sc-png-facts').first()).toContainText('256×256px · 1배')
      await expect(page.locator('.sc-checks').getByRole('button', { name: /저장 미리보기 · 동 1번째 컷:.*여백을 침범합니다/ })).toBeVisible()
      const grip = button('PNG 바닥 기준점')
      const canvas = await page.getByLabel('렌더 PNG 미리보기').boundingBox()
      const box = await grip.boundingBox()
      if (!canvas || !box) throw new Error('PNG 기준점 손잡이를 찾을 수 없습니다.')
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      expect(x - canvas.x).toBeCloseTo(128)
      expect(y - canvas.y).toBeCloseTo(240)
      await button('아래 여백').click({ trial: true })

      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(canvas.x + 145, canvas.y + 207, { steps: 4 })
      await page.mouse.up()
      await expect.poll(async () => (await camera.readDraft()).document.renderSettings.anchor).toEqual({ x: 145, y: 207 })
      await button('단계 화면으로').click()
      await button('직접 고치기').click()
      await button('캔버스').click()
      await expect(page.getByText('바닥 기준점 · 145, 207px')).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('3D material chips show off-preset GLB values and save the chosen overrides', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-scene-material-'))
  try {
    // Keep Fox's original roughness (0.58) and give the test copy off-preset metalness too.
    const fox = await readFile(join(FIXTURES, 'Fox.glb'))
    const jsonEnd = 20 + fox.readUInt32LE(12)
    const gltf = JSON.parse(fox.toString('utf8', 20, jsonEnd)) as { materials: { pbrMetallicRoughness: { metallicFactor: number } }[] }
    gltf.materials[0].pbrMetallicRoughness.metallicFactor = 0.25
    const json = Buffer.from(JSON.stringify(gltf))
    const paddedLength = Math.ceil(json.length / 4) * 4
    const header = Buffer.from(fox.subarray(0, 20))
    header.writeUInt32LE(20 + paddedLength + fox.length - jsonEnd, 8)
    header.writeUInt32LE(paddedLength, 12)
    const file = join(temp, 'Fox.glb')
    await writeFile(file, Buffer.concat([header, json, Buffer.alloc(paddedLength - json.length, 0x20), fox.subarray(jsonEnd)]))

    const lib = await createLibrary(join(temp, 'lib'), '재질 시험')
    const asset = await importScene(lib, { file, name: '여우' })
    await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).commitVersion('human')
    const stage = new StageStore<SceneDocument>(asset, SCENE_STAGES.materials)
    const overrides = async () => (await stage.readDraft()).document.materials

    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '여우', exact: true }).click()
      await page.getByRole('button', { name: /재질/ }).first().click()
      await page.getByRole('button', { name: '직접 고치기', exact: true }).click()

      const roughness = page.getByRole('group', { name: '거칠기', exact: true })
      const metalness = page.getByRole('group', { name: '금속성', exact: true })
      await expect(roughness).toContainText('원래 값 58%')
      await expect(metalness).toContainText('원래 값 25%')
      await expect(roughness.getByRole('button', { pressed: true })).toHaveCount(0)
      await expect(metalness.getByRole('button', { pressed: true })).toHaveCount(0)
      expect(await overrides()).toEqual([])

      const roughChip = roughness.getByRole('button', { name: '거칠게' })
      await roughChip.click()
      await expect(roughChip).toHaveAttribute('aria-pressed', 'true')
      await expect(metalness).toContainText('원래 값 25%')
      await expect.poll(overrides).toMatchObject([{ materialIndex: 0, roughness: 1 }])

      const metalChip = metalness.getByRole('button', { name: '없음' })
      await metalChip.click()
      await expect(metalChip).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(overrides).toMatchObject([{ materialIndex: 0, roughness: 1, metalness: 0 }])

      await page.getByRole('button', { name: '가져온 값으로', exact: true }).click()
      await expect(roughness).toContainText('원래 값 58%')
      await expect(metalness).toContainText('원래 값 25%')
      await expect.poll(overrides).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

async function sceneWithPlans(lib: Library) {
  const asset = await importScene(lib, { file: join(FIXTURES, 'Kenney-character-a.glb'), name: '블록 캐릭터' })
  const model = (await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()).document
  const camera = new StageStore<SceneDocument>(asset, SCENE_STAGES.camera)
  const secondStill = { ...model.takes.find((take) => take.kind === 'still')!, id: 'still-again' }
  const walk = { id: 'walk', kind: 'motion' as const, clip: { modelHash: model.model.blob.hash, clipIndex: 2 }, loop: true,
    frames: [0, 150, 300].map((takenAtMs) => ({ takenAtMs, durationMs: 120 })) }
  const slowWalk = { ...walk, id: 'walk-slow', frames: walk.frames.map((frame) => ({ ...frame, durationMs: 180 })) }
  // 03 v1 draws the model at scale 1, which cuts the head (a margin check that names its cut); v2 keeps the fitted import scale.
  await camera.createDraft({ ...model, model: { ...model.model, scale: 1 }, takes: [...model.takes, walk] }, 'human')
  await camera.commitVersion('human')
  await camera.replaceDraft({ ...model, takes: [...model.takes, secondStill, walk, slowWalk] }, 'human', { inputs: [], startedFrom: null }, await camera.readDraft())
  await camera.commitVersion('human')
  return asset
}

test('W74 X02 · 실제 3D 렌더의 검사·재생 컷과 이전 판에서 새 그림 만들기', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('3D 렌더 컷 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const asset = await sceneWithPlans(fixture.library)
    await writeTestSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const player = page.locator('.scene-player').first()
    const tag = player.locator('.pic-tag').first()
    const image = player.locator('.pic img').first()
    const bar = player.locator('.scene-player-bar')
    const position = () => bar.evaluate((element) => {
      const { x, y } = element.getBoundingClientRect()
      return { x, y }
    })
    const render = async (version: number, take?: string) => {
      await page.getByLabel('입력 판').selectOption({ label: `조명과 카메라 ${version}판` })
      if (take) await page.getByLabel('계획').selectOption(take)
      await page.getByLabel('범위').selectOption('all')
      await page.getByLabel('까닭').fill('렌더 컷 시험')
      await button('렌더 실행').click()
      await expect(button('받기')).toBeEnabled({ timeout: 60_000 })
      await button('받기').click()
      await expect(tag).toContainText('작업본 ·')
    }
    const showCut = async (stage: typeof SCENE_STAGES.render | typeof SCENE_STAGES.motion, direction: string, frame: number) => {
      const { document } = await new StageStore<SceneDocument>(asset, stage).readDraft()
      const picture = document.render?.pictureSet.directions.find((row) => row.id === direction)?.frames[frame - 1]
      if (!picture) throw new Error(`${direction} ${frame}번째 렌더가 없습니다`)
      const png = await asset.blobs.get(picture.blob)
      await expect(image).toHaveAttribute('src', `data:image/png;base64,${png.toString('base64')}`)
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(document.render?.pictureSet.canvas.width)
    }

    const expectConfirmed = async (stageId: string, version: number) => {
      await expect(page.locator('.stage-title .hint')).toHaveText(`${version}판 확정`)
      const store = new StageStore<SceneDocument>(asset, stageId)
      expect((await store.readDraft()).document).toEqual((await store.readVersion(version)).document)
    }

    await test.step('정지 렌더에서 검사 지적이 가리키는 방향과 컷 열기', async () => {
      await button('블록 캐릭터').click()
      await toStageScreen(page, '렌더')
      await render(1)
      await page.locator('.checks-folded').getByRole('button', { name: '펼치기' }).first().click()
      await button('서').click()
      await page.locator('.check-row').first().click()
      const check = page.locator('.zoom-text')
      await expect(check).toContainText('투명 여백')
      const cut = /^(동|남|북|서) (\d+)번째 컷/.exec(await check.textContent() ?? '')
      if (!cut) throw new Error('검사 지적이 가리키는 렌더 컷이 없습니다')
      const directions: Record<string, string> = { 동: 'e', 남: 's', 북: 'n', 서: 'w' }
      await expect(tag).toContainText(`${cut[1]} · 컷 ${cut[2]}/1`)
      await expect(player.locator('.pic-mark').first()).toBeVisible()
      await showCut(SCENE_STAGES.render, directions[cut[1]], Number(cut[2]))
    })
    await test.step('동작 렌더의 방향·컷을 바꾸고 재생해도 조작 위치 유지', async () => {
      await toStageScreen(page, '동작')
      await render(2, 'walk')
      await expect(tag).toContainText('동 · 컷 1/3 · 120ms')
      const origin = await position()
      for (const [name, direction] of [['남', 's'], ['북', 'n'], ['서', 'w']]) {
        await button(name).click()
        await expect(tag).toContainText(`${name} · 컷 1/3`)
        await showCut(SCENE_STAGES.motion, direction, 1)
        expect(await position()).toEqual(origin)
      }
      await button('다음 컷').click()
      await expect(tag).toContainText('서 · 컷 2/3 · 120ms · 클립 150ms')
      await showCut(SCENE_STAGES.motion, 'w', 2)
      await button('재생 끔').click()
      await expect(tag).toContainText('서 · 컷 1/3', { timeout: 3_000 })
      await button('재생 켬').click()
      await expect(button('재생 끔')).toBeVisible()
      expect(await position()).toEqual(origin)
    })
    await test.step('두 동작 판을 나란히 볼 때 각 재생 단추가 자기 줄 안에 놓임', async () => {
      await page.getByRole('region', { name: '할 일' }).locator('.todo-next .btn-primary').click()
      await expectConfirmed(SCENE_STAGES.motion, 1)
      const plan = page.getByLabel('계획')
      const existingPlan = await plan.locator('option[value="walk"]').textContent()
      await plan.selectOption('walk-slow')
      await page.getByLabel('범위').selectOption('cuts')
      await page.getByLabel('까닭').fill('컷 한 장만 다시')
      await expect(page.getByText(`작업본 계획 「${existingPlan}」 선택 · 전체 렌더를 받으면 기존 12컷을 바꿈`)).toBeVisible()
      await expect(button('고른 컷 다시 렌더')).toBeDisabled()
      await plan.selectOption('walk')
      await expect(button('고른 컷 다시 렌더')).toBeEnabled()

      await render(2, 'walk-slow')
      await app!.evaluate(({ ipcMain }, channel) => {
        const handlers = (ipcMain as unknown as {
          _invokeHandlers: Map<string, (event: unknown, target: unknown, version: number | null) => unknown>
        })._invokeHandlers
        const original = handlers.get(channel)!
        handlers.set(channel, (event, target, version) => {
          if (version !== 1) return original(event, target, version)
          handlers.set(channel, original)
          return { ok: false, error: '비교 파일을 읽을 수 없습니다' }
        })
      }, SCENE_IPC.renderSet)
      await page.locator('button.ver-card').filter({ has: page.getByText('1판', { exact: true }) }).click()
      await button('겹쳐 보기').click()
      await expect(page.getByText('비교 렌더 읽기 실패 · 비교 파일을 읽을 수 없습니다')).toBeVisible()
      await expect(page.getByText('앞 그림에 이 컷 없음')).toHaveCount(0)
      await button('비교 렌더 다시 읽기').click()
      await expect(page.locator('.scene-compare-overlay .pic-overlay')).toBeVisible()
      await expect(page.getByText(/비교 렌더 읽기 실패/)).toHaveCount(0)
      await page.getByRole('group', { name: '비교 방식' }).locator('summary').click()
      await button('나란히').click()
      const bars = page.locator('.scene-compare .scene-player-bar')
      await expect(bars).toHaveCount(2)
      await expect(bars.locator('.scene-player-dir')).toHaveCount(8)
      for (const row of await bars.all()) {
        const bounds = await row.boundingBox()
        if (!bounds) throw new Error('재생 단추 줄이 보이지 않습니다')
        for (const control of await row.getByRole('button').all()) {
          const box = await control.boundingBox()
          if (!box) throw new Error('재생 단추가 보이지 않습니다')
          expect(box.x).toBeGreaterThanOrEqual(bounds.x)
          expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width)
        }
      }
      await bars.last().getByRole('button', { name: '다음 컷' }).click()
      await expect(page.locator('.scene-compare .pic-tag').last()).toContainText('컷 2/3 · 180ms')
    })
    await test.step('렌더 2판이 있어도 비교에서 고른 1판 서쪽 컷으로 새 시안 만들기', async () => {
      await toStageScreen(page, '렌더')
      await render(2)
      await page.getByLabel('범위').selectOption('cuts')
      await page.getByLabel('입력 판').selectOption({ label: '조명과 카메라 1판' })
      await expect(page.getByText('작업본의 조명과 카메라 2판 선택 또는 전체 렌더', { exact: true })).toBeVisible()
      await expect(button('고른 컷 다시 렌더')).toBeDisabled()
      await page.getByLabel('입력 판').selectOption({ label: '조명과 카메라 2판' })
      await page.locator('.scene-render-cut select').first().selectOption('s')
      await page.getByLabel('까닭').fill('남쪽 컷만 다시')
      await button('고른 컷 다시 렌더').click()
      await expect(button('받기')).toBeEnabled({ timeout: 60_000 })
      await button('받기').click()
      const confirm = page.getByRole('region', { name: '할 일' }).locator('.todo-next .btn-primary')
      await confirm.click()
      await expectConfirmed(SCENE_STAGES.render, 1)
      await render(2, 'still-again')
      await confirm.click()
      await expectConfirmed(SCENE_STAGES.render, 2)

      await page.locator('button.ver-card').filter({ has: page.getByText('1판', { exact: true }) }).click()
      const players = page.locator('.scene-compare .scene-player')
      await expect(players).toHaveCount(2)
      const previous = players.first()
      await previous.getByRole('button', { name: '서', exact: true }).click()
      await expect(previous.locator('.pic-tag')).toContainText('서 · 컷 1/1')
      const { document } = await new StageStore<SceneDocument>(asset, SCENE_STAGES.render).readVersion(1)
      const picture = document.render?.pictureSet.directions.find((row) => row.id === 'w')?.frames[0]
      if (!picture) throw new Error('렌더 1판에 서쪽 컷이 없습니다')
      const png = await asset.blobs.get(picture.blob)
      const src = `data:image/png;base64,${png.toString('base64')}`
      await expect(previous.locator('.pic img')).toHaveAttribute('src', src)
      await previous.getByRole('button', { name: '이 그림으로 픽셀 캐릭터 만들기', exact: true }).click()
      await expect(page.getByAltText('고른 렌더 그림')).toHaveAttribute('src', src)
      const create = button('에셋 만들기')
      await expect(create).toBeEnabled()
      await create.click()
      await expect(page.locator('[data-workspace-design]')).toBeVisible()
      await expect(page.locator('.dw-candidates figure').first().locator('figcaption')).toContainText('3D 렌더 「블록 캐릭터」 1판 · w · 1번째 컷')
    })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
