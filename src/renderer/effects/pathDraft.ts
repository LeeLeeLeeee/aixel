/**
 * 경로 그리기 화면의 작업본과 계산(그리기 없음). 점은 늘 오른쪽을 보는 좌표로 둡니다: 무기 끝 길과 투사체 길은 공격자 발밑,
 * 이펙트 모양은 캔버스 가운데가 0입니다. 왼쪽 보기는 화면에서만 뒤집습니다.
 */
import {
  PATH_USE_ANCHOR, PATH_USE_MEANINGS, pathPointAt, retimePath, reversePath, shapePointInside, SHAPE_BOUNDS_MESSAGE,
  type PathDraft, type PathPoint, type PathRevision, type PathUse, type TimedPoint
} from '../../shared/effects/paths'
import { cutAt, cutStartMs } from './previewScene'

export type DrawMethod = 'drag' | 'stamp' | 'tip'

export interface PathWork {
  use: PathUse
  name: string
  meaning: string
  /** 이펙트 모양. */
  canvas: { width: number; height: number }
  closed: boolean
  /** 무기 끝 길과 투사체 길의 바탕. */
  attacker: { assetId: string; motion: string } | null
  startCut: number
  facing: 'right' | 'left'
  /** 이펙트 모양이면 `tMs`는 그린 순서일 뿐 저장하지 않습니다. */
  points: TimedPoint[]
}

export const PATH_USE_WORDS: Readonly<Record<PathUse, string>> = {
  weaponTip: '무기 끝 경로', projectile: '투사체 경로', effectShape: '이펙트 모양'
}

export const SHAPE_SIZES = [32, 48, 64, 96, 128] as const

export function newWork(use: PathUse, backdrop?: { characterAssetId?: string; motion?: string; startCut?: number }): PathWork {
  return {
    use, name: '', meaning: PATH_USE_MEANINGS[use], canvas: { width: 48, height: 48 }, closed: false,
    attacker: backdrop?.characterAssetId && backdrop.motion ? { assetId: backdrop.characterAssetId, motion: backdrop.motion } : null,
    startCut: backdrop?.startCut ?? 1, facing: 'right', points: []
  }
}

export const isTimed = (use: PathUse): boolean => use !== 'effectShape'

export function clampShapePoint(at: PathPoint, canvas: PathWork['canvas']): PathPoint {
  const halfWidth = Math.floor(canvas.width / 2)
  const halfHeight = Math.floor(canvas.height / 2)
  return {
    x: Math.max(-halfWidth, Math.min(halfWidth, at.x)),
    y: Math.max(-halfHeight, Math.min(halfHeight, at.y))
  }
}

export function workFromPath(path: PathRevision): PathWork {
  const b = path.backdrop
  return {
    use: path.use, name: path.name, meaning: path.meaning,
    canvas: path.kind === 'shape' ? { width: b.width, height: b.height } : { width: 48, height: 48 },
    closed: path.kind === 'shape' ? path.closed ?? false : false,
    attacker: b.characterAssetId && b.motion ? { assetId: b.characterAssetId, motion: b.motion } : null,
    startCut: b.startCut ?? 1, facing: b.facing ?? 'right',
    points: path.kind === 'timed' ? path.points : path.points.map((p, i) => ({ ...p, tMs: i }))
  }
}

/** 고른 바탕의 동작 크기(무기 끝 길, 투사체 길). */
export interface BackdropSize { width: number; height: number; heightCells: number }

/** 저장할 경로. 못 저장하면 까닭 글. */
export function workToDraft(work: PathWork, motion: BackdropSize | null): { ok: true; draft: PathDraft } | { ok: false; why: string } {
  if (!work.name.trim()) return { ok: false, why: '이름 필요' }
  if (work.points.length < 2) return { ok: false, why: '경로 · 점 2개 필요' }
  const head = { name: work.name.trim(), meaning: work.meaning.trim() || PATH_USE_MEANINGS[work.use], view: 'side' as const, use: work.use, anchor: PATH_USE_ANCHOR[work.use] }
  if (!isTimed(work.use)) {
    if (work.points.some((point) => !shapePointInside(point, work.canvas))) return { ok: false, why: SHAPE_BOUNDS_MESSAGE }
    return { ok: true, draft: { ...head, kind: 'shape', closed: work.closed, backdrop: { ...work.canvas }, points: work.points.map(({ x, y }) => ({ x, y })) } }
  }
  const backdrop = {
    width: motion?.width ?? 64, height: motion?.height ?? 64,
    ...(motion ? { heightPx: Math.max(1, motion.heightCells) } : {}),
    ...(work.attacker ? { characterAssetId: work.attacker.assetId, motion: work.attacker.motion, startCut: work.startCut } : {}),
    facing: work.facing
  }
  return { ok: true, draft: { ...head, kind: 'timed', backdrop, points: work.points } }
}

export const pathLength = (points: readonly TimedPoint[]): number => points.at(-1)?.tMs ?? 0

/** 「전체 길이」: 그린 속도 비율은 두고 시간만 바꿉니다(game-workbench `retimePath`). */
export const retimeWork = (work: PathWork, duration: number): PathWork => ({ ...work, points: retimePath(work.points, Math.max(1, Math.round(duration))) })
/** 그린 순서 뒤집기. 닫힌 모양은 출발점을 그대로 둡니다. */
export function reverseWork(work: PathWork): PathWork {
  if (isTimed(work.use)) return { ...work, points: reversePath(work.points) }
  const start = work.closed ? 1 : 0
  const points = [...work.points.slice(0, start), ...work.points.slice(start).reverse()]
  return { ...work, points: points.map((p, i) => ({ ...p, tMs: i })) }
}

/**
 * 컷마다 찍기: 시각 `tMs`(경로 시각)에 점 하나. 같은 시각 점이 있으면 바꿉니다(그 컷만 다시 찍기). 시각 순서를 지킵니다.
 * 이펙트 모양이면 끝에 더합니다.
 */
export function stampPoint(work: PathWork, at: PathPoint, tMs: number): PathWork {
  const p = { x: Math.round(at.x), y: Math.round(at.y) }
  if (!isTimed(work.use)) return { ...work, points: [...work.points, { ...p, tMs: work.points.length }] }
  const rest = work.points.filter((q) => q.tMs !== tMs)
  return { ...work, points: [...rest, { ...p, tMs }].sort((a, b) => a.tMs - b.tMs) }
}

/** 점 끌어 옮기기: `index` 점의 자리만 바꿉니다(시각은 그대로). */
export function movePoint(work: PathWork, index: number, at: PathPoint): PathWork {
  return { ...work, points: work.points.map((p, i) => i === index ? { ...p, x: Math.round(at.x), y: Math.round(at.y) } : p) }
}

/** 가까운 점(칸 거리 `reach` 안). */
export function nearestPoint(points: readonly PathPoint[], at: PathPoint, reach: number): number | null {
  let best: number | null = null
  let distance = reach * reach
  points.forEach((p, i) => {
    const d = (p.x - at.x) ** 2 + (p.y - at.y) ** 2
    if (d <= distance) { distance = d; best = i }
  })
  return best
}

/** 경로 시각 `t`에 보이는 동작 컷(0부터). 경로는 시작 컷이 시작하는 시각에 시작합니다. */
export function motionCutAt(durations: readonly number[], startCut: number, t: number): number | null {
  return cutAt(durations, cutStartMs(durations, startCut) + t, 'hold')
}

/** 경로 시각 `t`가 동작 몇 번째 컷 안인지 — 컷마다 찍기에서 찍는 시각은 그 컷의 시작입니다. */
export function stampTime(durations: readonly number[], startCut: number, t: number): number {
  const cut = motionCutAt(durations, startCut, t)
  if (cut === null) return Math.round(t)
  return Math.max(0, cutStartMs(durations, cut + 1) - cutStartMs(durations, startCut))
}

/** 시점 줄: 「동작 컷 3에서 시작 · 컷 5에서 끝남」, 길면 「동작이 끝난 뒤 80ms 더 감」. */
export function timingLine(durations: readonly number[], startCut: number, length: number): string {
  if (!durations.length) return length ? `길이 ${length}ms · 바탕 동작 없음` : '그린 경로 없음'
  const start = cutStartMs(durations, startCut)
  const total = durations.reduce((sum, d) => sum + d, 0)
  const end = start + length
  const head = `시점: 동작 컷 ${Math.min(startCut, durations.length)}에서 시작`
  if (!length) return `${head} · 그린 경로 없음`
  if (end > total) return `${head} · 동작이 끝난 뒤 ${end - total}ms 더 감`
  const endCut = (cutAt(durations, Math.max(start, end - 1), 'hold') ?? durations.length - 1) + 1
  return `${head} · 컷 ${endCut}에서 끝남`
}

/** 재생 중 머리 자리. */
export const headAt = (points: readonly TimedPoint[], t: number): PathPoint | null => points.length ? pathPointAt(points, t) : null

// ── W116: 그림과 시간줄에서 끌기 ─────────────────────────────

/** 캔버스 크기 바꾸기. 밖으로 나가는 점은 테두리로 옮기고 그 수를 알려 줍니다. */
export function resizeWork(work: PathWork, size: number): { work: PathWork; clipped: number } {
  const canvas = { width: size, height: size }
  const clipped = work.points.filter((point) => !shapePointInside(point, canvas)).length
  const points = clipped ? work.points.map((point) => ({ ...point, ...clampShapePoint(point, canvas) })) : work.points
  return { work: { ...work, canvas, points }, clipped }
}

const nearest = (value: number, choices: readonly number[]): number =>
  choices.reduce((best, choice) => Math.abs(choice - value) < Math.abs(best - value) ? choice : best)
export const nearestSize = (size: number): number => nearest(size, SHAPE_SIZES)

/** 경로 막대를 옮긴 자리(동작 시각)에서 가장 가까운 컷. 1부터. */
export function startCutAt(durations: readonly number[], ms: number): number {
  const starts = durations.map((_, i) => cutStartMs(durations, i + 1))
  return starts.length ? starts.indexOf(nearest(ms, starts)) + 1 : 1
}

/** 막대 끝: 컷이 끝나는 시각에 `reachMs` 안으로 오면 붙고, 그 밖은 10ms씩. */
export function pathEndAt(durations: readonly number[], startCut: number, ms: number, reachMs: number): number {
  const start = cutStartMs(durations, startCut)
  const ends = durations.map((duration, i) => cutStartMs(durations, i + 1) + duration - start).filter((end) => end > 0)
  const end = ends.length ? nearest(ms, ends) : NaN
  return Math.max(20, Math.min(10_000, Math.abs(end - ms) < reachMs ? end : Math.round(ms / 10) * 10))
}

/** 끝점을 끌 수 있는 이펙트 모양: 닫아도 점이 셋은 남아야 합니다. */
export const canPullEnd = (work: PathWork): boolean => !isTimed(work.use) && work.points.length > (work.closed ? 2 : 3)

/** 끝점을 시작점에 놓으면 두 점을 합쳐 닫고(점 하나가 줄어듦), 닫힌 선에서 끌어내면 그 자리에 끝점이 생기며 열립니다. */
export function pullEnd(work: PathWork, at: PathPoint, onStart: boolean): PathWork {
  const open = work.closed ? work.points : work.points.slice(0, -1)
  if (onStart) return work.closed ? work : { ...work, closed: true, points: open }
  return { ...work, closed: false, points: [...open, { ...clampShapePoint({ x: Math.round(at.x), y: Math.round(at.y) }, work.canvas), tMs: open.length }] }
}
