import type { TileView } from './tileKinds'

export interface QuarterSides {
  left: number
  right: number
  drop: number
  color?: string
}

export interface TilesetQuarterSidesView {
  floorThickness: number
  quarterSides?: QuarterSides
}

function whole(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
}

/** Keep only the bundle fields. An unset color follows the source pixel. */
export function parseQuarterSides(value: unknown): QuarterSides | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { left, right, drop, color } = value as Record<string, unknown>
  if (!whole(left, 100) || !whole(right, 100) || !whole(drop, 64)) return
  if (color !== undefined && (typeof color !== 'string' || !/^#[a-f0-9]{6}$/.test(color))) return
  return { left, right, drop, ...(color === undefined ? {} : { color }) }
}

export interface QuarterSideCell {
  /** Style resolved from the terrain's first tileset link, if it uses that tileset. */
  style?: QuarterSides
  draw?: boolean
  height?: number
  stair?: boolean
}

interface RgbaImage {
  width: number
  height: number
  data: Uint8Array | Uint8ClampedArray
}

interface QuarterSideOptions {
  view: TileView
  tileSize: number
  floorThickness: number
  cells: readonly (readonly QuarterSideCell[])[]
}

/** Paint flat sides from the composed first cut, before lighting or walls. The caller keeps these sides across cuts. */
export function paintQuarterSides(top: RgbaImage, { view, tileSize, floorThickness, cells }: QuarterSideOptions): RgbaImage {
  if (view !== 'quarter' || !floorThickness || !cells.some((row) => row.some((cell) => cell.style))) return top
  const { width, height, data: source } = top
  const stride = width * 4
  const data = new Uint8Array(stride * (height + floorThickness))
  data.set(source)
  const rows = cells.length
  const cellAt = (x: number, y: number) => {
    const horizontal = x / tileSize
    const vertical = y / (tileSize / 2)
    const u = Math.floor(horizontal - rows / 2 + vertical)
    const v = Math.floor(vertical - horizontal + rows / 2)
    const cell = cells[v]?.[u]
    return cell && { cell, u, v }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = 0; x < width; x++) {
      const j = y * stride + x * 4
      const alpha = source[j + 3]
      if (!alpha || source[j + stride + 3]) continue
      const at = cellAt(x + 0.5, y + 0.5) ?? cellAt(x + 0.5, y)
      if (!at || !at.cell.style || (at.cell.height ?? 0) > 0 || at.cell.stair) continue
      const next = cellAt(x + 0.5, y + 1.5)
      if (next && at.cell.draw !== false && next.cell.draw !== false) continue
      const { drop, color, left, right } = at.cell.style
      const brightness = x < (at.u - at.v + rows) * tileSize / 2 ? left : right
      const tint = color === undefined ? undefined : parseInt(color.slice(1), 16)
      for (let depth = 1; depth <= floorThickness; depth++) {
        const i = j + depth * stride
        if (data[i + 3]) break
        const light = depth <= drop ? 100 : brightness
        for (let c = 0; c < 3; c++) {
          const channel = depth <= drop || tint === undefined ? source[j + c] : (tint >> (16 - 8 * c)) & 255
          data[i + c] = Math.floor((channel * light + 50) / 100)
        }
        data[i + 3] = alpha
      }
    }
  }
  return { width, height: height + floorThickness, data }
}
