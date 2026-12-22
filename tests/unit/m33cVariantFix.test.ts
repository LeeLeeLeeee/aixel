import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assetPaths, openAsset } from '../../src/core/asset'
import { readEffectData } from '../../src/core/effectAssets'
import { createEffectSet, effectSetView, makeEffectSetVariant, makeEffectVariant, readEffectSetFile, setPhaseEffect } from '../../src/core/effectSets'
import { importPicture } from '../../src/core/importPicture'
import { listAssetIds, type Library } from '../../src/core/library'
import { createEffectValues, effectPalettesFor } from '../../src/core/methods/effectValues'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'
import { EFFECT_FINISH_STAGE } from '../../src/shared/kinds'
import { DARK, RED, tempDir, tempLibrary } from './helpers'

const BLUE = '#2e60c0'

/** A value effect whose colour ramp uses game palette slot 1, confirmed as version 1. */
async function gamePaletteEffect(lib: Library): Promise<string> {
  const layer = { ...newEffectLayer('layer-1', TEMPLATES.ring), colorRamp: [{ t: 0, color: { palette: 'game' as const, index: 0 } }, { t: 1, color: { palette: 'game' as const, index: 0 } }] }
  const asset = await createEffectValues(lib, { name: '원본', viewpoint: 'quarter', palette: { colors: ['#ff0000'] }, document: { version: 2, id: 'effect', name: '원본', description: '', layers: [layer] } })
  await new StageStore(asset, EFFECT_VALUES_STAGE).commitVersion('human')
  return asset.meta.assetId
}

/** A frame effect with one confirmed version: a 16×16 picture of DARK and RED cells. */
async function frameEffect(lib: Library): Promise<string> {
  const temp = await tempDir()
  const image = blankImage(16, 16)
  for (let y = 4; y < 12; y++) for (let x = 4; x < 12; x++) setPixel(image, x, y, x < 8 ? DARK : RED)
  const path = join(temp, 'fx.png')
  await writeFile(path, encodePng(image))
  const { assetId: pictureId } = await importPicture(lib, path, { name: '그림', palette: [DARK, RED] })
  const picture = await openAsset(lib, pictureId)
  const doc = (await new StageStore<PixelDocument>(picture, '04-touch').readDraft()).document
  const { asset } = await createKindAsset({
    root: lib.root, name: '불꽃', request: '불꽃', gameId: null, viewpoint: 'top-down',
    settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 1, durationMs: 80, loop: false } }
  })
  await cp(assetPaths.blobs(picture.dir), assetPaths.blobs(asset.dir), { recursive: true })
  const store = new StageStore<PixelDocument>(asset, EFFECT_FINISH_STAGE)
  await store.createDraft({ ...doc, finish: { kind: 'effect', anchor: { x: 8, y: 8 }, loop: false } }, 'human')
  await store.commitVersion('human')
  return asset.meta.assetId
}

/** The colours of the first cut of the effect's version, as `#rrggbb`. */
async function cutColors(lib: Library, assetId: string, version: number): Promise<Set<string>> {
  const data = await readEffectData(await openAsset(lib, assetId), version)
  if (data.kind !== 'frames') throw new Error('그림 이펙트가 아닙니다')
  const image = decodePng(Buffer.from(data.frames[0].image.split(',')[1], 'base64'))
  const out = new Set<string>()
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] === 0) continue
    out.add('#' + [0, 1, 2].map((k) => image.data[i + k].toString(16).padStart(2, '0')).join(''))
  }
  return out
}

describe('M33c 색 변형 고치기', () => {
  it('게임 팔레트를 쓰는 값 이펙트: 변형에 팔레트 사본이 같이 옮겨진다', async () => {
    const lib = await tempLibrary()
    const id = await gamePaletteEffect(lib)
    const variant = await makeEffectVariant(lib, id, { name: '변형', swap: { kind: 'map', map: {} } })
    const made = await openAsset(lib, variant)
    expect(made.meta.viewpoint).toBe('quarter')
    expect(await effectPalettesFor(made)).toEqual({ game: ['#ff0000'] })
  })

  it('게임 팔레트를 쓰는 값 이펙트가 든 묶음도 색 변형이 된다', async () => {
    const lib = await tempLibrary()
    const id = await gamePaletteEffect(lib)
    const setId = await createEffectSet(lib, { template: 'empty', name: '빈 묶음' })
    await setPhaseEffect(lib, setId, 'hit', id)
    const made = await makeEffectSetVariant(lib, setId, { name: '얼음', swap: { kind: 'preset', preset: 'ice' } })
    const hit = (await readEffectSetFile(lib, made)).phases.hit!
    expect(hit.assetId).not.toBe(id)
    expect(await effectPalettesFor(await openAsset(lib, hit.assetId))).toEqual({ game: ['#ff0000'] })
  })

  it('만들다 실패하면 반쯤 만든 에셋이 남지 않는다', async () => {
    const lib = await tempLibrary()
    const id = await gamePaletteEffect(lib)
    // 원본의 팔레트 사본을 지워 변형의 판 확정이 실패하게 함.
    const asset = await openAsset(lib, id)
    const requestPath = join(asset.dir, 'kind-request.json')
    await writeFile(requestPath, JSON.stringify({ ...JSON.parse(await readFile(requestPath, 'utf8')), palette: null }))
    const before = await listAssetIds(lib)
    await expect(makeEffectVariant(lib, id, { name: '변형', swap: { kind: 'map', map: {} } })).rejects.toThrow()
    expect(await listAssetIds(lib)).toEqual(before)
  })

  it('그림 이펙트 하나의 색 변형: 칸 색을 바꾼 새 에셋 판 1, 원본은 그대로', async () => {
    const lib = await tempLibrary()
    const id = await frameEffect(lib)
    const variant = await makeEffectVariant(lib, id, { name: '파란 불꽃', swap: { kind: 'map', map: { [RED]: BLUE } } })
    expect(variant).not.toBe(id)
    const made = await openAsset(lib, variant)
    expect(made.meta.variantOf).toEqual({ assetId: id, version: 1 })
    expect(made.meta.viewpoint).toBe('top-down')
    expect(await cutColors(lib, variant, 1)).toEqual(new Set([DARK, BLUE]))
    expect(await cutColors(lib, id, 1)).toEqual(new Set([DARK, RED]))
  })

  it('그림 이펙트가 든 묶음의 색 변형: 그 칸도 색을 바꾼 새 에셋을 가리킨다', async () => {
    const lib = await tempLibrary()
    const id = await frameEffect(lib)
    const setId = await createEffectSet(lib, { template: 'empty', name: '불꽃 묶음' })
    await setPhaseEffect(lib, setId, 'cast', id)
    const made = await makeEffectSetVariant(lib, setId, { name: '파란 묶음', swap: { kind: 'map', map: { [RED]: BLUE } } })
    const cast = (await readEffectSetFile(lib, made)).phases.cast!
    expect(cast.assetId).not.toBe(id)
    expect(await cutColors(lib, cast.assetId, cast.version)).toEqual(new Set([DARK, BLUE]))
    expect((await effectSetView(lib, setId)).phases.find((p) => p.phase === 'cast')!.ref!.assetId).toBe(id)
  })
})
