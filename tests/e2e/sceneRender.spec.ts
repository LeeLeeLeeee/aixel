import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { encodePng } from '../../src/core/png'
import { motionStageId, openMotion } from '../../src/core/stages/motions'
import { button, spiritImage } from './w74Tasks'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { importScene } from '../../src/core/methods/scene/import'
import { confirmStage, openStage } from '../../src/core/stages'
import { documentHash, StageStore } from '../../src/core/stage'
import { SCENE_STAGES, type SceneDocument, type SceneRenderTask } from '../../src/shared/scene'
import type { AixelRunsApi, RunStartRequest } from '../../src/shared/runs'

test('renders real GLBs in the app, replacing only a selected motion cut', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-scene-render-'))
  try {
    registerBuiltinMethods()
    const library = await createLibrary(join(temp, 'lib'), '3D 시험')
    const png = join(temp, '기준.png')
    await writeFile(png, encodePng(spiritImage()))
    const { assetId: characterId } = await importPicture(library, png, { name: '쿼터뷰 시험' })
    const character = await openAsset(library, characterId)
    character.meta.viewpoint = 'quarter'
    await saveAssetMeta(character)
    await new StageStore(character, '04-touch').commitVersion('human')
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'user')}`],
      env: { ...process.env, AIXEL_LIBRARY: library.root }
    })
    try {
      const page = await app.firstWindow()
      await app.evaluate(({ app }) => {
        const seen = globalThis as unknown as { renderWindows: number }
        seen.renderWindows = 0
        app.on('browser-window-created', () => { seen.renderWindows++ })
      })
      for (const [file, scale, clip] of [['Fox.glb', 0.01, 1], ['Kenney-character-a.glb', 1, 2]] as const) {
        const fox = file === 'Fox.glb'
        const asset = await importScene(library, { file: resolve('tests/fixtures/m9-3d', file), name: file,
          ...(fox && { view: 'quarter', eightDirections: true }) })
        const assetId = asset.meta.assetId
        const model = await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()
        const camera = new StageStore<SceneDocument>(asset, SCENE_STAGES.camera)
        const frames = Array.from({ length: fox ? 8 : 2 }, (_, i) => ({ takenAtMs: i * 90, durationMs: 110 + i * 10 }))
        const doc: SceneDocument = {
          ...model.document,
          model: { ...model.document.model, scale },
          ...(fox && { camera: { ...model.document.camera, projection: { kind: 'orthographic' as const, span: 3.2 } } }),
          takes: [...model.document.takes, {
            id: 'walk', kind: 'motion', clip: { modelHash: model.document.model.blob.hash, clipIndex: clip }, loop: true, frames
          }]
        }
        await camera.createDraft(doc, 'human')
        const v1 = await camera.commitVersion('human')
        const input = { assetId, stageId: SCENE_STAGES.camera, version: v1.version, hash: v1.documentHash }
        const run = async (stageId: string, payload: SceneRenderTask, seenDraftHash: string | null) => {
          const target = { root: library.root, assetId, stageId }
          const request: RunStartRequest = {
            target, task: { kind: 'method', payload }, worker: { type: 'app', job: 'render', name: '3D 렌더' },
            inputVersion: payload.input.version, seenDraftHash
          }
          const start = await page.evaluate((request) => (globalThis as unknown as { aixelRuns: AixelRunsApi }).aixelRuns.startRun(request), request)
          if (!start.ok) throw new Error(start.error)
          const runId = start.run.runId
          const read = () => page.evaluate(({ target, runId }) => (globalThis as unknown as { aixelRuns: AixelRunsApi }).aixelRuns.assetRuns(target.root, target.assetId)
            .then((runs) => runs.find((run) => run.runId === runId)), { target, runId })
          await expect.poll(async () => (await read())?.state, { timeout: 45_000 }).toMatch(/^(done|failed|canceled)$/)
          const ended = await read()
          if (ended?.state !== 'done') throw new Error(JSON.stringify(ended?.failure ?? ended))
          const reply = await page.evaluate((runId) => (globalThis as unknown as { aixelRuns: AixelRunsApi }).aixelRuns.runResult(runId), runId)
          if (!reply.ok || !reply.result) throw new Error(reply.ok ? 'no render result' : reply.error)
          expect(reply.result.canTakeUnderlay).toBe(false)
          const { aiHash, draftHash } = reply.result
          const answer = await page.evaluate((request) => (globalThis as unknown as { aixelRuns: AixelRunsApi }).aixelRuns.acceptRun(request), { runId, aiHash, draftHash, picks: [] })
          if (!answer.ok) throw new Error(answer.error)
          return (await new StageStore<SceneDocument>(asset, stageId).readDraft()).document
        }
        const still = await run(SCENE_STAGES.render, { scope: 'all', takeId: 'still', input }, null)
        expect(still.render?.context).toMatchObject({ pixelRatio: 1 })
        expect(still.render?.context.webglRenderer).toBeTruthy()
        expect(still.render?.pictureSet.directions).toHaveLength(fox ? 8 : 4)
        const picture = still.render?.pictureSet.directions[0].frames[0].blob
        if (!picture) throw new Error('no PNG')
        const bytes = await asset.blobs.get(picture)
        expect(bytes.readUInt32BE(16)).toBe(128)
        expect(bytes.readUInt32BE(20)).toBe(128)
        const shots = process.env.AIXEL_E2E_SHOTS
        if (shots) await import('node:fs/promises').then(({ mkdir, writeFile }) =>
          mkdir(shots, { recursive: true }).then(() => writeFile(join(shots, `${file}.png`), bytes)))
        const motion = await run(SCENE_STAGES.motion, { scope: 'all', takeId: 'walk', input }, null)
        const set = motion.render?.pictureSet
        if (!set) throw new Error('no motion set')
        expect(set.directions[0].frames[0].blob.hash).not.toBe(set.directions[0].frames[1].blob.hash)
        if (fox) {
          await confirmStage({ root: library.root, assetId, stageId: SCENE_STAGES.motion }, documentHash(motion))
          await button(page, '쿼터뷰 시험').first().click()
          await button(page, '동작').click()
          await page.locator('.ws-stage-nav .ws-task').click()
          await page.getByRole('menuitem', { name: /동작 가져오기/ }).click({ timeout: 8000 })
          const dialog = page.getByRole('dialog', { name: '동작 가져오기' })
          await dialog.getByRole('button', { name: 'Fox.glb · 8방향 × 8컷' }).click({ timeout: 8000 })
          await expect(dialog.getByRole('region', { name: '사용할 방향' }).locator('li')).toHaveText(['오른쪽 아래', '오른쪽 위', '왼쪽 아래', '왼쪽 위'])
          await expect(dialog.getByRole('region', { name: '제외할 방향' }).locator('li')).toHaveText(['오른쪽', '아래쪽(정면)', '위쪽(뒷면)', '왼쪽'])
          await expect.poll(() => dialog.locator('img').evaluateAll(images => images.every(image => image instanceof HTMLImageElement && image.naturalWidth > 0))).toBe(true)
          const player = dialog.getByRole('region', { name: '재생 미리 보기' })
          const image = player.getByRole('img')
          const initial = await image.getAttribute('src')
          await expect.poll(() => image.getAttribute('src')).not.toBe(initial)
          const name = dialog.getByRole('textbox', { name: '동작 이름' })
          await expect(name).toHaveValue('Fox.glb')
          await name.fill('여우 걷기')
          if (shots) await dialog.screenshot({ path: join(shots, 'j5-import-render.png') })
          await dialog.getByRole('button', { name: '동작으로 확정' }).click()
          await expect(dialog).toBeHidden()
          const { motions } = (await openAsset(library, characterId)).meta
          expect(Object.keys(motions)).toEqual(['여우 걷기', '여우 걷기-ne', '여우 걷기-sw', '여우 걷기-nw'])
          const imported = await openMotion({ root: library.root, assetId: characterId, stageId: motionStageId(motions['여우 걷기']) })
          expect(imported.frames.map(row => row.durationMs)).toEqual(frames.map(row => row.durationMs))
          await expect(page.locator('.ws-crumb-menu').filter({ hasText: '여우 걷기' })).toBeVisible()
          const directionMenu = page.locator('.ws-crumb-menu').filter({ hasText: '기준 방향' })
          await directionMenu.click()
          await page.getByRole('menu', { name: '방향' }).getByRole('menuitemcheckbox', { name: '왼쪽 아래', exact: true }).click()
          await expect(page.locator('.ws-crumb-menu').filter({ hasText: '왼쪽 아래' })).toBeVisible()
          const rerender = await run(SCENE_STAGES.motion, {
            scope: 'cuts', takeId: 'walk', input, draftHash: documentHash(motion), cuts: [{ direction: set.baseDirection, frame: 1 }]
          }, documentHash(motion))
          expect(rerender.render?.pictureSet).toEqual(set)
          // The reused window posed a clip last; the rest-pose still must come out as before.
          const stillAgain = await run(SCENE_STAGES.render, { scope: 'all', takeId: 'still', input }, documentHash(still))
          expect(stillAgain.render?.pictureSet).toEqual(still.render?.pictureSet)
          const closeUp: SceneDocument = { ...doc, camera: { ...doc.camera, projection: { kind: 'orthographic', span: 0.5 } } }
          await camera.replaceDraft(closeUp, 'human', { inputs: [], startedFrom: null }, await camera.readDraft())
          const v2 = await camera.commitVersion('human')
          const nextInput = { ...input, version: v2.version, hash: v2.documentHash }
          const clipped = await run(SCENE_STAGES.render, { scope: 'all', takeId: 'still', input: nextInput }, documentHash(stillAgain))
          const target = { root: library.root, assetId, stageId: SCENE_STAGES.render }
          const status = await openStage(target)
          expect(status.draft?.documentHash).toBe(documentHash(clipped))
          await expect(confirmStage(target, documentHash(clipped))).rejects.toThrow('투명 여백')
        } else {
          // Seven jobs so far shared one hidden window. Crash it while idle: the next job opens a new one and still renders.
          expect(await app.evaluate(() => (globalThis as unknown as { renderWindows: number }).renderWindows)).toBe(1)
          await app.evaluate(({ webContents }) => {
            for (const contents of webContents.getAllWebContents()) if (contents.getURL().includes('sceneRender')) contents.forcefullyCrashRenderer()
          })
          await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
          const afterCrash = await run(SCENE_STAGES.render, { scope: 'all', takeId: 'still', input }, documentHash(still))
          expect(afterCrash.render?.pictureSet).toEqual(still.render?.pictureSet)
          expect(await app.evaluate(() => (globalThis as unknown as { renderWindows: number }).renderWindows)).toBe(2)
        }
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
