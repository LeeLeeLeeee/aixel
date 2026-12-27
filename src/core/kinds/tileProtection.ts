import type { AssetHandle } from '../asset'
import { canonicalJson } from '../hash'
import type { CellEdit } from '../methods/pixel/cells'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { decodePng, pixelAt, type Rgba } from '../png'
import { readTileRequest } from '../stages/kinds'
import { isTileKind } from './tileStages'
import { tilesetBoundaryBand } from './tileReferences'
import { TOP_WALL_ORIGINALS, isBoxWall, topWallFace, wallPieceHeight, materialCanvas, tilesetCanvas, tilesetTileSize, wallSlots, type TileKindSettings, type WallSettings, doorCanvas } from '../../shared/tileKinds'
import type { CellPoint, StageCheck } from '../../shared/stages'

const adjacent = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const

function wallFaces(wall: WallSettings): Uint8Array {
  const { width, height, boxes } = wallSlots(wall)
  const size = wall.tileSize
  const faces = new Uint8Array(width * height)
  // W95: every cell of a box wall's atlas is wall, with no outline between a piece and an empty place.
  if (isBoxWall(wall)) return faces.fill(1)
  if (wall.view === 'top-down') {
    for (const [i, [x, y]] of boxes.entries()) {
      for (let row = 0; row < wallPieceHeight(wall); row++) for (let col = 0; col < size; col++) {
        faces[(y + row) * width + x + col] = topWallFace(wall, TOP_WALL_ORIGINALS[i], row)
      }
    }
    return faces
  }
  const rows = size / 2
  for (const [px, py] of boxes) for (let x = 0; x < size; x++) {
    const first = Math.max(0, Math.floor((rows - 1) / 2) - Math.floor(Math.min(x, size - 1 - x) / 2))
    const last = rows - 1 - first
    for (let y = first; y <= last + wall.height * size; y++) {
      faces[(py + y) * width + px + x] = y <= last ? 1 : x < size / 2 ? 2 : 3
    }
  }
  return faces
}

function ridge(image: Rgba, x: number, y: number, dx: number, dy: number, at: (x: number, y: number) => number): boolean {
  const face = at(x, y)
  if (!face || at(x - dx, y - dy) !== face || at(x + dx, y + dy) !== face) return false
  const light = (xx: number, yy: number): number => {
    const i = (yy * image.width + xx) * 4
    return (54 * image.data[i] + 183 * image.data[i + 1] + 19 * image.data[i + 2]) / 256
  }
  const center = light(x, y)
  const lightAcross = (direction: number): boolean => {
    const sx = dx * direction
    const sy = dy * direction
    return light(x + sx, y + sy) >= center + 5 || (at(x + 2 * sx, y + 2 * sy) === face
      && light(x + 2 * sx, y + 2 * sy) >= center + 5)
  }
  return lightAcross(-1) && lightAcross(1)
}

type MortarSettings = Extract<TileKindSettings, { kind: 'material' | 'wall' }>

/**
 * W95 (w95-box-wall.md 5-5): a box wall keeps no cell from a person. Its joins are on the edge cells of its pieces, so
 * the cells a failing 조각 이음 points at must be paintable; nothing is pinned and no outline is guarded.
 */
export const paintsEveryCell = (settings: TileKindSettings): boolean => settings.kind === 'door' || (settings.kind === 'wall' && isBoxWall(settings.wall))

function tileFaces(settings: MortarSettings, { width, height, data }: Rgba): (x: number, y: number) => number {
  const faces = settings.kind === 'wall' ? wallFaces(settings.wall) : undefined
  return (x, y) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return 0
    const i = y * width + x
    return data[i * 4 + 3] === 255 ? faces?.[i] ?? 1 : 0
  }
}

// A diagonal line separates two faces. Walk lines in eight directions, open spaces in four.
// Use only the pinned coordinates so repainting nearby colours never moves the protection.
function materialLines(width: number, height: number, pins: number[]): number[] {
  if (!pins.length) return []
  const dark = new Set(pins)
  const group = new Uint32Array(width * height)
  const enclosed = new Map<number, number>()
  const reachesEdge = new Set<number>()
  const diagonal = [...adjacent, [-1, -1], [-1, 1], [1, -1], [1, 1]]
  for (let start = 0; start < group.length; start++) {
    if (group[start]) continue
    const line = dark.has(start)
    const id = start + 1
    group[start] = id
    const queue = [start]
    let edge = false
    for (let head = 0; head < queue.length; head++) {
      const x = queue[head] % width
      const y = Math.floor(queue[head] / width)
      if (!x || !y || x === width - 1 || y === height - 1) edge = true
      for (const [dx, dy] of line ? diagonal : adjacent) {
        if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue
        const next = queue[head] + dy * width + dx
        if (group[next] || dark.has(next) !== line) continue
        group[next] = id
        queue.push(next)
      }
    }
    if (line && edge) reachesEdge.add(id)
    if (line || edge) continue
    // The first cell of an enclosed area has an already labelled boundary just above it.
    const boundary = group[start - width]
    enclosed.set(boundary, (enclosed.get(boundary) ?? 0) + 1)
  }
  return pins.filter((i) => reachesEdge.has(group[i]) || (enclosed.get(group[i]) ?? 0) >= 2)
}

/** Pin dark ridges at least three cells long, including stepped strokes within a wall face. */
export function tileMortarCells(settings: MortarSettings, picture: Rgba): number[] {
  if (paintsEveryCell(settings)) return []
  const { width, height } = picture
  const at = tileFaces(settings, picture)
  const cells = new Set<number>()
  const axes = [
    { across: [0, 1], along: [[1, 0], [1, 1], [1, -1]] },
    { across: [1, 0], along: [[0, 1], [1, 1], [-1, 1]] },
    { across: [1, 1], along: [[1, -1]] },
    { across: [1, -1], along: [[1, 1]] }
  ] as const
  for (const { across: [dx, dy], along } of axes) {
    const dark = Uint8Array.from({ length: width * height }, (_, i) =>
      Number(ridge(picture, i % width, Math.floor(i / width), dx, dy, at)))
    for (let i = 0; i < dark.length; i++) {
      if (!dark[i]) continue
      const x = i % width
      const y = Math.floor(i / width)
      const face = at(x, y)
      for (const [ax, ay] of along) for (const [bx, by] of along) {
        if ((ax !== bx && ay !== by) || ax * bx < 0 || ay * by < 0) continue
        const left = (y - ay) * width + x - ax
        const right = (y + by) * width + x + bx
        if (at(x - ax, y - ay) !== face || at(x + bx, y + by) !== face || !dark[left] || !dark[right]) continue
        cells.add(left)
        cells.add(i)
        cells.add(right)
      }
    }
  }
  const pins = [...cells].sort((a, b) => a - b)
  return settings.kind === 'material' ? materialLines(width, height, pins) : pins
}

export function tileEditableMask(settings: TileKindSettings, picture: Rgba, cutIndex?: number, mortar?: number[], repair = false): Uint8Array {
  const { width, height, data } = picture
  // W96: a door set, like a box wall, keeps no cell from a person.
  if (settings.kind === 'door') {
    const canvas = doorCanvas(settings.door)
    return new Uint8Array(width * height).fill(canvas.width === width && canvas.height === height ? 1 : 0)
  }
  const size = settings.kind === 'material' ? materialCanvas(settings.material) : settings.kind === 'wall' ? wallSlots(settings.wall)
    : cutIndex === undefined ? tilesetCanvas(settings.tileset) : tilesetTileSize(settings.tileset)
  if (size.width !== width || size.height !== height) return new Uint8Array(width * height)
  if (paintsEveryCell(settings)) return new Uint8Array(width * height).fill(1)
  if (settings.kind === 'tileset') {
    const band = tilesetBoundaryBand(settings.tileset, cutIndex)
    return band.map((editable, i) => data[i * 4 + 3] === 255 ? editable : 0)
  }
  const at = tileFaces(settings, picture)
  const nominal = repair && settings.kind === 'wall' ? wallFaces(settings.wall) : null
  const allowedFace = (x: number, y: number) => nominal
    ? x < 0 || y < 0 || x >= width || y >= height ? 0 : nominal[y * width + x]
    : at(x, y)
  const pins = mortar && settings.kind === 'material' ? materialLines(width, height, mortar) : mortar
  const protectedCells = new Set(pins ?? tileMortarCells(settings, picture))
  return Uint8Array.from({ length: width * height }, (_, i) => {
    const x = i % width
    const y = Math.floor(i / width)
    const face = allowedFace(x, y)
    if (!face || adjacent.some(([dx, dy]) => allowedFace(x + dx, y + dy) !== face)) return 0
    return Number(!protectedCells.has(i))
  })
}

/** Recheck the current pixels against the same rules, including cells beyond the saved preview coordinates. */
export function wallProtectedRepairMask(wall: WallSettings, image: Rgba, editable: Uint8Array,
  checks: readonly StageCheck[], cut: string, palette: string[]): Uint8Array | undefined {
  const sheet = wallSlots(wall)
  if (image.width !== sheet.width || image.height !== sheet.height) return undefined
  const blockers = checks.filter((row) => !row.ok && row.level === 'block'
    && (row.frameId === cut || row.frameId === null))
  const outline = blockers.some(({ id, cellCount }) => id === 'alpha' && cellCount > 0)
  const offPalette = blockers.some(({ id }) => id === 'palette')
  if (!outline && !offPalette) return undefined
  const faces = wallFaces(wall)
  const colors = new Set(palette)
  const mask = faces.map((face, i) => {
    if (editable[i]) return 0
    const alpha = image.data[i * 4 + 3]
    if (outline && alpha !== (face ? 255 : 0)) return face ? 1 : 2
    const color = offPalette ? pixelAt(image, i % image.width, Math.floor(i / image.width))?.slice(0, 7) : null
    if (color && !colors.has(color)) {
      return face ? 1 : 2
    }
    return 0
  })
  return mask.some(Boolean) ? mask : undefined
}

/** Use the nearest colour on the same face. The original mask keeps edges, ridges and other faces intact. */
export function fillWallHoles(wall: WallSettings, image: Rgba, allowed: Uint8Array, palette: string[]): CellEdit[] {
  const { width, height } = image
  const sheet = wallSlots(wall)
  if (width !== sheet.width || height !== sheet.height) return []
  const faces = wallFaces(wall)
  const colors = new Set(palette)
  const visited = new Uint8Array(width * height)
  const queue: { i: number; color: string }[] = []
  for (let i = 0; i < faces.length; i++) {
    if (!faces[i]) continue
    const color = pixelAt(image, i % width, Math.floor(i / width))
    if (color && colors.has(color)) queue.push({ i, color })
  }
  const cells: CellEdit[] = []
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const { i, color } = queue[cursor]
    for (const [dx, dy] of adjacent) {
      const x = i % width + dx
      const y = Math.floor(i / width) + dy
      if (x < 0 || y < 0 || x >= width || y >= height) continue
      const ni = y * width + x
      if (!allowed[ni] || visited[ni] || faces[ni] !== faces[i] || image.data[ni * 4 + 3]) continue
      visited[ni] = 1
      queue.push({ i: ni, color })
      cells.push({ x, y, before: null, after: color })
    }
  }
  return cells
}

interface TileSelection {
  painted?: CellPoint[]
  layerId?: string
  cuts?: string[]
}

const pointKey = ({ x, y }: CellPoint): string => x + ',' + y

export async function rejectedTileCells(asset: AssetHandle, base: PixelDocument, frameId: string, layerId: string,
  cells: CellEdit[], selection: TileSelection): Promise<CellPoint[]> {
  const tile = await readTileRequest(asset)
  const invalidTarget = !tile || !selection.painted?.length || !base.frames.some(({ id }) => id === frameId)
    || (selection.layerId !== undefined && selection.layerId !== layerId)
    || (selection.cuts !== undefined && !selection.cuts.includes(frameId))
  if (invalidTarget) return cells
  const painted = new Set(selection.painted?.map(pointKey))
  const palette = new Set(base.palette)
  const finish = base.finish
  const cutIndex = finish?.kind === 'tileset' ? finish.tiles.indexOf(frameId) : undefined
  const picture = await renderFrame(base, { blobs: asset.blobs }, frameId, PREVIEW_KINDS)
  const editable = tileEditableMask(tile.settings, picture, cutIndex, base.tileMortar?.[frameId])
  return cells.filter((cell) => {
    const { x, y, before, after } = cell
    return !painted.has(pointKey(cell)) || x < 0 || x >= base.width || y < 0 || y >= base.height
      || !editable[y * base.width + x] || before === null || after === null || !palette.has(after)
  })
}

export const TILE_PROTECTION_TEXT = '타일은 칠한 범위의 보호되지 않은 칸에서만 팔레트 색을 바꿀 수 있습니다.'

/** Ignore only the image refs within existing cels. A result may change colours without changing the document layout. */
function structure(doc: PixelDocument): string {
  return canonicalJson({
    ...doc, layers: doc.layers.map((layer) => layer.kind === 'pixel' || layer.kind === 'fx'
      ? { ...layer, cels: Object.fromEntries(Object.entries(layer.cels).map(([id, { image: _image, ...cel }]) => [id, cel])) }
      : layer)
  })
}

export async function tileProtectionChecks(asset: AssetHandle, base: PixelDocument, ai: PixelDocument,
  selection: TileSelection): Promise<StageCheck[]> {
  if (!isTileKind(asset.meta.kind)) return []
  const row = (id: string, label: string, text: string, frameId: string | null, cells: CellPoint[], count: number): StageCheck => ({
    id, label, level: 'block', text, ok: false, amount: count ? `${count}칸` : '확인 필요',
    cells, cellCount: count, frameId, candidateId: null, proposalId: null
  })
  if (structure(base) !== structure(ai)) return [row('tileStructure', '타일 문서', 'AI 작업본의 크기, 팔레트, 컷 또는 레이어 구조가 바뀌었습니다.', null, [], 0)]
  // Compare bytes with the pinned base, including alpha changes that a hex colour comparison would miss.
  const checks: StageCheck[] = []
  for (const { id } of base.frames) {
    const failed = new Map<string, CellPoint>()
    for (const [index, layer] of base.layers.entries()) {
      const changedLayer = ai.layers[index]
      if ((layer.kind !== 'pixel' && layer.kind !== 'fx') || (changedLayer.kind !== 'pixel' && changedLayer.kind !== 'fx')) continue
      const original = layer.cels[id]
      const changed = changedLayer.cels[id]
      if (!original || !changed || original.image.hash === changed.image.hash) continue
      const [before, after] = await Promise.all([asset.blobs.get(original.image), asset.blobs.get(changed.image)]).then((files) => files.map(decodePng))
      if (before.width !== after.width || before.height !== after.height) {
        return [row('tileStructure', '타일 문서', 'AI 작업본의 레이어 그림 크기가 바뀌었습니다.', id, [], 0)]
      }
      const cells: CellEdit[] = []
      for (let y = 0; y < before.height; y++) for (let x = 0; x < before.width; x++) {
        const offset = (y * before.width + x) * 4
        if (!before.data.subarray(offset, offset + 4).some((value, channel) => value !== after.data[offset + channel])) continue
        const point = { x: x + original.x, y: y + original.y }
        if (before.data[offset + 3] !== after.data[offset + 3]) failed.set(pointKey(point), point)
        else cells.push({ ...point, before: pixelAt(before, x, y), after: pixelAt(after, x, y) })
      }
      if (!cells.length) continue
      for (const cell of await rejectedTileCells(asset, base, id, layer.id, cells, selection)) failed.set(pointKey(cell), cell)
    }
    if (failed.size) checks.push(row('tileProtected', '보호 칸', TILE_PROTECTION_TEXT, id, [...failed.values()].slice(0, 4096), failed.size))
  }
  return checks
}
