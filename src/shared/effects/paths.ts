/**
 * M33e 경로 형식(설계 노트 4-4절). game-workbench `app/src/shared/paths.ts`의 `PathRevision`을 거의 그대로 씁니다.
 * 바뀐 것: `preset` → `use`(셋만, 「몸이 움직이는 길」 없음), 배경 캐릭터는 aixel 에셋(`characterAssetId`, `motion`, `startCut`, `facing`).
 * 그리기 함수(`pathPointAt`, `retimePath`, `reversePath`, `simplifyStroke`, `pathScale`, `placePathPoint`)는 game-workbench에서 복사했습니다.
 *
 * 다른 단위는 경로를 `{ pathId, revision }`(`PathRef`)로만 가리킵니다.
 */
import { z } from 'zod'

export const PATH_MAX_POINTS = 1024
export const PATH_MAX_MS = 10_000
export const PATH_VIEWS = ['side', 'quarter', 'top-down'] as const
export const PATH_ANCHORS = ['actorFeet', 'canvasCenter'] as const
export const PATH_USES = ['weaponTip', 'projectile', 'effectShape'] as const
export type PathUse = typeof PATH_USES[number]
export type PathView = typeof PATH_VIEWS[number]
export type PathAnchor = typeof PATH_ANCHORS[number]

export const PATH_USE_LABELS: Readonly<Record<PathUse, string>> = {
  weaponTip: '무기 끝 길', projectile: '투사체 길', effectShape: '이펙트 모양'
}
/** 새 경로의 「뜻」 처음 값(game-workbench `PATH_EXAMPLES`). */
export const PATH_USE_MEANINGS: Readonly<Record<PathUse, string>> = {
  weaponTip: '무기 끝이 지나는 길', projectile: '투사체가 날아가는 길', effectShape: '이펙트의 모양'
}
export const PATH_USE_ANCHOR: Readonly<Record<PathUse, PathAnchor>> = {
  weaponTip: 'actorFeet', projectile: 'actorFeet', effectShape: 'canvasCenter'
}

export const PATH_ID = /^path-[a-z0-9-]{1,43}$/

/** 다른 단위가 경로 판을 가리키는 꼴. 값 층 「경로 선」, 프레임 이펙트 밑그림, 묶음 날아감 길이 씁니다. */
export interface PathRef {
  pathId: string
  revision: number
}

export function normalizeMeaning(value: string): string {
  return value.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ').replace(/\p{Cc}/gu, '').trim()
}

const size = z.int().min(1).max(4096)
const pixel = z.number().min(-4096).max(4096)
const point = z.strictObject({ x: pixel, y: pixel })
const timedPoint = point.extend({ tMs: z.int().min(0).max(PATH_MAX_MS) })
const head = {
  version: z.literal(1),
  id: z.string().regex(PATH_ID),
  revision: z.int().min(1),
  name: z.string().refine((value) => !!value.trim() && [...value].length <= 40, '이름은 1–40자로 적어 주세요.'),
  createdAt: z.iso.datetime(),
  view: z.enum(PATH_VIEWS),
  meaning: z.string().refine((value) => value === normalizeMeaning(value) && value.length > 0 && [...value].length <= 300,
    '선의 뜻을 1–300자로 적어 주세요.'),
  use: z.enum(PATH_USES, { error: '쓰임은 무기 끝 길, 투사체 길, 이펙트 모양 중 하나여야 합니다.' }),
  anchor: z.enum(PATH_ANCHORS),
  backdrop: z.strictObject({
    width: size,
    height: size,
    /** 그릴 때 공격자 키(칸). 미리 볼 때 키 비율로 늘리고 줄입니다. */
    heightPx: size.optional(),
    characterAssetId: z.string().min(1).optional(),
    /** 공격자 동작의 단계 id. */
    motion: z.string().min(1).optional(),
    /** 경로가 시작하는 동작 컷, 1부터. */
    startCut: z.int().min(1).optional(),
    facing: z.enum(['right', 'left']).optional()
  })
}

const pathSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...head, kind: z.literal('timed'), points: timedPoint.array().min(2).max(PATH_MAX_POINTS) }),
  z.strictObject({ ...head, kind: z.literal('shape'), closed: z.boolean().optional(), points: point.array().min(2).max(PATH_MAX_POINTS) })
]).superRefine((value, ctx) => {
  const distinct = new Set(value.points.map(({ x, y }) => x + ',' + y)).size
  if (distinct < (value.kind === 'shape' && value.closed ? 3 : 2))
    ctx.addIssue({ code: 'custom', path: ['points'], message: '서로 다른 위치를 더 그려 주세요.' })
  if (value.kind === 'timed' && (value.points[0]?.tMs !== 0 || value.points.some((p, i) => i > 0 && p.tMs <= value.points[i - 1].tMs)))
    ctx.addIssue({ code: 'custom', path: ['points'], message: '첫 시각은 0이고 이후 시각은 순서대로 증가해야 합니다.' })
  if ((value.use === 'effectShape') !== (value.kind === 'shape'))
    ctx.addIssue({ code: 'custom', path: ['kind'], message: '이펙트 모양은 시간 없는 선, 무기 끝 길과 투사체 길은 시간 있는 선이어야 합니다.' })
  if (value.anchor !== PATH_USE_ANCHOR[value.use])
    ctx.addIssue({ code: 'custom', path: ['anchor'], message: '이펙트 모양은 캔버스 가운데, 무기 끝 길과 투사체 길은 발밑이 기준점입니다.' })
})

export type PathRevision = z.infer<typeof pathSchema>
export type TimedPath = Extract<PathRevision, { kind: 'timed' }>
export type ShapePath = Extract<PathRevision, { kind: 'shape' }>
export type PathPoint = z.infer<typeof point>
export type TimedPoint = z.infer<typeof timedPoint>
export type PathBackdrop = PathRevision['backdrop']
/** 저장할 때 보내는 것: 판 머리(version, id, revision, createdAt)를 뺀 경로. */
export type PathDraft = PathRevision extends infer P ? P extends PathRevision ? Omit<P, 'version' | 'id' | 'revision' | 'createdAt'> : never : never
export type PathResult<T> = { ok: true; value: T } | { ok: false; message: string }

export const SHAPE_BOUNDS_MESSAGE = '캔버스 밖의 점을 안으로 옮겨 주세요.'

export function shapePointInside(point: PathPoint, canvas: Pick<PathBackdrop, 'width' | 'height'>): boolean {
  return Math.abs(point.x) <= canvas.width / 2 && Math.abs(point.y) <= canvas.height / 2
}

function check<T>(schema: z.ZodType<T>, value: unknown): PathResult<T> {
  const result = schema.safeParse(value)
  return result.success ? { ok: true, value: result.data } : {
    ok: false, message: result.error.issues.map(({ path, message }) => {
      if (path.length === 1 && (path[0] === 'name' || path[0] === 'meaning' || path[0] === 'use')) return message
      return [path.join('.'), message].filter(Boolean).join(' · ')
    }).join(' / ')
  }
}

export const parsePath = (value: unknown): PathResult<PathRevision> => check(pathSchema, value)
export function pathValue<T>(result: PathResult<T>): T {
  if (!result.ok) throw new Error(result.message)
  return result.value
}

export const pathRefKey = (ref: PathRef): string => `${ref.pathId}@${ref.revision}`

// ── 놓기(game-workbench `PathPlacement`) ──────────────────────

export interface PathPlacement {
  /** 미리 보는 공격자 키(칸). 그릴 때 키(`backdrop.heightPx`)와 다르면 키 비율로 늘리고 줄입니다. */
  targetHeightPx?: number
  scale: number
  offsetX: number
  offsetY: number
}
export const DEFAULT_PATH_PLACEMENT: PathPlacement = { scale: 1, offsetX: 0, offsetY: 0 }

export function pathScale(path: Pick<PathRevision, 'backdrop'>, placement: PathPlacement): number {
  const source = path.backdrop.heightPx
  return placement.scale * (source && placement.targetHeightPx ? placement.targetHeightPx / source : 1)
}

export function placePathPoint(point: PathPoint, path: Pick<PathRevision, 'backdrop'>, placement: PathPlacement, left = false): PathPoint {
  const scale = pathScale(path, placement)
  const x = point.x * scale + placement.offsetX
  return { x: left ? -x : x, y: point.y * scale + placement.offsetY }
}

/** Mirror a pixel column around the integer boundary before column 0. */
export function pathPixelColumn(x: number, left: boolean): number {
  const column = Math.floor(x + 0.5)
  return left ? -column - 1 : column
}

// ── 시간(game-workbench에서 복사) ────────────────────────────

export const pathDuration = (path: TimedPath): number => path.points.at(-1)!.tMs

export function pathPointAt(points: readonly TimedPoint[], tMs: number): PathPoint {
  const last = points.length - 1
  if (tMs <= points[0].tMs) return points[0]
  if (tMs >= points[last].tMs) return points[last]
  let lo = 0
  let hi = last
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (points[mid].tMs <= tMs) lo = mid
    else hi = mid
  }
  const a = points[lo]
  const b = points[hi]
  const fraction = (tMs - a.tMs) / (b.tMs - a.tMs)
  return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction }
}

export function reversePath(points: readonly TimedPoint[]): TimedPoint[] {
  const duration = points.at(-1)?.tMs ?? 0
  return [...points].reverse().map((p) => ({ ...p, tMs: duration - p.tMs }))
}

/** Change the clock without changing the stroke. A very short clock may need fewer samples. */
export function retimePath(points: TimedPoint[], duration: number): TimedPoint[] {
  const original = points.at(-1)?.tMs ?? 0
  if (!original || original === duration) return points
  if (duration < points.length - 1) {
    return Array.from({ length: duration + 1 }, (_, tMs) => {
      const { x, y } = pathPointAt(points, tMs / duration * original)
      return { x, y, tMs }
    })
  }
  let previous = -1
  return points.map((point, index) => {
    const lastAllowed = duration - (points.length - 1 - index)
    const tMs = Math.min(lastAllowed, Math.max(previous + 1, Math.round(point.tMs / original * duration)))
    previous = tMs
    return { ...point, tMs }
  })
}

/** Retain the first sample in millisecond 0 and the latest sample in each later millisecond. */
export function simplifyStroke(samples: readonly TimedPoint[]): PathResult<TimedPoint[]> {
  const points: TimedPoint[] = []
  for (const sample of samples) {
    const last = points.at(-1)
    if (last?.tMs === sample.tMs) {
      if (last.tMs !== 0) points[points.length - 1] = sample
    } else points.push(sample)
  }
  if (points.length < 2 || points.every((p) => p.x === points[0].x && p.y === points[0].y))
    return { ok: false, message: '서로 다른 위치에 닿도록 한 획을 다시 그려 주세요.' }
  if (points.at(-1)!.tMs > PATH_MAX_MS)
    return { ok: false, message: '경로는 10초 이내로 다시 그려 주세요.' }

  // Douglas–Peucker split, with distance measured at the sample's original time.
  const keep = new Set([0, points.length - 1])
  const remaining = [[0, points.length - 1]]
  while (remaining.length) {
    const [start, end] = remaining.pop()!
    const segment = [points[start], points[end]]
    let distance = 0.25
    let split = -1
    for (let i = start + 1; i < end; i++) {
      const p = points[i]
      const q = pathPointAt(segment, p.tMs)
      const error = (p.x - q.x) ** 2 + (p.y - q.y) ** 2
      if (error > distance) { distance = error; split = i }
    }
    if (split < 0) continue
    keep.add(split)
    if (keep.size > PATH_MAX_POINTS)
      return { ok: false, message: '경로에 점이 너무 많습니다. 한 획을 더 단순하게 그려 주세요.' }
    remaining.push([start, split], [split, end])
  }
  return { ok: true, value: points.filter((_, i) => keep.has(i)) }
}

// ── 값 층 「경로 선」(M33a 값 층 목록에 M33e가 더함) ────────────

/**
 * 「경로 선」 층의 값. 선은 `drawMs` 동안 그려 나가고, 남은 시간(`lifeMs - drawMs`) 동안 옅어집니다.
 * 시간 있는 경로는 `drawMs`가 경로 길이와 같고, 이펙트 모양은 `drawMs`가 「펼침 시간」입니다.
 */
export interface StrokeParams {
  color: string
  lifeMs: number
  drawMs: number
  /** 굵기(칸). */
  width: number
  /** 머리 뒤로 남는 꼬리 길이(ms). */
  tailMs: number
}

/**
 * 경로 선이 그리는 선의 사본. 층이 경로 판을 가리키는 순간의 점을 실어, 그리기와 보내기가 경로 파일 없이 됩니다
 * (game-workbench `SkillPathLink`가 경로 사본을 싣는 것과 같음).
 */
export type StrokeTrace =
  | { kind: 'timed'; points: TimedPoint[]; heightPx?: number }
  | { kind: 'shape'; closed: boolean; points: PathPoint[] }

export interface StrokeBody {
  style: 'stroke'
  path: PathRef
  trace: StrokeTrace
  params: StrokeParams
}

export function strokeTrace(path: PathRevision): StrokeTrace {
  return path.kind === 'timed'
    ? { kind: 'timed', points: path.points, ...(path.backdrop.heightPx ? { heightPx: path.backdrop.heightPx } : {}) }
    : { kind: 'shape', closed: path.closed ?? false, points: path.points }
}

// ── 묶음 날아감 길(M33c 이어 보기) ────────────────────────────

/** 그린 투사체 길에서 이어 보기의 비행 거리(끝 점까지 가로 칸)와 비행 시간(경로 길이). */
export function travelFromPath(points: readonly TimedPoint[]): { distance: number; travelMs: number } {
  const first = points[0]
  const last = points.at(-1)!
  return { distance: Math.max(1, Math.round(Math.abs(last.x - first.x))), travelMs: last.tMs }
}

/**
 * 날아감 시각 `t`(시전 뒤 날아가기 시작부터)의 몸통 자리. 길은 시전 위치(공격자 발밑 + 시전 컷)를 0으로 하고,
 * 왼쪽을 보면 x를 뒤집습니다. 길이 끝나면 끝 점에 머뭅니다.
 */
export function travelPointAt(points: readonly TimedPoint[], t: number, left = false): PathPoint {
  const first = points[0]
  const p = pathPointAt(points, t)
  const x = p.x - first.x
  return { x: left ? -x : x, y: p.y - first.y }
}

/** 곧게 날아가지 않는 길인지(시작과 끝을 잇는 선에서 2칸 넘게 벗어남). 게임 투사체는 곧게 날아가므로 칸에 알립니다. */
export function isCurvedTravel(points: readonly PathPoint[]): boolean {
  const a = points[0]
  const b = points.at(-1)!
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
  return points.some((p) => Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / length > 2)
}
