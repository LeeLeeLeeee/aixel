import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Vector2, Vector3 } from 'three'
import { SIZE_RANGE } from '../../shared/bodyPlan'
import { acrossAxis, REACH_WORDS, WAY, type Reach } from '../../shared/bodyPlanEdit'
import type { Expr, MannequinFit, MannequinPose, PartBuild } from '../../shared/mannequin'
import type { BodyPlanEdit } from '../../shared/mannequinLibrary'
import { cameraFor, straightPrim, toScreen, type PosedModel } from '../../shared/mannequinModel'
import { bendPoint } from '../../shared/partCurl'
import { useDragFrames } from '../mannequin/useDragFrames'
import { createMannequinReach, reachParts } from '../../shared/mannequinReach'

export type DimensionEdit = Extract<BodyPlanEdit, { type: 'size' | 'place' | 'body' }>
type Dimension = 'length' | 'thick' | 'depth'

export function partBindings(document: Record<string, unknown>, id: string): Set<string> {
  const part = (document.parts as (PartBuild & { id: string })[]).find((entry) => entry.id === id)
  const keys = new Set<string>()
  if (!part) return keys
  const add = (...values: Expr[]): void => {
    for (const value of values) if (typeof value === 'object') {
      Object.keys(value).forEach((key) => { if (key !== '1' && value[key]) keys.add(key) })
    }
  }
  add(...Object.values(part.joint), ...Object.values(part.tip))
  for (const shape of part.shapes) {
    if (shape.kind === 'box') add(...Object.values(shape.center), ...Object.values(shape.size))
    else if (shape.kind === 'flat') add(shape.thick, ...shape.points.flatMap((point) => Object.values(point)))
    else if (shape.kind === 'sphere') add(shape.r, ...Object.values(shape.center))
    else add(shape.r, ...Object.values(shape.a), ...Object.values(shape.b))
  }
  return keys
}

interface Point { x: number; y: number }
interface Drag {
  /** The way since the press in the parent's cells; `fine` while Option (Alt) is held. */
  move(dx: number, dy: number, fine: boolean): boolean | void
  finish(cancel: boolean): void
}
export interface Handle {
  id: string
  point: Point
  symbol: string
  label: string
  /** Move once a frame: each move of this handle reads the plan again. */
  framed?: boolean
  start(): Drag | null
  key?(key: string): boolean
}

const limit = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n))
/** The nearest step, or the nearest 0.01 while Option (Alt) is held. */
const snap = (n: number, step: number, fine = false): number => Number((Math.round(n / (fine ? 0.01 : step)) * (fine ? 0.01 : step)).toFixed(2))

/** What the part's place on its parent allows (`partPlacement`): 붙는 자리 along the parent, 벌림 across the body. */
export interface Placement { across: boolean; attach: number | null }

/** Shorter than this on the guide, the parent's line cannot be dragged along. */
const SHORT_LINE = 3
/** A joint this near the middle (seen from here) has no way to be dragged apart. */
const NO_SPREAD = 0.4
/** The 벌림 handle stays this far from the 붙는 자리 one. */
const APART = 4.5
/** Handles nearer than this cover each other. */
const COVERS = 2

/** Where a part's joint sits on its parent, on the guide: the parent's root and end, the joint, and the joint brought to the middle. */
function jointPlace(model: PosedModel, fit: MannequinFit, part: string): { root: Vector2; end: Vector2; own: Vector2; middle: Vector2; attach: number } | null {
  const parent = model.template.parts.find((item) => item.id === part)?.parent
  const above = model.parts.find((item) => item.id === parent)
  const world = above && model.world.get(above.id)
  const own = model.world.get(part)
  if (!above || !world || !own) return null
  const camera = cameraFor(fit.view)
  const screen = (p: Vector3): Vector2 => {
    const { x, y } = toScreen(fit, camera, p.clone().applyMatrix4(world))
    return new Vector2(x, y)
  }
  const joint = new Vector3().applyMatrix4(own).applyMatrix4(world.clone().invert())
  return {
    root: screen(new Vector3()), end: screen(above.tip), own: screen(joint), middle: screen(new Vector3(0, joint.y, joint.z)),
    attach: joint.dot(above.tip) / Math.max(above.tip.lengthSq(), 1e-9)
  }
}

/** The place values this side cannot drag, because it shows their way as a point. */
export function placeHidden(model: PosedModel, fit: MannequinFit, part: string, placement: Placement): string[] {
  const at = jointPlace(model, fit, part)
  if (!at) return []
  return [
    ...(placement.attach !== null && at.root.distanceTo(at.end) < SHORT_LINE ? ['붙는 자리'] : []),
    ...(placement.across && at.middle.distanceTo(at.own) < NO_SPREAD ? ['벌림'] : [])
  ]
}

/**
 * The round buttons a value is dragged by, placed in a `cells` × `rows` parent. Esc puts the drag back, releasing saves,
 * and the arrow keys pressed while the last edit is being written run after it.
 */
export function HandleButtons({ handles, cells, rows = cells, disabled, onShown }: {
  handles: Handle[]; cells: number; rows?: number; disabled: boolean
  /** The handles on the picture, so the values without one are typed elsewhere. */
  onShown?(ids: string[]): void
}): React.JSX.Element {
  const frames = useDragFrames()
  const shown = handles.map(({ id }) => id).join()
  useLayoutEffect(() => {
    onShown?.(shown.split(','))
    return () => onShown?.([])
  }, [shown])
  const queuedKeys = useRef<{ id: string; key: string }[]>([])
  const active = useRef<{ id: string; drag: Drag; element: HTMLButtonElement; pointer: number; x: number; y: number; scale: number; released?: boolean } | null>(null)
  const finish = (cancel: boolean): void => {
    const current = active.current
    if (!current) return
    const done = (): void => {
      active.current = null
      current.drag.finish(cancel)
      if (current.element.hasPointerCapture(current.pointer)) current.element.releasePointerCapture(current.pointer)
    }
    if (cancel) {
      frames.cancel()
      done()
    } else {
      current.released = true
      frames.finish(done)
    }
  }
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !active.current) return
      event.preventDefault()
      event.stopPropagation()
      finish(true)
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [frames])

  return <>{handles.map((handle) => <button key={handle.id} type="button" data-handle={handle.id}
    className={`bp-handle bp-handle-${handle.id}`} style={{ left: `${100 * handle.point.x / cells}%`, top: `${100 * handle.point.y / rows}%` }}
    aria-disabled={disabled} title={handle.label} aria-label={handle.label}
    ref={(element) => {
      if (!element || disabled || document.activeElement !== element || queuedKeys.current[0]?.id !== handle.id) return
      const next = queuedKeys.current.shift()
      // Drawn at once, so a key pressed right after this one waits its turn too.
      if (next) queueMicrotask(() => { if (element.isConnected && document.activeElement === element) flushSync(() => { handle.key?.(next.key) }) })
    }}
    onBlur={() => { queuedKeys.current = [] }}
    onPointerDown={(e) => {
      if (disabled || e.button !== 0 || active.current) return
      const width = e.currentTarget.parentElement?.clientWidth
      if (!width) return
      const drag = handle.start()
      if (!drag) return
      e.currentTarget.focus()
      e.currentTarget.setPointerCapture(e.pointerId)
      active.current = { id: handle.id, drag, element: e.currentTarget, pointer: e.pointerId, x: e.clientX, y: e.clientY, scale: cells / width }
    }}
    onPointerMove={(e) => {
      const current = active.current
      if (!current || current.released || current.pointer !== e.pointerId) return
      const dx = (e.clientX - current.x) * current.scale, dy = (e.clientY - current.y) * current.scale
      const fine = e.altKey
      if (handle.framed) frames.move(() => current.drag.move(dx, dy, fine) === true)
      else current.drag.move(dx, dy, fine)
    }}
    onPointerUp={(e) => { if (active.current?.pointer === e.pointerId) finish(false) }}
    onPointerCancel={(e) => { if (active.current?.pointer === e.pointerId) finish(true) }}
    onLostPointerCapture={(e) => { if (active.current?.pointer === e.pointerId && !active.current.released) finish(true) }}
    onKeyDown={(e) => {
      if (!handle.key || (!e.key.startsWith('Arrow') && !['Enter', 'Home', 'End'].includes(e.key))) return
      e.preventDefault()
      if (disabled) queuedKeys.current.push({ id: handle.id, key: e.key })
      else handle.key(e.key)
    }}>
    <span aria-hidden="true">{handle.symbol}</span>
  </button>)}</>
}

export function BodyPlanHandles({ model, fit, cells, pose, size, handleSize = size, placement, part, writtenPart, pair, rootPart, restHeight, disabled,
  onStart, onPreview, onLimit, onEnd, onPose, custom, onAdd, onShown }: {
  model: PosedModel; fit: MannequinFit; cells: number; pose: MannequinPose
  size: { length: number; thick: number }; handleSize?: { length: number; thick: number }; placement: Placement | null; part: string; writtenPart: string; pair: boolean; rootPart: boolean; restHeight: number
  disabled: boolean
  onStart(): void
  onPreview(edit: DimensionEdit | null): void
  onLimit(note: string): void
  onEnd(edit: DimensionEdit | null): void
  onPose(pose: MannequinPose | null): void
  custom: MannequinPose | null
  onAdd(way: Reach, pair: boolean, attach: number, length: number): void
  onShown(ids: string[]): void
}): React.JSX.Element | null {
  const [extension, setExtension] = useState<{ from: Vector2; to: Vector2 } | null>(null)
  /** The way 벌림 is dragged and how far its handle stands aside, kept while it is held (at ×0 the joint shows no way). */
  const heldSpread = useRef<{ way: Vector2; aside: number } | null>(null)

  const geo = model.parts.find((item) => item.id === part)
  const matrix = model.world.get(part)
  if (!geo || !matrix) return null
  const camera = cameraFor(fit.view)
  const screen = (p: Vector3): Vector2 => {
    const { x, y } = toScreen(fit, camera, p.clone().applyMatrix4(matrix))
    return new Vector2(x, y)
  }
  const joint = screen(new Vector3())
  const tip = screen(geo.tip)
  const along = tip.clone().sub(joint)
  const side = along.lengthSq() > 1 ? new Vector2(-along.y, along.x).normalize() : new Vector2(1, 0)
  const first = geo.prims.find((p) => !p.mark)
  const prim = first && straightPrim(first)
  const bent = (p: Vector3): Vector2 => screen(geo.bend ? bendPoint(geo.bend, p) : p)
  const handles: Handle[] = []
  const makeEdit = (kind: Dimension, n: number): DimensionEdit => kind === 'depth'
    ? { type: 'place', part: writtenPart, depth: n }
    : { type: 'size', part: writtenPart, ...size, [kind]: n, axis: kind }
  const dimension = (kind: Dimension, point: Vector2, axis: Vector2, label: string, symbol: string): void => {
    const old = kind === 'depth' ? 1 : handleSize[kind]
    const length = axis.length()
    if (length < 0.01) return
    const direction = axis.normalize()
    handles.push({
      id: kind, point, symbol, label: `${label} 끌기`,
      start: () => {
        let next = old
        onStart()
        return {
          move(dx, dy) {
            const wanted = old * (1 + (dx * direction.x + dy * direction.y) / Math.max(3, length))
            next = limit(Math.round(wanted * 100) / 100, ...SIZE_RANGE)
            onPreview(next === old ? null : makeEdit(kind, next))
            onLimit(wanted < SIZE_RANGE[0] || wanted > SIZE_RANGE[1] ? `${label} ×${next} 한계` : `${label} ×${next}`)
          },
          finish(cancel) {
            if (cancel) onLimit('')
            onEnd(cancel || next === old ? null : makeEdit(kind, next))
          }
        }
      },
      key: (key) => {
        const next = key === 'Home' ? SIZE_RANGE[0] : key === 'End' ? SIZE_RANGE[1]
          : ['ArrowLeft', 'ArrowDown'].includes(key) ? old - 0.05
            : ['ArrowUp', 'ArrowRight'].includes(key) ? old + 0.05 : null
        if (next === null) return false
        const value = limit(Math.round(next * 100) / 100, ...SIZE_RANGE)
        if (value !== old) onEnd(makeEdit(kind, value))
        onLimit(`${label} ×${value}${value === SIZE_RANGE[0] || value === SIZE_RANGE[1] ? ' 한계' : ''}`)
        return true
      }
    })
  }
  dimension('length', tip, along.clone(), '길이', '↕')
  if (prim) {
    const middle = prim.kind === 'flat' ? prim.points.reduce((sum, point) => sum.add(point), new Vector3()).divideScalar(prim.points.length)
      : 'center' in prim ? prim.center : prim.a.clone().lerp(prim.b, 0.5)
    const center = bent(middle)
    const half = prim.kind === 'box' ? prim.half : null
    const radius = 'r' in prim ? prim.r * fit.scale : prim.kind === 'flat' ? prim.thick * fit.scale / 2
      : half ? (['x', 'y', 'z'] as const).reduce((distance, key) => {
        const vector = new Vector3()
        vector[key] = half[key]
        return distance + Math.abs(bent(middle.clone().add(vector)).sub(center).dot(side))
      }, 0) : 0
    const edge = side.clone().multiplyScalar(radius)
    dimension('thick', center.clone().add(edge), edge, '굵기', '↔')
    if (half) {
      const axis = acrossAxis(geo.tip.toArray())
      const vector = new Vector3()
      vector[axis] = half[axis]
      const face = bent(middle.clone().add(vector))
      if (face.clone().sub(center).dot(side) > 0) {
        vector.negate()
        face.copy(bent(middle.clone().add(vector)))
      }
      dimension('depth', face, face.clone().sub(center), '폭', '◇')
    }
  }
  const place = placement ? jointPlace(model, fit, part) : null
  const line = place && placement?.attach != null && place.root.distanceTo(place.end) >= SHORT_LINE ? place : null
  const spread = ((): { from: Vector2; to: Vector2; way: Vector2; aside: number; gain: number } | null => {
    if (!place || !placement?.across) return null
    const out = place.own.clone().sub(place.middle)
    const width = out.length()
    const way = heldSpread.current?.way ?? (width < NO_SPREAD ? null : out.divideScalar(width))
    if (!way) return null
    const at = (aside: number): Vector2 => place.middle.clone().addScaledVector(way, Math.max(width, APART) + aside)
    // It stands further out while it would cover another handle (a parent reaching sideways puts 붙는 자리 on the same point).
    const others = [...handles.map(({ point }) => new Vector2(point.x, point.y)), ...(line ? [line.root.clone().lerp(line.end, line.attach)] : [])]
    let aside = heldSpread.current?.aside ?? 0
    if (!heldSpread.current) while (others.some((point) => at(aside).distanceTo(point) < COVERS)) aside += APART
    return { from: place.middle, to: at(aside), way, aside, gain: Math.max(width, 3) }
  })()
  if (line) {
    const old = placement!.attach!
    const way = line.end.clone().sub(line.root)
    const say = (n: number, wanted: number): void => onLimit(`붙는 자리 ${n}${wanted < 0 || wanted > 1 ? ' 한계' : ''}`)
    handles.push({
      id: 'attach', point: line.root.clone().addScaledVector(way, line.attach), symbol: '', label: '붙는 자리 끌기', framed: true,
      start: () => {
        let next = old
        onStart()
        return {
          move(dx, dy, fine) {
            const wanted = old + (dx * way.x + dy * way.y) / way.lengthSq()
            next = dx || dy ? limit(snap(wanted, 0.05, fine), 0, 1) : old
            onPreview(next === old ? null : { type: 'place', part: writtenPart, attach: next })
            say(next, wanted)
          },
          finish(cancel) {
            if (cancel) onLimit('')
            onEnd(cancel || next === old ? null : { type: 'place', part: writtenPart, attach: next })
          }
        }
      },
      key: (key) => {
        const wanted = key === 'Home' ? 0 : key === 'End' ? 1
          : ['ArrowLeft', 'ArrowDown'].includes(key) ? old - 0.05 : ['ArrowUp', 'ArrowRight'].includes(key) ? old + 0.05 : null
        if (wanted === null) return false
        const next = limit(snap(wanted, 0.05), 0, 1)
        if (next !== old) onEnd({ type: 'place', part: writtenPart, attach: next })
        say(next, wanted)
        return true
      }
    })
  }
  if (spread) {
    const { way, aside, gain } = spread
    const say = (n: number, wanted: number): void => onLimit(`벌림 ×${n}${wanted < 0 || wanted > 2 ? ' 한계' : ''}`)
    handles.push({
      id: 'across', point: spread.to, symbol: '', label: '벌림 끌기', framed: true,
      start: () => {
        let next = 1
        heldSpread.current = { way, aside }
        onStart()
        return {
          move(dx, dy, fine) {
            const wanted = 1 + (dx * way.x + dy * way.y) / gain
            next = limit(snap(wanted, 0.05, fine), 0, 2)
            onPreview(next === 1 ? null : { type: 'place', part: writtenPart, across: next })
            say(next, wanted)
          },
          finish(cancel) {
            heldSpread.current = null
            if (cancel) onLimit('')
            onEnd(cancel || next === 1 ? null : { type: 'place', part: writtenPart, across: next })
          }
        }
      },
      key: (key) => {
        const next = ['ArrowLeft', 'ArrowDown'].includes(key) ? 0.95 : ['ArrowUp', 'ArrowRight'].includes(key) ? 1.05 : null
        if (next === null) return false
        onEnd({ type: 'place', part: writtenPart, across: next })
        onLimit(`벌림 ×${next}`)
        return true
      }
    })
  }
  const add = (point: Vector2, id: string, lateral: boolean): void => {
    const label = lateral ? '옆 관절에 좌우 부위 더하기' : '관절에 부위 더하기'
    const attach = lateral ? 0.55 : rootPart ? 0 : 1
    const axes = (Object.entries(WAY) as [Reach, [number, number, number]][])
      .map(([way, [x, y, z]]) => ({ way, axis: screen(new Vector3(part === writtenPart ? x : -x, y, z)).sub(joint) }))
      .filter(({ axis }) => axis.length() >= fit.scale / 3)
    const out = axes.find(({ way }) => way === 'out')
    const directions = !pair && out ? [...axes, { way: 'out' as const, axis: out.axis.clone().negate() }] : axes
    const direction = (delta: Vector2): (typeof directions)[number] | null => {
      const toward = delta.clone().normalize()
      let best: (typeof directions)[number] | null = null
      let score = 0.5
      for (const entry of directions) {
        const dot = entry.axis.dot(toward) / entry.axis.length()
        if (dot >= score) { best = entry; score = dot }
      }
      return best
    }
    const sideOffset = prim?.kind === 'box' ? prim.half.x : prim && 'r' in prim ? prim.r : 0
    // Keep the add handle usable when this view projects the joint and tip close together.
    while (handles.some((handle) => point.distanceTo(handle.point) < 4.5)) point = point.clone().addScaledVector(side, -5)
    handles.push({
      id, point, label, symbol: '+',
      start: () => {
        let result: { way: Reach; length: number } | null = null
        onStart()
        return {
          move(dx, dy) {
            const delta = new Vector2(dx, dy)
            if (delta.length() < 2) { result = null; setExtension(null); onLimit(''); return }
            const closest = direction(delta)
            if (!closest) {
              result = null
              setExtension(null)
              onLimit('이쪽으로는 붙일 수 없음')
              return
            }
            const length = limit(delta.length() / closest.axis.length() * restHeight, 0.0001, 5)
            result = { way: closest.way, length }
            const addPair = pair || lateral || closest.way === 'out'
            const anchor = geo.tip.clone().multiplyScalar(attach)
            if (addPair && !pair) anchor.x += sideOffset * (closest.way === 'out' && closest.axis !== out?.axis ? -1 : 1)
            const from = screen(anchor)
            const to = from.clone().addScaledVector(closest.axis, length / restHeight)
            setExtension({ from, to })
            onLimit(`${REACH_WORDS[result.way]} · ${addPair ? '좌우 짝' : '부위 하나'} · 길이 ${Number(length.toFixed(3))}`)
          },
          finish(cancel) {
            onEnd(null)
            setExtension(null)
            if (cancel || result) onLimit('')
            if (result && !cancel) onAdd(result.way, pair || lateral || result.way === 'out', attach, result.length)
          }
        }
      },
      key: (key) => {
        const vector = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key]
        if (!vector && key !== 'Enter') return false
        const way = vector ? direction(new Vector2(vector[0], vector[1]))?.way : lateral ? 'out' : 'down'
        if (!way) { onLimit('이쪽으로는 붙일 수 없음'); return true }
        onAdd(way, pair || lateral || way === 'out', attach, 0.3)
        return true
      }
    })
  }
  add(rootPart ? joint : tip.clone().addScaledVector(side, -5), 'add', false)
  if (!pair && prim) {
    const edge = 'r' in prim ? prim.r : prim.kind === 'box' ? prim.half.x : Math.max(...prim.points.map((point) => Math.abs(point.x)))
    if (edge > 0.01) add(screen(geo.tip.clone().multiplyScalar(0.55).add(new Vector3(edge, 0, 0))).addScaledVector(side, 4), 'pair', true)
  }
  if (reachParts(model.template, { part, at: 'tip' }).some((p) => p.angles.some(({ name }) => name !== 'spin'))) {
    handles.push({
      id: 'pose', point: tip.clone().addScaledVector(side, 5), label: '시험 자세 끝 끌기', symbol: '✥', framed: true,
      start: () => {
        const reach = createMannequinReach(fit, pose, { part, at: 'tip' })
        if (!reach) return null
        onStart()
        return {
          move(dx, dy) {
            const aim = reach.step(reach.origin.clone().addScaledVector(camera.r, dx / fit.scale).addScaledVector(camera.u, -dy / fit.scale))
            onPose(aim.pose)
            onLimit(aim.stopped ? '관절 범위 끝' : '')
            return aim.settling
          },
          finish(cancel) {
            if (cancel) { onPose(custom); onLimit('') }
            onEnd(null)
          }
        }
      }
    })
  }
  return <div className="bp-handles">
    {line || spread ? <svg className="bp-place" viewBox={`0 0 ${cells} ${cells}`} aria-hidden="true">
      {line ? <line x1={line.root.x} y1={line.root.y} x2={line.end.x} y2={line.end.y} /> : null}
      {spread ? <line className="bp-place-spread" x1={spread.from.x} y1={spread.from.y} x2={spread.to.x} y2={spread.to.y} /> : null}
    </svg> : null}
    {extension ? <svg className="bp-extension" viewBox={`0 0 ${cells} ${cells}`} aria-hidden="true">
      <line x1={extension.from.x} y1={extension.from.y} x2={extension.to.x} y2={extension.to.y} />
      <circle cx={extension.to.x} cy={extension.to.y} r={1.4} />
    </svg> : null}
    <HandleButtons handles={handles} cells={cells} disabled={disabled} onShown={onShown} />
  </div>
}
