/**
 * M33c 이어 보기: 묶음의 단계 이펙트를 시전 → 날아감 → 맞음 → 사라짐 순서로 무대의 「시각 t에 그리기」 이펙트 하나로 잇습니다.
 * 좌표는 공격자 붙는 곳이 (0, 0), 대상이 (비행 거리, 0)입니다. 비어 있는 단계는 시간 막대에서 빠집니다.
 */
import { effectDuration, type StageEffect } from '../../shared/effectStage'
import { SET_PHASE_LABELS, type SetEffectData, type SetPhase, type SetPhaseView, type SetPreview } from '../../shared/effectSets'
import { valueStageEffect } from './valueStageEffect'

/** 한 단계 이펙트를 무대 이펙트로. 날아감은 비행 내내 보이도록 반복합니다. */
export function phaseStageEffect(data: SetEffectData, loop = false): StageEffect {
  if (data.kind === 'values') return valueStageEffect(data.file, data.palettes, loop)
  return { kind: 'frames', width: data.width, height: data.height, anchor: data.anchor, loop: loop || data.loop, frames: data.frames }
}

export interface SequencePart {
  phase: SetPhase
  start: number
  ms: number
  effect: StageEffect
  from: { x: number; y: number }
  to: { x: number; y: number }
}

export interface SetSequence {
  parts: SequencePart[]
  totalMs: number
  /** 이어 붙인 이펙트. 넣은 이펙트가 없으면 null. */
  effect: StageEffect | null
}

/** 단계마다 언제, 어디서 트는지. 날아감은 비행 시간 동안 시전 자리에서 대상 자리로 갑니다. */
export function sequenceParts(phases: readonly { phase: SetPhase; effect: StageEffect | null }[], preview: Pick<SetPreview, 'distance' | 'travelMs'>): SequencePart[] {
  const at = (x: number): { x: number; y: number } => ({ x, y: 0 })
  const parts: SequencePart[] = []
  let t = 0
  for (const { phase, effect } of phases) {
    if (!effect) continue
    if (phase === 'travel') {
      if (preview.travelMs <= 0) continue
      parts.push({ phase, start: t, ms: preview.travelMs, effect, from: at(0), to: at(preview.distance) })
      t += preview.travelMs
      continue
    }
    const ms = Math.max(1, effectDuration(effect))
    const x = phase === 'cast' ? 0 : preview.distance
    parts.push({ phase, start: t, ms, effect, from: at(x), to: at(x) })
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
  const { effect, from, to } = part
  const left = Math.min(from.x, to.x) - effect.anchor.x
  const top = Math.min(from.y, to.y) - effect.anchor.y
  return { left, top, right: Math.max(from.x, to.x) - effect.anchor.x + effect.width, bottom: Math.max(from.y, to.y) - effect.anchor.y + effect.height }
}

/**
 * 이어 붙인 이펙트. 프레임 이펙트의 컷 그림은 `images`(주소 → 읽은 그림)에서 그리고, 아직 못 읽은 컷은 건너뜁니다.
 */
export function buildSetSequence(phases: readonly SetPhaseView[], preview: SetPreview, images: ReadonlyMap<string, HTMLImageElement>): SetSequence {
  const parts = sequenceParts(phases.map((p) => ({ phase: p.phase, effect: p.effect ? phaseStageEffect(p.effect, p.phase === 'travel') : null })), preview)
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
      draw: (ctx, tMs) => {
        for (const part of parts) {
          const local = tMs - part.start
          if (local < 0 || local >= part.ms) continue
          const k = part.ms > 0 ? local / part.ms : 0
          const x = origin.x + part.from.x + (part.to.x - part.from.x) * k - part.effect.anchor.x
          const y = origin.y + part.from.y + (part.to.y - part.from.y) * k - part.effect.anchor.y
          const own = part.effect.loop ? local % Math.max(1, effectDuration(part.effect)) : local
          drawStageEffectAt(ctx, part.effect, own, x, y, images)
        }
      }
    }
  }
}

/** 무대 이펙트 하나를 (x, y) 왼쪽 위에 1칸 = 1px로 그립니다(칸 미리 보기와 이어 보기가 같이 씀). */
export function drawStageEffectAt(ctx: CanvasRenderingContext2D, effect: StageEffect, tMs: number, x: number, y: number, images: ReadonlyMap<string, HTMLImageElement>): void {
  if (effect.kind === 'frames') {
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
  effect.draw(ctx, tMs)
  ctx.restore()
}

/** 프레임 이펙트 컷 그림 주소들(미리 읽기용). */
export function frameImages(phases: readonly { effect: SetEffectData | null }[]): string[] {
  return phases.flatMap((p) => p.effect?.kind === 'frames' ? p.effect.frames.map((f) => f.image) : [])
}
