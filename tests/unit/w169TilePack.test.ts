import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkTilePackPicture, readTilePackPicture, reviewTilePair, tilePackRoom, tilePackLikeness } from '../../src/core/kinds/tilePack'
import { blankImage, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { fittedRoomParts, fittedSurfaceVariant, fittedSurfaceWidth, TILE_PACK_PARTS, TILE_PACK_ROOM, tilePackLimit, tilePackParts, tilePackRoomBase } from '../../src/shared/tilePack'

import { validTerrainPictureRule } from '../../src/shared/terrainDetail'

const colors = new Set(['#222034', '#75828a'])
const part = (id: string) => TILE_PACK_PARTS.find((entry) => entry.id === id)!
const filled = (width: number, height: number, color: string) => {
  const image = blankImage(width, height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) setPixel(image, x, y, color)
  return image
}

describe('W169 AI 타일 한 벌', () => {
  it('바탕과 깊이는 팔레트 안의 불투명한 32×32, 넓은 그림은 칠한 칸에 15% 여유', () => {
    expect(checkTilePackPicture(filled(32, 32, '#222034'), part('base-1'), 32, colors)).toBeNull()
    expect(checkTilePackPicture(filled(32, 31, '#222034'), part('near'), 32, colors)).toContain('32×32')
    expect(checkTilePackPicture(blankImage(32, 32), part('deep'), 32, colors)).toContain('빈 칸')
    expect(checkTilePackPicture(filled(32, 32, '#ffffff'), part('base-2'), 32, colors)).toContain('#ffffff')
    expect(tilePackLimit(part('surface-2'), 32)).toEqual([73, 36])
    const overpaint = blankImage(74, 37)
    setPixel(overpaint, 72, 35, '#222034')
    expect(checkTilePackPicture(overpaint, part('surface-2'), 32, colors)).toBeNull()
    setPixel(overpaint, 73, 36, '#75828a')
    expect(checkTilePackPicture(overpaint, part('surface-2'), 32, colors)).toContain('73×36')
  })

  it('실행 결과에서 링크와 빈 파일을 거부하고 그림을 읽는다', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aixel-tile-pack-'))
    try {
      await mkdir(join(dir, 'out'))
      const file = join(dir, 'out/base-1.png')
      expect((await readTilePackPicture(dir, part('base-1'), 32, colors)).problem).toBeTruthy()
      const good = encodePng(filled(32, 32, '#222034'))
      await writeFile(join(dir, 'valid.png'), good)
      await symlink(join(dir, 'valid.png'), file)
      expect((await readTilePackPicture(dir, part('base-1'), 32, colors)).problem).toBeTruthy()
      await rm(file)
      await writeFile(file, good)
      expect((await readTilePackPicture(dir, part('base-1'), 32, colors)).image?.width).toBe(32)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('같은 무늬와 튀는 이음새를 찾고 방 조각의 발판과 아랫면을 합성한다', () => {
    const a = filled(32, 32, '#222034'), b = filled(32, 32, '#75828a')
    expect(reviewTilePair(a, a, 'x')).toEqual({ seam: 0, nearby: 0, repeated: true })
    expect(reviewTilePair(a, b, 'y')).toMatchObject({ nearby: 0, repeated: false })
    expect(reviewTilePair(a, b, 'y').seam).toBeGreaterThan(12)
    const images = new Map([['surface-2', filled(64, 32, '#75828a')], ['decoration', a], ['deep', a]])
    const room = tilePackRoom(32, images)
    expect(pixelAt(room, 0, 0)).toBeNull()
    expect(pixelAt(room, 49, 65)).toBe('#75828a')
    expect(pixelAt(room, 65, 97)).toBe('#222034')
    expect(pixelAt(room, 3, 257)).toBe('#222034')
  })

  it('몇 칸만 다른 바탕은 막고, 옅게 다른 바탕은 알리기만 한다', () => {
    const base = blankImage(16, 16)
    const drawn = (cells: number, gap: number) => {
      const image = blankImage(16, 16)
      for (let x = 0; x < cells; x++) image.data[(8 * 16 + 4 + x) * 4] = gap
      return image
    }
    expect([base, drawn(3, 40), drawn(4, 2), drawn(4, 8)].map(image => tilePackLikeness(base, image))).toEqual(['same', 'same', 'faint', null])
    // 32px은 내보내기 검사처럼 바깥 한 줄만 빼고 14칸부터 받는다.
    const large = (cells: number) => {
      const image = blankImage(32, 32)
      for (let x = 0; x < cells; x++) image.data[(32 + 1 + x) * 4] = 40
      return tilePackLikeness(blankImage(32, 32), image)
    }
    expect([large(13), large(14)]).toEqual(['same', null])
  })

  it('이어지는 발판의 양 끝은 게임처럼 둥글고 가운데 윗면은 평평하다', () => {
    const base = filled(32, 32, '#222034')
    const room = tilePackRoom(32, new Map([...TILE_PACK_PARTS.filter(({ rule }) => !rule).map(({ id }) => [id, base] as const),
      ['surface-1', filled(32, 32, '#75828a')], ['surface-2', filled(64, 32, '#75828a')], ['trim-2', filled(64, 32, '#75828a')]]))
    const row = Array.from({ length: 160 }, (_, x) => pixelAt(room, 32 + x, 64))
    expect([row[0], row[159], pixelAt(room, 32, 95)]).toEqual([null, null, null])
    expect(new Set(row.slice(16, 144))).toEqual(new Set(['#75828a']))
    expect(pixelAt(room, 32, 80)).toBe('#75828a')
  })

  it('이어지는 땅의 윗면은 맨 위 색으로 칸 끝까지 메운다', () => {
    const base = filled(32, 32, '#222034'), top = filled(64, 32, '#75828a')
    for (let x = 0; x < 64; x++) for (let y = 0; y < (x % 32 === 5 ? 10 : 2); y++) setPixel(top, x, y, null)
    const images = new Map(TILE_PACK_PARTS.filter(({ rule }) => !rule).map(({ id }) => [id, base]))
    images.set('surface-2', top)
    const room = tilePackRoom(32, images)
    for (const [x, y] of [[4 * 32, 5 * 32], [2 * 32, 2 * 32]]) {
      expect(pixelAt(room, x, y)).toBe('#75828a')
      expect(pixelAt(room, x + 5, y)).toBe('#222034')
    }
    expect(pixelAt(room, 32, 2 * 32 - 1)).toBeNull()
  })

  it('새 이어지는 땅은 속 그림을 섞고, 옛 한 벌과 쌓는 재질은 한 장씩 쓴다', () => {
    const depths = (layout: Parameters<typeof tilePackParts>[0]) => tilePackParts(layout)
      .flatMap(({ id, rule }) => rule && 'weight' in rule ? [[id, rule.weight]] : [])
    expect(depths('continuous')).toEqual([['near', 1], ['deep', 13], ['near-b', 1], ['near-c', 1], ['deep-b', 13], ['deep-c', 13], ['deep-d', 1]])
    expect(depths('single-depth')).toEqual([['near', 1], ['deep', 1]])
    expect(depths('assembled')).toEqual([['near', 1], ['deep', 1]])
    const cells = (varied: boolean) => Array.from({ length: TILE_PACK_ROOM.cols * 3 }, (_, i) =>
      tilePackRoomBase(i % TILE_PACK_ROOM.cols, 6 + Math.floor(i / TILE_PACK_ROOM.cols), varied))
    expect(new Set(cells(false).slice(0, 12))).toEqual(new Set(['near']))
    expect(new Set(cells(false).slice(12))).toEqual(new Set(['deep']))
    expect(new Set(cells(true).slice(0, 12))).toEqual(new Set(['near', 'near-b', 'near-c']))
    expect(new Set(cells(true).slice(12))).toEqual(new Set(['deep', 'deep-b', 'deep-c', 'deep-d']))
  })

  it('발판의 드러난 모서리는 투명하고 붙은 돌 사이의 줄눈은 남는다', () => {
    const tile = filled(32, 32, '#222034')
    const platform = filled(64, 32, '#75828a')
    setPixel(platform, 0, 0, null)
    setPixel(platform, 14, 31, null)
    setPixel(platform, 63, 10, null)
    const images = new Map(TILE_PACK_PARTS.filter(({ rule }) => !rule).map(({ id }) => [id, tile]))
    images.set('surface-2', platform)
    images.set('deep-1', tile)

    const room = tilePackRoom(32, images)
    expect(pixelAt(room, 32, 64)).toBeNull()
    expect(pixelAt(room, 33, 64)).toBe('#75828a')
    expect(pixelAt(room, 46, 95)).toBeNull()
    expect(pixelAt(room, 95, 74)).toBe('#222034')
    expect(pixelAt(room, 96, 64)).toBe('#222034')
  })
})

it('미리 보기 발판을 넓은 돌부터 채우고 붙어 있는 같은 너비에는 다른 그림을 쓴다', () => {
  const parts = fittedRoomParts()
  expect(parts.filter(([, , y, cells]) => y === 3 && cells))
    .toEqual([['surface-3', 8, 3, 3]])
  const open = (x: number, width: number) => x >= 7 && x + width <= 11
  expect([7, 8, 9, 10].map(x => fittedSurfaceWidth(x, 1, open))).toEqual([2, 0, 2, 0])
  expect(fittedSurfaceVariant(7, 2, 1, open) % 2).not.toBe(fittedSurfaceVariant(9, 2, 1, open) % 2)
})

it('깊은 속 표시는 폭 1~3칸의 inside 조각에만 허용한다', () => {
  const rule = { place: 'inside', depth: 'deep', cells: [2, 1], offset: [0, 0], chance: 100 }
  expect(validTerrainPictureRule(rule)).toBe(true)
  expect(validTerrainPictureRule({ ...rule, depth: 'near' })).toBe(false)
  expect(validTerrainPictureRule({ ...rule, place: 'top' })).toBe(false)
  expect(validTerrainPictureRule({ ...rule, cells: [4, 1] })).toBe(false)
})
