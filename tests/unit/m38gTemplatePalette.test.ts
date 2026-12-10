import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { bakeLayeredEffect } from '../../src/core/layeredBake'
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

  it('보낼 게임의 팔레트가 비었으면 팔레트가 있는 게임을 고르라고 알립니다', () => {
    const { canvas } = EFFECT_TEMPLATE_CANVAS['magic-circle']
    const doc = effectLayeredFromTemplate('magic-circle', canvas)
    const baked = bakeLayeredEffect(doc, { base: null, picture: () => null, palettes: { game: [] } }, [], { id: 'effect-circle', name: '마법진' })
    expect(baked.issues).toEqual(['보낼 게임에 팔레트가 없어 레이어 이펙트를 보낼 수 없습니다. 「검사 기준 게임」에서 팔레트가 있는 게임을 고르세요.'])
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
    const effect = JSON.parse((await readFile(join(libraryPaths.export(lib.root, asset.meta.assetId), 'effect.json'))).toString()) as LayeredEffectJson
    expect(effect.layers.map(({ id }) => id)).toEqual(['rise'])
  })
})
