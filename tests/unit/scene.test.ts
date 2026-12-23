import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { expect, it, vi } from 'vitest'
import { previewCommand } from '../../src/cli/commands/preview'
import { aiDraftStageId } from '../../src/core/aiDraft'
import { openAsset, saveAssetMeta, type AssetHandle } from '../../src/core/asset'
import type { EditChange } from '../../src/core/edits'
import { writeExportBundle } from '../../src/core/exportBundle'
import { hashJson, sha256 } from '../../src/core/hash'
import { importPicture } from '../../src/core/importPicture'
import { libraryPaths, listAssetIds } from '../../src/core/library'
import { pixelMethod } from '../../src/core/methods/pixel'
import type { MethodRunComparisonContext } from '../../src/core/method'
import { registerSceneWorkflow, sceneMethod } from '../../src/core/methods/scene'
import { applySceneChange, sceneFieldChange, sceneModelChange } from '../../src/core/methods/scene/changes'
import { checkSceneDocument } from '../../src/core/methods/scene/checks'
import { sceneSettingsHash } from '../../src/core/methods/scene/document'
import { importScene, inspectSceneModel, replaceSceneModel, sceneCameraPreset } from '../../src/core/methods/scene/import'
import { readScenePreview, writeScenePreview } from '../../src/core/methods/scene/preview'
import * as renderer from '../../src/core/methods/scene/renderer'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { documentHash, StageStore } from '../../src/core/stage'
import {
  acceptPixelStage, chooseUpstream, confirmStage, createCharacter, openStage, pickCandidate, prepareStageRun, runPixelStage
} from '../../src/core/stages'
import { readAssetOutput } from '../../src/core/stages/assetInputs'
import { exportStageOf } from '../../src/core/stages/kinds'
import { importMotion, motionImportSources } from '../../src/core/stages/motionImport'
import { motionStageId, openMotion } from '../../src/core/stages/motions'
import type { PictureSet } from '../../src/shared/assetInputs'
import { SCENE_STAGES, type SceneDocument, type SceneRenderInputRef, type SceneTake } from '../../src/shared/scene'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const { model, materials, camera, render, motion } = SCENE_STAGES
const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/m9-3d/${name}`, import.meta.url))
const target = (asset: AssetHandle, stageId: string) => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })
const sceneStore = (asset: AssetHandle, stageId: string) => new StageStore<SceneDocument>(asset, stageId)
const pythonPath = process.env.AIXEL_TEST_PYTHON
const previewEnv = { renderer: { name: 'fixture', version: '1' }, context: { webglRenderer: 'fixture', pixelRatio: 1 as const, antialiasSamples: 0 } }

async function confirm(asset: AssetHandle, stageId: string) {
  const where = target(asset, stageId)
  const { draft } = await openStage(where)
  if (!draft) throw new Error('작업본이 없습니다.')
  return confirmStage(where, draft.documentHash)
}

async function makeScene(file = 'Fox.glb') {
  const lib = await tempLibrary()
  const asset = await importScene(lib, { file: fixture(file), name: '3D 시험' })
  return { lib, asset }
}

function figure(doc: SceneDocument, color = RED) {
  const { width, height } = doc.renderSettings.canvas
  const image = blankImage(width, height)
  for (let y = 10; y < 85; y++) {
    for (let x = 25; x < 55; x++) setPixel(image, x, y, x === 25 || x === 54 || y === 84 ? DARK : color)
  }
  return encodePng(image)
}

it('GLB를 검증한 뒤 에셋을 만들고 단계 제한을 AI 사본에도 적용한다', async () => {
  const { lib, asset } = await makeScene()
  const corrupt = join(await tempDir(), '잘못된.glb')
  await writeFile(corrupt, 'invalid GLB')
  await expect(importScene(lib, { file: corrupt, name: '실패' })).rejects.toThrow('가져오기 실패')
  expect(await listAssetIds(lib)).toEqual([asset.meta.assetId])

  const doc = (await sceneStore(asset, model).readDraft()).document
  const info = await inspectSceneModel(doc, asset.blobs)
  expect(info.clips.map(({ name }) => name)).toEqual(['Survey', 'Walk', 'Run'])
  await confirm(asset, model)
  await openStage(target(asset, materials))
  const person = sceneStore(asset, materials)
  const ai = sceneStore(asset, aiDraftStageId(materials, 'scene-test'))
  const start = (await person.readDraft()).document
  await ai.createDraft(start, 'run:scene-test')
  const edits = [{ materialIndex: 0, modelHash: start.model.blob.hash, roughness: 0.5 }]
  await ai.saveEdit({
    author: 'run:scene-test', reason: '재질 변경', baseHash: documentHash(start),
    changes: [sceneFieldChange(start, 'materials', edits)]
  })
  expect((await ai.readDraft()).document.materials).toEqual(edits)
  expect((await person.readDraft()).document).toEqual(start)
  await ai.undo()
  expect((await ai.readDraft()).document).toEqual(start)
  await ai.redo()
  const edited = (await ai.readDraft()).document
  await expect(ai.saveEdit({
    author: 'run:scene-test', reason: '다른 단계 변경', baseHash: documentHash(edited),
    changes: [sceneFieldChange(edited, 'camera', sceneCameraPreset('quarter'))]
  })).rejects.toThrow('이 단계에서는 장면의 camera')
})

it('01에서 GLB를 바꾸고 모델에 매인 재질과 클립을 편집 한 번으로 되돌린다', async () => {
  const { asset } = await makeScene()
  const stage = sceneStore(asset, model)
  const original = await stage.readDraft()
  const doc = original.document
  const seeded: SceneDocument = {
    ...doc,
    model: { ...doc.model, scale: 0.01 },
    materials: [{ modelHash: doc.model.blob.hash, materialIndex: 0, roughness: 0.5 }],
    takes: [...doc.takes, {
      id: 'walk', kind: 'motion', clip: { modelHash: doc.model.blob.hash, clipIndex: 1 },
      frames: [{ takenAtMs: 0, durationMs: 100 }], loop: true
    }]
  }
  await stage.replaceDraft(seeded, 'human', { inputs: [], startedFrom: null }, original)
  const file = fixture('Kenney-character-a.glb')
  await expect(replaceSceneModel(asset, { file, baseHash: documentHash(doc) })).rejects.toThrow()
  expect((await stage.readDraft()).document).toEqual(seeded)

  const ai = sceneStore(asset, aiDraftStageId(model, 'scene-test'))
  await ai.createDraft(seeded, 'run:scene-test')
  await expect(ai.saveEdit({
    author: 'run:scene-test', reason: 'GLB 변경 시도', baseHash: documentHash(seeded),
    changes: [sceneModelChange(seeded, seeded)]
  })).rejects.toThrow('GLB는 모델에서')
  const replaced = await replaceSceneModel(asset, { file, baseHash: documentHash(seeded) })
  expect(replaced).toMatchObject({ removedMaterials: [0], removedTakes: ['walk'] })
  const next = (await stage.readDraft()).document
  expect(documentHash(next)).toBe(replaced.documentHash)
  expect(next.model).toMatchObject({ blob: { hash: sha256(await readFile(file)) }, scale: 0.01 })
  expect(next.materials).toEqual([])
  expect(next.takes).toEqual(doc.takes)
  await stage.undo()
  expect((await stage.readDraft()).document).toEqual(seeded)
  await stage.redo()
  expect((await stage.readDraft()).document).toEqual(next)
})

it('CLI와 앱은 설정별로 저장한 미리보기만 읽고 작업본을 고치지 않는다', async () => {
  const { lib, asset } = await makeScene('Kenney-character-a.glb')
  const stage = sceneStore(asset, model)
  const doc = (await stage.readDraft()).document
  const png = figure(doc)
  const out = join(await tempDir(), 'preview.png')
  const args = { positional: [lib.root, asset.meta.assetId], options: { stage: model, out } }
  expect(await openStage(target(asset, model))).toMatchObject({ draft: { preview: null }, scene: { settingsHash: sceneSettingsHash(doc) } })
  await expect(previewCommand(args)).rejects.toThrow('앱에서 열면 미리보기를 그립니다.')
  await expect(previewCommand({ ...args, options: { stage: render, out } })).rejects.toThrow('앱에서 렌더하세요.')
  await expect(writeScenePreview(doc, asset.blobs, encodePng(blankImage(1, 1)), previewEnv)).rejects.toThrow('128×128px')
  const rgb = PNG.sync.write(PNG.sync.read(png), { colorType: 2 })
  await expect(writeScenePreview(doc, asset.blobs, rgb, previewEnv)).rejects.toThrow('8비트 RGBA PNG')
  expect(await readScenePreview(doc, asset.blobs)).toBeNull()
  expect(await writeScenePreview(doc, asset.blobs, png, previewEnv)).toBe(sha256(png))
  expect((await stage.readDraft()).document).toEqual(doc)
  expect(await sceneMethod.renderPreview(doc, { blobs: asset.blobs })).toEqual(png)
  await previewCommand(args)
  expect(await readFile(out)).toEqual(png)

  await stage.saveEdit({
    author: 'human', reason: '모델 축척 변경', baseHash: documentHash(doc),
    changes: [sceneFieldChange(doc, 'model', { ...doc.model, scale: 2 })]
  })
  await expect(previewCommand(args)).rejects.toThrow('앱에서 열면 미리보기를 그립니다.')
  expect(await readScenePreview((await stage.readDraft()).document, asset.blobs)).toBeNull()
  expect(await readScenePreview(doc, asset.blobs)).toEqual(png)
  const active = vi.spyOn(renderer, 'sceneRendererId').mockReturnValue({ ...previewEnv.renderer, version: '2' })
  try {
    expect(await readScenePreview(doc, asset.blobs)).toBeNull()
    active.mockReturnValue(previewEnv.renderer)
    expect(await readScenePreview(doc, asset.blobs)).toEqual(png)
    await writeScenePreview((await stage.readDraft()).document, asset.blobs, png, {
      ...previewEnv, context: { ...previewEnv.context, webglRenderer: '다른 GPU' }
    })
    expect(await readScenePreview(doc, asset.blobs)).toBeNull()
  } finally {
    active.mockRestore()
  }
})


it.each(['Fox.glb', 'Kenney-character-a.glb'])('%s 경계로 기본 배율, 바닥 기준점과 카메라를 잡는다', async (file) => {
  const { asset } = await makeScene(file)
  const doc = (await sceneStore(asset, model).readDraft()).document
  const get = vi.spyOn(asset.blobs, 'get')
  const [info, same] = await Promise.all([inspectSceneModel(doc, asset.blobs), inspectSceneModel(doc, asset.blobs)])
  expect(same).toBe(info)
  expect(get).toHaveBeenCalledTimes(1)
  const { min, max } = info.scenes[doc.model.sceneIndex].bounds!
  expect(doc.model.scale * Math.max(max.x - min.x, max.y - min.y, max.z - min.z)).toBeCloseTo(1)
  expect(doc.model.ground.y).toBeCloseTo(min.y * doc.model.scale)
  expect(doc.model.ground.z).toBeCloseTo((max.z + min.z) * doc.model.scale / 2)
  expect(doc.camera.target.y).toBeCloseTo((max.y + min.y) * doc.model.scale / 2)
  expect(Object.fromEntries(sceneCameraPreset('top-down', true).directions.map(({ id, azimuthDeg }) => [id, azimuthDeg])))
    .toEqual({ s: 0, sw: 45, w: 90, nw: 135, n: 180, ne: 225, e: 270, se: 315 })
  await writeFile(asset.blobs.path(doc.model.blob), Buffer.from('다른 파일'))
  await expect(inspectSceneModel(doc, asset.blobs)).rejects.toThrow('모델 GLB를 열 수 없습니다.')
})

it('새 01 판에서 시작해도 재질과 03 구도를 남기며 GLB 교체로 빠진 값만 알린다', async () => {
  const { asset } = await makeScene()
  const stage01 = sceneStore(asset, model)
  const stage02 = sceneStore(asset, materials)
  const stage03 = sceneStore(asset, camera)
  const edit = async (stage: StageStore<SceneDocument>, changes: (doc: SceneDocument) => EditChange[]) => {
    const { document } = await stage.readDraft()
    await stage.saveEdit({ author: 'human', reason: '시험 편집', baseHash: documentHash(document), changes: changes(document) })
  }
  await confirm(asset, model)
  await openStage(target(asset, materials))
  await edit(stage02, (doc) => [sceneFieldChange(doc, 'materials', [{ modelHash: doc.model.blob.hash, materialIndex: 0, roughness: 0.5 }])])
  await confirm(asset, materials)
  await openStage(target(asset, camera))
  const customCamera = sceneCameraPreset('quarter')
  await edit(stage03, (doc) => [
    sceneFieldChange(doc, 'camera', customCamera),
    sceneFieldChange(doc, 'takes', [...doc.takes, {
      id: 'walk', kind: 'motion', clip: { modelHash: doc.model.blob.hash, clipIndex: 1 },
      frames: [{ takenAtMs: 0, durationMs: 100 }], loop: true
    }])
  ])
  await confirm(asset, camera)
  await edit(stage01, (doc) => [sceneFieldChange(doc, 'model', { ...doc.model, scale: 0.02 })])
  await confirm(asset, model)
  expect((await chooseUpstream(target(asset, materials), model, 'restart')).inputCopyWarnings).toBeUndefined()
  expect((await stage02.readDraft()).document.materials[0].roughness).toBe(0.5)
  await confirm(asset, materials)
  expect((await chooseUpstream(target(asset, camera), materials, 'restart')).inputCopyWarnings).toBeUndefined()
  expect((await stage03.readDraft()).document).toMatchObject({
    model: { scale: 0.02 }, camera: customCamera, takes: [{ id: 'still' }, { id: 'walk' }]
  })
  await confirm(asset, camera)

  await replaceSceneModel(asset, { file: fixture('Kenney-character-a.glb'), baseHash: documentHash((await stage01.readDraft()).document) })
  await confirm(asset, model)
  expect((await chooseUpstream(target(asset, materials), model, 'restart')).inputCopyWarnings).toEqual([expect.stringContaining('재질 번호 0')])
  expect((await stage02.readDraft()).document.materials).toEqual([])
  await confirm(asset, materials)
  expect((await chooseUpstream(target(asset, camera), materials, 'restart')).inputCopyWarnings).toEqual([
    expect.stringContaining('재질 번호 0'), expect.stringContaining('「walk」')
  ])
  expect((await stage03.readDraft()).document).toMatchObject({ materials: [], camera: customCamera, takes: [{ id: 'still' }] })
})

it('AI 사본과 받아들이기는 단계별 허용 경로와 고른 범위를 각각 지킨다', async () => {
  const { asset } = await makeScene()
  const { document: base } = await sceneStore(asset, model).readDraft()
  const change = sceneFieldChange(base, 'lighting', { ...base.lighting, ambientIntensity: 1 })
  const cameraContext = { blobs: asset.blobs, stage: { asset, id: camera } }
  await expect(applySceneChange(base, change, { blobs: asset.blobs }, 'forward')).rejects.toThrow('이 단계에서는')
  const ai = sceneStore(asset, aiDraftStageId(camera, 'scope'))
  await ai.createDraft(base, 'run:scope')
  const save = (changes: [typeof change]) => ai.saveEdit({ author: 'run:scope', reason: '범위 시험', baseHash: documentHash(base), changes })
  await expect(save([sceneFieldChange(base, 'renderSettings', { ...base.renderSettings, outline: true })])).rejects.toThrow('AI는 장면 설정')
  await expect(save([sceneFieldChange(base, 'camera', sceneCameraPreset('quarter'))])).rejects.toThrow('카메라 시점')
  const newCamera = { ...base.camera, projection: { kind: 'orthographic', span: 3 } as const }
  const cameraEdit = sceneFieldChange(base, 'camera', newCamera)
  await save([cameraEdit])
  await ai.undo()
  await save([change])
  const updated = (await ai.readDraft()).document

  const originalRuns = sceneMethod.runs
  const ctx: MethodRunComparisonContext = {
    ...cameraContext, run: { target: target(asset, camera), runId: 'scope', worker: { type: 'app', job: 'script', name: '시험' }, baseHash: documentHash(base) },
    inputs: [], directory: asset.dir, resourceRoot: asset.dir, mineEdits: [],
    scope: { kind: 'scene-edit', paths: [['lighting', 'ambientIntensity']] }
  }
  try {
    const take = vi.fn(async () => [change])
    registerSceneWorkflow({ runs: {
      take, tools: () => [], prepare: async () => { throw new Error('시험에서 호출하지 않습니다.') },
      compare: async () => ({ summary: { beforePreview: null, afterPreview: null }, detail: null })
    } })
    await expect(sceneMethod.runs!.take(base, updated, base, null, {
      ...ctx, scope: { kind: 'scene-edit', paths: [['lighting', 'key', 'intensity']] }
    })).rejects.toThrow('범위 밖')
    expect(take).not.toHaveBeenCalled()
    await expect(sceneMethod.runs!.take(base, updated, base, null, ctx)).resolves.toEqual([change])
    await expect(sceneMethod.runs!.take(base, { ...base, camera: newCamera }, base, null, ctx)).rejects.toThrow('범위 밖')
    take.mockResolvedValueOnce([cameraEdit])
    await expect(sceneMethod.runs!.take(base, { ...base, camera: newCamera }, base, null, {
      ...ctx, scope: { kind: 'scene-edit', paths: [['camera', 'projection']] }
    })).resolves.toEqual([cameraEdit])
    take.mockResolvedValueOnce([sceneFieldChange(base, 'lighting', { ...base.lighting, key: { ...base.lighting.key, intensity: 3 } })])
    await expect(sceneMethod.runs!.take(base, updated, base, null, ctx)).rejects.toThrow('범위 밖')
  } finally {
    sceneMethod.runs = originalRuns
  }
})

async function rendered(asset: AssetHandle, doc: SceneDocument, input: SceneRenderInputRef, take: SceneTake, color = RED) {
  const { hash } = await asset.blobs.put(figure(doc, color), 'png')
  const blob = { hash, ext: 'png' as const }
  const { canvas, anchor } = doc.renderSettings
  const pictureSet: PictureSet = {
    schemaVersion: 1, view: doc.camera.view, baseDirection: doc.camera.baseDirection, canvas, anchor, loop: take.loop,
    directions: doc.camera.directions.map(({ id }) => ({ id, frames: take.frames.map((frame) => ({ ...frame, blob })) }))
  }
  const result: NonNullable<SceneDocument['render']> = {
    takeId: take.id, input, settingsHash: sceneSettingsHash(doc), pictureSet, pictureSetHash: hashJson(pictureSet),
    renderer: { name: 'fixture', version: '1' }, context: { webglRenderer: 'fixture', pixelRatio: 1, antialiasSamples: 0 },
    cuts: doc.camera.directions.flatMap(({ id: direction }) => take.frames.map((_, frame) => ({
      direction, frame, projection: { bounds: { left: 25, top: 10, right: 55, bottom: 85 }, anchor, depthClipped: false }
    })))
  }
  return { ...doc, render: result }
}

it('04와 05는 03 입력 판과 계획 종류를 검증하고 확정한 컷을 디자인 입력으로 넘긴다', async () => {
  const { lib, asset } = await makeScene()
  await confirm(asset, model)
  await confirm(asset, materials)
  await openStage(target(asset, camera))
  const cameraStore = sceneStore(asset, camera)
  const start = (await cameraStore.readDraft()).document
  const still = start.takes[0]
  const walk: SceneTake = {
    id: 'walk', kind: 'motion', clip: { modelHash: start.model.blob.hash, clipIndex: 1 },
    frames: [{ takenAtMs: 0, durationMs: 100 }, { takenAtMs: 200, durationMs: 120 }], loop: true
  }
  await cameraStore.saveEdit({
    author: 'human', reason: '동작 계획', baseHash: documentHash(start),
    changes: [sceneFieldChange(start, 'takes', [still, walk])]
  })
  await confirm(asset, camera)
  const source = (await cameraStore.latestVersion())!
  const input: SceneRenderInputRef = { assetId: asset.meta.assetId, stageId: camera, version: source.version, hash: source.documentHash }
  const origin = { inputs: [input], startedFrom: input }
  const stillDoc = await rendered(asset, source.document, input, still)
  const clipDoc = await rendered(asset, source.document, input, walk)
  const ctx = (id: string) => ({ blobs: asset.blobs, stage: { asset, id } })

  expect(await checkSceneDocument(stillDoc, ctx(motion))).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'render-take-kind' })]))
  expect(await checkSceneDocument(clipDoc, ctx(render))).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'render-take-kind' })]))
  const forged = { ...stillDoc, render: { ...stillDoc.render, input: { ...input, hash: '0'.repeat(64) } } }
  expect(await checkSceneDocument(forged, ctx(render))).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'render-input' })]))
  await sceneStore(asset, render).createDraft(stillDoc, 'tool:scene-test', origin)
  await sceneStore(asset, motion).createDraft(clipDoc, 'tool:scene-test', origin)
  await expect(readAssetOutput(lib.root, {
    slot: 'design', assetId: asset.meta.assetId, stageId: motion, version: 1, hash: documentHash(clipDoc)
  })).rejects.toMatchObject({ code: 'ENOENT' })
  await confirm(asset, render)
  await confirm(asset, motion)
  const outputPin = async (stageId: string) => {
    const saved = (await sceneStore(asset, stageId).latestVersion())!
    return { slot: 'design', assetId: asset.meta.assetId, stageId, version: saved.version, hash: saved.documentHash }
  }
  const get = vi.spyOn(asset.blobs, 'get')
  const renderCtx = ctx(render)
  await expect(checkSceneDocument(stillDoc, renderCtx)).resolves.toEqual([])
  expect(get).not.toHaveBeenCalled()
  await expect(checkSceneDocument(stillDoc, renderCtx, { pngs: true })).resolves.toEqual([])
  expect(get).toHaveBeenCalledTimes(stillDoc.render.pictureSet.directions.length)
  get.mockClear()
  expect(await sceneMethod.output!(stillDoc, renderCtx)).toEqual({ shape: 'picture-set', set: stillDoc.render.pictureSet })
  expect(get).not.toHaveBeenCalled()
  expect((await readAssetOutput(lib.root, await outputPin(render))).output).toEqual({ shape: 'picture-set', set: stillDoc.render.pictureSet })
  const motionPin = await outputPin(motion)
  expect((await readAssetOutput(lib.root, motionPin)).output).toEqual({ shape: 'picture-set', set: clipDoc.render.pictureSet })
  await expect(readAssetOutput(lib.root, { ...motionPin, hash: '0'.repeat(64) })).rejects.toThrow('입력 판의 기록과 그림 해시가 다릅니다')
  expect(await exportStageOf(asset)).toBe(render)
  await expect(sceneMethod.exportFiles(clipDoc, ctx(motion), asset.meta)).rejects.toThrow('픽셀 또는 2D 에셋에서 마무리')
})

it('여덟 방향 렌더에서 캐릭터의 네 방향과 방향마다 여덟 컷을 가져온다', { timeout: 15_000 }, async () => {
  const { lib, asset: source } = await makeScene()
  await confirm(source, model)
  await confirm(source, materials)
  await openStage(target(source, camera))
  const stage = sceneStore(source, camera)
  const { document: start } = await stage.readDraft()
  const walk: SceneTake = {
    id: 'walk', kind: 'motion', clip: { modelHash: start.model.blob.hash, clipIndex: 1 },
    frames: Array.from({ length: 8 }, (_, i) => ({ takenAtMs: i * 80, durationMs: 70 + i * 10 })),
    loop: true
  }
  await stage.saveEdit({
    author: 'human', reason: '여덟 방향 동작', baseHash: documentHash(start),
    changes: [
      sceneFieldChange(start, 'camera', sceneCameraPreset('quarter', true)),
      sceneFieldChange(start, 'takes', [...start.takes, walk])
    ]
  })
  await confirm(source, camera)
  const saved = (await stage.latestVersion())!
  const input = { assetId: source.meta.assetId, stageId: camera, version: saved.version, hash: saved.documentHash }
  const doc = await rendered(source, saved.document, input, walk)
  const color = (direction: number, frame: number) => `#${(32 + direction * 16 + frame).toString(16)}3456`
  for (const [direction, row] of doc.render.pictureSet.directions.entries()) {
    for (const [frame, cut] of row.frames.entries()) {
      const { hash } = await source.blobs.put(figure(doc, color(direction, frame)), 'png')
      cut.blob = { hash, ext: 'png' }
    }
  }
  doc.render.pictureSetHash = hashJson(doc.render.pictureSet)
  await sceneStore(source, motion).createDraft(doc, 'tool:scene-test', { inputs: [input], startedFrom: input })
  await confirm(source, motion)

  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '쿼터뷰 캐릭터' })
  const asset = await openAsset(lib, assetId)
  asset.meta.viewpoint = 'quarter'
  await saveAssetMeta(asset)
  await new StageStore(asset, '04-touch').commitVersion('human')
  const where = { root: lib.root, assetId }
  const { viewpoint, sources: [listed] } = await motionImportSources(where)
  expect(viewpoint).toMatchObject({ camera: 'quarter', base: 'se' })
  expect(listed.directions.map(({ id }) => id)).toEqual(['se', 'ne', 'sw', 'nw', 'e', 's', 'n', 'w'])
  expect(listed.directions.every(({ preview }) => preview?.startsWith('data:image/png'))).toBe(true)
  const baseStage = await importMotion(where, { scene: listed.version, smooth: true })

  const imported = (await openAsset(lib, assetId)).meta.motions
  const names = ['3D 시험', '3D 시험-ne', '3D 시험-sw', '3D 시험-nw']
  expect(Object.keys(imported)).toEqual(names)
  expect(baseStage).toBe(motionStageId(imported[names[0]]))
  const durations = walk.frames.map(cut => cut.durationMs)
  const { dir } = await writeExportBundle(lib, assetId)
  const metadata = JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8'))
  expect(metadata.directions).toMatchObject({ set: 'quarter', base: 'se' })
  expect(metadata.motions[names[0]]).toMatchObject({
    frameCount: 8, durations, directionGroundY: doc.renderSettings.anchor.y
  })
  for (const [index, dir] of ['ne', 'sw', 'nw'].entries()) {
    expect(metadata.motions[names[index + 1]]).toMatchObject({ dir, of: names[0], durations })
  }
  for (const [direction, name] of names.entries()) {
    const view = await openMotion({ ...where, stageId: motionStageId(imported[name]) })
    expect(view.frames.map(row => row.durationMs)).toEqual(durations)
    for (const [frame, row] of view.frames.entries()) {
      const image = decodePng(Buffer.from(row.preview.split(',')[1], 'base64'))
      expect(pixelAt(image, 26 + (image.width - doc.renderSettings.canvas.width) / 2, 10)).toBe(color(direction, frame))
    }
  }
  expect((await sceneStore(source, motion).latestVersion())?.document.render?.pictureSet).toEqual(doc.render.pictureSet)
})

it.skipIf(!pythonPath).each(['top-down', 'quarter'] as const)('%s 렌더의 고정 PNG를 픽셀 02까지 넘긴다', async (view) => {
  const { lib, asset: source } = await makeScene('Kenney-character-a.glb')
  await confirm(source, model)
  await confirm(source, materials)
  await openStage(target(source, camera))
  const stage = sceneStore(source, camera)
  const start = (await stage.readDraft()).document
  await stage.saveEdit({
    author: 'human', reason: '시점과 그림 크기', baseHash: documentHash(start),
    changes: [
      sceneFieldChange(start, 'camera', sceneCameraPreset(view)),
      sceneFieldChange(start, 'renderSettings', { ...start.renderSettings, canvas: { width: 80, height: 96 }, anchor: { x: 40, y: 84 } })
    ]
  })
  await confirm(source, camera)
  const confirmed = (await stage.latestVersion())!
  const input: SceneRenderInputRef = { assetId: source.meta.assetId, stageId: camera, version: confirmed.version, hash: confirmed.documentHash }
  const doc = await rendered(source, confirmed.document, input, confirmed.document.takes[0])
  const stage04 = sceneStore(source, render)
  await stage04.createDraft(doc, 'tool:scene-test', { inputs: [input], startedFrom: input })
  await confirm(source, render)
  const saved = (await stage04.latestVersion())!
  const { assetId } = source.meta
  const direction = doc.camera.baseDirection
  const { asset } = await createCharacter(lib.root, {
    name: '픽셀 캐릭터', request: '빨간 캐릭터', gameId: null,
    assetInputs: [{
      slot: 'design', assetId, version: { assetId, stageId: render, version: saved.version, hash: saved.documentHash },
      pick: { design: { direction, frame: 0 }, directions: [{ id: direction, frames: [{ frame: 0, durationMs: 100 }] }], loop: false }
    }]
  })
  const design = target(asset, '01-design')
  const [candidate] = (await openStage(design)).design!.candidates
  expect(candidate.blob).toBe(doc.render.pictureSet.directions[0].frames[0].blob.hash)
  expect(await asset.blobs.get({ hash: candidate.blob, ext: 'png' })).toEqual(figure(doc))
  await pickCandidate(design, candidate.id)
  await confirm(asset, '01-design')
  const rerendered = await rendered(source, confirmed.document, input, confirmed.document.takes[0], DARK)
  await stage04.replaceDraft(rerendered, 'tool:scene-test', { inputs: [input], startedFrom: input }, await stage04.readDraft())
  const v2 = await confirm(source, render)
  expect(v2.versions.at(-1)?.outputChange).toBe('same-settings-rerender')
  const receiving = await openStage(design)
  expect(receiving.upstream).toEqual([expect.objectContaining({ stageId: render, outputChange: 'same-settings-rerender' })])
  expect(receiving.draft?.startedFrom).toMatchObject({ version: saved.version })
  await chooseUpstream(design, receiving.upstream[0].key!, 'keep')
  const start02 = () => prepareStageRun({
    target: target(asset, '02-pixel'), worker: { type: 'app', job: 'script', name: '픽셀 변환' },
    task: { kind: 'stage' }, seenDraftHash: null
  }, { pythonPath })
  // W166: 게임 크기보다 큰 렌더는 줄이지 않고 거절한다. 캔버스가 렌더와 같으면 칸 그대로 넘긴다.
  await expect(start02().then(async (large) => runPixelStage(large, await tempDir()))).rejects.toThrow('그림 80×96px가 게임 크기 64×64px보다 큽니다. 「픽셀화」로')
  expect((await openStage(target(asset, '02-pixel'))).restartWhy).toEqual({ 1: expect.stringContaining('「픽셀화」') })
  const spec = await readCharacterSpec(asset)
  await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, canvas: { width: 80, height: 96 } } })
  expect((await openStage(target(asset, '02-pixel'))).restartWhy).toEqual({})
  const prepared = await start02()
  const result = await runPixelStage(prepared, await tempDir())
  expect(result.checks.filter(({ ok, level }) => !ok && level === 'block')).toEqual([])
  await acceptPixelStage(prepared, result, 'scene-to-pixel')
  await confirm(asset, '02-pixel')
  const savedPixel = (await new StageStore<typeof result.document>(asset, '02-pixel').latestVersion())!
  const pixels = decodePng((await pixelMethod.renderPreview(savedPixel.document, { blobs: asset.blobs }))!).data
  expect(pixels.some((alpha, index) => index % 4 === 3 && alpha > 0)).toBe(true)
  expect(pixels.some((alpha, index) => index % 4 === 3 && alpha === 0)).toBe(true)
})

it('라이브러리 목록은 3D 에셋의 지금 단계와 그 상태를 보인다', async () => {
  const { summarizeAssets } = await import('../../src/core/summary')
  const lib = await tempLibrary()
  await importScene(lib, { file: fixture('Fox.glb'), name: '목록 시험' })
  const [row] = await summarizeAssets(lib)
  expect(row.stageLabel).toBe('모델')
  expect(row.stateText).toBe('작업본 · 확정 전')
})

it.each([undefined, 'A'])('가져올 때 고른 시점, 8방향과 기준 방향을 적용한다 (프로필 %s)', async (profileId) => {
  const lib = await tempLibrary()
  if (profileId) await writeFile(join(libraryPaths.profiles(lib.root), profileId + '.json'), JSON.stringify({
    schemaVersion: 1, gameId: profileId, version: 1, view: 'side', camera: 'side', tileSize: null,
    palette: null, style: null, referenceHeight: 32, characters: [], items: []
  }))
  const asset = await importScene(lib, { file: fixture('Fox.glb'), name: '쿼터뷰 시험', profileId, view: 'quarter', eightDirections: true, baseDirection: 'sw' })
  expect(asset.meta.viewpoint).toBe('quarter')
  const { camera } = (await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()).document
  expect(camera.view).toBe('quarter')
  expect(camera.directions.map(({ id }) => id)).toEqual(['se', 'ne', 'sw', 'nw', 'e', 's', 'n', 'w'])
  expect(camera.baseDirection).toBe('sw')
})
