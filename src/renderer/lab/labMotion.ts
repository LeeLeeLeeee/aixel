import exaggeration from '../../../resources/rules/motionExaggerate.json'
import { motionGround } from '../../shared/bodyMotion'
import { cutRgba, sheetFrame } from '../../shared/mannequinSheet'
import { motionLength, previewFit, type Ease, type MotionDoc } from '../../shared/mannequinMotion'
import { projectMotion } from '../../shared/motionPoseChecks'
import { basisOf, defaultValues, templateMotion, templateValues, type MotionTemplate } from '../../shared/motionTemplates'
import { labDifferences, type LabPair } from '../../shared/optionLab'
import { seconds, valueSteps, valueWords } from '../workspace/assets/motionPickParts'
import { option, type LabOption } from './labOptions'

/** 과장, 사이 컷 채우기, 자세 요청, and the 기본 동작's own values by id. */
export type LabMotionSettings = Record<string, number | string | null>

/** Every third cut stays a key when 사이 컷 채우기 is tried; a 기본 동작 has only keys. */
const KEY_STEP = 3
const AMOUNTS = [...new Set([exaggeration.default, 0, 0.25, 0.5, 0.75, 1])].sort((a, b) => a - b)

export const firstMotion = (template: MotionTemplate): LabMotionSettings =>
  ({ ...defaultValues(template, false), amount: exaggeration.default, ease: null, request: template.name })

export function motionOptions(template: MotionTemplate): LabOption<LabMotionSettings>[] {
  return [
    ...templateValues(template, false).map((value) => option<LabMotionSettings, string>(value.id, value.label,
      valueSteps(value).map(({ text, value: n }) => [text === valueWords(value, n) ? text : `${text} · ${valueWords(value, n)}`, n]))),
    option<LabMotionSettings, string>('amount', '과장', AMOUNTS.map((n) => [String(n), n])),
    option<LabMotionSettings, string>('ease', '사이 컷 채우기', [['사이 컷 없음', null], ['유지', 'step'], ['직선', 'linear'], ['부드럽게', 'smooth']]),
    { ...option<LabMotionSettings, string>('request', '자세 요청', []), typed: 'text' }
  ]
}

const fitOf = ({ plan }: MotionTemplate) => previewFit({ template: plan, templateVersion: 1 }, { azimuth: 270, elevation: 0 })

/** The motion the 자세 screen makes from the values, its cuts between the keys left to 사이 컷 채우기. */
export function motionDoc(template: MotionTemplate, settings: LabMotionSettings): MotionDoc {
  const values = Object.fromEntries(templateValues(template, false).map(({ id }) => [id, Number(settings[id])]))
  const doc = templateMotion(template, values, basisOf(fitOf(template)), true)
  if (settings.ease === null) return doc
  const ease = settings.ease as Ease
  return { ...doc, keys: Object.fromEntries(doc.cuts.filter((_, i) => i % KEY_STEP === 0).map(({ id }) => [id, { ...doc.keys[id], ease }])) }
}

export interface LabMotion { doc: MotionDoc; cuts: Uint8Array[]; words: string }
export interface LabMotionEffect { key: string; cells: number | null; time: boolean; travel: boolean; request: boolean }
export interface LabMotionView extends LabPair<LabMotion> { width: number; height: number; changed: (Uint8Array | null)[]; cells: number | null; effects: LabMotionEffect[] }

/** Both motions on one canvas, so their cells can be compared. */
function drawn(docs: { doc: MotionDoc; amount: number }[]) {
  const fit = previewFit(docs[0].doc, { azimuth: 270, elevation: 0 })
  const frames = docs.map(({ doc, amount }) => projectMotion(fit, doc, amount))
  const ground = motionGround(docs[0].doc)
  const { fit: placed, width, height } = sheetFrame(fit, frames.flat().map(({ pose }) => pose), null, ground)
  return { width, height, cuts: frames.map((list) => list.map(({ pose, model }) => cutRgba(placed, pose, width, height, false, ground, model))) }
}

/** Cells where two pictures differ, marked; null when they are the same. */
function marksOf(a: Uint8Array, b: Uint8Array): { cells: number; marks: Uint8Array } | null {
  const marks = new Uint8Array(a.length)
  let cells = 0
  for (let at = 0; at < a.length; at += 4) {
    if (a[at + 3] === b[at + 3] && (!a[at + 3] || (a[at] === b[at] && a[at + 1] === b[at + 1] && a[at + 2] === b[at + 2]))) continue
    marks.set([255, 0, 200, 255], at)
    cells++
  }
  return cells ? { cells, marks } : null
}

function compared(template: MotionTemplate, { now, compare }: LabPair<LabMotionSettings>) {
  const docs = [now, compare].map((settings) => ({ doc: motionDoc(template, settings), amount: Number(settings.amount) }))
  const { width, height, cuts: [a, b] } = drawn(docs)
  const marks = a.length === b.length ? a.map((cut, i) => marksOf(cut, b[i])) : null
  return { docs: docs.map(({ doc }) => doc), width, height, cuts: [a, b], marks, cells: marks && marks.reduce((sum, mark) => sum + (mark?.cells ?? 0), 0) }
}

export function labMotions(template: MotionTemplate, pair: LabPair<LabMotionSettings>): LabMotionView {
  const { docs, cuts, marks, width, height, cells } = compared(template, pair)
  const side = (i: number): LabMotion => {
    const doc = docs[i]
    return { doc, cuts: cuts[i], words: `${doc.cuts.length}컷 · ${doc.loop ? '한 주기' : '한 번'} ${seconds(motionLength(doc.cuts))} · 이동 ${doc.travel}` }
  }
  const effects = labDifferences(pair).map((key): LabMotionEffect => {
    // As in the other tabs, an option may only matter beside another one, so it is tried on both sides.
    const swaps = [{ now: pair.now, compare: { ...pair.now, [key]: pair.compare[key] } }, { now: { ...pair.compare, [key]: pair.now[key] }, compare: pair.compare }]
      .map((swap) => compared(template, swap))
    const some = (read: (doc: MotionDoc) => number): boolean => swaps.some(({ docs: [a, b] }) => read(a) !== read(b))
    return {
      key, cells: swaps.some((swap) => swap.cells === null) ? null : Math.max(...swaps.map((swap) => swap.cells ?? 0)),
      time: some(({ cuts }) => motionLength(cuts)), travel: some(({ travel }) => travel), request: key === 'request'
    }
  })
  return { now: side(0), compare: side(1), width, height, cells, changed: cuts[1].map((_, i) => marks?.[i]?.marks ?? null), effects }
}

export function motionEffectWords({ cells, time, travel, request }: LabMotionEffect): { sent: boolean; text: string } {
  if (request) return { sent: true, text: '자세 요청 글 바뀜 · 바뀔 자세는 미리 알 수 없습니다.' }
  const changes = [cells === null ? '컷 수가 달라 칸 수를 견줄 수 없음' : cells && `모형 ${cells}칸 바뀜`, time && '한 주기 바뀜', travel && '이동 거리 바뀜'].filter(Boolean)
  return changes.length
    ? { sent: true, text: [...changes, '자세 요청 글에는 없고, AI가 도구로 읽는 동작에 들어감'].join(' · ') }
    : { sent: false, text: '바뀐 칸 없음' }
}
