/**
 * 미리 보기 무대의 시간과 자리 계산(그리기 없음). 무대 시각 `sceneMs`는 느리게 재생을 이미 건 시각입니다.
 * - 캐릭터 동작은 한 번 돌고 마지막 컷에 멈춥니다. 이펙트는 시작 컷이 시작하는 시각에 터집니다.
 * - 장면 길이는 동작 길이와 「이펙트 시작 + 이펙트 한 바퀴」 중 긴 쪽입니다.
 */

/** 장면에서 캐릭터의 발을 맞은 점 아래에 놓고, 그 밖에는 이펙트 옆에 놓는다. */
export function sceneFoot(at: { x: number; y: number }, width: number, hit: boolean, offset: number, flip: boolean) {
  const anchor = hit ? { x: at.x, y: at.y + offset } : { x: width / 2 - 54, y: at.y }
  const heroX = hit ? flip ? width - at.x : at.x : undefined
  return { anchor, heroX }
}

/** 시각 `ms`에 보이는 컷(0부터). 반복이 아니면 끝난 뒤로는 null, `hold`면 마지막 컷에 멈춥니다. */
export function cutAt(durations: readonly number[], ms: number, mode: 'loop' | 'once' | 'hold'): number | null {
  const total = durations.reduce((sum, d) => sum + d, 0)
  if (!durations.length || total <= 0 || ms < 0) return null
  let t = ms
  if (mode === 'loop') t = ms % total
  else if (ms >= total) return mode === 'hold' ? durations.length - 1 : null
  for (let i = 0; i < durations.length; i++) {
    if (t < durations[i]) return i
    t -= durations[i]
  }
  return durations.length - 1
}

/** 컷 `cut`(1부터)이 시작하는 시각. 컷 수를 넘으면 마지막 컷의 시작. */
export function cutStartMs(durations: readonly number[], cut: number): number {
  const upto = Math.max(0, Math.min(durations.length, cut) - 1)
  return durations.slice(0, upto).reduce((sum, d) => sum + d, 0)
}

export interface SceneTiming {
  /** 캐릭터 동작 컷 시간(없으면 빈 목록). */
  motion: readonly number[]
  /** 이펙트가 시작하는 시각(시작 컷의 시작). */
  effectStart: number
  /** 이펙트 한 바퀴 길이. */
  effectMs: number
  effectLoop: boolean
  /** 이펙트 컷 시간(프레임 이펙트), 값 이펙트면 빈 목록. */
  effectCuts: readonly number[]
  compare?: { effectMs: number; effectLoop: boolean; effectCuts: readonly number[] }
}

export function sceneTiming(motion: readonly number[], startCut: number, effectMs: number, effectLoop: boolean, effectCuts: readonly number[] = [], compare?: SceneTiming['compare']): SceneTiming {
  return { motion, effectStart: motion.length ? cutStartMs(motion, startCut) : 0, effectMs, effectLoop, effectCuts, compare }
}

export function sceneLength(t: SceneTiming): number {
  const motion = t.motion.reduce((sum, d) => sum + d, 0)
  return Math.max(motion, t.effectStart + t.effectMs, t.effectStart + (t.compare?.effectMs ?? 0), 1)
}

/** 무대 시각에서 이펙트 시각. 아직 안 터졌거나(한 번 재생이) 끝났으면 null. */
export function effectTimeAt(t: SceneTiming, sceneMs: number, side: 'current' | 'compare' = 'current'): number | null {
  const local = sceneMs - t.effectStart
  const effect = side === 'compare' ? t.compare : t
  if (!effect || local < 0 || effect.effectMs <= 0) return null
  if (effect.effectLoop) return local % effect.effectMs
  return local < effect.effectMs ? local : null
}

/** 흐른 실제 시간을 느리게 재생한 무대 시각으로. 반복이면 장면 길이로 돌고, 아니면 끝에 멈춥니다. */
export function sceneTimeAt(realMs: number, speed: number, length: number, repeat: boolean): number {
  const t = realMs * speed
  return repeat ? t % length : Math.min(t, length - 1)
}

/** 컷 넘기기의 멈출 자리: 동작 컷과 이펙트 컷의 경계(값 이펙트는 40ms마다). */
export function sceneStops(t: SceneTiming): number[] {
  const length = sceneLength(t)
  const stops = new Set<number>([0])
  let at = 0
  for (const d of t.motion) stops.add((at += d))
  const addEffectStops = (effect: Pick<SceneTiming, 'effectCuts' | 'effectLoop' | 'effectMs'>): void => {
    if (effect.effectCuts.length) {
      at = t.effectStart
      for (let lap = 0; at < length; lap++) {
        for (const d of effect.effectCuts) {
          stops.add(at)
          at += d
          if (at >= length) break
        }
        if (!effect.effectLoop) break
      }
      stops.add(at)
    } else if (effect.effectMs > 0) {
      for (at = t.effectStart; at <= Math.min(length, t.effectStart + effect.effectMs); at += 40) stops.add(at)
    }
  }
  addEffectStops(t)
  if (t.compare) addEffectStops(t.compare)
  return [...stops].filter((s) => s >= 0 && s < length).sort((a, b) => a - b)
}

/** 한 컷 앞(1)이나 뒤(-1)의 멈출 자리. 끝에서는 반대쪽 끝으로 돕니다. */
export function stepScene(t: SceneTiming, sceneMs: number, dir: 1 | -1): number {
  const stops = sceneStops(t)
  if (dir === 1) return stops.find((s) => s > sceneMs) ?? stops[0]
  const before = stops.filter((s) => s < sceneMs)
  return before.length ? before[before.length - 1] : stops[stops.length - 1]
}

/** 크기 줄. 극단적인 비율(3배 이상, 1/8 이하)에만 알림을 붙입니다. */
export function sizeText(effect: { width: number; height: number }, heightCells: number | null): { line: string; notice: string | null } {
  const size = Math.max(effect.width, effect.height)
  if (!heightCells || heightCells <= 0) return { line: `이펙트 ${effect.width}×${effect.height}px`, notice: null }
  const ratio = size / heightCells
  const shown = ratio >= 10 ? Math.round(ratio).toString() : ratio.toFixed(1).replace(/\.0$/, '')
  const line = `키 ${heightCells}px · 이펙트 ${size}px (${shown}배)`
  if (ratio >= 3) return { line, notice: `캐릭터 키의 ${shown}배` }
  if (ratio <= 1 / 8) return { line, notice: `캐릭터 키의 1/${Math.round(1 / ratio)} · 배율 1×에서 작게 보임` }
  return { line, notice: null }
}

/** 이음새 보기의 재생 순서(0부터): 끝 두 컷 → 처음 두 컷. 두 컷 이하면 있는 컷 그대로. */
export function seamOrder(count: number): number[] {
  if (count <= 2) return Array.from({ length: count }, (_, i) => i)
  return [count - 2, count - 1, 0, 1]
}

/** 시간 막대 칸: 컷 번호(1부터), 시간, 막대 안 자리(%). */
export function timeBar(durations: readonly number[]): { cut: number; ms: number; left: number; width: number }[] {
  const total = durations.reduce((sum, d) => sum + d, 0) || 1
  let at = 0
  return durations.map((ms, i) => {
    const left = (at / total) * 100
    at += ms
    return { cut: i + 1, ms, left, width: (ms / total) * 100 }
  })
}
