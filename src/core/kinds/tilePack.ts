import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { TILE_PACK_PARTS, TILE_PACK_ROOM, TILE_PACK_ROOM_PARTS, fittedRoomParts, tilePackLimit, tilePackRoomBase } from '../../shared/tilePack'
import { blankImage, decodePng, paste, type Rgba } from '../png'
import { terrainPaletteProblem, terrainPicture } from './terrainDetail'

type Part = (typeof TILE_PACK_PARTS)[number]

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

export function tilePackRoom(size: number, pictures: ReadonlyMap<string, Rgba>): Rgba {
  const { cols, rows } = TILE_PACK_ROOM
  const room = blankImage(cols * size, rows * size)
  const fitted = pictures.has('deep-1')
  const base = (x: number, y: number) => {
    const image = pictures.get(tilePackRoomBase(x, y, fitted))
    if (image) paste(room, image, x * size, y * size)
  }
  for (let y = 5; y < rows; y++) for (let x = 0; x < cols; x++) base(x, y)
  for (const [id, x, y, cells] of fitted ? fittedRoomParts() : TILE_PACK_ROOM_PARTS) {
    if (fitted && cells && y < 5) for (let i = 0; i < cells; i++) base(x + i, y)
    const image = pictures.get(id)
    if (image) paste(room, image, x * size, y * size)
    else for (let i = 0; i < (cells ?? 0); i++) base(x + i, y)
  }
  return room
}
