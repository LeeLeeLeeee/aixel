import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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
        const asset = await importScene(library, { file: resolve('tests/fixtures/m9-3d', file), name: file })
        const assetId = asset.meta.assetId
        const model = await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()
        const camera = new StageStore<SceneDocument>(asset, SCENE_STAGES.camera)
        const doc: SceneDocument = {
          ...model.document,
          model: { ...model.document.model, scale },
          takes: [...model.document.takes, {
            id: 'walk', kind: 'motion', clip: { modelHash: model.document.model.blob.hash, clipIndex: clip }, loop: true, frames: [0, 300].map((takenAtMs) => ({ takenAtMs, durationMs: 110 }))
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
        expect(still.render?.pictureSet.directions).toHaveLength(4)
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
        if (file === 'Fox.glb') {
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
