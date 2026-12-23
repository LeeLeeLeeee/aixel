import rules from '../../../resources/rules/tilesetRules.json'
import { tilesetIslandCanvas, tilesetTileSize, type TilesetSettings } from '../../shared/tileKinds'
import { blankImage, paste, pixelAt, type Rgba } from '../png'
import { contactsAt, neighbourMasks, seamDirections, tileClasses, tilesetIslandPieces } from './tileReferences'

export const QUARTER_BASES = ['base-1', 'base-2', 'base-3', 'base-4']
export const quarterTileId = (mask: number) => mask === 15 ? QUARTER_BASES[0] : `mask-${mask}`
export const QUARTER_TILES = rules.layouts['16'].map(quarterTileId)
export const QUARTER_PARTS = [...QUARTER_BASES, ...QUARTER_TILES.filter(id => id.startsWith('mask-') && id !== 'mask-0')]
export const quarterMask = (id: string) => id.startsWith('base-') ? 15 : Number(id.slice(5))

export const quarterPartName = (id: string) => id.startsWith('base-') ? `바닥 ${id.slice(5)}` : `경계 ${id.slice(5)}`

export function quarterGuide(settings: TilesetSettings, mask: number): Rgba {
  const { width, height } = tilesetTileSize(settings)
  const image = blankImage(width, height)
  const classes = tileClasses(settings, mask)
  // Shade the first three pixels inside a cut. The exterior of the diamond is a tile join.
  const around = [-2, -1, 0, 1, 2].flatMap(y => [-2, -1, 0, 1, 2]
    .filter(x => x * x + y * y <= 8).map(x => [x, y]))
  for (const [i, kind] of classes.entries()) {
    if (kind !== 1) continue
    const col = i % width, row = Math.floor(i / width)
    const rim = around.some(([dx, dy]) => {
      const x = col + dx, y = row + dy
      return x >= 0 && x < width && y >= 0 && y < height && classes[y * width + x] === 2
    })
    image.data.set(rim ? [255, 163, 0, 255] : [255, 255, 255, 255], i * 4)
  }
  return image
}

export function quarterPictureProblem(image: Rgba, guide: Rgba, palette: ReadonlySet<string>): string | null {
  if (image.width !== guide.width || image.height !== guide.height) return `${guide.width}×${guide.height}px 격자가 필요합니다.`
  let wrong = 0
  for (let i = 0; i < guide.width * guide.height; i++) {
    if (image.data[i * 4 + 3] !== guide.data[i * 4 + 3]) wrong++
  }
  if (wrong) return `투명 모양이 지정된 마스크와 ${wrong}칸 다릅니다.`
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const color = pixelAt(image, x, y)
    if (color && !palette.has(color)) return `게임 팔레트에 없는 색 ${color}이 있습니다.`
  }
  return null
}

export function quarterSeams(settings: TilesetSettings) {
  const ids = (mask: number) => mask === 15 ? QUARTER_BASES : [quarterTileId(mask)]
  return seamDirections.map(([dx, dy]) => ({
    direction: [dx, dy], contacts: contactsAt(settings, dx, dy),
    pairs: neighbourMasks(16, dx, dy).flatMap(([left, right]) =>
      ids(left).flatMap(a => ids(right).map(b => [a, b] as const)))
  }))
}

export function quarterSeamNotices(settings: TilesetSettings, images: ReadonlyMap<string, Rgba>, changed: ReadonlySet<string>) {
  const guides = new Map(QUARTER_TILES.map(id => [quarterMask(id), quarterGuide(settings, quarterMask(id))]))
  const floorPairs = new Set<string>()
  const rimPairs = new Set<string>()
  for (const { pairs, contacts } of quarterSeams(settings)) for (const [a, b] of pairs) {
    if (!changed.has(a) && !changed.has(b)) continue
    const left = images.get(a), right = images.get(b)
    if (!left || !right) continue
    const leftGuide = guides.get(quarterMask(a))!
    const rightGuide = guides.get(quarterMask(b))!
    const pair = `${a} → ${b}`
    for (const [i, j] of contacts) {
      if (left.data[i * 4 + 3] === 0 || right.data[j * 4 + 3] === 0) continue
      const difference = [0, 1, 2].reduce((sum, channel) =>
        sum + Math.abs(left.data[i * 4 + channel] - right.data[j * 4 + channel]), 0)
      if (difference < 36) continue
      const leftRim = leftGuide.data[i * 4 + 2] === 0
      const rightRim = rightGuide.data[j * 4 + 2] === 0
      if (leftRim && rightRim) rimPairs.add(pair)
      if (!leftRim && !rightRim) floorPairs.add(pair)
    }
  }
  return ([[rimPairs, '마름모 테두리'], [floorPairs, '마름모 바닥 무늬']] as const).flatMap(([pairs, label]) =>
    pairs.size ? [`${label}가 맞닿는 곳에서 색이 달라집니다. ${pairs.size}쌍 · ${[...pairs].slice(0, 10).join(', ')}`] : [])
}

export function quarterPlacements(settings: TilesetSettings) {
  return tilesetIslandPieces(settings).map(({ x, y, mask }, i) => ({
    x, y, id: mask === 15 ? QUARTER_BASES[(i * 31 ^ i >>> 2) & 3] : quarterTileId(mask ?? 0)
  }))
}

export function quarterRoom(settings: TilesetSettings, images: ReadonlyMap<string, Rgba>) {
  const { width, height } = tilesetIslandCanvas(settings)
  const room = blankImage(width, height)
  for (const { x, y, id } of quarterPlacements(settings)) {
    const image = images.get(id)
    if (image) paste(room, image, x, y)
  }
  return room
}
