/** W116: the 체형 값 gauges, the 게임 크기 scene and the outlines of picked parts, drawn over or under the 몸 틀 model. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Vector3 } from 'three'
import { bodyPlan, registerBodyPlans } from '../../shared/bodyPlan'
import { GAME_SIZE_TIMES, MEASURE_WORDS, timesText, type BodyGameSize, type BodyMeasure } from '../../shared/bodySize'
import { defaultView, resolvePose, type MannequinFit, type MannequinTemplate } from '../../shared/mannequin'
import type { BodyPlanView } from '../../shared/mannequinLibrary'
import { cameraFor, fitWithin, guideRgba, partMask, posedModel, screenBounds, toScreen, type PosedModel, type Prim } from '../../shared/mannequinModel'
import { HandleTags, TagValue } from '../workspace/effects/HandleTags'
import { HandleButtons, type DimensionEdit, type Handle } from './BodyPlanHandles'

type BodyValue = BodyPlanView['draft']['body'][number]

const limit = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n))

// ── 테두리 ──────────────────────────────────────────────────

/** Points whose hull (grown by `r`) is the shape's outline from any side. */
function outlinePoints(prim: Prim): { points: Vector3[]; r: number } {
  switch (prim.kind) {
    case 'box': return {
      points: [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => new Vector3(x, y, z).multiply(prim.half).add(prim.center)))), r: 0
    }
    case 'sphere': return { points: [prim.center], r: prim.r }
    case 'capsule': return { points: [prim.a, prim.b], r: prim.r }
    case 'cylinder': {
      const along = prim.b.clone().sub(prim.a).normalize()
      const u = new Vector3(1, 0, 0).cross(along)
      if (u.lengthSq() < 0.01) u.set(0, 1, 0).cross(along)
      u.normalize()
      const w = along.clone().cross(u)
      const ring = Array.from({ length: 16 }, (_, i) => u.clone().multiplyScalar(Math.cos(i * Math.PI / 8) * prim.r).addScaledVector(w, Math.sin(i * Math.PI / 8) * prim.r))
      return { points: ring.flatMap((p) => [p.clone().add(prim.a), p.clone().add(prim.b)]), r: 0 }
    }
    case 'flat': {
      const across = prim.normal.clone().multiplyScalar(prim.thick / 2)
      return { points: prim.points.flatMap((p) => [p.clone().add(across), p.clone().sub(across)]), r: 0 }
    }
    case 'mesh': return { points: prim.points, r: 0 }
  }
}

function hull(points: [number, number][]): [number, number][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const half = (list: [number, number][]): [number, number][] => {
    const out: [number, number][] = []
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]]
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break
        out.pop()
      }
      out.push(p)
    }
    return out.slice(0, -1)
  }
  return [...half(sorted), ...half(sorted.reverse())]
}

/** Lines round the picked parts, over the model (a part behind another shows too). */
export function PartOutlines({ model, fit, cells, picked }: {
  model: PosedModel; fit: MannequinFit; cells: number; picked: (part: string) => 'part' | 'web' | null
}): React.JSX.Element {
  const camera = cameraFor(fit.view)
  return <svg className="bp-outlines" viewBox={`0 0 ${cells} ${cells}`} aria-hidden="true">
    {model.parts.map((part) => {
      const kind = picked(part.id)
      const world = model.world.get(part.id)
      if (!kind || !world) return null
      return part.prims.filter((prim) => !prim.mark).map((prim, i) => {
        const { points, r } = outlinePoints(prim)
        const flat = points.flatMap((p): [number, number][] => {
          const { x, y } = toScreen(fit, camera, p.clone().applyMatrix4(world))
          return r === 0 ? [[x, y]] : Array.from({ length: 20 }, (_, n) => [x + Math.cos(n * Math.PI / 10) * r * fit.scale, y + Math.sin(n * Math.PI / 10) * r * fit.scale])
        })
        return <polygon key={`${part.id}-${i}`} data-part={part.id} data-kind={kind} points={hull(flat).map((p) => p.join()).join(' ')} />
      })
    })}
  </svg>
}

// ── 체형 값 눈금 ────────────────────────────────────────────

/** 체형 값 are above 0. */
const ABOVE_ZERO = 0.001
const shown = (n: number): number => Number(n.toPrecision(3))
/** 0.05 for a value about 1 and up, else about a hundredth of its size (a small plan's values stay usable). */
const stepOf = (max: number): number => (max >= 1 ? 0.05 : 10 ** (Math.floor(Math.log10(max)) - 1))

/** One gauge per 체형 값: the round handle is 기본, the square ones 최소 and 최대, never past 기본. */
export function BodyValueGauges({ values, trial, picked, disabled, onPick, onStart, onPreview, onLimit, onEnd }: {
  values: readonly BodyValue[]; trial: DimensionEdit | null; picked: string | null; disabled: boolean
  onPick(id: string): void
  onStart(): void
  onPreview(edit: DimensionEdit | null): void
  onLimit(note: string): void
  onEnd(edit: DimensionEdit | null): void
}): React.JSX.Element {
  return <div className="bp-gauges" role="group" aria-label="체형 값 눈금">
    {values.map((b) => {
      const now = trial?.type === 'body' && trial.id === b.id ? trial : b
      const end = b.max * 1.35
      const step = stepOf(b.max)
      const at = (n: number): number => 100 * n / end
      const change = (which: 'min' | 'value' | 'max', word: string, wanted: number, fine: boolean): DimensionEdit | null => {
        const by = fine ? step / 5 : step
        const n = Number((Math.round(wanted / by) * by).toFixed(6))
        const [low, high] = which === 'min' ? [Math.min(step, b.min), b.value] : which === 'max' ? [b.value, end] : [b.min, b.max]
        const next = limit(n, low, high)
        onLimit(`${b.label} ${word} ${shown(next)}${n < low || n > high ? ' 한계' : ''}`)
        return next === b[which] ? null : { type: 'body', id: b.id, min: b.min, value: b.value, max: b.max, [which]: next }
      }
      const handle = (which: 'min' | 'value' | 'max', word: string): Handle => ({
        id: which, point: { x: at(now[which]), y: 50 }, symbol: '', label: `${b.label} ${word} 끌기`, framed: true,
        start: () => {
          let next: DimensionEdit | null = null
          onPick(b.id)
          onStart()
          return {
            move(dx, _dy, fine) {
              next = dx ? change(which, word, b[which] + dx * end / 100, fine) : null
              onPreview(next)
            },
            finish(cancel) {
              if (cancel) onLimit('')
              onEnd(cancel ? null : next)
            }
          }
        },
        key: (key) => {
          const way = ['ArrowLeft', 'ArrowDown'].includes(key) ? -1 : ['ArrowUp', 'ArrowRight'].includes(key) ? 1 : 0
          if (!way) return false
          onPick(b.id)
          const next = change(which, word, b[which] + way * step, false)
          if (next) onEnd(next)
          return true
        }
      })
      return <div key={b.id} className="bp-gauge" data-picked={picked === b.id}>
        <div className="bp-gauge-head">
          <button type="button" className="bp-gauge-name" aria-pressed={picked === b.id} onClick={() => onPick(b.id)}>{b.label}</button>
          <span className="bp-gauge-numbers">{([['min', '최소', ABOVE_ZERO, b.value], ['value', '기본', b.min, b.max], ['max', '최대', b.value, Infinity]] as const).map(([which, word, min, max]) =>
            <TagValue key={which} label={`${b.label} ${word}`} disabled={disabled} number={{ value: shown(now[which]), min, max, step: 0.01, save: (n) => {
              onPick(b.id)
              onEnd({ type: 'body', id: b.id, min: b.min, value: b.value, max: b.max, [which]: n })
            } }} />)}</span>
        </div>
        <div className="bp-gauge-track">
          <span className="bp-gauge-range" style={{ left: `${at(now.min)}%`, width: `${at(now.max - now.min)}%` }} />
          <HandleButtons cells={100} disabled={disabled} handles={[handle('min', '최소'), handle('max', '최대'), handle('value', '기본')]} />
        </div>
      </div>
    })}
  </div>
}

// ── 게임 크기 ───────────────────────────────────────────────

const PICTURE = 192

/** The plan standing, from one side, with its exact edges in the picture's cells. */
function standing(plan: MannequinTemplate, view: MannequinFit['view']) {
  registerBodyPlans([plan])
  const start: MannequinFit = { template: plan.id, templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: resolvePose(plan, {}), view, scale: 40, ground: { x: PICTURE / 2, y: PICTURE - 4 } }
  const fit = { ...start, ...fitWithin(start, { left: 2, top: 2, right: PICTURE - 3, bottom: PICTURE - 3 }) }
  const model = posedModel(fit)
  const { left, top, right, bottom } = screenBounds(fit, model)
  return { left, bottom, width: right - left, height: bottom - top, rgba: guideRgba(partMask(fit, model, PICTURE, PICTURE), null) }
}

function Standing({ body, className, style }: { body: ReturnType<typeof standing>; className: string; style: React.CSSProperties }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const image = new ImageData(PICTURE, PICTURE)
    image.data.set(body.rgba)
    ref.current?.getContext('2d')?.putImageData(image, 0, 0)
  }, [body])
  return <canvas ref={ref} className={className} width={PICTURE} height={PICTURE} style={style} aria-hidden="true" />
}

/** The body beside a person, both on one floor. Pressing a ruler picks what is measured; its end sets the multiple. */
export function GameSizeStage({ plan, size, disabled, onStart, onEnd, onLimit, onClear }: {
  plan: MannequinTemplate; size: BodyGameSize | null; disabled: boolean
  onStart(): void
  onEnd(size: BodyGameSize | null): void
  /** Back to no size of its own: the height is the person's. */
  onClear(): void
  onLimit(note: string): void
}): React.JSX.Element {
  const [trial, setTrial] = useState<number | null>(null)
  // The released size stays drawn until it is written (or refused).
  useEffect(() => { if (!disabled) setTrial(null) }, [size, disabled])
  const body = useMemo(() => standing(plan, defaultView('side', 'e')), [plan])
  const person = useMemo(() => standing(bodyPlan('humanoid', 1)!, defaultView('side', 's')), [])
  const measure = size?.measure ?? 'height'
  const across = body.width / body.height
  const extent = (times: number): { width: number; height: number } =>
    measure === 'height' ? { width: times * across, height: times } : { width: times, height: times / across }
  // Everything is in person heights. The frame is laid out for the saved size, so it holds still during a drag.
  const saved = extent(size?.times ?? 1)
  const now = extent(trial ?? size?.times ?? 1)
  const gap = Math.max(1, saved.height, saved.width / 1.6) * 0.13
  const personWidth = person.width / person.height
  const ruler = gap * 1.5 + personWidth
  const left = ruler + gap * 0.6
  const floor = gap * 1.3 + Math.max(1, saved.height)
  const width = left + saved.width + gap * 1.5
  const height = floor + gap * 1.4
  const under = floor + gap * 0.6
  const x = (n: number): string => `${100 * n / width}%`
  const y = (n: number): string => `${100 * n / height}%`
  const drawn = (of: ReturnType<typeof standing>, tall: number, from: number): React.CSSProperties => {
    const cell = tall / of.height
    return { left: x(from - of.left * cell), top: y(floor - of.bottom * cell), width: x(PICTURE * cell), height: y(PICTURE * cell) }
  }
  const say = (times: number, wanted: number): void =>
    onLimit(`${MEASURE_WORDS[measure]} · 사람 키의 ${timesText(times)}${wanted < GAME_SIZE_TIMES[0] || wanted > GAME_SIZE_TIMES[1] ? ' 한계' : ''}`)
  const snapped = (wanted: number, step: number): number => limit(Number((Math.round(wanted / step) * step).toFixed(2)), ...GAME_SIZE_TIMES)
  const handles: Handle[] = size ? [{
    id: 'times', point: measure === 'height' ? { x: ruler, y: floor - now.height } : { x: left + now.width, y: under }, symbol: '', label: `${MEASURE_WORDS[measure]} 배수 끌기`, framed: true,
    start: () => {
      let next = size.times
      onStart()
      return {
        move(dx, dy, fine) {
          const way = measure === 'height' ? -dy : dx
          const wanted = size.times + way
          next = way ? snapped(wanted, fine ? 0.01 : 0.1) : size.times
          setTrial(next)
          say(next, wanted)
        },
        finish(cancel) {
          const same = cancel || next === size.times
          if (same) setTrial(null)
          onEnd(same ? null : { measure, times: next })
          if (cancel) onLimit('')
        }
      }
    },
    key: (key) => {
      const way = ['ArrowLeft', 'ArrowDown'].includes(key) ? -0.1 : ['ArrowUp', 'ArrowRight'].includes(key) ? 0.1 : 0
      if (!way) return false
      const next = snapped(size.times + way, 0.1)
      if (next !== size.times) onEnd({ measure, times: next })
      say(next, size.times + way)
      return true
    }
  }] : []
  const pick = (m: BodyMeasure): void => { if (!disabled && m !== size?.measure) onEnd({ measure: m, times: size?.times ?? 1 }) }
  const rulerButton = (m: BodyMeasure, style: React.CSSProperties): React.JSX.Element =>
    <button type="button" className={`bp-ruler bp-ruler-${m}`} aria-pressed={size?.measure === m} aria-disabled={disabled}
      aria-label={`${MEASURE_WORDS[m]}로 재기`} title={`${MEASURE_WORDS[m]}로 재기`} style={style} onClick={() => pick(m)} />
  return <div className="bp-size-stage" role="group" aria-label="게임 크기 견주기">
    <div className="bp-size-frame" style={{ aspectRatio: `${width} / ${height}`, width: `min(100cqw, ${100 * width / height}cqh)` }}>
      <span className="bp-size-floor" style={{ top: y(floor) }} />
      <span className="bp-size-person" style={{ top: y(floor - 1) }}><span>사람 키</span></span>
      <Standing body={person} className="bp-size-picture bp-size-human" style={drawn(person, 1, gap * 0.5)} />
      <Standing body={body} className="bp-size-picture" style={drawn(body, now.height, left)} />
      {rulerButton('height', { left: x(ruler), top: y(floor - now.height), height: y(now.height) })}
      {rulerButton('length', { left: x(left), top: y(under), width: x(now.width) })}
      <span data-picture className="bp-size-picture" style={{ left: x(left), top: y(floor - now.height), width: x(now.width), height: y(now.height) }} />
      <HandleButtons handles={handles} cells={width} rows={height} disabled={disabled} />
    </div>
    {size ? <button type="button" data-avoid className="ed-btn-sm bp-size-none" disabled={disabled} onClick={onClear}>크기 정하지 않기</button> : null}
    <HandleTags of={measure} disabled={disabled} held={trial === null ? null : 'times'} first={['times']} tags={size ? [{
      key: 'times', label: `${MEASURE_WORDS[measure]} · 사람 키의`, numbers: [{ unit: '배', value: trial ?? size.times, min: GAME_SIZE_TIMES[0], max: GAME_SIZE_TIMES[1], step: 0.01, save: (times) => onEnd({ measure, times }) }]
    }] : []} />
  </div>
}
