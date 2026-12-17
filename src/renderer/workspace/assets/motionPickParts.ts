/**
 * W87: the 동작 고르기 pieces the old picker and the character's work screen share: the 모형 guide drawn for a cut, the
 * template values' named steps and words, the handles a person drags on the guide, and the 한 컷 시험 check names.
 */
import { motionPose } from '../../../shared/bodyMotion'
import { cameraFor, guideRgba, partMask, posedModel, toScreen, type PosedModel } from '../../../shared/mannequinModel'
import type { MannequinFit } from '../../../shared/mannequin'
import type { MotionDoc } from '../../../shared/mannequinMotion'
import { clampValue, type TemplateValue } from '../../../shared/motionTemplates'
import { holdModelPose, type HeldArm } from '../../../shared/heldArm'
import type { PickInfo } from '../../../shared/motions'
import { uniqueSteps, type Step } from '../../common/StepChips'

export const seconds = (ms: number): string => `${(ms / 1000).toFixed(2).replace(/\.?0+$/, '')}초`

export const TRY_RULE_LABELS: Record<string, string> = {
  placement: '발과 몸의 위치', ground: '바닥 닿음', height: '키', reach: '팔다리 길이',
  joints: '관절 위치', shape: '부위 모양', rigid: '고정 부위 색', turned: '돌린 부위 색', outline: '외곽선'
}

export function drawGuide(canvas: HTMLCanvasElement | null, fit: PickInfo['directions'][number]['fit'], doc: MotionDoc | null, cut: number, ground: 'floor' | 'none' | undefined, size: { width: number; height: number }, held: HeldArm = 'none'): void {
  if (!canvas) return
  // M51: the held arm stays at rest here too, as the built motion leaves it.
  const pose = doc ? holdModelPose(motionPose(fit, doc, cut), fit.rest, held) : fit.rest
  const mask = partMask(fit, posedModel(fit, pose, ground), size.width, size.height)
  const rgba = guideRgba(mask, null)
  canvas.width = size.width
  canvas.height = size.height
  const image = new ImageData(size.width, size.height)
  image.data.set(rgba)
  canvas.getContext('2d')?.putImageData(image, 0, 0)
}

/**
 * M15a: a template value picked from named steps around its own default (no slider). 컷 수 takes its choices; a value
 * that starts at 0 (몸 오르내림, 숙임) gets 없음 first.
 */
export function valueSteps(v: TemplateValue): Step<number>[] {
  if (v.choices) return v.choices.map((c) => ({ text: `${c}${v.unit}`, value: c }))
  const at = (n: number): number => clampValue(v, n)
  const span = v.max - v.min
  if (v.id === 'speed') return uniqueSteps([{ text: '느리게', value: at(v.value * 1.4) }, { text: '보통', value: v.value }, { text: '빠르게', value: at(v.value * 0.7) }])
  if (v.id === 'stride') return uniqueSteps([{ text: '좁게', value: at(v.value * 0.75) }, { text: '보통', value: v.value }, { text: '넓게', value: at(v.value * 1.3) }])
  if (v.value === 0) return uniqueSteps([{ text: '없음', value: 0 }, { text: '조금', value: at(v.min + span / 4) }, { text: '크게', value: at(v.min + span / 2) }])
  return uniqueSteps([...(v.min === 0 ? [{ text: '없음', value: 0 }] : []), { text: '작게', value: at(v.value * 0.5) }, { text: '보통', value: v.value }, { text: '크게', value: at(v.value * 1.6) }])
}

/** The value in plain words: 「다리 길이의 0.75배」, 「한 바퀴 0.66초」, 「22.5°」. */
export function valueWords(v: TemplateValue, n: number): string {
  if (v.unit === '다리 길이' || v.unit === '몸 높이') return `${v.unit}의 ${n}배`
  if (v.unit === 'ms 한 바퀴') return `한 바퀴 ${seconds(n)}`
  if (v.unit === 'ms 한 번') return `한 번 ${seconds(n)}`
  return `${n}${v.unit}`
}

/** Which value a part of the preview pulls: a foot the 보폭, a hand the 팔 흔들기, the body's root part its 오르내림. */
export interface PickHandle { part: string; label: string; value: string; tip: boolean; x: number; y: number }

export function handlePoint(fit: MannequinFit, model: PosedModel, part: string, tip: boolean): { x: number; y: number } | null {
  const m = model.world.get(part)
  const geometry = model.parts.find((p) => p.id === part)
  if (!m || !geometry) return null
  const p = tip ? geometry.tip.clone().applyMatrix4(m) : geometry.tip.clone().set(0, 0, 0).applyMatrix4(m)
  const s = toScreen(fit, cameraFor(fit.view), p)
  return { x: s.x, y: s.y }
}

export function previewHandles(fit: MannequinFit, model: PosedModel, ids: Set<string>): PickHandle[] {
  const parts = model.template.parts
  const out: PickHandle[] = []
  for (const def of parts) {
    const leaf = !parts.some((p) => p.parent === def.id)
    const value = !def.parent ? (ids.has('bob') ? 'bob' : ids.has('bounce') ? 'bounce' : null)
      : leaf && def.label.endsWith('발') && ids.has('stride') ? 'stride'
        : leaf && def.label.endsWith('손') && ids.has('swing') ? 'swing' : null
    if (!value) continue
    const at = handlePoint(fit, model, def.id, !!def.parent)
    if (at) out.push({ part: def.id, label: def.label, value, tip: !!def.parent, ...at })
  }
  return out
}
