import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { previewCommand } from '../../src/cli/commands/preview'
import { aiDraftStageId } from '../../src/core/aiDraft'
import type { AssetHandle } from '../../src/core/asset'
import { hashJson, sha256 } from '../../src/core/hash'
import { listAssetIds } from '../../src/core/library'
import { pixelMethod } from '../../src/core/methods/pixel'
import { sceneMethod } from '../../src/core/methods/scene'
import { sceneFieldChange, sceneModelChange } from '../../src/core/methods/scene/changes'
import { checkSceneDocument } from '../../src/core/methods/scene/checks'
import { sceneSettingsHash } from '../../src/core/methods/scene/document'
import { importScene, inspectSceneModel, replaceSceneModel, sceneCameraPreset } from '../../src/core/methods/scene/import'
import { readScenePreview, writeScenePreview } from '../../src/core/methods/scene/preview'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import {
  acceptPixelStage, confirmStage, createCharacter, openStage, pickCandidate, prepareStageRun, runPixelStage
} from '../../src/core/stages'
import { readAssetOutput } from '../../src/core/stages/assetInputs'
import type { PictureSet } from '../../src/shared/assetInputs'
import { SCENE_STAGES, type SceneDocument, type SceneRenderInputRef, type SceneTake } from '../../src/shared/scene'
import { DARK, RED, tempDir, tempLibrary } from './helpers'

const { model, materials, camera, render, motion } = SCENE_STAGES
const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/m9-3d/${name}`, import.meta.url))
const target = (asset: AssetHandle, stageId: string) => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })
const sceneStore = (asset: AssetHandle, stageId: string) => new StageStore<SceneDocument>(asset, stageId)
const pythonPath = process.env.AIXEL_TEST_PYTHON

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

function figure(doc: SceneDocument) {
  const { width, height } = doc.renderSettings.canvas
  const image = blankImage(width, height)
  for (let y = 10; y < 85; y++) {
    for (let x = 25; x < 55; x++) setPixel(image, x, y, x === 25 || x === 54 || y === 84 ? DARK : RED)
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
  })).rejects.toThrow('GLB는 01 모델에서')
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
  await expect(previewCommand(args)).rejects.toThrow('앱에서 열면 미리보기를 그립니다.')
  await expect(previewCommand({ ...args, options: { stage: render, out } })).rejects.toThrow('앱에서 렌더하세요.')
  await expect(writeScenePreview(doc, asset.blobs, encodePng(blankImage(1, 1)))).rejects.toThrow('128×128px')
  expect(await readScenePreview(doc, asset.blobs)).toBeNull()
  expect(await writeScenePreview(doc, asset.blobs, png)).toBe(sha256(png))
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
})

async function rendered(asset: AssetHandle, doc: SceneDocument, input: SceneRenderInputRef, take: SceneTake) {
  const { hash } = await asset.blobs.put(figure(doc), 'png')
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

it('04와 05는 03 입력 판과 서로 다른 계획 종류로 검증하고 04만 다른 에셋에 넘긴다', async () => {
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
  await confirm(asset, render)
  await confirm(asset, motion)
  const outputPin = async (stageId: string) => {
    const saved = (await sceneStore(asset, stageId).latestVersion())!
    return { slot: 'design', assetId: asset.meta.assetId, stageId, version: saved.version, hash: saved.documentHash }
  }
  expect((await readAssetOutput(lib.root, await outputPin(render))).output).toEqual({ shape: 'picture-set', set: stillDoc.render.pictureSet })
  await expect(readAssetOutput(lib.root, await outputPin(motion))).rejects.toThrow('04 렌더 세트')
})

it.skipIf(!pythonPath).each(['top-down', 'quarter'] as const)('%s 04 렌더의 고정 PNG를 픽셀 02까지 넘긴다', async (view) => {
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
  const prepared = await prepareStageRun({
    target: target(asset, '02-pixel'), worker: { type: 'app', job: 'script', name: '픽셀 변환' },
    task: { kind: 'stage' }, seenDraftHash: null
  }, { pythonPath })
  const result = await runPixelStage(prepared, await tempDir())
  expect(result.checks.filter(({ ok, level }) => !ok && level === 'block')).toEqual([])
  await acceptPixelStage(prepared, result, 'scene-to-pixel')
  await confirm(asset, '02-pixel')
  const savedPixel = (await new StageStore<typeof result.document>(asset, '02-pixel').latestVersion())!
  const pixels = decodePng((await pixelMethod.renderPreview(savedPixel.document, { blobs: asset.blobs }))!).data
  expect(pixels.some((alpha, index) => index % 4 === 3 && alpha > 0)).toBe(true)
  expect(pixels.some((alpha, index) => index % 4 === 3 && alpha === 0)).toBe(true)
})
