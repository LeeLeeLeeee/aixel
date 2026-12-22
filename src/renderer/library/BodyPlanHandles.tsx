import { useEffect, useRef } from 'react'
import { Vector2, Vector3 } from 'three'
import { SIZE_RANGE } from '../../shared/bodyPlan'
import { acrossAxis, REACH_WORDS, WAY, type Reach } from '../../shared/bodyPlanEdit'
import type { Expr, MannequinFit, MannequinPose, PartBuild } from '../../shared/mannequin'
import type { BodyPlanEdit } from '../../shared/mannequinLibrary'
import { cameraFor, exprValue, toScreen, type PosedModel } from '../../shared/mannequinModel'
import { createMannequinReach, reachParts } from '../../shared/mannequinReach'

export type DimensionEdit = Extract<BodyPlanEdit, { type: 'size' | 'place' }>
type Dimension = 'length' | 'thick' | 'depth'

export function partBindings(document: Record<string, unknown>, id: string): Record<Dimension, Set<string>> {
  const part = (document.parts as (PartBuild & { id: string })[]).find((entry) => entry.id === id)
  const length = new Set<string>(), thick = new Set<string>(), depth = new Set<string>()
  const add = (keys: Set<string>, ...values: Expr[]): void => {
    for (const value of values) if (typeof value === 'object') {
      Object.keys(value).forEach((key) => { if (key !== '1' && value[key]) keys.add(key) })
    }
  }
  if (part) {
    add(length, ...Object.values(part.tip))
    const values = Object.fromEntries((document.body as { id: string; value: number }[]).map(({ id, value }) => [id, value]))
    const tip = [part.tip.x, part.tip.y, part.tip.z].map((value) => exprValue(value, values))
    const axis = acrossAxis(tip)
    const lengthAxis = (['x', 'y', 'z'] as const).reduce((best, key, i, axes) =>
      Math.abs(tip[i]) > Math.abs(tip[axes.indexOf(best)]) ? key : best, 'y')
    for (const shape of part.shapes) {
      if ('mark' in shape && shape.mark) continue
      if (shape.kind === 'box') {
        add(depth, shape.size[axis])
        add(thick, ...(['x', 'y', 'z'] as const).filter((key) => key !== lengthAxis).map((key) => shape.size[key]))
      } else if (shape.kind === 'flat') {
        add(thick, shape.thick)
        add(depth, ...shape.points.map((point) => point[axis]))
      } else add(thick, shape.r)
    }
  }
  return { length, thick, depth }
}

interface Point { x: number; y: number }
interface Drag {
  move(dx: number, dy: number): void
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

export function BodyPlanHandles({ model, fit, cells, pose, size, part, pair, bindings, disabled,
  onStart, onPreview, onLimit, onEnd, onPose, custom, onAdd }: {
  model: PosedModel; fit: MannequinFit; cells: number; pose: MannequinPose
  size: { length: number; thick: number }; part: string; pair: boolean; bindings: ReturnType<typeof partBindings> | null
  disabled: boolean
  onStart(): void
  onPreview(edit: DimensionEdit | null): void
  onLimit(note: string): void
  onEnd(edit: DimensionEdit | null): void
  onPose(pose: MannequinPose | null): void
  custom: MannequinPose | null
  onAdd(way: Reach, pair: boolean, attach: number, length: number): void
}): React.JSX.Element | null {
  const active = useRef<{ drag: Drag; element: HTMLButtonElement; pointer: number; x: number; y: number; scale: number } | null>(null)
  const finish = (cancel: boolean): void => {
    const current = active.current
    if (!current) return
    active.current = null
    current.drag.finish(cancel)
    if (current.element.hasPointerCapture(current.pointer)) current.element.releasePointerCapture(current.pointer)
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
  }, [])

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
    ? { type: 'place', part, depth: n }
    : { type: 'size', part, ...size, [kind]: n }
  const dimension = (kind: Dimension, point: Vector2, axis: Vector2, label: string, symbol: string): void => {
    const old = kind === 'depth' ? 1 : size[kind]
    const length = axis.length()
    if (length < 0.01 || bindings?.[kind].size) return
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
    const attach = lateral ? 0.55 : pair ? 1 : 0
    const directions = (Object.entries(WAY) as [Reach, [number, number, number]][])
      .map(([way, vector]) => ({ way, axis: screen(new Vector3(...vector)).sub(joint) }))
      .filter(({ axis }) => axis.length() > 0.1)
    if (!pair) {
      const out = directions.find(({ way }) => way === 'out')
      if (out) directions.push({ way: 'out', axis: out.axis.clone().negate() })
    }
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
            if (delta.length() < 2) { result = null; onLimit(''); return }
            const closest = directions.reduce((best, curr) =>
              curr.axis.clone().normalize().dot(delta) > best.axis.clone().normalize().dot(delta) ? curr : best)
            result = { way: closest.way, length: limit(Math.round(delta.length() / closest.axis.length() * 100) / 100, 0.1, 1.5) }
            onLimit(`${REACH_WORDS[result.way]} · ${pair || lateral || result.way === 'out' ? '좌우 짝' : '부위 하나'}`)
          },
          finish(cancel) {
            onEnd(null)
            onLimit('')
            if (result && !cancel) onAdd(result.way, pair || lateral || result.way === 'out', attach, result.length)
          }
        }
      },
      key: (key) => {
        const way = { ArrowLeft: 'out', ArrowRight: 'out', ArrowUp: 'up', ArrowDown: 'down', Enter: lateral ? 'out' : 'down' }[key] as Reach | undefined
        if (!way) return false
        onAdd(way, pair || lateral || way === 'out', attach, 0.3)
        return true
      }
    })
  }
  add(pair ? tip.clone().addScaledVector(side, -5) : joint, 'add', false)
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
            const aim = reach.aim(reach.origin.clone().addScaledVector(camera.r, dx / fit.scale).addScaledVector(camera.u, -dy / fit.scale))
            onPose(aim.pose)
            onLimit(aim.stopped ? '관절 범위 끝' : '')
          },
          finish(cancel) {
            if (cancel) { onPose(custom); onLimit('') }
            onEnd(null)
          }
        }
      }
    })
  }
  return <div className="bp-handles">{handles.map((handle) => <button key={handle.id} type="button"
    className={`bp-handle bp-handle-${handle.id}`} style={{ left: `${100 * handle.point.x / cells}%`, top: `${100 * handle.point.y / cells}%` }}
    disabled={disabled} title={handle.label} aria-label={handle.label}
    onPointerDown={(e) => {
      if (e.button !== 0 || active.current) return
      const drag = handle.start()
      const width = e.currentTarget.parentElement?.clientWidth
      if (!drag || !width) return
      e.currentTarget.focus()
      e.currentTarget.setPointerCapture(e.pointerId)
      active.current = { drag, element: e.currentTarget, pointer: e.pointerId, x: e.clientX, y: e.clientY, scale: cells / width }
    }}
    onPointerMove={(e) => {
      const current = active.current
      if (current?.pointer === e.pointerId) current.drag.move((e.clientX - current.x) * current.scale, (e.clientY - current.y) * current.scale)
    }}
    onPointerUp={(e) => { if (active.current?.pointer === e.pointerId) finish(false) }}
    onLostPointerCapture={(e) => { if (active.current?.pointer === e.pointerId) finish(true) }}
    onKeyDown={(e) => { if (handle.key?.(e.key)) e.preventDefault() }}>
    <span aria-hidden="true">{handle.symbol}</span>
  </button>)}</div>
}
