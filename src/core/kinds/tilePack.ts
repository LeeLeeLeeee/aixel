import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RoomCell } from './roomRepeats'
import type { CellPoint } from '../../shared/stages'
import { TILE_PACK_BASES, TILE_PACK_PARTS, TILE_PACK_ROOM, TILE_PACK_ROOM_PARTS, fittedRoomParts, tilePackLimit, tilePackRoomBase } from '../../shared/tilePack'
import { legacyShape } from '../../shared/tileEdgeShape'
import type { TilesetSettings } from '../../shared/tileKinds'
import type { AssetHandle } from '../asset'
import type { PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, decodePng, paste, type Rgba } from '../png'
import { terrainPaletteProblem, terrainPicture } from './terrainDetail'

type Part = (typeof TILE_PACK_PARTS)[number]

export function tilePackHasFixedBorder({ view, layout, lower }: TilesetSettings): boolean {
  return view !== 'quarter' && layout === 16 && lower.source === 'empty'
}

export function checkTilePackPicture(image: Rgba, part: Part, size: number, colors: ReadonlySet<string>): string | null {
  if (part.rule && 'cells' in part.rule) {
    try { terrainPicture(image, part.rule, size, size, part.name, colors) } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
    return null
  }
  if (image.width !== size || image.height !== size) return `${part.name} · ${size}×${size} 격자가 필요합니다. 지금은 ${image.width}×${image.height}입니다.`
  const palette = terrainPaletteProblem(image, colors)
  if (palette) return `${part.name} · ${palette}`
  if (image.data.some((channel, i) => i % 4 === 3 && !channel)) return `${part.name} · 이어 붙이는 바탕과 속은 빈 칸 없이 그려 주세요.`
  return null
}

/** The outer ring of the square tile, as in the tileset export check. Both cuts must already be valid. */
export function tilePackBorderDiff(base: Rgba, variant: Rgba): CellPoint[] {
  const cells: CellPoint[] = []
  const { width, height } = base
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (y > 0 && y < height - 1 && x > 0 && x < width - 1) continue
      const start = (y * width + x) * 4
      if (base.data.subarray(start, start + 4).some((channel, i) => channel !== variant.data[start + i])) cells.push({ x, y })
    }
  }
  return cells
}

export function copyTilePackBorder(base: Rgba, variant: Rgba, cells: CellPoint[]): void {
  for (const { x, y } of cells) {
    const start = (y * base.width + x) * 4
    variant.data.set(base.data.subarray(start, start + 4), start)
  }
}

/** Read the same painted cuts for the pre-confirmation report and the derived export. */
export async function inspectTilePackBorders(asset: AssetHandle, doc: PixelDocument) {
  const colors = new Set(doc.palette)
  const [base, ...variants] = await Promise.all(doc.frames.map(async ({ id }, i) => {
    const part = TILE_PACK_BASES[i] ?? { id, name: id }
    const image = await renderFrame(doc, { blobs: asset.blobs }, id, BODY_KINDS, true)
    const problem = checkTilePackPicture(image, part, doc.width, colors)
    return { id, name: part.name, image, problem }
  }))
  return { base, variants: variants.map((variant) => ({
    ...variant, cells: base.problem || variant.problem ? [] : tilePackBorderDiff(base.image, variant.image)
  })) }
}

export async function readTilePackPicture(folder: string, part: Part, size: number, colors: ReadonlySet<string>): Promise<{ image?: Rgba; problem?: string }> {
  const file = join(folder, 'out', `${part.id}.png`)
  const info = await lstat(file).catch(() => null)
  if (!info?.isFile() || info.size > 1_000_000) return { problem: `${part.name} · 결과 PNG를 읽을 수 없습니다.` }
  const bytes = await readFile(file)
  // Bound the PNG dimensions before decoding the AI run's files. One extra tile lets the area check report overpaint.
  if (bytes.length < 24 || bytes.toString('ascii', 12, 16) !== 'IHDR') return { problem: `${part.name} · 올바른 PNG가 필요합니다.` }
  const [w, h] = tilePackLimit(part, size)
  if (bytes.readUInt32BE(16) > w + size || bytes.readUInt32BE(20) > h + size) {
    return { problem: `${part.name} · 그림판이 ${w}×${h} 허용 영역보다 큽니다.` }
  }
  let image: Rgba
  try { image = decodePng(bytes) } catch { return { problem: `${part.name} · PNG를 열 수 없습니다.` } }
  const problem = checkTilePackPicture(image, part, size, colors)
  return problem ? { image, problem } : { image }
}

interface TilePairReview { seam: number; nearby: number; repeated: boolean }

/** 두 바탕의 안쪽 차이. same은 마무리(kinds_tileset.py variant_rows)가 막는 기준이고, faint는 옅어서 알리기만 한다. */
export function tilePackLikeness(base: Rgba, variant: Rgba): 'same' | 'faint' | null {
  let inside = 0, any = 0, clear = 0
  for (let y = 1; y < base.height - 1; y++) for (let x = 1; x < base.width - 1; x++) {
    const at = (y * base.width + x) * 4
    const gap = Math.max(...[0, 1, 2].map(channel => Math.abs(base.data[at + channel] - variant.data[at + channel])))
    inside++
    if (gap > 0) any++
    if (gap >= 8) clear++
  }
  const minimum = Math.max(4, Math.ceil(inside * .015))
  if (any < minimum) return 'same'
  return clear < minimum ? 'faint' : null
}

/** Compare boundary contrast to the parallel lines just inside each tile. A visible edge is a review cue, since a
 * drawn mortar line may intentionally be stronger than the shading beside it. */
export function reviewTilePair(a: Rgba, b: Rgba, axis: 'x' | 'y'): TilePairReview {
  const width = axis === 'x' ? a.width : a.height
  const length = axis === 'x' ? a.height : a.width
  const diff = (from: Rgba, to: Rgba, p: number, q: number, j: number) => {
    const start = (axis === 'x' ? j * from.width + p : p * from.width + j) * 4
    const end = (axis === 'x' ? j * to.width + q : q * to.width + j) * 4
    return [0, 1, 2].reduce((sum, channel) => sum + Math.abs(from.data[start + channel] - to.data[end + channel]), 0) / 3
  }
  let seam = 0, nearby = 0
  for (let j = 0; j < length; j++) {
    seam += diff(a, b, width - 1, 0, j)
    nearby += (diff(a, a, width - 2, width - 1, j) + diff(b, b, 0, 1, j)) / 2
  }
  const repeated = a.data.length === b.data.length && a.data.every((value, i) => value === b.data[i])
  return { seam: seam / length, nearby: nearby / length, repeated }
}

export function tilePackRoom(size: number, pictures: ReadonlyMap<string, Rgba>, sample?: RoomCell[]): Rgba {
  const { cols, rows } = TILE_PACK_ROOM
  const room = blankImage(cols * size, rows * size)
  const fitted = pictures.has('deep-1')
  const varied = pictures.has('deep-b')
  const base = (x: number, y: number) => {
    const image = pictures.get(tilePackRoomBase(x, y, varied))
    if (image) paste(room, image, x * size, y * size)
  }
  for (let y = 5; y < rows; y++) for (let x = 0; x < cols; x++) base(x, y)
  const parts = fitted ? fittedRoomParts() : [...TILE_PACK_ROOM_PARTS]
  if (sample) {
    // An L-shaped path above the two ledges, and a separate one-cell platform.
    parts.push(['surface-3', 1, 0, 3], ['trim-2', 4, 0, 2], ['surface-3', 6, 0, 3],
      ['surface-1', 8, 1, 1], ['surface-1', 8, 2, 1], ['surface-1', 10, 1, 1])
    for (let y = 5; y < rows; y++) for (let x = 0; x < cols; x++) {
      sample.push({ x: x * size, y: y * size, id: tilePackRoomBase(x, y, varied) })
    }
    for (const [id, x, y, span] of parts) {
      if (!pictures.has(id) || id === 'decoration') continue
      for (let i = 0; i < (span ?? Number(id.at(-1))); i++) {
        const cell = { id, x: (x + i) * size, y: y * size }
        if (y < 5) sample.push(cell)
        else sample[(y - 5) * cols + x + i] = cell
      }
    }
  }
  const ledges = new Set<number>()
  for (const [, x, y, cells] of parts) if (cells && y < 5) for (let i = 0; i < cells; i++) ledges.add(y * cols + x + i)
  const exposed = (x: number, y: number) => x >= 0 && x < cols && y >= 0 && y < 5 && !ledges.has(y * cols + x)
  const rim = Math.ceil(size / 8) + 1
  // Match Workbench: the 16-corner tiles round the ends of a continuous ledge, and its top drawings stay inside that outline.
  const shapes = Array.from({ length: 16 }, (_, mask) => legacyShape(mask, { width: size, height: size, quarter: false }))
  const grounded = (px: number, py: number) => {
    const sx = px + size / 2, sy = py + size / 2, x = Math.floor(sx / size), y = Math.floor(sy / size)
    const solid = (cx: number, cy: number) => cy >= 5 || ledges.has(cy * cols + Math.min(cols - 1, Math.max(0, cx)))
    const mask = +solid(x - 1, y - 1) | +solid(x, y - 1) << 1 | +solid(x, y) << 2 | +solid(x - 1, y) << 3
    return !!shapes[mask][(sy % size) * size + sx % size]
  }
  for (const [id, x, y, cells] of parts) {
    const cover = !fitted && /^(surface|trim)-/.test(id)
    if ((fitted || cover) && cells && y < 5) for (let i = 0; i < cells; i++) base(x + i, y)
    const image = pictures.get(id)
    if (!image) {
      for (let i = 0; i < (cells ?? 0); i++) base(x + i, y)
      continue
    }
    paste(room, image, x * size, y * size)
    // Continuous ground stays flat too, with each top color carried up to the cell edge.
    if (cover) for (let sx = 0; sx < Math.min(image.width, size * Number(id.slice(-1))); sx++) {
      let first = 0
      while (first < rim && !image.data[(first * image.width + sx) * 4 + 3]) first++
      if (first === rim) continue
      const color = (first * image.width + sx) * 4
      for (let sy = 0; sy < first; sy++) {
        room.data.set(image.data.subarray(color, color + 4), ((y * size + sy) * room.width + x * size + sx) * 4)
      }
    }
    if (cover && y < 5) for (let py = y * size; py < y * size + image.height; py++) {
      for (let px = x * size; px < Math.min(room.width, x * size + image.width); px++) {
        if (!grounded(px, py)) room.data.fill(0, (py * room.width + px) * 4, (py * room.width + px) * 4 + 4)
      }
    }
    if (!fitted || !cells) continue
    for (let sy = 0; sy < Math.min(image.height, size); sy++) {
      for (let sx = 0; sx < Math.min(image.width, size * cells); sx++) {
        if (image.data[(sy * image.width + sx) * 4 + 3]) continue
        const col = x + Math.floor(sx / size)
        if (!(sx < rim && exposed(x - 1, y) || sx >= size * cells - rim && exposed(x + cells, y) ||
          sy < rim && exposed(col, y - 1) || sy >= size - rim && exposed(col, y + 1))) continue
        const start = ((y * size + sy) * room.width + x * size + sx) * 4
        room.data.fill(0, start, start + 4)
      }
    }
  }
  return room
}
