import { expect, it } from 'vitest'
import { prepareEffectWorkspace, setEffectCutMark, turnEffectCut } from '../../src/core/effectFrames'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { renderFrame, PREVIEW_KINDS } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { openStage, versionRef } from '../../src/core/stages/state'
import { EFFECT_FRAMES_STAGE } from '../../src/shared/kinds'
import { tempLibrary } from './helpers'

async function effect(width: number, height: number) {
  registerBuiltinMethods()
  const { root } = await tempLibrary()
  const { asset } = await createKindAsset({ root, name: '불씨', request: '도는 불씨', gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: width, frameHeight: height, frameCount: 5, durationMs: 80, loop: true } } })
  // A small cel off the middle, with no symmetry.
  const image = blankImage(3, 2)
  image.data.set([1, 2, 3, 255, 200, 40, 40, 255, 1, 2, 3, 255, 200, 40, 40, 255], 0)
  const base = pixelDocument(width, height, ['#010203', '#c82828'])
  const [layer] = base.layers
  if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
  layer.cels[base.frames[0].id] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 4, y: 1, z: 0, dither: [{ x: 2, y: 0 }] }
  const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
  await pixel.createDraft(base, 'human', { inputs: [], startedFrom: null })
  await pixel.commitVersion('human')
  const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
  const view = await prepareEffectWorkspace(target)
  return { asset, target, hash: view.draft!.documentHash, stage: new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE) }
}

it('앞 컷의 픽셀을 자리만 옮겨 90° 돌리고, 네 번 돌리면 처음 그림이 된다', async () => {
  const { asset, target, stage, ...start } = await effect(16, 16)
  let hash = start.hash
  const ids = (await stage.readDraft()).document.frames.map(({ id }) => id)
  for (const id of ids.slice(1)) hash = (await turnEffectCut(target, id, hash)).draft!.documentHash
  const { document } = await stage.readDraft()
  const pictures = await Promise.all(ids.map((id) => renderFrame(document, asset, id, PREVIEW_KINDS, true)))
  for (const [i, turned] of pictures.entries()) {
    if (i === 0) continue
    const before = pictures[i - 1]
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const from = (y * 16 + x) * 4, to = (x * 16 + 15 - y) * 4
      expect([...turned.data.subarray(to, to + 4)]).toEqual([...before.data.subarray(from, from + 4)])
    }
  }
  expect(pictures[1].data).not.toEqual(pictures[0].data)
  expect(pictures[4].data).toEqual(pictures[0].data)
  const [layer] = document.layers
  if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
  expect(layer.cels[ids[4]]).toEqual(layer.cels[ids[0]])
})

it('첫 컷, 잠긴 컷, 빈 앞 컷, 정사각이 아닌 그림은 돌리지 않는다', async () => {
  const { target, stage, hash } = await effect(16, 16)
  const [first, second, third] = (await stage.readDraft()).document.frames
  await expect(turnEffectCut(target, first.id, hash)).rejects.toThrow('두 번째 이후 컷을 골라 주세요.')
  await expect(turnEffectCut(target, third.id, hash)).rejects.toThrow('앞 컷에 그림이 없습니다.')
  const locked = await setEffectCutMark(target, second.id, 'locked', true, hash)
  await expect(turnEffectCut(target, second.id, locked.draft!.documentHash)).rejects.toThrow('잠긴 컷은 바꿀 수 없습니다.')
  const wide = await effect(24, 16)
  const cut = (await wide.stage.readDraft()).document.frames[1]
  await expect(turnEffectCut(wide.target, cut.id, wide.hash)).rejects.toThrow('가로와 세로가 같은 그림만')
})

it('이펙트 작업본은 뒤쪽 컷에서만 바꾼 칸도 세고 되돌리면 0이 된다', async () => {
  const { asset, stage, target } = await effect(16, 16)
  const version = await stage.commitVersion('human')
  const doc = structuredClone(version.document)
  const layer = doc.layers[0]
  if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
  const origin = { inputs: version.inputs, startedFrom: versionRef(asset, version) }
  for (const [n, count] of [7, 4, 6].entries()) {
    const image = await renderFrame(doc, asset, doc.frames[n + 2].id, PREVIEW_KINDS)
    for (let i = 0; i < count; i++) setPixel(image, i, 14, '#c82828')
    layer.cels[doc.frames[n + 2].id] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
  }
  await stage.replaceDraft(doc, 'human', origin, await stage.readDraft())
  expect((await openStage(target)).draft).toMatchObject({ changedCells: 17, changedFrames: 3 })
  await stage.replaceDraft(version.document, 'human', origin, await stage.readDraft())
  expect((await openStage(target)).draft).toMatchObject({ changedCells: 0, changedFrames: 0 })
})
