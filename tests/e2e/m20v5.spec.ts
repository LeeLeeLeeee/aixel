import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { createLibrary, listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { importScene } from '../../src/core/methods/scene/import'
import { StageStore } from '../../src/core/stage'
import { readAssetInputs } from '../../src/core/stages/assetInputs'
import { createCharacter, readCharacterSpec } from '../../src/core/stages/character'
import type { AixelRunsApi } from '../../src/shared/runs'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import { STAGE_IPC, type StageTarget } from '../../src/shared/stages'
import { openNewAsset } from './newAsset'

test('bring a GLB to a render with defaults and use the selected drawing with an empty request', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-v5-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  try {
    const lib = await createLibrary(join(temp, 'lib'), '3D 시험')
    const { asset: fox } = await createCharacter(lib.root, { name: '픽셀 여우', request: '작은 픽셀 여우', gameId: null })
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const shot = (name: string) => shots && page.screenshot({ path: join(shots, name + '.png'), scale: 'css' })
      const title = page.locator('.stage-title h1')
      const more = page.locator('.new-more')
      const shortcut = button('기본값으로 렌더까지')
      const confirm = page.getByRole('region', { name: '할 일' }).locator('.todo-next .btn-primary')
      await page.setViewportSize({ width: 1440, height: 900 })
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, join(__dirname, '..', 'fixtures', 'm9-3d', 'Kenney-character-a.glb'))

      await openNewAsset(page)
      await expect(page.getByRole('button', { name: /^에셋 만들기 · / })).toBeDisabled()
      await button('3D').click()
      await button('GLB 파일 고르기').click()
      await expect(page.getByText('Kenney-character-a.glb')).toBeVisible()
      await expect(more).toHaveJSProperty('open', false)
      await expect(more.locator('summary')).toContainText('탑다운 · 4방향 · 기준 동')
      await expect(button('GLB 가져오기')).toBeInViewport({ ratio: 1 })
      const footer = await button('GLB 가져오기').boundingBox()
      await shot('01-new-3d')
      await more.locator('summary').click()
      const view = page.locator('#new-3d-view')
      await expect(view).toHaveCSS('color-scheme', 'dark')
      await view.selectOption('quarter')
      await expect(more.locator('summary')).toContainText('쿼터뷰')
      await view.selectOption('top-down')
      const base = page.locator('#new-3d-base')
      await base.scrollIntoViewIfNeeded()
      await expect(base).toBeInViewport({ ratio: 1 })
      expect(await button('GLB 가져오기').boundingBox()).toEqual(footer)
      await more.locator('summary').click()
      await button('GLB 가져오기').click()

      await expect(title).toHaveText('모델')
      await expect(shortcut).toBeEnabled()
      await expect(page.locator('.pic-area .pic-tag').first()).toHaveText('작업본', { timeout: 20_000 })
      await shot('02-model-stage')
      const modelAsset = await openAsset(lib, (await listAssetIds(lib)).find((id) => id !== fox.meta.assetId)!)
      const model = new StageStore<SceneDocument>(modelAsset, SCENE_STAGES.model)
      const edit = button('직접 고치기')
      const back = button('단계 화면으로')
      await edit.click()
      await expect(page.locator('.sc-png-facts').first()).toContainText('128×128px')
      await expect(page.locator('.sc-view-label')).toHaveText('자유 보기 · 보기만 바뀜')
      await expect(page.locator('.sc-png-label')).toHaveText('창에서 그린 미리보기 PNG')
      await expect(page.getByText('바닥 기준점 · X 0 · Y 0 · Z 0', { exact: true })).toBeVisible()
      await shot('03-model-editor')

      await button('바닥 기준점 X').press('ArrowRight')
      await expect.poll(async () => (await model.readDraft()).history.done.length).toBe(1)
      await back.click()
      await shortcut.click()
      await expect(title).toHaveText('모델')
      await expect(page.locator('.stage-message')).toContainText('고친 모델이 있습니다')
      expect(await model.listVersions()).toEqual([])
      await edit.click()
      await button('되돌리기').click()
      await expect.poll(async () => (await model.readDraft()).history.done.length).toBe(0)
      await back.click()
      await shortcut.click()

      await expect(title).toHaveText('렌더')
      await expect(button('받아들이기')).toBeEnabled({ timeout: 20_000 })
      for (const id of [SCENE_STAGES.model, SCENE_STAGES.materials, SCENE_STAGES.camera]) {
        expect(await new StageStore(modelAsset, id).listVersions()).toEqual([1])
      }
      const render = new StageStore(modelAsset, SCENE_STAGES.render)
      expect(await render.hasDraft()).toBe(false)
      expect(await render.listVersions()).toEqual([])
      await shot('04-render-result')
      await button('받아들이기').click()
      await expect(confirm).toBeEnabled()
      expect(await render.listVersions()).toEqual([])
      await confirm.click()
      await expect(page.getByText('1판 확정 · 작업본이 확정 판과 같습니다')).toBeVisible()
      await expect(page.getByRole('combobox', { name: '입력 판' })).toHaveCSS('color-scheme', 'dark')

      await button('서').click()
      await expect(page.locator('.scene-player .pic-tag')).toContainText('서 w · 컷 1/1')
      const png = (await page.locator('.scene-player .pic img').getAttribute('src'))!
      await button('이 그림으로 픽셀 캐릭터 만들기').click()
      await expect(more).toHaveJSProperty('open', false)
      await expect(page.getByAltText('고른 렌더 그림')).toHaveAttribute('src', png)
      const request = page.getByRole('textbox', { name: '요청 글', exact: true })
      await expect(request).toHaveValue('')
      await expect(request).toHaveCSS('color-scheme', 'dark')
      await expect(button('에셋 만들기')).toBeEnabled()
      await expect(button('에셋 만들기')).toBeInViewport({ ratio: 1 })
      await shot('05-new-from-render')
      await button('에셋 만들기').click()
      await expect(title).toHaveText('디자인')
      await expect(page.locator('.cand')).toHaveCount(1)
      await expect(page.locator('.cand')).toContainText('그림 세트 「Kenney-character-a」 1판 · w · 1번째 컷')
      const pixel = await openAsset(lib, (await listAssetIds(lib)).find((id) => id !== fox.meta.assetId && id !== modelAsset.meta.assetId)!)
      expect(pixel.meta.name).toBe('Kenney-character-a 픽셀')
      expect((await readCharacterSpec(pixel)).request).toBe('')
      expect(await readAssetInputs(pixel)).toMatchObject([{
        slot: 'design',
        version: { assetId: modelAsset.meta.assetId, stageId: SCENE_STAGES.render, version: 1, hash: (await render.readVersion(1)).documentHash },
        pick: { design: { direction: 'w', frame: 0 } }
      }])

      await button('라이브러리').click()
      await button('픽셀 여우').click()
      await button('바꾸기').click()
      await expect(page.getByRole('combobox', { name: '실행할 AI', exact: true })).toHaveCSS('color-scheme', 'dark')
      await shot('06-stage-ai')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('a render finish leaves the request being written in the library alone', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-v5-navigation-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '3D 시험')
    const asset = await importScene(lib, {
      name: '렌더 시험', file: join(__dirname, '..', 'fixtures', 'm9-3d', 'Kenney-character-a.glb')
    })
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const release = 'm20v5-test:resume-camera-confirm'
      // Pause the real confirmation until the library input has a value.
      await app.evaluate(({ ipcMain }, { confirm, camera, release }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get(confirm)
        if (!original) throw new Error('Stage confirmation handler is missing')
        const resume = new Promise<void>((resolve) => ipcMain.once(release, () => resolve()))
        ipcMain.removeHandler(confirm)
        ipcMain.handle(confirm, async (event, target: StageTarget, ...args: unknown[]) => {
          if (target.stageId === camera) await resume
          return original(event, target, ...args)
        })
      }, { confirm: STAGE_IPC.confirm, camera: SCENE_STAGES.camera, release })

      await button(asset.meta.name).click()
      const shortcut = button('기본값으로 렌더까지')
      await shortcut.click()
      await expect(shortcut).toBeDisabled()
      await button('라이브러리').click()
      await openNewAsset(page)
      const request = page.getByRole('textbox', { name: '요청 글', exact: true })
      const writing = '망토를 두른 고양이 정찰병'
      await request.fill(writing)
      await app.evaluate(({ ipcMain }, release) => { ipcMain.emit(release) }, release)

      const target = { root: lib.root, assetId: asset.meta.assetId, stageId: SCENE_STAGES.render }
      await expect.poll(() => page.evaluate(async ({ root, assetId, stageId }) => {
        const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
        const runs = await aixelRuns.assetRuns(root, assetId)
        return runs.find((run) => run.target.stageId === stageId)?.state
      }, target), { timeout: 20_000 }).toBe('done')
      await expect(page.locator('.stage-title h1')).toHaveCount(0)
      await expect(request).toHaveValue(writing)

      await button('그만두기').click()
      await button(asset.meta.name).click()
      await page.locator('.strip-box[title="렌더"]').click()
      await expect(button('받아들이기')).toBeEnabled()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
