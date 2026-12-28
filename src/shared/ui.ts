/**
 * W209: a set of UI pictures (창, 대화 상자, 막대, 단추) as one asset. Plain data and pure functions the window, the core
 * and the bundle share. Every number is a pixel of the 1× picture. How the pictures are laid out in the game is agreed
 * with game-workbench: edges and middles repeat from the top left and are never stretched, and a bar's fill is drawn at
 * full width and cut at the ratio left. A bar is as high as its frame's picture unless the game wants it higher.
 */
import { hexRgb, isHex, nearestPaletteColor } from './layered/color'
import type { MethodRunTask } from './runs'
import { UI_ART, UI_ART_COLORS, UI_ART_RAMPS } from './uiArt'

export const UI_METHOD = 'ui'
export const UI_STAGE = '01-ui'

export const DEFAULT_UI_PARTS = ['window', 'dialog', 'bar', 'button'] as const
export const UI_PARTS = [...DEFAULT_UI_PARTS, 'bubble', 'pointer'] as const
export type UiPart = (typeof UI_PARTS)[number]
export const UI_PART_LABELS: Readonly<Record<UiPart, string>> = { window: '창', dialog: '대화 상자', bar: '막대', button: '단추', bubble: '말풍선', pointer: '고른 단추 표시' }

/** Also the picture's file name in the bundle, without `.png`. */
export const UI_PICTURE_KEYS = ['window', 'dialog', 'bar-frame', 'bar-fill', 'button-normal', 'button-hover', 'button-pressed', 'bubble', 'bubble-tail', 'pointer'] as const
export type UiPictureKey = (typeof UI_PICTURE_KEYS)[number]
export const UI_PICTURE_LABELS: Readonly<Record<UiPictureKey, string>> = {
  window: '창', dialog: '대화 상자', 'bar-frame': '틀', 'bar-fill': '채움', 'button-normal': '보통', 'button-hover': '올림', 'button-pressed': '누름',
  bubble: '몸통', 'bubble-tail': '꼬리', pointer: '고른 단추 표시'
}
export const UI_PART_PICTURES: Readonly<Record<UiPart, readonly UiPictureKey[]>> = {
  window: ['window'], dialog: ['dialog'], bar: ['bar-frame', 'bar-fill'], button: ['button-normal', 'button-hover', 'button-pressed'],
  bubble: ['bubble', 'bubble-tail'], pointer: ['pointer']
}
export const partOfPicture = (key: UiPictureKey): UiPart => UI_PARTS.find((part) => UI_PART_PICTURES[part].includes(key))!

/** 왼, 위, 오른, 아래. */
export type UiEdges = [number, number, number, number]

export interface UiPicture {
  width: number
  height: number
  /** `#rrggbb`, in the order they first appear. */
  colors: string[]
  /** One letter a pixel: the letter's place in `UI_LETTERS` is the colour's place in `colors`; `.` is empty. */
  rows: string[]
}
export interface UiSliced { picture: UiPicture; slice: UiEdges }
export interface UiPartValues {
  window: UiSliced
  dialog: UiSliced
  bubble: UiSliced & { tail: UiPicture }
  pointer: UiPicture
  bar: { frame: UiSliced; fill: UiSliced; inset: UiEdges }
  button: { normal: UiPicture; hover: UiPicture; pressed: UiPicture; slice: UiEdges }
}
export type UiParts = { [P in UiPart]?: UiPartValues[P] }
export interface UiDocument { version: 1; parts: UiParts }

export const UI_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-'
export const UI_SIDE = { min: 1, max: 128 } as const

// ── 칸 ─────────────────────────────────────────────────────

/** Row by row from the top left; null is empty. */
export interface UiCells { width: number; height: number; cells: (string | null)[] }

export function packPicture({ width, height, cells }: UiCells): UiPicture {
  const colors: string[] = []
  const letters = cells.map((color) => {
    if (color === null) return '.'
    let at = colors.indexOf(color)
    if (at < 0) at = colors.push(color) - 1
    if (at >= UI_LETTERS.length) throw new Error(`UI 그림 한 장에는 ${UI_LETTERS.length}색까지 쓸 수 있습니다.`)
    return UI_LETTERS[at]
  })
  return { width, height, colors, rows: Array.from({ length: height }, (_, y) => letters.slice(y * width, (y + 1) * width).join('')) }
}

export const unpackPicture = ({ width, height, colors, rows }: UiPicture): UiCells =>
  ({ width, height, cells: rows.flatMap((row) => [...row].map((letter) => letter === '.' ? null : colors[UI_LETTERS.indexOf(letter)])) })

export const emptyPicture = (width: number, height: number): UiPicture =>
  ({ width, height, colors: [], rows: Array.from({ length: height }, () => '.'.repeat(width)) })

export const paintPicture = (picture: UiPicture, points: readonly { x: number; y: number }[], color: string | null): UiPicture => {
  const { width, height, cells } = unpackPicture(picture)
  for (const { x, y } of points) if (x >= 0 && y >= 0 && x < width && y < height) cells[y * width + x] = color
  return packPicture({ width, height, cells })
}

export const recolorPicture = (picture: UiPicture, to: (color: string) => string): UiPicture => {
  const { cells, ...size } = unpackPicture(picture)
  return packPicture({ ...size, cells: cells.map((color) => color && to(color)) })
}

// ── 놓는 법 ────────────────────────────────────────────────

/** Which row or column of the picture shows at `at`, when `from` long is laid out `to` long. */
function source(at: number, from: number, to: number, start: number, end: number): number {
  if (at < start) return at
  if (at >= to - end) return from - (to - at)
  return start + (at - start) % (from - start - end)
}

/** The nine pieces laid out `width` × `height`. Never smaller than its corners and one pixel between them. */
export function sliced(cells: UiCells, [left, top, right, bottom]: UiEdges, width: number, height: number): UiCells {
  const w = Math.max(width, left + right + 1)
  const h = Math.max(height, top + bottom + 1)
  const columns = Array.from({ length: w }, (_, x) => source(x, cells.width, w, left, right))
  return { width: w, height: h, cells: Array.from({ length: h }, (_, y) => {
    const row = source(y, cells.height, h, top, bottom) * cells.width
    return columns.map((x) => cells.cells[row + x])
  }).flat() }
}

/** The tail covers the lower border of the body. */
export function bubbleCells(bubble: UiPartValues['bubble'], width: number, height: number): UiCells {
  const body = sliced(unpackPicture(bubble.picture), bubble.slice, Math.max(width, bubble.tail.width), height)
  const tail = unpackPicture(bubble.tail)
  const top = body.height - bubble.slice[3]
  const left = Math.floor((body.width - tail.width) / 2)
  const cells = body.cells.concat(Array<string | null>((tail.height - bubble.slice[3]) * body.width).fill(null))
  tail.cells.forEach((color, i) => {
    if (color) cells[(top + Math.floor(i / tail.width)) * body.width + left + i % tail.width] = color
  })
  return { width: body.width, height: top + tail.height, cells }
}

/** The place of a bar's fill inside a frame of this size. */
export const fillPlace = ([left, top, right, bottom]: UiEdges, width: number, height: number) =>
  ({ x: left, y: top, width: Math.max(1, width - left - right), height: Math.max(1, height - top - bottom) })

/** A bar `width` long with `ratio` (0 to 1) left. */
export function barCells({ frame, fill, inset }: UiPartValues['bar'], width: number, ratio: number, height = frame.picture.height): UiCells {
  const out = sliced(unpackPicture(frame.picture), frame.slice, width, height)
  const place = fillPlace(inset, out.width, out.height)
  const filled = sliced(unpackPicture(fill.picture), fill.slice, place.width, place.height)
  const shown = ratio <= 0 ? 0 : Math.max(1, Math.round(place.width * Math.min(1, ratio)))
  for (let y = 0; y < place.height; y++) {
    for (let x = 0; x < shown; x++) {
      const color = filled.cells[y * filled.width + x]
      if (color) out.cells[(place.y + y) * out.width + place.x + x] = color
    }
  }
  return out
}

// ── 부분 ───────────────────────────────────────────────────

export function pictureOf(parts: UiParts, key: UiPictureKey): UiPicture | null {
  switch (key) {
    case 'window': case 'dialog': case 'bubble': return parts[key]?.picture ?? null
    case 'pointer': return parts.pointer ?? null
    case 'bubble-tail': return parts.bubble?.tail ?? null
    case 'bar-frame': return parts.bar?.frame.picture ?? null
    case 'bar-fill': return parts.bar?.fill.picture ?? null
    case 'button-normal': return parts.button?.normal ?? null
    case 'button-hover': return parts.button?.hover ?? null
    case 'button-pressed': return parts.button?.pressed ?? null
  }
}

export function sliceOf(parts: UiParts, key: UiPictureKey): UiEdges | null {
  switch (key) {
    case 'window': case 'dialog': case 'bubble': return parts[key]?.slice ?? null
    case 'pointer': case 'bubble-tail': return pictureOf(parts, key) ? [0, 0, 0, 0] : null
    case 'bar-frame': return parts.bar?.frame.slice ?? null
    case 'bar-fill': return parts.bar?.fill.slice ?? null
    default: return parts.button?.slice ?? null
  }
}

/** The button's three states share their slice. Only the frame edits the fill inset. */
export function changedUiPictures(before: UiParts, after: UiParts): UiPictureKey[] {
  const value = (parts: UiParts, key: UiPictureKey) =>
    JSON.stringify([pictureOf(parts, key), sliceOf(parts, key), key === 'bar-frame' && parts.bar?.inset])
  return UI_PICTURE_KEYS.filter(key => value(before, key) !== value(after, key))
}

/** The part this picture belongs to, with the picture changed. */
export function withPicture(parts: UiParts, key: UiPictureKey, picture: UiPicture): UiParts {
  const { bar, button } = parts
  switch (key) {
    case 'window': case 'dialog': case 'bubble': { const part = parts[key]; return part ? { ...parts, [key]: { ...part, picture } } : parts }
    case 'pointer': return parts.pointer ? { ...parts, pointer: picture } : parts
    case 'bubble-tail': return parts.bubble ? { ...parts, bubble: { ...parts.bubble, tail: picture } } : parts
    case 'bar-frame': return bar ? { ...parts, bar: { ...bar, frame: { ...bar.frame, picture } } } : parts
    case 'bar-fill': return bar ? { ...parts, bar: { ...bar, fill: { ...bar.fill, picture } } } : parts
    case 'button-normal': return button ? { ...parts, button: { ...button, normal: picture } } : parts
    case 'button-hover': return button ? { ...parts, button: { ...button, hover: picture } } : parts
    case 'button-pressed': return button ? { ...parts, button: { ...button, pressed: picture } } : parts
  }
}

export function withSlice(parts: UiParts, key: UiPictureKey, slice: UiEdges): UiParts {
  const { bar, button } = parts
  switch (key) {
    case 'pointer': case 'bubble-tail': return parts
    case 'bubble': {
      if (!parts.bubble) return parts
      const limit = Math.min(16, parts.bubble.tail.height - 1)
      const [l, t, r, b] = slice
      return { ...parts, bubble: { ...parts.bubble, slice: [Math.min(16, l), Math.min(16, t), Math.min(16, r), Math.min(limit, b)] } }
    }
    case 'window': case 'dialog': { const part = parts[key]; return part ? { ...parts, [key]: { ...part, slice } } : parts }
    case 'bar-frame': return bar ? { ...parts, bar: { ...bar, frame: { ...bar.frame, slice } } } : parts
    case 'bar-fill': return bar ? { ...parts, bar: { ...bar, fill: { ...bar.fill, slice } } } : parts
    default: return button ? { ...parts, button: { ...button, slice } } : parts
  }
}

/** Two opposite edges leave at least one pixel between them. */
export const edgesFit = ([left, top, right, bottom]: UiEdges, { width, height }: { width: number; height: number }): boolean =>
  left + right < width && top + bottom < height

/** The least size a picture can take: its corners and one pixel, and for a bar's frame room for its fill. */
export function leastSize(parts: UiParts, key: UiPictureKey): { width: number; height: number } {
  if (key === 'bubble-tail' && parts.bubble) return { width: 1, height: parts.bubble.slice[3] + 1 }
  const [left, top, right, bottom] = sliceOf(parts, key) ?? [0, 0, 0, 0]
  const [l, t, r, b] = key === 'bar-frame' && parts.bar ? parts.bar.inset : [0, 0, 0, 0]
  return { width: Math.max(left + right, l + r) + 1, height: Math.max(top + bottom, t + b) + 1 }
}

export const maxSide = (key: UiPictureKey): number => key === 'pointer' ? 12 : key === 'bubble-tail' ? 32 : UI_SIDE.max

/** A picture made larger or smaller between its corners. The three pictures of a button keep one size. */
export function resizedPicture(parts: UiParts, key: UiPictureKey, width: number, height: number): UiParts {
  const keys = partOfPicture(key) === 'button' ? UI_PART_PICTURES.button : [key]
  const least = leastSize(parts, key)
  const w = Math.min(maxSide(key), Math.max(least.width, width))
  const h = Math.min(maxSide(key), Math.max(least.height, height))
  return keys.reduce((now, id) => {
    const picture = pictureOf(now, id)
    if (picture && (id === 'pointer' || id === 'bubble-tail')) {
      const { cells } = unpackPicture(picture)
      const cropped = Array.from({ length: w * h }, (_, i) => i % w < picture.width ? cells[Math.floor(i / w) * picture.width + i % w] ?? null : null)
      return withPicture(now, id, packPicture({ width: w, height: h, cells: cropped }))
    }
    const slice = sliceOf(now, id)
    return picture && slice ? withPicture(now, id, packPicture(sliced(unpackPicture(picture), slice, w, h))) : now
  }, parts)
}

export const uiColors = (parts: UiParts): string[] =>
  [...new Set(UI_PICTURE_KEYS.flatMap((key) => pictureOf(parts, key)?.colors ?? []))]

/** What stops this set from being confirmed, most telling first. */
export function uiProblems({ parts }: UiDocument, palette: readonly string[] | null): string[] {
  const have = UI_PARTS.filter((part) => parts[part])
  if (!have.length) return ['그림을 하나 이상 넣어 주세요.']
  const problems = have.flatMap((part) => UI_PART_PICTURES[part].flatMap((key) =>
    pictureOf(parts, key)!.colors.length ? [] : [`${pictureName(key)} 그림이 비었습니다.`]))
  const outside = palette ? uiColors(parts).filter((color) => !palette.includes(color)) : []
  if (outside.length) problems.push(`팔레트에 없는 색이 ${outside.length}개 있습니다.`)
  return problems
}

/** 「막대 틀」, 「창」. */
export const pictureName = (key: UiPictureKey): string => {
  const part = UI_PART_LABELS[partOfPicture(key)]
  return UI_PICTURE_LABELS[key] === part ? part : `${part} ${UI_PICTURE_LABELS[key]}`
}

// ── 기본 한 벌 ─────────────────────────────────────────────

const SLICES = { window: [7, 7, 7, 7], dialog: [6, 6, 6, 6], frame: [3, 3, 3, 3], fill: [3, 2, 1, 2], button: [5, 5, 5, 6] } as const
const edges = (key: keyof typeof SLICES): UiEdges => [...SLICES[key]]

const luma = (hex: string): number => {
  const [r, g, b] = hexRgb(hex)
  return 0.299 * r + 0.587 * g + 0.114 * b
}
const apart = (a: string, b: string): number => hexRgb(a).reduce((sum, value, i) => sum + (value - hexRgb(b)[i]) ** 2, 0)
/** Two letters on one colour lose the line between them: worse than a colour this far off. */
const MERGED = 9000

/** The palette colours a ramp takes, in its order from dark to light, nearest overall. */
function rampColors(ramp: readonly string[], palette: readonly string[]): string[] {
  const sorted = [...palette].sort((a, b) => luma(a) - luma(b))
  // costs[j]: the ramp so far ends on sorted[j].
  let best = sorted.map((color) => ({ cost: apart(ramp[0], color), taken: [color] }))
  for (const wanted of ramp.slice(1)) {
    best = sorted.map((color, j) => {
      const before = best.slice(0, j + 1).map(({ cost, taken }, i) => ({ cost: cost + (i === j ? MERGED : 0), taken }))
        .reduce((a, b) => b.cost < a.cost ? b : a)
      return { cost: before.cost + apart(wanted, color), taken: [...before.taken, color] }
    })
  }
  return best.reduce((a, b) => b.cost < a.cost ? b : a).taken
}

function artColors(palette: readonly string[] | null): Record<string, string> {
  if (!palette?.length) return UI_ART_COLORS
  return Object.fromEntries(UI_ART_RAMPS.flatMap((letters) => {
    const ramp = [...letters] as (keyof typeof UI_ART_COLORS)[]
    const colors = rampColors(ramp.map((letter) => UI_ART_COLORS[letter]), palette)
    return ramp.map((letter, i) => [letter, colors[i]])
  }))
}

/** The built-in kit in the asset's palette (null: its own colours). */
export function basicUiParts(palette: readonly string[] | null): UiPartValues {
  const colors = artColors(palette)
  const picture = (key: UiPictureKey): UiPicture => {
    const rows = UI_ART[key]
    return packPicture({ width: rows[0].length, height: rows.length, cells: rows.flatMap((row) => [...row].map((letter) => letter === '.' ? null : colors[letter])) })
  }
  return {
    window: { picture: picture('window'), slice: edges('window') },
    dialog: { picture: picture('dialog'), slice: edges('dialog') },
    bar: { frame: { picture: picture('bar-frame'), slice: edges('frame') }, fill: { picture: picture('bar-fill'), slice: edges('fill') }, inset: [3, 2, 3, 2] },
    button: { normal: picture('button-normal'), hover: picture('button-hover'), pressed: picture('button-pressed'), slice: edges('button') },
    bubble: { picture: picture('bubble'), slice: [4, 4, 4, 4], tail: picture('bubble-tail') },
    pointer: picture('pointer')
  }
}

/** A part of the same sizes with nothing drawn on it yet. */
export function blankUiPart<P extends UiPart>(part: P): UiPartValues[P] {
  const basic: UiParts = basicUiParts(null)
  return UI_PART_PICTURES[part].reduce((parts, key) => {
    const { width, height } = pictureOf(parts, key)!
    return withPicture(parts, key, emptyPicture(width, height))
  }, basic)[part] as UiPartValues[P]
}

/** Every picture in palette colours: a colour outside it moves to the nearest one. */
export const uiPartsInPalette = (parts: UiParts, palette: readonly string[]): UiParts =>
  UI_PICTURE_KEYS.reduce((now, key) => {
    const picture = pictureOf(now, key)
    return picture ? withPicture(now, key, recolorPicture(picture, (color) => palette.includes(color) ? color : nearestPaletteColor(color, palette))) : now
  }, parts)

// ── 저장과 실행 ────────────────────────────────────────────

/** One undoable edit: the parts it changes, each whole; null takes a part out. */
export type UiChange = { [P in UiPart]?: UiPartValues[P] | null }
export type UiAction =
  | { type: 'edit'; reason: string; hash: string; parts: UiChange }
  | { type: 'undo' | 'redo'; id: string; hash: string }

/** What the work screen reads of the stage (`StageView.ui`). */
export interface UiStageView {
  document: UiDocument
  /** null: free colours. */
  palette: string[] | null
  request: string
  undoId: string | null
  redoId: string | null
}

export interface UiRunPayload { kind: 'ui-draw'; part: UiPart; request: string }
export type UiRunTask = MethodRunTask & { payload: UiRunPayload }
export interface UiRunDetail {
  part: UiPart
  /** The part as the AI drew it. */
  value: UiPartValues[UiPart]
  /** The person changed this part after asking: taking the result replaces what they did. */
  changedSince: boolean
}

export function uiPartsJson({ parts: { window, dialog, bar, button, bubble, pointer } }: UiDocument) {
  const file = (key: UiPictureKey) => ({ file: `${key}.png` })
  return {
    ...(window && { window: { ...file('window'), slice: window.slice } }),
    ...(dialog && { dialog: { ...file('dialog'), slice: dialog.slice } }),
    ...(bar && { bar: { frame: { ...file('bar-frame'), slice: bar.frame.slice }, fill: { ...file('bar-fill'), slice: bar.fill.slice }, inset: bar.inset } }),
    ...(button && { button: { normal: file('button-normal'), hover: file('button-hover'), pressed: file('button-pressed'), slice: button.slice } }),
    ...(bubble && { bubble: { ...file('bubble'), slice: bubble.slice, tail: file('bubble-tail') } }),
    ...(pointer && { pointer: file('pointer') })
  }
}

// ── 읽기 ───────────────────────────────────────────────────

const refuse = (what: string): never => { throw new Error(`UI 문서의 ${what} 값을 확인해 주세요.`) }
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : refuse(what)

function readPicture(value: unknown, what: string): UiPicture {
  const { width, height, colors, rows } = record(value, what)
  const side = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= UI_SIDE.min && (n as number) <= UI_SIDE.max
  if (!side(width) || !side(height)) throw new Error(`${what} 그림의 한 변은 ${UI_SIDE.min}–${UI_SIDE.max}px이어야 합니다.`)
  if (!Array.isArray(colors) || colors.length > UI_LETTERS.length || !colors.every(isHex) || !Array.isArray(rows) || rows.length !== height) return refuse(what)
  const letters = `.${UI_LETTERS.slice(0, colors.length)}`
  if (!rows.every((row) => typeof row === 'string' && row.length === width && [...row].every((letter) => letters.includes(letter)))) return refuse(what)
  return packPicture(unpackPicture({ width, height, colors, rows: rows as string[] }))
}

function readEdges(value: unknown, what: string, size: { width: number; height: number }): UiEdges {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((n) => Number.isInteger(n) && n >= 0)) return refuse(what)
  const found = value as UiEdges
  if (!edgesFit(found, size)) throw new Error(`${what}의 마주 보는 두 선 사이는 1px 이상이어야 합니다.`)
  return [...found]
}

function readSliced(value: unknown, what: string): UiSliced {
  const raw = record(value, what)
  const picture = readPicture(raw.picture, what)
  return { picture, slice: readEdges(raw.slice, what, picture) }
}

const READ: { [P in UiPart]: (value: unknown) => UiPartValues[P] } = {
  window: (value) => readSliced(value, '창'),
  dialog: (value) => readSliced(value, '대화 상자'),
  bubble(value) {
    const body = readSliced(value, '말풍선 몸통')
    const tail = readPicture(record(value, '말풍선').tail, '말풍선 꼬리')
    if (Math.max(...body.slice) > 16 || Math.max(tail.width, tail.height) > maxSide('bubble-tail') || tail.height <= body.slice[3]) {
      throw new Error('말풍선 테두리는 16픽셀 이내, 꼬리는 32×32 이내로 아래 테두리보다 길게 그리세요.')
    }
    return { ...body, tail }
  },
  pointer(value) {
    const picture = readPicture(value, '고른 단추 표시')
    if (Math.max(picture.width, picture.height) > maxSide('pointer')) throw new Error('고른 단추 표시는 12×12 이내여야 합니다.')
    return picture
  },
  bar(value) {
    const raw = record(value, '막대')
    const frame = readSliced(raw.frame, '막대 틀')
    return { frame, fill: readSliced(raw.fill, '막대 채움'), inset: readEdges(raw.inset, '막대의 채움 자리', frame.picture) }
  },
  button(value) {
    const raw = record(value, '단추')
    const [normal, hover, pressed] = [readPicture(raw.normal, '단추 보통'), readPicture(raw.hover, '단추 올림'), readPicture(raw.pressed, '단추 누름')]
    if ([hover, pressed].some(({ width, height }) => width !== normal.width || height !== normal.height)) throw new Error('단추 그림 세 장의 크기를 같게 맞춰 주세요.')
    return { normal, hover, pressed, slice: readEdges(raw.slice, '단추', normal) }
  }
}

export function parseUiChange(value: unknown): UiChange {
  const raw = record(value, '부분')
  if (Object.keys(raw).some((key) => !(UI_PARTS as readonly string[]).includes(key))) refuse('부분')
  return Object.fromEntries(UI_PARTS.flatMap((part) => raw[part] === undefined ? [] : [[part, raw[part] === null ? null : READ[part](raw[part])]]))
}

export function parseUiDocument(value: unknown): UiDocument {
  const raw = record(value, '판')
  if (raw.version !== 1) refuse('판')
  const parts = parseUiChange(raw.parts)
  if (Object.values(parts).includes(null)) refuse('부분')
  return { version: 1, parts: parts as UiParts }
}

/** `parts` with a change put in, in the order of `UI_PARTS` so the same set always has the same hash. */
export const changedParts = (parts: UiParts, change: UiChange): UiParts =>
  Object.fromEntries(UI_PARTS.flatMap((part) => {
    const value = change[part] === undefined ? parts[part] : change[part]
    return value ? [[part, value]] : []
  }))
