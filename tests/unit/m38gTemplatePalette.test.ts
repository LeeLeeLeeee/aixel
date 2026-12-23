import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { gameExportDir } from '../../src/core/gameExport'
import { bakeLayeredEffect } from '../../src/core/layeredBake'
import { decodePng } from '../../src/core/png'
import { libraryPaths, type Library } from '../../src/core/library'
import { inspectEffects } from '../../src/core/sendEffects'
import { sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createKindAsset, exportStageOf } from '../../src/core/stages/kinds'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { EFFECT_TEMPLATE_CANVAS, effectLayeredFromTemplate } from '../../src/shared/layered/templates'
import type { LayeredEffectJson } from '../../src/shared/layered/types'
import { tempLibrary } from './helpers'

/** A game palette without the template's #ffd27a and #ffe2a8, as ember-miner's is. */
const GAME = ['#1a1010', '#3b2418', '#ff8a3d', '#f2c46b', '#fff1c8', '#6e6a66']
const hexes = (value: unknown): string[] => {
  if (typeof value === 'string') return /^#[0-9a-f]{6}$/i.test(value) ? [value.toLowerCase()] : []
  if (Array.isArray(value)) return value.flatMap(hexes)
  if (value && typeof value === 'object') return Object.values(value).flatMap(hexes)
  return []
}

async function gameProfile(lib: Library, gameId: string, palette: string[] | null): Promise<void> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), gameId + '.json'), {
    schemaVersion: 1, gameId, version: 1, view: 'side', camera: 'side', tileSize: null, palette,
    style: null, referenceHeight: null, characters: [], items: []
  })
}

describe('M38 기본값 마법진을 게임에 보냄', () => {
  it('팔레트 없이 만든 템플릿의 값 레이어 색을 보낼 게임 팔레트의 가장 가까운 색으로 바꿔 굽습니다', () => {
    const { canvas } = EFFECT_TEMPLATE_CANVAS['magic-circle']
    const doc = effectLayeredFromTemplate('magic-circle', canvas)
    const sources = { base: null, picture: () => null, palettes: { game: GAME } }
    const baked = bakeLayeredEffect(doc, sources, GAME, { id: 'effect-circle', name: '마법진' })
    expect(baked.issues).toEqual([])
    expect(baked.sheets.map(({ name }) => name)).toEqual(['떠오르는 빛'])
    expect(baked.recolored).toEqual(['떠오르는 빛: #ffd27a → #f2c46b'])
    expect(hexes(baked.effect.layers).every((color) => GAME.includes(color))).toBe(true)
  })

  it('4판 4-12: 보낼 게임과 에셋에 팔레트가 없으면 그린 색 그대로 굽습니다', () => {
    const { canvas } = EFFECT_TEMPLATE_CANVAS['magic-circle']
    const doc = effectLayeredFromTemplate('magic-circle', canvas)
    const baked = bakeLayeredEffect(doc, { base: null, picture: () => null, palettes: { game: [] } }, [], { id: 'effect-circle', name: '마법진' })
    expect(baked.issues).toEqual([])
    expect(baked.sheets.map(({ name }) => name)).toEqual(['떠오르는 빛'])
    expect(baked.recolored).toEqual([])
    // The sheet keeps the template's own #ffd27a, which no palette pulled to another colour.
    const sheet = decodePng(baked.files.find(({ path }) => path.endsWith('.png'))!.bytes)
    let drawn = false
    for (let i = 0; i < sheet.data.length; i += 4) if (sheet.data[i + 3] && sheet.data[i] === 0xff && sheet.data[i + 1] === 0xd2 && sheet.data[i + 2] === 0x7a) drawn = true
    expect(drawn).toBe(true)
  })

  it('4판 4-12: 팔레트가 없을 때 게임 팔레트 칸으로 색을 정한 값 레이어만 막습니다', () => {
    const { canvas } = EFFECT_TEMPLATE_CANVAS['magic-circle']
    const doc = effectLayeredFromTemplate('magic-circle', canvas)
    const slotted = {
      ...doc, layers: doc.layers.map((layer) => layer.body.kind !== 'values' ? layer : {
        ...layer, body: { ...layer.body, layers: layer.body.layers.map((value) => ({ ...value, colorRamp: [{ t: 0, color: { palette: 'game' as const, index: 1 } }, { t: 1, color: { palette: 'game' as const, index: 1 } }] })) }
      })
    }
    const baked = bakeLayeredEffect(slotted, { base: null, picture: () => null, palettes: { game: [] } }, [], { id: 'effect-circle', name: '마법진' })
    expect(baked.issues).toEqual([expect.stringContaining('게임 팔레트 칸으로 색을 정한 값 레이어(떠오르는 빛)')])
  })

  it('4판 4-12: 팔레트 없는 게임으로 만든 마법진을 그 게임에 그린 색 그대로 보냅니다', async () => {
    const lib = await tempLibrary()
    await gameProfile(lib, 'attic-windup', null)
    const { asset } = await createKindAsset({
      root: lib.root, name: '마법진', request: '마법진', gameId: 'attic-windup',
      settings: { kind: 'effect', effect: { frameWidth: 80, frameHeight: 40, frameCount: 1, durationMs: 1000, loop: true } },
      layered: { template: 'magic-circle' }
    })
    const stage = new StageStore<PixelDocument>(asset, await exportStageOf(await openAsset(lib, asset.meta.assetId)))
    expect((await stage.readDraft()).document.palette).toEqual([])
    await stage.commitVersion('human')

    const [row] = await inspectEffects(lib, [{ assetId: asset.meta.assetId, version: 1 }], 'attic-windup')
    expect(row.issues).toEqual([])
    expect(row.layered?.checks).toContainEqual({ level: 'note', text: '검사 기준 게임과 에셋에 팔레트가 없어 그린 색 그대로 보냄' })
    await expect(sendToGame(lib, asset.meta.assetId, 1, { exportGameId: 'attic-windup' })).resolves.toMatchObject({ exportVersion: 1 })
    // The production palette game-workbench needs: the light's own colour, and black to make two.
    const assetJson = JSON.parse((await readFile(join(libraryPaths.export(lib.root, asset.meta.assetId), 'asset.json'))).toString())
    expect(assetJson.palette).toEqual({ file: null, colors: ['#000000', '#ffd27a'] })
  })

  it('팔레트 없는 첫 게임으로 만든 마법진을 확정한 그대로 팔레트 있는 게임에 보냅니다', async () => {
    const lib = await tempLibrary()
    await gameProfile(lib, 'attic-windup', null)
    await gameProfile(lib, 'ember-miner', GAME)
    const { asset } = await createKindAsset({
      root: lib.root, name: '마법진', request: '마법진', gameId: 'attic-windup',
      settings: { kind: 'effect', effect: { frameWidth: 80, frameHeight: 40, frameCount: 1, durationMs: 1000, loop: true } },
      layered: { template: 'magic-circle' }
    })
    const stage = new StageStore<PixelDocument>(asset, await exportStageOf(await openAsset(lib, asset.meta.assetId)))
    await stage.commitVersion('human')

    const [row] = await inspectEffects(lib, [{ assetId: asset.meta.assetId, version: 1 }], 'ember-miner')
    expect(row.issues).toEqual([])
    expect(row.layered?.sheets.map(({ name }) => name)).toEqual(['떠오르는 빛'])
    expect(row.layered?.checks).toContainEqual({ level: 'changed', text: '값 레이어 입력 색을 팔레트의 가장 가까운 색으로 바꿈 (떠오르는 빛: #ffd27a → #f2c46b)' })

    await expect(sendToGame(lib, asset.meta.assetId, 1, { exportGameId: 'ember-miner' })).resolves.toMatchObject({ exportVersion: 1 })
    const effect = JSON.parse((await readFile(join(gameExportDir(lib.root, asset.meta.assetId, 'ember-miner'), 'effect.json'))).toString()) as LayeredEffectJson
    expect(effect.layers.map(({ id }) => id)).toEqual(['rise'])
  })
})
