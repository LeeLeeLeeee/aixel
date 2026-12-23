/** A template value's named steps and its value in plain words. */
import { clampValue, type TemplateValue } from '../../../shared/motionTemplates'
import { uniqueSteps, type Step } from '../../common/StepChips'

export const seconds = (ms: number): string => `${(ms / 1000).toFixed(2).replace(/\.?0+$/, '')}초`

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
