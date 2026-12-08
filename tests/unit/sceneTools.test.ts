import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { setMethodRun } from '../../src/core/ai/methodAccess'
import { aiDraftStageId } from '../../src/core/aiDraft'
import { readJson, writeFileAtomic, writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import type { MethodRunComparisonContext } from '../../src/core/method'
import { registerSceneRenderer } from '../../src/core/methods/scene/renderer'
import { scenePreviewTool, sceneReadTool, sceneSetTool } from '../../src/core/methods/scene/runTools'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { importScene } from '../../src/core/methods/scene/import'
import { applySceneValues, assertScenePaths, sceneRunValues } from '../../src/core/methods/scene/runValues'
import { sceneRuns } from '../../src/core/methods/scene/runs'
import { documentHash, StageStore } from '../../src/core/stage'
import { SCENE_METHOD, SCENE_STAGES, type SceneDocument, type SceneRenderRequest } from '../../src/shared/scene'
import type { SceneRunPath } from '../../src/shared/sceneRuns'
import { tempLibrary } from './helpers'

it('accepts disjoint scene edits, requires a choice only for the same value, and rejects changes outside the key', async () => {
  const lib = await tempLibrary()
  const asset = await importScene(lib, { file: resolve('tests/fixtures/m9-3d/Fox.glb'), name: '3D 시험' })
  const base = (await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()).document
  const ambient = ['lighting', 'ambientIntensity'] satisfies SceneRunPath
  const intensity = ['lighting', 'key', 'intensity'] satisfies SceneRunPath
  const elevation = ['lighting', 'key', 'elevationDeg'] satisfies SceneRunPath
  const scope = {
    kind: 'scene-edit' as const, reason: '조명 조정', takeId: base.takes[0].id,
    cut: { direction: base.camera.baseDirection, frame: 0 }, paths: [ambient, intensity]
  }
  const ctx: MethodRunComparisonContext = {
    blobs: asset.blobs, stage: { asset, id: SCENE_STAGES.camera }, scope, mineEdits: [], inputs: [],
    directory: asset.dir, resourceRoot: process.cwd(),
    run: {
      runId: 'scene-test', target: { root: lib.root, assetId: asset.meta.assetId, stageId: SCENE_STAGES.camera },
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
      baseHash: documentHash(base)
    }
  }
  const ai = applySceneValues(base, [{ path: ambient, after: 0.1 }, { path: intensity, after: 0.2 }])
  const mine = applySceneValues(base, [{ path: ambient, after: 0.3 }, { path: elevation, after: 10 }])
  expect(sceneRunValues(base, ai, mine, scope).map(({ path, conflict }) => ({ path, conflict }))).toEqual([
    { path: ambient, conflict: true }, { path: intensity, conflict: false }
  ])
  await expect(sceneRuns.take(base, ai, mine, { picks: [] }, ctx)).rejects.toThrow('겹친 값마다')
  const [edit] = await sceneRuns.take(base, ai, mine, { picks: [{ path: ambient, keep: 'mine' }] }, ctx)
  expect(edit).toMatchObject({ type: 'value', after: { ambientIntensity: 0.3, key: { intensity: 0.2, elevationDeg: 10 } } })
  await expect(sceneRuns.take(base, ai, mine, { picks: [] }, { ...ctx, mineEdits: null })).rejects.toThrow('모델이나 입력 작업본')
  const escaped = applySceneValues(ai, [{ path: elevation, after: 10 }])
  await expect(sceneRuns.take(base, escaped, base, { picks: [] }, ctx)).rejects.toThrow('허용한 장면 값 밖')
  expect(() => assertScenePaths([ambient], SCENE_STAGES.materials)).toThrow('이 단계에서')
  expect(() => applySceneValues(base, [{ path: intensity, after: -1 }])).toThrow()
})

it('requires the app for scene preview and applies one scoped value edit to the AI copy', async () => {
  const keys = new KeyRing()
  const lib = await tempLibrary()
  const asset = await importScene(lib, { file: resolve('tests/fixtures/m9-3d/Fox.glb'), name: '열쇠 시험' })
  const base = (await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()).document
  const stageId = SCENE_STAGES.camera
  const runId = 'scene-tools'
  const path = ['lighting', 'ambientIntensity'] satisfies SceneRunPath
  const cut = { direction: base.camera.baseDirection, frame: 0 }
  const aiDraft = aiDraftStageId(stageId, runId)
  const scope = { kind: 'scene-edit', reason: '빛 낮추기', cut, takeId: base.takes[0].id, paths: [path] }
  const key = keys.issue({ runId, libraryRoot: lib.root, assets: [asset.meta.assetId], stageId, aiDraft, methodId: SCENE_METHOD, methodScope: scope, permission: 'edit' })
  const ctx = { key, isLive: () => keys.isLive(key.token) }
  await expect(scenePreviewTool.run(ctx, cut)).rejects.toThrow('앱에서 렌더하세요')
  const renderer = { name: 'fixture', version: '1' }
  registerSceneRenderer({
    id: renderer,
    async run({ directory }) {
      const request = await readJson(join(directory, 'request.json')) as SceneRenderRequest
      const { width, height } = base.renderSettings.canvas
      const anchor = base.renderSettings.anchor
      const image = blankImage(width, height)
      setPixel(image, anchor.x, anchor.y - 1, '#445566')
      const png = encodePng(image)
      const cuts = await Promise.all(request.cuts.map(async ({ direction, frame, path }) => {
        await writeFileAtomic(join(directory, path), png)
        return { direction, frame, path, hash: sha256(png), projection: {
          anchor, bounds: { left: anchor.x, right: anchor.x + 1, top: anchor.y - 1, bottom: anchor.y }, depthClipped: false
        } }
      }))
      await writeJsonAtomic(join(directory, 'out/result.json'), {
        schemaVersion: 1, renderer, context: { webglRenderer: 'fixture', pixelRatio: 1, antialiasSamples: 0 }, cuts
      })
    }
  })
  const stage = new StageStore<SceneDocument>(asset, stageId)
  await stage.createDraft(base, 'human')
  const copy = new StageStore<SceneDocument>(asset, aiDraft)
  await copy.createDraft(base, `run:${runId}`)
  await setMethodRun(asset, stageId, runId)
  const baseHash = documentHash(base)
  const { text } = await sceneReadTool.run(ctx, {})
  expect(JSON.parse(text)).toMatchObject({ baseHash, values: [{ path, value: base.lighting.ambientIntensity }] })
  const change = { path, before: base.lighting.ambientIntensity, after: base.lighting.ambientIntensity / 2 }
  const edit = { baseHash, reason: '빛 낮추기', changes: [change] }
  await expect(sceneSetTool.run({ ...ctx, key: { ...key, permission: 'read' } }, edit)).rejects.toThrow('읽기만')
  await expect(sceneSetTool.run(ctx, { ...edit, changes: [{ ...change, path: ['lighting', 'key', 'intensity'] }] })).rejects.toThrow('허용한')
  const saved = await sceneSetTool.run(ctx, edit)
  expect(saved.images.map(({ label }) => label)).toEqual(['편집 전', '편집 후'])
  expect((await copy.readDraft()).document.lighting.ambientIntensity).toBe(change.after)
  expect((await stage.readDraft()).document.lighting.ambientIntensity).toBe(change.before)
  await setMethodRun(asset, stageId, 'new-scene-run')
  await expect(sceneSetTool.run(ctx, edit)).rejects.toThrow('앞 실행 결과')
  await keys.revoke(key.token)
  await expect(sceneSetTool.run(ctx, edit)).rejects.toThrow('끊긴 열쇠')
  expect((await copy.readDraft()).document.lighting.ambientIntensity).toBe(change.after)
})

it('keeps every scene tool input free of tuples, which Codex drops from its tool list', async () => {
  const { z } = await import('zod')
  for (const tool of [sceneReadTool, scenePreviewTool, sceneSetTool]) {
    const schema = JSON.stringify(z.toJSONSchema(z.object(tool.input), { io: 'input', unrepresentable: 'any' }))
    expect(schema, tool.name).not.toContain('prefixItems')
    expect(schema, tool.name).not.toContain('"items":false')
  }
})
