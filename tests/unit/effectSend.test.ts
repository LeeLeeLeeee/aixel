import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { effectSheetSizeIssue } from '../../src/core/effectBakeSheet'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { SendLocation } from '../../src/core/sendCheckError'
import { tempLibrary } from './helpers'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { inspectEffects, sendEffect } from '../../src/core/sendEffects'
import { documentHash, StageStore } from '../../src/core/stage'
import { effectColors } from '../../src/shared/effectTemplates'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'
import type { EffectFile } from '../../src/shared/effects/types'

// Frame effects: inspectEffects puts this row on the sheet sent (sendEffects.ts inspectFrameEffect).
test('프레임 이펙트 시트가 검사 기준 캐릭터 키의 1/10 이하나 4배 이상이면 알린다', () => {
  expect(effectSheetSizeIssue({ frameWidth: 64, frameHeight: 32 }, 48)).toBeNull()
  expect(effectSheetSizeIssue({ frameWidth: 192, frameHeight: 32 }, 48))
    .toEqual({ level: 'warn', text: '이펙트 크기는 검사 기준 캐릭터 키의 4배입니다.' })
  expect(effectSheetSizeIssue({ frameWidth: 4, frameHeight: 4 }, 48)?.text).toContain('검사 기준 캐릭터 키의 0.083배')
  expect(effectSheetSizeIssue({ frameWidth: 192, frameHeight: 32 }, null)).toBeNull()
})

test.each([true, false])('프레임 이펙트의 전체 문제 칸을 한 레이어에 귀속할 수 있을 때만 지정한다 (두 레이어 %j)', async (mixed) => {
  const lib = await tempLibrary()
  const gameId = 'one-ink'
  await writeProfile(lib, gameId, ['#000000'])
  const { asset } = await createKindAsset({
    root: lib.root, name: '불꽃', request: '불꽃', gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 1, durationMs: 80, loop: false } }
  })
  const color = '#ff0000'
  const lower = blankImage(32, 32)
  for (let i = 0; i < 257; i++) setPixel(lower, i % 32, Math.floor(i / 32), color)
  const upper = blankImage(1, 1)
  setPixel(upper, 0, 0, color)
  const stage = new StageStore<PixelDocument>(asset, '05-effect')
  await stage.createDraft({
    schemaVersion: PIXEL_SCHEMA_VERSION, width: 32, height: 32, palette: [color],
    frames: [{ id: 'spark', durationMs: 80 }], tags: [],
    finish: { kind: 'effect', loop: false, anchor: { x: 0, y: 0 } },
    layers: [
      { kind: 'pixel', id: 'lower', name: '아래', visible: true, cels: {
        spark: { image: await asset.blobs.put(encodePng(lower), 'png'), x: 0, y: 0, z: 0 }
      } },
      { kind: 'fx', id: 'upper', name: 'fx.upper', visible: true, cels: {
        spark: { image: await asset.blobs.put(encodePng(upper), 'png'), x: 0, y: 8, z: mixed ? 0 : -2 }
      } }
    ]
  }, 'human')
  await stage.commitVersion('human')

  const locations: SendLocation[] = []
  const [row] = await inspectEffects(lib, [{ assetId: asset.meta.assetId, version: 1 }], gameId, (location) => locations.push(location))
  expect(row.issues).toContainEqual(expect.objectContaining({ level: 'block', text: expect.stringContaining('팔레트 밖') }))
  expect(locations).toHaveLength(1)
  expect(locations[0]?.location?.picture?.cellCount).toBe(257)
  expect(locations[0]?.location?.spot?.cells).toHaveLength(256)
  expect(locations[0]?.location?.spot?.frameId).toBe('spark')
  expect(locations[0]?.location?.spot?.layerId).toBe(mixed ? undefined : 'lower')
  expect(locations[0]?.target?.layerLabel).toBe(mixed ? undefined : '아래')
})

test('고른 확정 판을 보내고, 동시에 눌러도 그 판은 한 번만 쓴다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-effect-send-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const asset = await createEffectValues(lib, { name: '불씨', startShape: 'orb' })
    const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
    await stage.commitVersion('human')
    const { document: before } = await stage.readDraft()
    const after = { ...before, layers: before.layers.map((layer) => ({ ...layer, offsetX: 32 })) }
    const change = { type: 'effect-values', before, after }
    await stage.applyEdit({ author: 'human', reason: '몸통 위치', baseHash: documentHash(before), changes: [change] })
    await stage.commitVersion('human')
    const pin = { assetId: asset.meta.assetId, version: 1 }
    const [row] = await inspectEffects(lib, [pin, pin], null)
    expect(row).toMatchObject({ version: 1, latestVersion: 2, alreadySent: false, issues: [] })
    const conflict = await inspectEffects(lib, [pin, { ...pin, version: 2 }], null)
    expect(conflict.every((entry) => entry.issues.some(({ level }) => level === 'block'))).toBe(true)
    const outcomes = await Promise.all([sendEffect(lib, pin, null), sendEffect(lib, pin, null)])
    expect(outcomes).toContainEqual({ state: 'sent', exportVersion: 1 })
    expect(outcomes).toContainEqual({ state: 'skipped' })
    const dir = libraryPaths.export(lib.root, pin.assetId)
    const meta = JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8'))
    expect(meta).toMatchObject({ version: 1, kind: 'effect' })
    const effect = JSON.parse(await readFile(join(dir, 'effect.json'), 'utf8'))
    expect(effect).toEqual((await stage.readVersion(1)).document)
    expect(row.sheet).toBeNull()
    await expect(readFile(join(dir, 'sheet.png'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await inspectEffects(lib, [pin], null))[0].alreadySent).toBe(true)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('2판 뒤에 1판을 게시하면 2판을 다시 보낼 수 있다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-effect-send-order-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const asset = await createEffectValues(lib, { name: '불씨', startShape: 'orb' })
    const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
    await stage.commitVersion('human')
    const { document: before } = await stage.readDraft()
    const after = { ...before, layers: before.layers.map((layer) => ({ ...layer, offsetX: 32 })) }
    const change = { type: 'effect-values', before, after }
    await stage.applyEdit({ author: 'human', reason: '몸통 위치', baseHash: documentHash(before), changes: [change] })
    await stage.commitVersion('human')
    const first = { assetId: asset.meta.assetId, version: 1 }
    const second = { ...first, version: 2 }
    const sheetPath = join(libraryPaths.export(lib.root, first.assetId), 'effect.json')
    expect(await sendEffect(lib, second, null)).toEqual({ state: 'sent', exportVersion: 1 })
    const secondSheet = await readFile(sheetPath, 'utf8')
    expect((await inspectEffects(lib, [first], null))[0]).toMatchObject({
      alreadySent: false, newerPublishedVersion: 2, issues: []
    })
    expect(await sendEffect(lib, first, null)).toEqual({ state: 'sent', exportVersion: 2 })
    expect(await readFile(sheetPath, 'utf8')).not.toBe(secondSheet)
    expect((await inspectEffects(lib, [first], null))[0].alreadySent).toBe(true)
    expect((await inspectEffects(lib, [second], null))[0].alreadySent).toBe(false)
    expect(await sendEffect(lib, second, null)).toEqual({ state: 'sent', exportVersion: 3 })
    expect(await readFile(sheetPath, 'utf8')).toBe(secondSheet)
    expect((await inspectEffects(lib, [second], null))[0].alreadySent).toBe(true)
    expect((await inspectEffects(lib, [first], null))[0]).toMatchObject({ alreadySent: false, newerPublishedVersion: 2 })
    const stop = { afterPublish: () => { throw new Error('앱이 꺼짐') } }
    expect(await sendEffect(lib, first, null, stop)).toEqual({ state: 'failed', error: '앱이 꺼짐' })
    expect((await inspectEffects(lib, [first], null))[0].alreadySent).toBe(true)
    expect((await inspectEffects(lib, [second], null))[0].alreadySent).toBe(false)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

// M42: like a layered effect's value layers (f08cc05), an old value effect made with the default 「반짝임·접촉 파편」
// colours goes to a game whose palette lacks #ffd27a, its colours moved to the nearest palette colour.
test('기본 색으로 만든 옛 값 이펙트를 팔레트에 그 색이 없는 게임에 그대로 보낸다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-effect-send-palette-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const game = ['#1a1010', '#3b2418', '#ff8a3d', '#ffb46a', '#fff1c8', '#ffffff']
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'ember-miner.json'), {
      schemaVersion: 1, gameId: 'ember-miner', version: 1, view: 'side', camera: 'side', tileSize: null, palette: game,
      style: null, referenceHeight: null, characters: [], items: []
    })
    const asset = await createEffectValues(lib, { name: '맞음', startShape: 'sparks' })
    const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
    await stage.commitVersion('human')
    const pin = { assetId: asset.meta.assetId, version: 1 }
    const [row] = await inspectEffects(lib, [pin], 'ember-miner')
    expect(row.issues.filter(({ level }) => level === 'block')).toEqual([])
    expect(row.issues).toContainEqual({ level: 'warn', text: expect.stringContaining('#ffd27a → #ffb46a') })
    await expect(sendEffect(lib, pin, 'ember-miner')).resolves.toEqual({ state: 'sent', exportVersion: 1 })
    const sent = JSON.parse(await readFile(join(lib.root, 'exports-by-game', 'ember-miner', pin.assetId, 'effect.json'), 'utf8')) as EffectFile
    expect(effectColors(sent).every((color) => game.includes(color))).toBe(true)
    // The confirmed 판 keeps the colours it was made with.
    expect(effectColors((await stage.readVersion(1)).document)).toContain('#ffd27a')
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

async function writeProfile(lib: Library, gameId: string, palette: string[] | null): Promise<void> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), gameId + '.json'), {
    schemaVersion: 1, gameId, version: 1, view: 'side', camera: 'side', tileSize: null, palette,
    style: null, referenceHeight: null, characters: [], items: []
  })
}

// M45: game-workbench drops a layer whose "game palette" slot the receiving game cannot resolve, so a game without a
// palette gets the colour the asset's own palette gives that slot.
test('팔레트 없는 게임에 게임 팔레트 색을 쓰는 값 이펙트를 보내면 그 색을 실제 색으로 바꿔 보낸다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-effect-send-nopalette-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await writeProfile(lib, 'attic-windup', null)
    const layer = { ...newEffectLayer('layer-1', TEMPLATES.ring), colorRamp: [{ t: 0, color: '#ffffff' }, { t: 1, color: { palette: 'game' as const, index: 1 } }] }
    const asset = await createEffectValues(lib, { name: '고리', palette: { colors: ['#102030', '#ffcc00'] }, document: { version: 2, id: 'effect', name: '고리', description: '', layers: [layer] } })
    await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).commitVersion('human')
    const pin = { assetId: asset.meta.assetId, version: 1 }
    const [row] = await inspectEffects(lib, [pin], 'attic-windup')
    expect(row.issues).toEqual([{ level: 'warn', text: '검사 기준 게임에 팔레트가 없어 게임 팔레트 색을 실제 색으로 바꿔 보냄 (2번 → #ffcc00)' }])
    await expect(sendEffect(lib, pin, 'attic-windup')).resolves.toEqual({ state: 'sent', exportVersion: 1 })
    const sent = JSON.parse(await readFile(join(lib.root, 'exports-by-game', 'attic-windup', pin.assetId, 'effect.json'), 'utf8')) as EffectFile
    expect(sent.layers[0].colorRamp).toEqual([{ t: 0, color: '#ffffff' }, { t: 1, color: '#ffcc00' }])
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('팔레트가 한 색인 게임에도 기본 색 값 이펙트를 그 색으로 바꿔 보낸다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-effect-send-onecolor-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await writeProfile(lib, 'one-ink', ['#000000'])
    const asset = await createEffectValues(lib, { name: '파편', startShape: 'sparks' })
    await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).commitVersion('human')
    const pin = { assetId: asset.meta.assetId, version: 1 }
    const [row] = await inspectEffects(lib, [pin], 'one-ink')
    expect(row.issues.filter(({ level }) => level === 'block')).toEqual([])
    await expect(sendEffect(lib, pin, 'one-ink')).resolves.toEqual({ state: 'sent', exportVersion: 1 })
    const sent = JSON.parse(await readFile(join(lib.root, 'exports-by-game', 'one-ink', pin.assetId, 'effect.json'), 'utf8')) as EffectFile
    expect(effectColors(sent)).toEqual(['#000000'])
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
