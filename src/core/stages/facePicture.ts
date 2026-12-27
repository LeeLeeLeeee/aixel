/** W245: what the app itself does to an expression's pictures: moves the head whole, and checks what an AI painted. */
import type { FaceCheck, FacePart, FaceValues } from '../../shared/face'
import { eyeShape, faceArea, faceCells, faceCurve, fillShape, growArea, headPivot, isShut } from '../../shared/faceShape'
import { hashJson } from '../hash'
import { blankImage, type Rgba } from '../png'

const cellsOf = (image: Rgba): Uint32Array => new Uint32Array(image.data.buffer, image.data.byteOffset, image.width * image.height)
const alphaAt = (image: Rgba, i: number): number => image.data[i * 4 + 3]

/** Colours in the pictures, `#rrggbb`, in the order they are met. */
export function faceColors(images: readonly Rgba[]): string[] {
  const seen = new Set<number>()
  for (const { data } of images) for (let i = 0; i < data.length; i += 4) if (data[i + 3]) seen.add(data[i] << 16 | data[i + 1] << 8 | data[i + 2])
  return [...seen].map((color) => `#${color.toString(16).padStart(6, '0')}`)
}

// ── 고개와 어깨 ─────────────────────────────────────────────

/** Moves cells by whole rows and columns: a small turn without a cell lost or doubled. */
function mover(values: FaceValues, [dx, dy, deg]: FaceValues['head']): (x: number, y: number) => [number, number] {
  const [px, py] = headPivot(values), slope = Math.tan(deg * Math.PI / 180)
  const [cx, cy] = [px + values.head[0], py + values.head[1]]
  return (x, y) => {
    const down = y + Math.round((x - cx) * slope)
    return [x - Math.round((down - cy) * slope) + dx, down + dy]
  }
}

function headMask(values: FaceValues, { width, height }: Rgba): Uint8Array {
  const mask = new Uint8Array(width * height)
  const { neck } = values
  fillShape(mask, { width, height }, [[0, 0], [width - 1, 0], [width - 1, neck[neck.length - 1][1]], ...faceCurve(neck).reverse(), [0, neck[0][1]]])
  if (!values.head.some(Boolean)) return mask
  const moved = new Uint8Array(mask.length), move = mover({ ...values, head: [0, 0, 0] }, values.head)
  mask.forEach((on, i) => {
    const [x, y] = on ? move(i % width, Math.floor(i / width)) : [-1, -1]
    if (x >= 0 && y >= 0 && x < width && y < height) moved[y * width + x] = 1
  })
  return moved
}

/** The picture with its head and shoulders where `to` has them, and the cells beside the neck that then need painting. */
export function movedPicture(picture: Rgba, from: FaceValues, to: FaceValues): { image: Rgba; seam: Uint8Array } {
  const { width, height } = picture
  const by = [0, 1, 2].map((i) => to.head[i] - from.head[i]) as FaceValues['head'], down = to.shoulder - from.shoulder
  const image = blankImage(width, height), seam = new Uint8Array(width * height)
  if (!down && !by.some(Boolean)) {
    image.data.set(picture.data)
    return { image, seam }
  }
  const [source, out] = [cellsOf(picture), cellsOf(image)]
  const head = headMask(from, picture), move = mover(from, by), of = new Uint8Array(source.length)
  const put = (x: number, y: number, color: number, part: number): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    out[y * width + x] = color
    of[y * width + x] = part
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x
    if (head[i] || !alphaAt(picture, i)) continue
    put(x, y + down, source[i], 1)
    // Raised shoulders are cut off by the picture's edge as before.
    if (y === height - 1) for (let row = y + down + 1; row < height; row++) put(x, row, source[i], 1)
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x
    if (head[i] && alphaAt(picture, i)) put(...move(x, y), source[i], 2)
  }
  // Where the head touched the shoulders no gap may open: it takes the colour below it. Background seen beside the neck stays.
  const reach = Math.abs(down) + Math.ceil(Math.hypot(by[0], by[1])) + Math.ceil(Math.abs(by[2]) * width / 100) + 1
  for (let x = 0; x < width; x++) for (let y = height - 2; y > 0; y--) {
    const i = y * width + x
    if (of[i] || of[i + width] !== 1 || !alphaAt(picture, i - down * width)) continue
    let above = y
    while (above > 0 && y - above <= reach && !of[above * width + x]) above--
    if (of[above * width + x] !== 2) continue
    for (let row = above + 1; row <= y; row++) {
      out[row * width + x] = out[i + width]
      of[row * width + x] = 1
      seam[row * width + x] = 1
    }
  }
  for (let y = 0; y < height - 1; y++) for (let x = 0; x < width; x++) {
    const [a, b] = [of[y * width + x], of[(y + 1) * width + x]]
    if (a === 2 && b === 1) seam[y * width + x] = seam[(y + 1) * width + x] = 1
  }
  return { image, seam: growArea(seam, picture, 2) }
}

// ── 바뀌는 곳 ───────────────────────────────────────────────

/** The cells of the eyelashes: joined to the upper lid in its own dark colour. The lines have none. */
function lashes(picture: Rgba, values: FaceValues): Uint8Array {
  const { width, height } = picture, cells = cellsOf(picture)
  const out = new Uint8Array(width * height), counts = new Map<number, number>()
  for (const { upper } of values.eyes) for (const [x, y] of faceCurve(upper)) for (const row of [-1, 0, 1]) {
    const i = (Math.round(y) + row) * width + Math.round(x), [r, g, b, a] = picture.data.subarray(i * 4, i * 4 + 4)
    if (a && r + g + b < 240) counts.set(cells[i], (counts.get(cells[i]) ?? 0) + 1)
  }
  const lid = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]
  if (lid === undefined) return out
  for (const eye of values.eyes) {
    const near = new Uint8Array(out.length)
    fillShape(near, picture, eyeShape(eye))
    const around = growArea(near, picture, faceCells(12, picture))
    const queue = [...growArea(near, picture, 2).entries()].flatMap(([i, on]) => on && cells[i] === lid ? [i] : [])
    for (const i of queue) out[i] = 1
    for (let i = queue.pop(); i !== undefined; i = queue.pop()) for (const row of [-1, 0, 1]) for (const step of [-1, 0, 1]) {
      const next = i + row * width + step
      if (next < 0 || next >= out.length || out[next] || !around[next] || cells[next] !== lid) continue
      out[next] = 1
      queue.push(next)
    }
  }
  return out
}

/** 바뀌는 곳 on these pictures: around the lines, with the eyelashes, on what is painted or beside it. */
export function pictureArea(size: Rgba, pictures: readonly { image: Rgba; values: FaceValues }[], states: readonly FaceValues[], parts?: readonly FacePart[]): Uint8Array {
  const area = faceArea(size, states, parts)
  if (!parts || parts.some((part) => part.startsWith('eye'))) {
    for (const { image, values } of pictures) growArea(lashes(image, values), size, 2).forEach((on, i) => { if (on) area[i] = 1 })
  }
  return area
}

export function areaPicture(area: Uint8Array, { width, height }: { width: number; height: number }): Rgba {
  const image = blankImage(width, height)
  area.forEach((on, i) => { if (on) image.data.fill(255, i * 4, i * 4 + 4) })
  return image
}

// ── 검사 ───────────────────────────────────────────────────

function where(cells: readonly number[], width: number): string {
  const [xs, ys] = [cells.map((i) => i % width), cells.map((i) => Math.floor(i / width))]
  return `${cells.length}칸 (x ${Math.min(...xs)}~${Math.max(...xs)}, y ${Math.min(...ys)}~${Math.max(...ys)})`
}

/** Empty cells no path of empty cells joins to the outside. */
function holes(image: Rgba): Uint8Array {
  const { width, height } = image, open = new Uint8Array(width * height), queue: number[] = []
  const visit = (x: number, y: number): void => {
    const i = y * width + x
    if (x < 0 || y < 0 || x >= width || y >= height || open[i] || alphaAt(image, i)) return
    open[i] = 1
    queue.push(i)
  }
  for (let x = 0; x < width; x++) { visit(x, 0); visit(x, height - 1) }
  for (let y = 0; y < height; y++) { visit(0, y); visit(width - 1, y) }
  for (let i = queue.pop(); i !== undefined; i = queue.pop()) {
    const [x, y] = [i % width, Math.floor(i / width)]
    visit(x - 1, y); visit(x + 1, y); visit(x, y - 1); visit(x, y + 1)
  }
  return open.map((on, i) => on || alphaAt(image, i) ? 0 : 1)
}

/** What stops a drawn picture. `start`: what it was painted over; only the cells of `area` may differ from it. */
export function faceProblems(image: Rgba, start: Rgba, area: Uint8Array, palette: readonly string[], more: number): string[] {
  const { width } = image, known = new Set(palette)
  const [now, before] = [cellsOf(image), cellsOf(start)]
  const cells = (is: (i: number) => boolean): number[] => [...now.keys()].filter(is)
  const added = faceColors([image]).filter((color) => !known.has(color))
  const empty = holes(image), emptyBefore = holes(start)
  const edge = (i: number): boolean => i < width || i % width === 0 || i % width === width - 1
  const found: [string, number[]][] = [
    ['바뀌면 안 되는 곳이 바뀜', cells((i) => !area[i] && now[i] !== before[i] && !!(alphaAt(image, i) || alphaAt(start, i)))],
    ['반투명', cells((i) => alphaAt(image, i) > 0 && alphaAt(image, i) < 255)],
    ['빈칸', cells((i) => !!empty[i] && !emptyBefore[i])],
    ['그림 가장자리에서 잘림', cells((i) => edge(i) && !!alphaAt(image, i) && !alphaAt(start, i))]
  ]
  return [...(added.length > more ? [`새 색 ${added.length}개(${more}개까지): ${added.slice(0, 12).join(' ')}`] : []),
    ...found.flatMap(([name, list]) => list.length ? [`${name} ${where(list, width)}`] : [])]
}

const light = (image: Rgba, i: number): boolean => Math.min(...image.data.subarray(i * 4, i * 4 + 3)) >= 200
/** The iris cells the lids leave open, or null for an eye too narrow to tell. */
export function irisCells(image: Rgba, values: FaceValues, side: 0 | 1): number[] | null {
  const eye = values.eyes[side], [cx, cy, rx, ry] = eye.iris
  if (isShut(eye)) return null
  const open = new Uint8Array(image.width * image.height)
  fillShape(open, image, eyeShape(eye))
  const cells = [...open.entries()].flatMap(([i, on]) => on && ((i % image.width - cx) / rx) ** 2 + ((Math.floor(i / image.width) - cy) / ry) ** 2 <= 1 ? [i] : [])
  return cells.length >= rx * ry ? cells : null
}

/** What a person should look at again: an open eye without a light in it, when 평온 has one. */
export function eyeNotices(image: Rgba, values: FaceValues, rest: Rgba, calm: FaceValues): string[] {
  return ([0, 1] as const).flatMap((side) => {
    const cells = irisCells(image, values, side)
    if (!cells || !irisCells(rest, calm, side)?.some((i) => light(rest, i))) return []
    return cells.some((i) => light(image, i)) ? [] : [`${side ? '오른쪽' : '왼쪽'} 눈에 눈빛이 없음`]
  })
}

/** How red the cheeks are over the skin of 평온, 0 to 255. */
export function cheekRed(image: Rgba, { cheeks }: FaceValues): number {
  let sum = 0, count = 0
  for (const [cx, cy, rx, ry] of cheeks) for (let y = Math.ceil(cy - ry); y <= cy + ry; y++) for (let x = Math.ceil(cx - rx); x <= cx + rx; x++) {
    const i = (y * image.width + x) * 4
    if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 > 1 || !image.data[i + 3]) continue
    sum += image.data[i] - (image.data[i + 1] + image.data[i + 2]) / 2
    count++
  }
  return count ? sum / count : 0
}

export const asChecks = (level: FaceCheck['level'], texts: readonly string[], cut?: string): FaceCheck[] => texts.map((text) => ({ level, text, ...(cut && { cut }) }))
export const sameLines = (a: FaceValues, b: FaceValues): boolean => hashJson(a) === hashJson(b)
