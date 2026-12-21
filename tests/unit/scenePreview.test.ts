import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AssetHandle } from '../../src/core/asset'
import { readJson, writeFileAtomic, writeJsonAtomic } from '../../src/core/fsx'
import { hashJson, sha256 } from '../../src/core/hash'
import { sceneSettingsHash } from '../../src/core/methods/scene/document'
import { importScene } from '../../src/core/methods/scene/import'
import { readScenePreview } from '../../src/core/methods/scene/preview'
import { renderScenePreview } from '../../src/core/methods/scene/previewRender'
import { registerSceneRenderer } from '../../src/core/methods/scene/renderer'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { confirmStage, createCharacter, openStage, pickCandidate } from '../../src/core/stages'
import { probePixelGrid } from '../../src/core/stages/runs'
import type { PictureSet } from '../../src/shared/assetInputs'
import { SCENE_STAGES, type SceneDocument, type SceneRenderRequest } from '../../src/shared/scene'
import { DARK, RED, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const fixture = (name: string) => resolve('tests/fixtures/m9-3d', name)

/** A renderer that draws a figure from the canvas top edge down to the anchor, so the top margin is crossed. */
function tallFigureRenderer(doc: SceneDocument, calls: { count: number }) {
  const renderer = { name: 'fixture', version: '1' }
  registerSceneRenderer({
    id: renderer,
    async run({ directory }) {
      calls.count++
      const request = await readJson(join(directory, 'request.json')) as SceneRenderRequest
      const { width, height } = doc.renderSettings.canvas
      const { anchor } = doc.renderSettings
      const image = blankImage(width, height)
      for (let y = 0; y < anchor.y; y++) setPixel(image, anchor.x, y, RED)
      const png = encodePng(image)
      const cuts = await Promise.all(request.cuts.map(async ({ direction, frame, path }) => {
        await writeFileAtomic(join(directory, path), png)
        return { direction, frame, path, hash: sha256(png), projection: {
          anchor, bounds: { left: anchor.x, right: anchor.x + 1, top: -3, bottom: anchor.y }, depthClipped: false
        } }
      }))
      await writeJsonAtomic(join(directory, 'out/result.json'), {
        schemaVersion: 1, renderer, context: { webglRenderer: 'fixture', pixelRatio: 1, antialiasSamples: 0 }, cuts
      })
    }
  })
}

it('01–03 미리보기는 여백 검사를 함께 돌려주고, 저장한 그림에서도 같은 검사를 다시 그리지 않고 낸다', async () => {
  const lib = await tempLibrary()
  const asset = await importScene(lib, { file: fixture('Kenney-character-a.glb'), name: '미리보기 시험' })
  const doc = (await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()).document
  const calls = { count: 0 }
  tallFigureRenderer(doc, calls)
  const first = await renderScenePreview(asset, doc, new AbortController().signal)
  expect(calls.count).toBe(1)
  expect(first.checks.map(({ id }) => id)).toEqual([`projection-margin-${doc.camera.baseDirection}-0`])
  expect(first.checks[0].text).toContain('위쪽')
  expect(sha256((await readScenePreview(doc, asset.blobs))!)).toBe(first.hash)
  const again = await renderScenePreview(asset, doc, new AbortController().signal)
  expect(calls.count).toBe(1)
  expect(again).toEqual(first)
})

it('앱을 다시 켜도 같은 렌더 환경이면 저장한 미리보기를 다시 그리지 않고 읽는다', async () => {
  const lib = await tempLibrary()
  const asset = await importScene(lib, { file: fixture('Kenney-character-a.glb'), name: '다시 켬 시험' })
  const doc = (await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()).document
  tallFigureRenderer(doc, { count: 0 })
  const first = await renderScenePreview(asset, doc, new AbortController().signal)
  // A fresh process: module state (the environment seen this run) is gone, the same renderer is registered again.
  vi.resetModules()
  const renderer = await import('../../src/core/methods/scene/renderer')
  const preview = await import('../../src/core/methods/scene/preview')
  renderer.registerSceneRenderer({ id: { name: 'fixture', version: '1' }, async run() { throw new Error('다시 그리면 안 됩니다.') } })
  expect(sha256((await preview.readScenePreview(doc, asset.blobs))!)).toBe(first.hash)
  renderer.registerSceneRenderer({ id: { name: 'fixture', version: '2' }, async run() { throw new Error('다시 그리면 안 됩니다.') } })
  expect(await preview.readScenePreview(doc, asset.blobs)).toBeNull()
})

async function confirm(asset: AssetHandle, stageId: string) {
  const where = { root: asset.lib.root, assetId: asset.meta.assetId, stageId }
  const { draft } = await openStage(where)
  if (!draft) throw new Error('작업본이 없습니다.')
  return confirmStage(where, draft.documentHash)
}

it.skipIf(!pythonPath)('3D 렌더에서 고른 시안만 02가 열릴 때 격자를 검사한다', async () => {
  const lib = await tempLibrary()
  const source = await importScene(lib, { file: fixture('Kenney-character-a.glb'), name: '3D 원본' })
  await confirm(source, SCENE_STAGES.model)
  await confirm(source, SCENE_STAGES.materials)
  await openStage({ root: lib.root, assetId: source.meta.assetId, stageId: SCENE_STAGES.camera })
  await confirm(source, SCENE_STAGES.camera)
  const camera = (await new StageStore<SceneDocument>(source, SCENE_STAGES.camera).latestVersion())!
  const doc = camera.document
  const input = { assetId: source.meta.assetId, stageId: SCENE_STAGES.camera, version: camera.version, hash: camera.documentHash }
  const { width, height } = doc.renderSettings.canvas
  const image = blankImage(width, height)
  for (let y = 20; y < 90; y++) for (let x = 40; x < 80; x++) setPixel(image, x, y, x === 40 || y === 89 ? DARK : RED)
  const blob = { hash: (await source.blobs.put(encodePng(image), 'png')).hash, ext: 'png' as const }
  const take = doc.takes[0]
  const pictureSet: PictureSet = {
    schemaVersion: 1, view: doc.camera.view, baseDirection: doc.camera.baseDirection, canvas: doc.renderSettings.canvas,
    anchor: doc.renderSettings.anchor, loop: false,
    directions: doc.camera.directions.map(({ id }) => ({ id, frames: take.frames.map((frame) => ({ ...frame, blob })) }))
  }
  const rendered: SceneDocument = { ...doc, render: {
    takeId: take.id, input, settingsHash: sceneSettingsHash(doc), pictureSet, pictureSetHash: hashJson(pictureSet),
    renderer: { name: 'fixture', version: '1' }, context: { webglRenderer: 'fixture', pixelRatio: 1, antialiasSamples: 0 },
    cuts: doc.camera.directions.map(({ id: direction }) => ({ direction, frame: 0, projection: {
      bounds: { left: 40, top: 20, right: 80, bottom: 90 }, anchor: doc.renderSettings.anchor, depthClipped: false
    } }))
  } }
  const render = new StageStore<SceneDocument>(source, SCENE_STAGES.render)
  await render.createDraft(rendered, 'tool:scene-test', { inputs: [input], startedFrom: input })
  await confirm(source, SCENE_STAGES.render)
  const saved = (await render.latestVersion())!
  const { assetId } = source.meta
  const direction = doc.camera.baseDirection
  const fromScene = await createCharacter(lib.root, {
    name: '3D에서 온 캐릭터', request: '빨간 캐릭터', gameId: null,
    assetInputs: [{
      slot: 'design', assetId, version: { assetId, stageId: SCENE_STAGES.render, version: saved.version, hash: saved.documentHash },
      pick: { design: { direction, frame: 0 }, directions: [{ id: direction, frames: [{ frame: 0, durationMs: 100 }] }], loop: false }
    }]
  })
  const design = { root: lib.root, assetId: fromScene.asset.meta.assetId, stageId: '01-design' }
  const [candidate] = (await openStage(design)).design!.candidates
  await pickCandidate(design, candidate.id)
  await confirm(fromScene.asset, '01-design')
  const pixel = { ...design, stageId: '02-pixel' }
  const probed = await probePixelGrid(pixel, 1, { pythonPath }, true)
  expect(probed).toMatchObject({ source: { width, height }, fromScene: true, found: false, coarse: false })
  // No grid search for a render: the default logical size shrinks the 70 px body to the profile height.
  const scale = Math.min(1, probed!.characterHeight / 70)
  expect(probed!.suggested).toEqual({ width: Math.round(width * scale), height: Math.round(height * scale) })
})
