/**
 * W245: where a portrait's expressions are kept while they are made.
 *
 *   faces/faces.json, faces/pictures/<hash>.png
 *
 * Every picture stays under its hash with the lines it was drawn from: a cut whose lines go back shows its old picture
 * again. A confirmed expression is a motion's 판 (faces.ts); this book is what it was made from.
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FACE_STARTERS, type FaceEye, type FaceLine, type FaceMotion, type FaceNotes, type FaceOval, type FacePoint, type FaceTiming, type FaceValues } from '../../shared/face'
import type { FaceSize } from '../../shared/faceShape'
import { asArray, asRecord } from '../../shared/json'
import { configurationRoot, type AssetHandle } from '../asset'
import { drawnCut } from '../../shared/faceTiming'
import { hashJson } from '../hash'
import { exists, makeFolder, readJson, writeFileAtomic, writeJsonAtomic } from '../fsx'
import type { PixelDocument } from '../methods/pixel/document'
import { decodePng, encodePng, type Rgba } from '../png'
import { StageStore, type InputRef } from '../stage'
import { TOUCH } from './character'
import { body } from './pictures'
import { graphLock, readPinned, versionRef } from './state'

/** A picture and the lines it was drawn from. */
export interface DrawnFace { file: string; values: FaceValues; /** What the checks found when it came. */ wrong: string[] }
export interface BookPeak extends DrawnFace { edited?: FaceValues; confirmed: boolean }
export interface BookMotion extends Pick<FaceMotion, 'cuts' | 'values' | 'peak' | 'hold'> {
  /** By drawn cut. 평온 and the peak are not here. */
  drawn: Record<string, DrawnFace>
  /** The peak's picture the moved cuts were made from. */
  from?: string
  /** What was confirmed (`hash`), and the motion's 판 it became. */
  confirmed?: { hash: string; version: number; snapshot?: ReturnType<typeof faceSnapshot> }
}
export function faceSnapshot({ cuts, peak, hold, values }: Pick<BookMotion, 'cuts' | 'peak' | 'hold' | 'values'>) {
  const peaks = cuts.flatMap((cut, i) => drawnCut(cut) === peak ? [i] : [])
  const end = peaks.find(i => cuts[i].id === hold[1]) ?? peaks.at(-1)
  return { hold: end, values: cuts.map(cut => values[drawnCut(cut)]) }
}

export const motionHash = ({ cuts, drawn, values, peak }: BookMotion, peakFile: string): string =>
  hashJson({ cuts: cuts.map(({ id, ms, same }) => [same ?? id, ms]), pictures: Object.keys(values).map((id) => [id, id === peak ? peakFile : drawn[id]?.file ?? '']) })

export interface BookExpression {
  id: string
  name: string
  request: string
  timing: FaceTiming
  use: boolean
  concepts: { id: string; file: string }[]
  concept: string | null
  peak: BookPeak | null
  motion: BookMotion | null
}
export interface FaceBook {
  schemaVersion: 1
  /** The 손질 판 the lines were read from. */
  source: InputRef | null
  why: string | null
  rest: { values: FaceValues; confirmed: boolean } | null
  expressions: BookExpression[]
}

const folder = (asset: AssetHandle): string => join(configurationRoot(asset), 'faces')
const bookPath = (asset: AssetHandle): string => join(folder(asset), 'faces.json')

export const newExpression = (name: string, request: string, timing: FaceTiming): BookExpression =>
  ({ id: `e-${randomUUID().slice(0, 8)}`, name, request, timing, use: true, concepts: [], concept: null, peak: null, motion: null })

export async function readBook(asset: AssetHandle): Promise<FaceBook> {
  if (await exists(bookPath(asset))) return await readJson(bookPath(asset)) as FaceBook
  return { schemaVersion: 1, source: null, why: null, rest: null,
    expressions: FACE_STARTERS.map(({ name, request, timing }) => ({ ...newExpression(name, request, timing), id: `e-${timing}` })) }
}

/** Reads the book, lets `change` work on it, and writes it, one at a time. */
export function changeBook<T>(asset: AssetHandle, change: (book: FaceBook) => Promise<T> | T): Promise<T> {
  return graphLock(asset, async () => {
    const book = await readBook(asset)
    const result = await change(book)
    await makeFolder(folder(asset))
    await writeJsonAtomic(bookPath(asset), book)
    return result
  })
}

export function expressionOf(book: FaceBook, id: string): BookExpression {
  const found = book.expressions.find((one) => one.id === id)
  if (!found) throw new Error('표정을 찾지 못했습니다')
  return found
}

export async function putPicture(asset: AssetHandle, image: Rgba): Promise<string> {
  const bytes = encodePng(image), name = createHash('sha256').update(bytes).digest('hex').slice(0, 32)
  const path = join(folder(asset), 'pictures', `${name}.png`)
  if (await exists(path)) return name
  await makeFolder(join(folder(asset), 'pictures'))
  await writeFileAtomic(path, bytes)
  return name
}
export function readPicture(asset: AssetHandle, name: string): Promise<Buffer> {
  if (!/^[0-9a-f]{32}$/.test(name)) throw new Error('표정 그림의 이름이 올바르지 않습니다')
  return readFile(join(folder(asset), 'pictures', `${name}.png`))
}
export const openPicture = async (asset: AssetHandle, name: string): Promise<Rgba> => decodePng(await readPicture(asset, name))

export interface Calm { picture: Rgba; document: PixelDocument; ref: InputRef }
/** 평온: the picture of the 손질 판 the book is read from, or of the newest one. */
export async function calmOf(asset: AssetHandle, pinned?: InputRef | null): Promise<Calm | null> {
  const version = pinned ? await readPinned(asset, pinned) : await new StageStore<PixelDocument>(asset, TOUCH).latestVersion()
  return version && { picture: await body(asset, version.document), document: version.document, ref: versionRef(asset, version) }
}

// ── 값 읽기 ─────────────────────────────────────────────────

/** How far a cheek may stand out, in cells of a 192-wide picture. */
export const MOST_PUFF = 8

/** The values an AI or the screen gives, checked. `rest`: what an expression cannot change is taken from 평온. */
export function parseValues(raw: unknown, { width, height }: FaceSize, rest?: FaceValues): FaceValues {
  const value = asRecord(raw, '얼굴 값')
  const number = (item: unknown, name: string, low = -Infinity, high = Infinity): number => {
    if (typeof item !== 'number' || !Number.isFinite(item) || item < low || item > high) throw new Error(`${name}의 수가 올바르지 않습니다`)
    return Math.round(item * 100) / 100
  }
  const point = (item: unknown, name: string): FacePoint => {
    const pair = asArray(item, name)
    if (pair.length !== 2) throw new Error(`${name}는 [x, y]여야 합니다`)
    // Lines may run a little past the picture: an ear swung out is moved in later.
    return [number(pair[0], name, -width, width * 2), number(pair[1], name, -height, height * 2)]
  }
  const line = (item: unknown, name: string, least = 2): FaceLine => {
    const points = asArray(item, name).map((one) => point(one, name))
    if (points.length < least || points.length > 16) throw new Error(`${name}의 점은 ${least}~16개여야 합니다`)
    return points
  }
  const lines = (item: unknown, name: string, least = 2): FaceLine[] => asArray(item ?? [], name).map((one) => line(one, name, least))
  const oval = (item: unknown, name: string): FaceOval => {
    const four = asArray(item, name)
    if (four.length !== 4) throw new Error(`${name}는 수 네 개여야 합니다`)
    return [...point(four.slice(0, 2), name), number(four[2], name, 0.5, width), number(four[3], name, 0.5, height)]
  }
  const pair = <T>(item: unknown, name: string, read: (one: unknown, name: string) => T): [T, T] => {
    const two = asArray(item, name)
    if (two.length !== 2) throw new Error(`${name}는 두 개여야 합니다`)
    return [read(two[0], `${name}[0]`), read(two[1], `${name}[1]`)]
  }
  const eye = (item: unknown, name: string): FaceEye => {
    const one = asRecord(item, name)
    const upper = line(one.upper, `${name}.upper`, 3), lower = line(one.lower, `${name}.lower`, 3)
    lower[0] = upper[0]
    lower[lower.length - 1] = upper[upper.length - 1]
    return { upper, lower, iris: oval(one.iris, `${name}.iris`), brow: line(one.brow, `${name}.brow`) }
  }
  const mouth = lines(value.mouth, 'mouth', 3)
  if (mouth.length < 1 || mouth.length > 2) throw new Error('mouth는 선 하나나 둘이어야 합니다')
  const ears = asArray(value.ears ?? [], 'ears')
  if (rest && ears.length !== rest.ears.length) throw new Error(rest.ears.length ? 'ears는 두 개여야 합니다' : '평온에 귀가 없으니 ears는 []여야 합니다')
  const earLines: FaceValues['ears'] = ears.length ? pair(ears, 'ears', (one, name) => line(one, name, 5)) : []
  if (rest) earLines.forEach((ear, i) => {
    if (ear.length !== rest.ears[i].length) throw new Error(`ears[${i}]의 점은 평온과 같은 ${rest.ears[i].length}개여야 합니다`)
  })
  const notes = asRecord(value.notes ?? {}, 'notes'), kept: FaceNotes = {}
  for (const key of ['brow', 'nose', 'cheek', 'mouth'] as const) if (typeof notes[key] === 'string' && notes[key].trim()) kept[key] = notes[key].trim().slice(0, 400)
  const most = MOST_PUFF * width / 192
  const [dx, dy, deg] = value.head === undefined ? [0, 0, 0] : asArray(value.head, 'head')
  return {
    eyes: pair(value.eyes, 'eyes', eye), nose: point(value.nose, 'nose'), chin: point(value.chin, 'chin'), mouth,
    cheeks: pair(value.cheeks, 'cheeks', oval), blush: number(value.blush, 'blush', 0, 4), axis: pair(value.axis, 'axis', point),
    teeth: lines(value.teeth, 'teeth'), tongue: lines(value.tongue, 'tongue'), drops: lines(value.drops, 'drops'), wrinkle: lines(value.wrinkle, 'wrinkle'),
    jaw: value.jaw === undefined && rest ? rest.jaw : pair(value.jaw, 'jaw', (one, name) => line(one, name, 3)),
    puff: pair(value.puff ?? [0, 0], 'puff', (one, name) => Math.min(most, number(one, name, 0))),
    notes: kept, ears: earLines, head: [Math.round(number(dx, 'head', -width / 4, width / 4)), Math.round(number(dy, 'head', -height / 4, height / 4)), number(deg, 'head', -20, 20)],
    neck: rest ? rest.neck : line(value.neck, 'neck'), shoulder: Math.round(number(value.shoulder ?? 0, 'shoulder', -height / 8, height / 8))
  }
}
