import { expect, it } from 'vitest'
import { quarterBoxWallJson, validQuarterBoxWallOutput } from '../../src/core/kinds/tileExport'
import { tileStageSpec } from '../../src/core/kinds/tileRun'
import { wallPieceHeight, wallSettingsProblem, wallSlots, type BoxWallSettings } from '../../src/shared/tileKinds'
import { wall } from '../fixtures/quarter-box-wall.json'

const walls = { width: 384, height: 512 }
const shade = { width: 128, height: 16 }

it('exports the quarter box contract used by game-workbench, for both heights together', () => {
  expect(quarterBoxWallJson({ tileSize: 32 }, 4)).toEqual(wall)
  expect(validQuarterBoxWallOutput(wall, 32, 4, walls, shade)).toBe(true)
  expect(quarterBoxWallJson({ tileSize: 10 }, 1)).toMatchObject({ anchor: [5, 18], lowHeight: 1 })
  expect(quarterBoxWallJson({ tileSize: 12 }, 1).lowHeight).toBe(2)
  for (const [size, count] of [[6, 1], [11, 2], [66, 3], [32, 0], [32, 1.5], [32, 5]]) {
    expect(() => quarterBoxWallJson({ tileSize: size }, count)).toThrow()
    expect(validQuarterBoxWallOutput(wall, size, count, walls, shade)).toBe(false)
  }
})

it('rejects a missing bank, a square shade or metadata for a different piece layout', () => {
  expect(validQuarterBoxWallOutput(wall, 32, 4, { ...walls, height: 256 }, shade)).toBe(false)
  expect(validQuarterBoxWallOutput(wall, 32, 4, walls, { ...shade, height: 32 })).toBe(false)
  for (const patch of [{ view: 'top-down' }, { anchor: [16, 48] }, { shade: undefined }, { highHeight: 32 },
    { pieces: wall.pieces.map(piece => ({ ...piece, flipX: false })) }]) {
    expect(validQuarterBoxWallOutput({ ...wall, ...patch }, 32, 4, walls, shade)).toBe(false)
  }
})

it('passes both banks to the stages and locates each projected piece in the editor', () => {
  const box: BoxWallSettings = { view: 'quarter', shape: 'box', tileSize: 14, actor: null, floor: null,
    material: { source: 'words', description: '뿌리 흙' } }
  for (const variants of [1, 2, 3, 4]) {
    const settings = { ...box, variants }
    expect(wallSettingsProblem(settings)).toBeNull()
    expect(tileStageSpec({ kind: 'wall', wall: settings })).toEqual({ kind: 'wall', wall: { view: 'quarter', shape: 'box', tileSize: 14, variants } })
    expect(wallPieceHeight(settings)).toBe(28)
    const { width, height, boxes } = wallSlots(settings)
    expect([width, height, boxes.length]).toEqual([168, 56 * variants, 24 * variants])
    expect(boxes.at(-1)).toEqual([154, height - 28])
  }
  for (const variants of [0, 2.5, 5]) expect(wallSettingsProblem({ ...box, variants })).toBeTruthy()
  expect(wallSettingsProblem({ ...box, tileSize: 15 })).toBeTruthy()
  expect(tileStageSpec({ kind: 'wall', wall: box })).toMatchObject({ wall: { variants: 4 } })
})
