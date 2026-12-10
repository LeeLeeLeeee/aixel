/**
 * M33c 이어 보기: 묶음의 단계 이펙트를 시전 → 날아감 → 맞음 → 사라짐 순서로 무대의 「시각 t에 그리기」 이펙트 하나로 잇습니다.
 * 좌표는 공격자 붙는 곳이 (0, 0), 대상이 (비행 거리, 0)입니다. 비어 있는 단계는 시간 막대에서 빠집니다.
 * 날아감 칸에 길이 있으면 몸통은 그 길로 날고, 비행 거리와 시간도 길에서 옵니다(이어 보기에만. 게임의 투사체는 곧게 날아갑니다).
 */
import { effectDuration, type StageEffect, type StagePass } from '../../shared/effectStage'
import { travelFromPath, travelPointAt, type TimedPoint } from '../../shared/effects/paths'
import { SET_PHASE_LABELS, type SetEffectData, type SetPhase, type SetPhaseView, type SetPreview } from '../../shared/effectSets'
import { layeredStageEffect } from './layeredStageEffect'
import { valueStageEffect } from './valueStageEffect'

/** 한 단계 이펙트를 무대 이펙트로. 날아감은 비행 내내 보이도록 반복합니다. */
export function phaseStageEffect(data: SetEffectData, loop = false): StageEffect {
  if (data.kind === 'values') return valueStageEffect(data.file, data.palettes, loop)
  if (data.kind === 'layers') return layeredStageEffect(data, loop)
  return { kind: 'frames', width: data.width, height: data.height, anchor: data.anchor, loop: loop || data.loop, frames: data.frames }
}

export interface SequencePart {
  phase: SetPhase
  start: number
  ms: number
  effect: StageEffect
  from: { x: number; y: number }
  to: { x: number; y: number }
  /** 날아감이 길로 날 때 그 길(시전 자리가 첫 점). 없으면 from에서 to로 곧게. */
  path?: readonly TimedPoint[]
}

/** 단계 시작에서 `local`ms 뒤 붙는 곳. */
export function partPoint(part: SequencePart, local: number): { x: number; y: number } {
  if (part.path) return travelPointAt(part.path, local)
  const k = part.ms > 0 ? local / part.ms : 0
  return { x: part.from.x + (part.to.x - part.from.x) * k, y: part.from.y + (part.to.y - part.from.y) * k }
}

/** 이어 보기의 비행 거리와 시간: 길이 있으면 길의 것, 없으면 미리 보기 설정. */
export function travelOf(preview: Pick<SetPreview, 'distance' | 'travelMs'>, path?: readonly TimedPoint[] | null): { distance: number; travelMs: number } {
  return path ? travelFromPath(path) : { distance: preview.distance, travelMs: preview.travelMs }
}

export interface SetSequence {
  parts: SequencePart[]
  totalMs: number
  /** 이어 붙인 이펙트. 넣은 이펙트가 없으면 null. */
  effect: StageEffect | null
}

/**
 * 단계마다 언제, 어디서 트는지. 날아감은 비행 시간 동안 시전 자리에서 대상 자리로 갑니다. `path`가 있으면 그 길로 날고,
 * 맞음과 사라짐은 길의 끝 점에서 틉니다.
 */
export function sequenceParts(phases: readonly { phase: SetPhase; effect: StageEffect | null }[], preview: Pick<SetPreview, 'distance' | 'travelMs'>, path?: readonly TimedPoint[] | null): SequencePart[] {
  const { distance, travelMs } = travelOf(preview, path)
  const start = { x: 0, y: 0 }
  const end = path ? travelPointAt(path, travelMs) : { x: distance, y: 0 }
  const parts: SequencePart[] = []
  let t = 0
  for (const { phase, effect } of phases) {
    if (!effect) continue
    if (phase === 'travel') {
      if (travelMs <= 0) continue
      parts.push({ phase, start: t, ms: travelMs, effect, from: start, to: end, ...(path ? { path } : {}) })
      t += travelMs
      continue
    }
    const ms = Math.max(1, effectDuration(effect))
    const place = phase === 'cast' ? start : end
    parts.push({ phase, start: t, ms, effect, from: place, to: place })
    t += ms
  }
  return parts
}

/** 지금 트는 단계 글(「지금: 날아감」). */
export function sequenceCaption(parts: readonly SequencePart[], effectMs: number | null | undefined): string {
  if (effectMs === undefined) return ''
  if (effectMs === null) return parts.length ? '지금: 동작' : '넣은 이펙트가 없습니다'
  const part = parts.find((p) => effectMs >= p.start && effectMs < p.start + p.ms)
  return part ? `지금: ${SET_PHASE_LABELS[part.phase]}` : '지금: 끝남'
}

type Box = { left: number; top: number; right: number; bottom: number }

function partBox(part: SequencePart): Box {
  const { effect } = part
  const places = part.path ? part.path.map((p) => travelPointAt(part.path!, p.tMs)) : [part.from, part.to]
  const xs = places.map((p) => p.x)
  const ys = places.map((p) => p.y)
  const left = Math.min(...xs) - effect.anchor.x
  const top = Math.min(...ys) - effect.anchor.y
  return { left, top, right: Math.max(...xs) - effect.anchor.x + effect.width, bottom: Math.max(...ys) - effect.anchor.y + effect.height }
}

/**
 * 이어 붙인 이펙트. 프레임 이펙트의 컷 그림은 `images`(주소 → 읽은 그림)에서 그리고, 아직 못 읽은 컷은 건너뜁니다.
 */
export function buildSetSequence(phases: readonly SetPhaseView[], preview: SetPreview, images: ReadonlyMap<string, HTMLImageElement>, path?: readonly TimedPoint[] | null): SetSequence {
  const parts = sequenceParts(phases.map((p) => ({ phase: p.phase, effect: p.effect ? phaseStageEffect(p.effect, p.phase === 'travel') : null })), preview, path)
  const totalMs = parts.reduce((end, p) => Math.max(end, p.start + p.ms), 0)
  if (!parts.length) return { parts, totalMs, effect: null }
  const box = parts.map(partBox).reduce((a, b) => ({
    left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom)
  }))
  const left = Math.floor(box.left)
  const top = Math.floor(box.top)
  const origin = { x: -left, y: -top }
  return {
    parts, totalMs,
    effect: {
      kind: 'draw', width: Math.ceil(box.right) - left, height: Math.ceil(box.bottom) - top, anchor: origin, loop: false, durationMs: Math.max(1, totalMs),
      draw: (ctx, tMs, pass) => {
        for (const part of parts) {
          const local = tMs - part.start
          if (local < 0 || local >= part.ms) continue
          const place = partPoint(part, local)
          const x = origin.x + place.x - part.effect.anchor.x
          const y = origin.y + place.y - part.effect.anchor.y
          const own = part.effect.loop ? local % Math.max(1, effectDuration(part.effect)) : local
          drawStageEffectAt(ctx, part.effect, own, x, y, images, pass)
        }
      }
    }
  }
}

/** 무대 이펙트 하나를 (x, y) 왼쪽 위에 1칸 = 1px로 그립니다(칸 미리 보기와 이어 보기가 같이 씀). */
export function drawStageEffectAt(ctx: CanvasRenderingContext2D, effect: StageEffect, tMs: number, x: number, y: number,
  images: ReadonlyMap<string, HTMLImageElement>, pass?: StagePass): void {
  if (effect.kind === 'frames') {
    if (pass === 'behind') return
    let at = tMs
    const total = effect.frames.reduce((sum, f) => sum + f.durationMs, 0)
    if (total <= 0) return
    if (effect.loop) at %= total
    for (const frame of effect.frames) {
      if (at < frame.durationMs) {
        const image = images.get(frame.image)
        if (image) ctx.drawImage(image, x, y)
        return
      }
      at -= frame.durationMs
    }
    return
  }
  if (!effect.loop && tMs >= effect.durationMs) return
  ctx.save()
  ctx.translate(x, y)
  effect.draw(ctx, tMs, pass)
  ctx.restore()
}

/** 프레임 이펙트 컷 그림 주소들(미리 읽기용). */
export function frameImages(phases: readonly { effect: SetEffectData | null }[]): string[] {
  return phases.flatMap((p) => p.effect?.kind === 'frames' ? p.effect.frames.map((f) => f.image) : [])
}
