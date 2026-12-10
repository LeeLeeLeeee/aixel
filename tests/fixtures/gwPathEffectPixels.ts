/**
 * game-workbench `app/src/shared/pathEffectPixels.ts`의 칼 베기 붓(planPathEffect 프레임 시각과 pathEffectPixels)을 그대로 옮긴 비교 기준.
 * 시트 크기 검사와 Godot 시트 칸은 뺐습니다. aixel 「경로 선」 층이 같은 칸을 칠하는지 시험에서 견줍니다.
 */
import { pathPixelColumn, pathPointAt, placePathPoint, type PathPlacement, type PathPoint, type TimedPath } from '../../src/shared/effects/paths'

const BRUSH_RADIUS = 2
const TAIL_MS = 120
const SAMPLE_MS = 40
const MAX_BODY = 60

export type GwFrame = { tMs: number; opacity: number; head: PathPoint }

export function gwPlan(path: TimedPath, placement: PathPlacement): { frames: GwFrame[]; left: number; top: number; width: number; height: number } {
  const duration = path.points.at(-1)!.tMs
  const intervals = Math.min(MAX_BODY - 1, Math.max(1, Math.round(duration / SAMPLE_MS)))
  const stamps = Array.from({ length: intervals + 1 }, (_, i) => Math.round(duration * i / intervals))
  const frames = stamps.map((tMs) => ({ tMs, opacity: 1, head: placePathPoint(pathPointAt(path.points, tMs), path, placement) }))
  const points = path.points.map((p) => placePathPoint(p, path, placement))
  const xs = points.map(({ x }) => pathPixelColumn(x, false))
  const ys = points.map(({ y }) => pathPixelColumn(y, false))
  const left = Math.min(0, Math.min(...xs) - BRUSH_RADIUS)
  const top = Math.min(0, Math.min(...ys) - BRUSH_RADIUS)
  return { frames, left, top, width: Math.max(0, Math.max(...xs) + BRUSH_RADIUS + 1) - left, height: Math.max(0, Math.max(...ys) + BRUSH_RADIUS + 1) - top }
}

/** 칠한 칸(붙는 점 0 기준)과 알파 0–255. */
export function gwPixels(path: TimedPath, placement: PathPlacement, frame: GwFrame): Map<string, number> {
  const plan = gwPlan(path, placement)
  const w = plan.width
  const anchor = { x: -plan.left, y: -plan.top }
  const pixels = new Uint8ClampedArray(w * plan.height * 4)
  const from = Math.max(0, frame.tMs - TAIL_MS)
  const stamps = [from, ...path.points.filter((p) => p.tMs > from && p.tMs < frame.tMs).map((p) => p.tMs), frame.tMs]
  function mark(p: PathPoint, strength: number): void {
    const x = pathPixelColumn(p.x, false) + anchor.x
    const y = pathPixelColumn(p.y, false) + anchor.y
    const radius = BRUSH_RADIUS * strength
    const alpha = Math.round(255 * strength * frame.opacity)
    for (let dy = -BRUSH_RADIUS; dy <= BRUSH_RADIUS; dy++) {
      for (let dx = -BRUSH_RADIUS; dx <= BRUSH_RADIUS; dx++) {
        if (dx * dx + dy * dy > radius * radius) continue
        const i = ((y + dy) * w + x + dx) * 4
        if (pixels[i + 3] >= alpha) continue
        pixels[i + 3] = alpha
      }
    }
  }
  for (let i = 1; i < stamps.length; i++) {
    const ta = stamps[i - 1]
    const tb = stamps[i]
    const a = placePathPoint(pathPointAt(path.points, ta), path, placement)
    const b = placePathPoint(pathPointAt(path.points, tb), path, placement)
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)))
    for (let step = 0; step < steps; step++) {
      const k = step / steps
      const strength = 1 - (frame.tMs - ta - (tb - ta) * k) / TAIL_MS
      mark({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }, strength)
    }
  }
  mark(frame.head, 1)
  const out = new Map<string, number>()
  for (let i = 0; i < pixels.length / 4; i++) {
    if (!pixels[i * 4 + 3]) continue
    out.set(`${(i % w) - anchor.x},${Math.floor(i / w) - anchor.y}`, pixels[i * 4 + 3])
  }
  return out
}
