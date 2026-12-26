import { expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { prepareEffectWorkspace } from '../../src/core/effectFrames'
import { effectRoleLayers } from '../../src/core/kinds/effectRoles'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { DEFAULT_ROLE_RULES, EFFECT_ROLES, effectRoles } from '../../src/shared/effectRoles'
import { EFFECT_FRAMES_STAGE } from '../../src/shared/kinds'
import { tempLibrary } from './helpers'

const FIRE = [223, 41, 12, 255], WHITE = [253, 253, 248, 255], GREY = [85, 84, 83, 255], FAINT = [223, 41, 12, 90]

/** 왼쪽에 큰 불(가운데는 흰색), 오른쪽 위에 떨어진 불씨, 아래에 연기. */
function cut(shift = 0): Rgba {
  const image = blankImage(24, 16)
  const fill = (x0: number, y0: number, w: number, h: number, color: number[]) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) image.data.set(color, (y * 24 + x + shift) * 4)
  }
  fill(0, 0, 10, 8, FIRE)
  fill(4, 3, 2, 2, WHITE)
  fill(9, 7, 1, 1, FAINT)
  fill(16, 1, 3, 2, FIRE)
  fill(17, 1, 1, 1, WHITE)
  fill(2, 10, 12, 4, GREY)
  return image
}
const count = (roles: Int8Array) => EFFECT_ROLES.map((_, role) => roles.filter((at) => at === role).length)

async function effect() {
  registerBuiltinMethods()
  const lib = await tempLibrary()
  const { root } = lib
  const { asset } = await createKindAsset({ root, name: '불꽃 베기', request: '불꽃 베기', gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: 24, frameHeight: 16, frameCount: 2, durationMs: 80, loop: false } } })
  const images = await Promise.all([cut(), cut(3)].map((image) => asset.blobs.put(encodePng(image), 'png')))
  const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
  await pixel.createDraft(pixelDocument(24, 16, ['#df290c', '#fdfdf8', '#555453'], images[0]), 'human')
  await pixel.commitVersion('human')
  const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
  await prepareEffectWorkspace(target)
  const stage = new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE)
  const file = await stage.readDraft()
  await stage.replaceDraft({ ...file.document, layers: file.document.layers.map((layer) => layer.kind === 'pixel' ? { ...layer,
    cels: Object.fromEntries(file.document.frames.map(({ id }, i) => [id, { image: images[i], x: 0, y: 0, z: 0 }])) } : layer) }, 'human', file.origin!, file)
  const view = await prepareEffectWorkspace(target)
  return { lib, target, stage, draftHash: view.draft!.documentHash }
}

it('밝은 칸, 무채색, 떨어진 작은 덩어리를 나누고 기준값을 바꾸면 달라진다', () => {
  // 번쩍임, 파편, 몸통, 연기
  expect(count(effectRoles(cut(), DEFAULT_ROLE_RULES))).toEqual([4, 6, 76, 48])
  expect(count(effectRoles(cut(), { ...DEFAULT_ROLE_RULES, shard: 0 }))).toEqual([5, 0, 81, 48])
  expect(count(effectRoles(cut(), { ...DEFAULT_ROLE_RULES, flash: 256, smoke: 0 }))).toEqual([0, 54, 80, 0])
})

it('나눈 레이어를 겹치면 반투명까지 원래 컷이고, 원래 이펙트는 바뀌지 않는다', async () => {
  const { lib, target, stage, draftHash } = await effect()
  const before = await stage.readDraft()
  const made = await effectRoleLayers(target, { name: '불꽃 베기 레이어', rules: DEFAULT_ROLE_RULES, roles: [...EFFECT_ROLES], draftHash })
  const asset = await openAsset(lib, made.assetId)
  const { layered } = (await new StageStore<PixelDocument>(asset, made.stageId).readDraft()).document
  expect(layered?.layers.map(({ id, name, play }) => [id, name, play?.lasts, play?.behind])).toEqual([
    ['flash', '번쩍임', 'once', false], ['shard', '파편', 'once', false], ['body', '몸통', 'once', false], ['smoke', '연기', 'once', true]
  ])
  for (const [i, original] of [cut(), cut(3)].entries()) {
    const joined = blankImage(24, 16)
    for (const { body } of layered!.layers) {
      if (body.kind !== 'frames') throw new Error('컷 레이어가 필요합니다.')
      expect(body.cuts.map(({ durationMs }) => durationMs)).toEqual([80, 80])
      const { data } = decodePng(await asset.blobs.get(body.cuts[i].image))
      for (let at = 0; at < data.length; at += 4) if (data[at + 3]) {
        expect(joined.data[at + 3]).toBe(0)
        joined.data.set(data.subarray(at, at + 4), at)
      }
    }
    expect(joined.data).toEqual(original.data)
  }
  expect(await stage.readDraft()).toEqual(before)
})

it('연기만 골라 만들 수 있고, 옮길 칸이 없거나 작업본이 바뀌었으면 만들지 않는다', async () => {
  const { lib, target, draftHash } = await effect()
  const choice = { name: '연기', rules: DEFAULT_ROLE_RULES, roles: ['smoke' as const], draftHash }
  const made = await effectRoleLayers(target, choice)
  const { document } = await new StageStore<PixelDocument>(await openAsset(lib, made.assetId), made.stageId).readDraft()
  expect(document.layered?.layers.map(({ id }) => id)).toEqual(['smoke'])
  await expect(effectRoleLayers(target, { ...choice, rules: { ...DEFAULT_ROLE_RULES, smoke: 0 } })).rejects.toThrow('옮길 그림이 없습니다')
  await expect(effectRoleLayers(target, { ...choice, draftHash: 'old' })).rejects.toThrow('작업본이 바뀌었습니다')
})
