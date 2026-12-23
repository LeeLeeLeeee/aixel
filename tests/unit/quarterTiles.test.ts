import { describe, expect, it } from 'vitest'
import { quarterGuide, quarterMask, quarterParts, quarterPictureProblem, quarterSeamNotices, quarterSeams, QUARTER_BASES, QUARTER_LOWERS, quarterTiles } from '../../src/core/kinds/quarterTiles'
import type { Rgba } from '../../src/core/png'
import type { TilesetSettings } from '../../src/shared/tileKinds'

const settings: TilesetSettings = {
  tileSize: 32, view: 'quarter', layout: 16, upper: { source: 'words', description: '회색 돌' }, lower: { source: 'empty' }
}

const alpha = (image: Rgba) => image.data.filter((_, i) => i % 4 === 3)
function solid(guide: Rgba, color: number): Rgba {
  const data = guide.data.slice()
  for (let i = 0; i < data.length; i += 4) if (data[i + 3]) data.set([color, color, color], i)
  return { ...guide, data }
}

describe('native quarter tiles', () => {
  it('includes every corner mask in atlas order and enforces the alpha and palette pixel by pixel', () => {
    const palette = new Set(['#555555'])
    expect(quarterTiles(settings).map(id => quarterMask(settings, id))).toEqual(Array.from({ length: 16 }, (_, mask) => mask))
    for (const id of quarterTiles(settings)) {
      const mask = quarterMask(settings, id)
      const guide = quarterGuide(settings, mask)
      const complement = quarterGuide(settings, 15 ^ (mask ?? 0))
      const full = quarterGuide(settings, 15)
      expect([guide.width, guide.height]).toEqual([32, 16])
      expect(quarterPictureProblem(solid(guide, 85), guide, palette)).toBeNull()
      const sum = alpha(guide).map((opacity, i) => Math.max(opacity, complement.data[i * 4 + 3]))
      expect(sum).toEqual(alpha(full))
    }
    const guide = quarterGuide(settings, 3)
    const image = solid(guide, 85)
    image.data[3] = 255
    expect(quarterPictureProblem(image, guide, palette)).toContain('1칸')
    expect(quarterPictureProblem(solid(guide, 86), guide, palette)).toContain('#565656')
  })

  it.each([16, 47] as const)('keeps both materials opaque inside every %i-layout diamond', (layout) => {
    const pair: TilesetSettings = { ...settings, layout, lower: { source: 'words', description: '흙길' } }
    const parts = quarterParts(pair)
    expect(parts).toHaveLength(layout === 16 ? 22 : 54)
    expect(new Set(parts).size).toBe(parts.length)
    expect(quarterTiles(pair)).toHaveLength(layout)
    const upper = quarterGuide(pair, quarterMask(pair, QUARTER_BASES[0]))
    const lower = quarterGuide(pair, quarterMask(pair, QUARTER_LOWERS[0]))
    for (const id of parts) {
      const guide = quarterGuide(pair, quarterMask(pair, id))
      expect(alpha(guide)).toEqual(alpha(upper))
    }
    expect(quarterMask(pair, QUARTER_LOWERS[0])).toBe(layout === 16 ? 0 : null)
    expect(lower.data).not.toEqual(upper.data)
    if (layout === 47) expect(parts).toContain('mask-0')
    const seams = quarterSeams(pair)
    expect(seams[0].pairs).toContainEqual(['lower-2', 'lower-4'])
    const distinctLowers = new Map([['lower-2', solid(lower, 55)], ['lower-4', solid(lower, 110)]])
    expect(quarterSeamNotices(pair, distinctLowers, new Set(['lower-4']))).toEqual([expect.stringContaining('바닥 무늬')])
  })

  it('checks shared diamond edges for mixed floor variants and continuing rims', () => {
    const seams = quarterSeams(settings)
    expect(seams.map(({ direction }) => direction)).toEqual([[1, 0], [0, 1], [1, 1], [-1, 1]])
    for (const { direction: [dx, dy], pairs, contacts } of seams) {
      if (!dx || !dy) expect(contacts.length).toBeGreaterThan(0)
      for (const left of QUARTER_BASES) for (const right of QUARTER_BASES) expect(pairs).toContainEqual([left, right])
    }
    const full = quarterGuide(settings, 15)
    const floors = new Map([['base-1', solid(full, 85)], ['base-2', solid(full, 224)]])
    expect(quarterSeamNotices(settings, floors, new Set(['base-2']))).toEqual([expect.stringContaining('바닥 무늬')])

    const guides = new Map(quarterTiles(settings).map(id => [id, quarterGuide(settings, quarterMask(settings, id))]))
    const rimColor = (guide: Rgba, index: number) => guide.data[index * 4 + 3] && guide.data[index * 4 + 2] === 0
    const rimPair = seams.flatMap(({ pairs, contacts }) => pairs.filter(([a, b]) => a !== b &&
      guides.has(a) && guides.has(b) && contacts.some(([i, j]) => rimColor(guides.get(a)!, i) && rimColor(guides.get(b)!, j))))[0]
    expect(rimPair).toBeDefined()
    const [a, b] = rimPair
    const edges = new Map([[a, solid(guides.get(a)!, 85)], [b, solid(guides.get(b)!, 85)]])
    expect(quarterSeamNotices(settings, edges, new Set([b]))).toEqual([])
    for (let i = 0; i < 32 * 16; i++) if (rimColor(guides.get(b)!, i)) edges.get(b)!.data.set([12, 12, 12], i * 4)
    expect(quarterSeamNotices(settings, edges, new Set([b]))).toEqual([expect.stringContaining('테두리')])
  })
})
