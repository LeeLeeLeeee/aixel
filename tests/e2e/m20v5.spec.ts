import { _electron as electron, expect, test } from '@playwright/test'
import { openStage } from './w82Tabs'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { importScene } from '../../src/core/methods/scene/import'
import type { AixelRunsApi } from '../../src/shared/runs'
import { SCENE_STAGES } from '../../src/shared/scene'
import { STAGE_IPC, type StageTarget } from '../../src/shared/stages'
import { openNewAsset } from './newAsset'

test('a render finish leaves the request being written in the library alone', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-v5-navigation-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '3D 시험')
    const asset = await importScene(lib, {
      name: '렌더 시험', file: join(__dirname, '..', 'fixtures', 'm9-3d', 'Kenney-character-a.glb')
    })
    await writeTestSettings(join(temp, 'electron'))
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
      await openStage(page, /^렌더$/)
      await expect(button('받기')).toBeEnabled()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
