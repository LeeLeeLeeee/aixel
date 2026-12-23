// W96 qdoor review 1: a 문틀 벌 takes only a wall set seen the way its game is. A wall picked in one game and kept
// after the game changed (top-down ↔ quarter) is let go, and the form does not make the asset with it.
import { describe, expect, it } from 'vitest'
import { buildTile, doorWallFits, EMPTY_TILE } from '../../src/renderer/library/TileFields'
import type { AssetOutputChoice } from '../../src/shared/assetInputs'
import { NO_PROFILE_DEFAULTS, type StageDefaults } from '../../src/shared/stages'

const game = (camera: 'top-down' | 'quarter'): StageDefaults => ({
  ...NO_PROFILE_DEFAULTS, source: 'profile', gameId: camera, view: 'top', camera, tileSize: { width: 32, height: 32 }
})
const version = { assetId: 'x', stageId: '05-wall', version: 1, hash: 'h' }
const wall = (view: 'top-down' | 'quarter'): AssetOutputChoice => ({
  assetId: `wall-${view}`, name: `${view} 벽`, kind: 'wall', version: { ...version, assetId: `wall-${view}` }, output: null,
  boxWall: { tileSize: 32, view }
})
const leaf: AssetOutputChoice = { assetId: 'leaf', name: '문짝', kind: 'material', version: { ...version, assetId: 'leaf', stageId: '05-material' }, output: null }
const form = (doorWall: AssetOutputChoice) => ({ ...EMPTY_TILE, doorWall, doorLeaf: leaf, exitSet: 'gate' })

describe('문틀 벌의 벽 세트와 게임 시점', () => {
  it('벽 세트와 문짝 재질 중 먼저 골라야 하는 것을 알린다', () => {
    const profile = game('quarter')
    expect(buildTile('door', EMPTY_TILE, profile, null).why).toBe('벽 세트 선택 필요')
    expect(buildTile('door', { ...form(wall('quarter')), doorLeaf: null }, profile, null).why).toBe('문짝 재질 선택 또는 설명 필요')
  })

  it('핀 없이 문짝을 설명하면 벽 세트만 입력으로 저장한다', () => {
    const description = '어두운 참나무 널판'
    const made = buildTile('door', { ...form(wall('quarter')), doorLeaf: null, doorLeafWords: description }, game('quarter'), null)
    expect(made.why).toBeNull()
    expect(made.settings).toMatchObject({ kind: 'door', door: { leaf: '', leafWords: description } })
    expect(made.inputs.map(({ slot }) => slot)).toEqual(['wall'])
  })

  it('상자 벽에 재질을 고르거나 재질을 설명하도록 알린다', () => {
    const box = { ...EMPTY_TILE, shape: 'box' as const }
    expect(buildTile('wall', box, game('top-down'), null).why).toBe('재질 선택 또는 설명 필요')
  })

  it('lets a wall set of the game view make the door set', () => {
    for (const view of ['top-down', 'quarter'] as const) {
      const made = buildTile('door', form(wall(view)), game(view), null)
      expect(made.why).toBeNull()
      expect(made.settings).toMatchObject({ kind: 'door', door: { view, wall: `wall-${view}` } })
      expect(made.inputs.map(({ slot }) => slot)).toHaveLength(2)
    }
  })

  it('blocks a wall set kept from a game seen the other way, both ways', () => {
    for (const [picked, now] of [['top-down', 'quarter'], ['quarter', 'top-down']] as const) {
      expect(doorWallFits(wall(picked), game(now))).toBe(false)
      const made = buildTile('door', form(wall(picked)), game(now), null)
      expect(made.why).toBe('시점이 다른 벽 세트 · 다시 고르기')
      expect(made.inputs).toEqual([])
    }
    expect(doorWallFits(null, game('quarter'))).toBe(true)
  })
})
