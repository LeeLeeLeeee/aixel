import type { RoomCell } from './roomRepeats'
import rules from '../../../resources/rules/tilesetRules.json'
import { tilesetIslandCanvas, tilesetTileSize, type TilesetSettings } from '../../shared/tileKinds'
import { blankImage, paste, pixelAt, type Rgba } from '../png'
import { contactsAt, neighbourMasks, seamDirections, tileClasses, tilesetIslandPieces } from './tileReferences'

export const QUARTER_BASES = ['base-1', 'base-2', 'base-3', 'base-4']
export const QUARTER_LOWERS = ['lower-1', 'lower-2', 'lower-3', 'lower-4']
const fullMask = (settings: TilesetSettings) => settings.layout === 47 ? 255 : 15
const paired = (settings: TilesetSettings) => settings.lower.source !== 'empty'
const lowerMask = (settings: TilesetSettings) => settings.layout === 47 ? null : 0

export function quarterTileId(settings: TilesetSettings, mask: number | null): string {
  if (mask === fullMask(settings)) return QUARTER_BASES[0]
  if (paired(settings) && mask === lowerMask(settings)) return QUARTER_LOWERS[0]
  return `mask-${mask ?? 0}`
}

export const quarterTiles = (settings: TilesetSettings) => rules.layouts[settings.layout].map(mask => quarterTileId(settings, mask))
export const quarterParts = (settings: TilesetSettings) => [
  ...QUARTER_BASES, ...(paired(settings) ? QUARTER_LOWERS : []),
  ...quarterTiles(settings).filter(id => id.startsWith('mask-') && (paired(settings) || id !== 'mask-0'))
]
export const quarterMask = (settings: TilesetSettings, id: string) =>
  id.startsWith('base-') ? fullMask(settings) : id.startsWith('lower-') ? lowerMask(settings) : Number(id.slice(5))

export const quarterPartName = (id: string) => id.startsWith('base-') ? `위 바닥 ${id.slice(5)}` :
  id.startsWith('lower-') ? `아래 바닥 ${id.slice(6)}` : `경계 ${id.slice(5)}`

export function quarterGuide(settings: TilesetSettings, mask: number | null): Rgba {
  const { width, height } = tilesetTileSize(settings)
  const image = blankImage(width, height)
  const classes = tileClasses(settings, mask)
  // Shade the first three pixels inside a cut. The exterior of the diamond is a tile join.
  const around = [-2, -1, 0, 1, 2].flatMap(y => [-2, -1, 0, 1, 2]
    .filter(x => x * x + y * y <= 8).map(x => [x, y]))
  for (const [i, kind] of classes.entries()) {
    if (kind === 0) continue
    if (kind === 2) {
      if (paired(settings)) image.data.set([0, 120, 255, 255], i * 4)
      continue
    }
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
  const ids = (mask: number) => {
    if (mask === fullMask(settings)) return QUARTER_BASES
    const shape = mask === 256 ? null : mask
    if (paired(settings) && shape === lowerMask(settings)) return QUARTER_LOWERS
    return [quarterTileId(settings, shape)]
  }
  return seamDirections.map(([dx, dy]) => ({
    direction: [dx, dy], contacts: contactsAt(settings, dx, dy),
    pairs: neighbourMasks(settings.layout, dx, dy).flatMap(([left, right]) =>
      ids(left).flatMap(a => ids(right).map(b => [a, b] as const)))
  }))
}

export function quarterSeamNotices(settings: TilesetSettings, images: ReadonlyMap<string, Rgba>, changed: ReadonlySet<string>) {
  const guides = new Map(quarterParts(settings).map(id => [id, quarterGuide(settings, quarterMask(settings, id))]))
  const floorPairs = new Set<string>()
  const rimPairs = new Set<string>()
  for (const { pairs, contacts } of quarterSeams(settings)) for (const [a, b] of pairs) {
    if (!changed.has(a) && !changed.has(b)) continue
    const left = images.get(a), right = images.get(b)
    if (!left || !right) continue
    const leftGuide = guides.get(a)!
    const rightGuide = guides.get(b)!
    const pair = `${a} → ${b}`
    for (const [i, j] of contacts) {
      if (left.data[i * 4 + 3] === 0 || right.data[j * 4 + 3] === 0) continue
      const difference = [0, 1, 2].reduce((sum, channel) =>
        sum + Math.abs(left.data[i * 4 + channel] - right.data[j * 4 + channel]), 0)
      if (difference < 36) continue
      const leftKind = leftGuide.data[i * 4] === 0 ? 'lower' : leftGuide.data[i * 4 + 2] === 0 ? 'rim' : 'upper'
      const rightKind = rightGuide.data[j * 4] === 0 ? 'lower' : rightGuide.data[j * 4 + 2] === 0 ? 'rim' : 'upper'
      if (leftKind !== rightKind) continue
      if (leftKind === 'rim') rimPairs.add(pair)
      else floorPairs.add(pair)
    }
  }
  return ([[rimPairs, '마름모 테두리'], [floorPairs, '마름모 바닥 무늬']] as const).flatMap(([pairs, label]) =>
    pairs.size ? [`${label}가 맞닿는 곳에서 색이 달라집니다. ${pairs.size}쌍 · ${[...pairs].slice(0, 10).join(', ')}`] : [])
}

const sampleIsland = [
  '00000000000000',
  '01111111111100',
  '00000000000100',
  '00100000000100',
  '00000000000100',
  '00000000000100',
  '01111111111100',
  '01111111111100',
  '01111111111100',
  '01111111111100',
  '01111111111100',
  '01111111111100',
  '00000000000000',
  '00000000000000'
]

export function quarterPlacements(settings: TilesetSettings, grid = rules.island) {
  return tilesetIslandPieces(settings, grid).map(({ x, y, mask }, i) => ({
    x, y, id: mask === fullMask(settings) ? QUARTER_BASES[(i * 31 ^ i >>> 2) & 3] :
      paired(settings) && (mask === lowerMask(settings) || mask === null) ? QUARTER_LOWERS[(i * 31 ^ i >>> 2) & 3] : quarterTileId(settings, mask)
  }))
}

export function quarterRoom(settings: TilesetSettings, images: ReadonlyMap<string, Rgba>, sample?: RoomCell[]) {
  const { width, height } = tilesetIslandCanvas(settings)
  const room = blankImage(width, height)
  for (const { x, y, id } of quarterPlacements(settings, sample ? sampleIsland : rules.island)) {
    if (images.has(id)) sample?.push({ x, y, id })
    const image = images.get(id)
    if (image) paste(room, image, x, y)
  }
  return room
}
