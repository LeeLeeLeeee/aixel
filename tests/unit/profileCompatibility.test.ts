import { profileChanges } from '../../src/renderer/library/useProfileStep'
import { describe, expect, it } from 'vitest'
import { buildTile, EMPTY_TILE } from '../../src/renderer/library/TileFields'
import { roomCompatibilityWarning } from '../../src/shared/profileCompatibility'
import { NO_PROFILE_DEFAULTS, type StageDefaults } from '../../src/shared/stages'

const profile: StageDefaults = {
  ...NO_PROFILE_DEFAULTS, source: 'profile', gameId: 'game', view: 'top', camera: 'quarter',
  tileSize: { width: 32, height: 32 }
}

describe('새 에셋과 게임의 한 칸 크기·시점 비교', () => {
  it('uses the settings the form submits for materials, tilesets and walls', () => {
    const tile = { ...EMPTY_TILE, size: '16', view: 'side' } as const
    const material = buildTile('material', tile, profile, null).settings
    expect(roomCompatibilityWarning(profile, material)).toContain('한 칸 크기는 게임이 32px, 이 재질은 16px입니다.')
    expect(roomCompatibilityWarning(profile, material)).toContain('시점은 게임이 쿼터뷰, 이 재질은 옆모습입니다.')
    const tileset = buildTile('tileset', tile, profile, null).settings
    expect(roomCompatibilityWarning(profile, tileset)).toContain('한 칸 크기는 게임이 32px, 이 타일셋은 16px입니다.')
    const wall = buildTile('wall', EMPTY_TILE, profile, null).settings
    const topDown = { ...profile, camera: undefined }
    expect(roomCompatibilityWarning(topDown, wall)).toContain('시점은 게임이 탑다운, 이 벽 세트는 쿼터뷰입니다.')
    const topWall = buildTile('wall', { ...EMPTY_TILE, wallWords: '돌벽' }, topDown, null)
    expect(topWall.settings).toEqual({
      kind: 'wall', wall: { tileSize: 32, actor: null, view: 'top-down', shape: 'box', floor: null, material: { source: 'words', description: '돌벽' } }
    })
    expect(topWall.why).toBeNull()
    expect(roomCompatibilityWarning(topDown, topWall.settings)).toBeNull()

    const frontForm = { ...EMPTY_TILE, shape: 'front', frontHeight: 2 } as const
    const frontWall = buildTile('wall', frontForm, topDown, null)
    expect(frontWall.settings).toEqual({ kind: 'wall', wall: { tileSize: 32, actor: null, view: 'top-down', frontHeight: 2, capHeight: 12 } })
    expect(roomCompatibilityWarning(topDown, frontWall.settings)).toBeNull()
    expect(buildTile('wall', { ...frontForm, capHeight: '6' }, topDown, null).settings)
      .toMatchObject({ wall: { capHeight: 6 } })
    expect(buildTile('wall', { ...frontForm, capHeight: '32' }, topDown, null).why).toContain('윗면 높이')
    expect(buildTile('wall', EMPTY_TILE, { ...profile, camera: 'side' }, null).why).toContain('옆모습')
    expect(roomCompatibilityWarning({ ...topDown, tileSize: { width: 16, height: 16 } }, topWall.settings)).toBe(
      '한 칸 크기는 게임이 16px, 이 벽 세트는 32px입니다. 새 방의 기본 설정과 맞지 않을 수 있습니다.'
    )
  })

  it('compares the logical cell of a quarter-view tileset on both axes', () => {
    const { settings } = buildTile('tileset', EMPTY_TILE, profile, null)
    expect(roomCompatibilityWarning(profile, settings)).toBeNull()
    expect(roomCompatibilityWarning({ ...profile, tileSize: { width: 32, height: 16 } }, settings)).toContain(
      '한 칸 크기는 게임이 32×16px, 이 타일셋은 32px입니다.'
    )
    expect(roomCompatibilityWarning({ ...profile, tileSize: null }, settings)).toBeNull()
    expect(roomCompatibilityWarning(null, settings)).toBeNull()
  })
})

describe('이어 만들기', () => {
  const source = { gameId: 'game', profileVersion: 2 }
  const before = { ...profile, palette: ['#AA00CC'], paletteRef: { paletteId: 'game-colors', version: 1 } }
  it('같은 팔레트의 새 판을 따르되 직접 고른 팔레트는 그대로 둔다', () => {
    const current = { ...before, profileVersion: 3, paletteRef: { ...before.paletteRef, version: 2 } }
    expect(profileChanges({ ...source, palette: before.paletteRef }, before, current, 32).update.palette).toEqual(current.paletteRef)
    for (const palette of [null, { paletteId: 'custom', version: 1 }]) {
      expect(profileChanges({ ...source, palette }, before, current, 32).lines).toEqual([])
    }
  })
  it('경로로 만드는 값 이펙트에는 칸 크기와 화풍을 묻지 않고 시점 변경만 알린다', () => {
    const current = { ...before, profileVersion: 3, tileSize: null, palette: ['#aa00cc'], style: '물감' }
    expect(profileChanges(source, before, current)).toEqual({ update: { profileVersion: 3 }, blocked: false, lines: [] })
    const changed = profileChanges(source, before, { ...current, camera: 'side' })
    expect(changed.update.viewpoint).toBe('side')
    expect(changed.lines).toEqual(['시점 · 쿼터뷰 → 옆모습'])
  })
})
