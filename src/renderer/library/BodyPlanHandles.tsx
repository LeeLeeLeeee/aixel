import { useEffect, useRef, useState } from 'react'
import { Vector2, Vector3 } from 'three'
import { SIZE_RANGE } from '../../shared/bodyPlan'
import { acrossAxis, REACH_WORDS, WAY, type Reach } from '../../shared/bodyPlanEdit'
import type { Expr, MannequinFit, MannequinPose, PartBuild } from '../../shared/mannequin'
import type { BodyPlanEdit } from '../../shared/mannequinLibrary'
import { cameraFor, toScreen, type PosedModel } from '../../shared/mannequinModel'
import { useDragFrames } from '../mannequin/useDragFrames'
import { createMannequinReach, reachParts } from '../../shared/mannequinReach'

export type DimensionEdit = Extract<BodyPlanEdit, { type: 'size' | 'place' }>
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
  move(dx: number, dy: number): boolean | void
  finish(cancel: boolean): void
}
interface Handle {
  id: string
  point: Point
  symbol: string
  label: string
  start(): Drag | null
  key?(key: string): boolean
}

const limit = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n))

export function BodyPlanHandles({ model, fit, cells, pose, size, handleSize = size, part, writtenPart, pair, rootPart, restHeight, disabled,
  onStart, onPreview, onLimit, onEnd, onPose, custom, onAdd }: {
  model: PosedModel; fit: MannequinFit; cells: number; pose: MannequinPose
  size: { length: number; thick: number }; handleSize?: { length: number; thick: number }; part: string; writtenPart: string; pair: boolean; rootPart: boolean; restHeight: number
  disabled: boolean
  onStart(): void
  onPreview(edit: DimensionEdit | null): void
  onLimit(note: string): void
  onEnd(edit: DimensionEdit | null): void
  onPose(pose: MannequinPose | null): void
  custom: MannequinPose | null
  onAdd(way: Reach, pair: boolean, attach: number, length: number): void
}): React.JSX.Element | null {
  const frames = useDragFrames()
  const [extension, setExtension] = useState<{ from: Vector2; to: Vector2 } | null>(null)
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
  const prim = geo.prims.find((p) => !p.mark)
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
    const center = screen(middle)
    const half = prim.kind === 'box' ? prim.half : null
    const radius = 'r' in prim ? prim.r * fit.scale : prim.kind === 'flat' ? prim.thick * fit.scale / 2
      : half ? (['x', 'y', 'z'] as const).reduce((distance, key) => {
        const vector = new Vector3()
        vector[key] = half[key]
        return distance + Math.abs(screen(middle.clone().add(vector)).sub(center).dot(side))
      }, 0) : 0
    const edge = side.clone().multiplyScalar(radius)
    dimension('thick', center.clone().add(edge), edge, '굵기', '↔')
    if (half) {
      const axis = acrossAxis(geo.tip.toArray())
      const vector = new Vector3()
      vector[axis] = half[axis]
      const face = screen(middle.clone().add(vector))
      if (face.clone().sub(center).dot(side) > 0) {
        vector.negate()
        face.copy(screen(middle.clone().add(vector)))
      }
      dimension('depth', face, face.clone().sub(center), '폭', '◇')
    }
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
      id: 'pose', point: tip.clone().addScaledVector(side, 5), label: '시험 자세 끝 끌기', symbol: '✥',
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
    {extension ? <svg className="bp-extension" viewBox={`0 0 ${cells} ${cells}`} aria-hidden="true">
      <line x1={extension.from.x} y1={extension.from.y} x2={extension.to.x} y2={extension.to.y} />
      <circle cx={extension.to.x} cy={extension.to.y} r={1.4} />
    </svg> : null}
    {handles.map((handle) => <button key={handle.id} type="button"
    className={`bp-handle bp-handle-${handle.id}`} style={{ left: `${100 * handle.point.x / cells}%`, top: `${100 * handle.point.y / cells}%` }}
    aria-disabled={disabled} title={handle.label} aria-label={handle.label}
    ref={(element) => {
      if (!element || disabled || document.activeElement !== element || queuedKeys.current[0]?.id !== handle.id) return
      const next = queuedKeys.current.shift()
      if (next) queueMicrotask(() => { if (element.isConnected && document.activeElement === element) handle.key?.(next.key) })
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
      if (current.id === 'pose') frames.move(() => current.drag.move(dx, dy) === true)
      else current.drag.move(dx, dy)
    }}
    onPointerUp={(e) => { if (active.current?.pointer === e.pointerId) finish(false) }}
    onPointerCancel={(e) => { if (active.current?.pointer === e.pointerId) finish(true) }}
    onLostPointerCapture={(e) => { if (active.current?.pointer === e.pointerId && !active.current.released) finish(true) }}
    onKeyDown={(e) => {
      if (!handle.key || (!e.key.startsWith('Arrow') && e.key !== 'Enter')) return
      e.preventDefault()
      if (disabled) queuedKeys.current.push({ id: handle.id, key: e.key })
      else handle.key(e.key)
    }}>
    <span aria-hidden="true">{handle.symbol}</span>
  </button>)}</div>
}
