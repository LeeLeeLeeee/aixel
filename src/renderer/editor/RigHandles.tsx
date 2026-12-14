import { useLayoutEffect, useRef, useState } from 'react'
import type { EditorAction, EditorRig, EditorRigJoint, EditorRigPart } from '../../shared/editor'
import { canvasPoint, POSE_CHANGE_TINT, tintedCanvas } from './Canvas'
import { cellsCanvas } from './paint'
import './rigMarks.css'

type Point = { x: number; y: number }
type Drag = { kind: 'anchor' | 'pivot'; before: Point; current: Point; offset: Point } | { kind: 'turn'; start: number; before: number; current: number }

interface Props {
  rig: EditorRig
  part: EditorRigPart
  frameId: string
  bone: string | null
  width: number
  height: number
  zoom: number
  flip: boolean
  reference?: boolean
  drawnTurnOpacity?: number
  /** W70b 붙는 점 하나로: the pivot shares the anchor's cell and was not split, so one 붙는 점 handle moves both. */
  joined: boolean
  act: (action: EditorAction, settled?: () => void) => void
  onNote: (text: string) => void
}

/** Point and turn handles sit above the ordinary canvas hit area. */
export function RigHandles(props: Props): React.JSX.Element {
  const { rig, part, zoom, flip, drawnTurnOpacity } = props
  const previewDrawnTurn = drawnTurnOpacity !== undefined
  const ref = useRef<HTMLDivElement>(null)
  const ghost = useRef<HTMLCanvasElement>(null)
  const drag = useRef<Drag | null>(null)
  const savingTurn = useRef(false)
  const [preview, setPreview] = useState<Drag | null>(null)
  const width = props.width * zoom, height = props.height * zoom
  const pixel = (p: Point): Point => ({ x: (flip ? props.width - 1 - p.x : p.x) * zoom + zoom / 2, y: p.y * zoom + zoom / 2 })
  const chosen = part.turnBones.find((item) => item.id === props.bone) ?? part.turnBones[0]
  const pivot = pixel(chosen?.pivot ?? part.pivot)
  const bone = chosen?.id ?? null
  const turnWhy = !bone ? '이 부위를 돌릴 관절이 없습니다' : chosen?.disabledWhy ?? rig.rebuildWhy
  const startAngle = bone ? rig.pose?.rot[bone] ?? 0 : 0

  useLayoutEffect(() => {
    const ctx = ghost.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, props.width, props.height)
    ctx.save()
    if (flip) { ctx.translate(props.width, 0); ctx.scale(-1, 1) }
    const image = previewDrawnTurn ? tintedCanvas(props.width, props.height, part.cells, POSE_CHANGE_TINT)
      : cellsCanvas(props.width, props.height, part.cells)
    ctx.drawImage(image, 0, 0)
    ctx.restore()
  }, [props.width, props.height, part.cells, flip, preview?.kind, previewDrawnTurn])

  const cellAt = (e: React.PointerEvent, offset: Point): Point => {
    const rect = ref.current!.getBoundingClientRect()
    const rawX = Math.floor((e.clientX - rect.left - offset.x) / zoom)
    const rawY = Math.floor((e.clientY - rect.top - offset.y) / zoom)
    const x = Math.max(0, Math.min(props.width - 1, flip ? props.width - 1 - rawX : rawX))
    const y = Math.max(0, Math.min(props.height - 1, rawY))
    if (rawX < 0 || rawY < 0 || rawX >= props.width || rawY >= props.height) props.onNote('점은 그림 밖으로 옮길 수 없어 가장자리에서 멈춥니다')
    return { x, y }
  }
  const angleAt = (e: React.PointerEvent): number => {
    const rect = ref.current!.getBoundingClientRect()
    return Math.atan2(e.clientY - rect.top - pivot.y, e.clientX - rect.left - pivot.x) * 180 / Math.PI
  }
  const downPoint = (e: React.PointerEvent<HTMLButtonElement>, kind: 'anchor' | 'pivot'): void => {
    if (savingTurn.current) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const rect = ref.current!.getBoundingClientRect()
    const p = pixel(part[kind])
    const offset = { x: e.clientX - rect.left - p.x, y: e.clientY - rect.top - p.y }
    drag.current = { kind, before: part[kind], current: part[kind], offset }
    setPreview(drag.current)
  }
  const downTurn = (e: React.PointerEvent<HTMLButtonElement>): void => {
    if (turnWhy || savingTurn.current) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { kind: 'turn', start: angleAt(e), before: startAngle, current: startAngle }
    setPreview(drag.current)
  }
  const move = (e: React.PointerEvent<HTMLButtonElement>): void => {
    const now = drag.current
    if (!now) return
    if (now.kind !== 'turn') {
      drag.current = { ...now, current: cellAt(e, now.offset) }
    } else {
      let delta = angleAt(e) - now.start
      if (delta > 180) delta -= 360
      if (delta < -180) delta += 360
      const step = e.shiftKey ? 15 : 1
      const raw = Math.round((now.before + delta * (flip ? 1 : -1)) / step) * step
      if (raw < -180 || raw > 180) props.onNote('각도는 −180°에서 180° 사이에서 멈춥니다')
      drag.current = { ...now, current: Math.max(-180, Math.min(180, raw)) }
    }
    setPreview(drag.current)
  }
  const up = (): void => {
    const now = drag.current
    drag.current = null
    if (!now) return
    if (now.kind !== 'turn') {
      setPreview(null)
      if (now.before.x !== now.current.x || now.before.y !== now.current.y) props.act({ type: 'rigPoint', partId: part.id, which: props.joined ? 'both' : now.kind, before: now.before, after: now.current })
      return
    }
    if (!bone || now.current === now.before) {
      setPreview(null)
      return
    }
    const rot = { ...(rig.pose?.rot ?? {}), [bone]: now.current }
    if (rot[bone] === 0) delete rot[bone]
    const action = { type: 'rigPose', frameId: props.frameId, rot } as const
    if (!previewDrawnTurn) {
      setPreview(null)
      props.act(action)
      return
    }
    savingTurn.current = true
    props.act(action, () => {
      savingTurn.current = false
      setPreview(null)
    })
  }
  const pointButton = (kind: 'anchor' | 'pivot', offset: number): React.JSX.Element => {
    const value = preview?.kind === kind ? preview.current : part[kind]
    const p = pixel(value)
    const label = kind === 'anchor' ? '붙는 점' : '도는 점'
    const title = props.joined ? '붙는 점 · 도는 점도 같은 칸이라 끌면 함께 옮깁니다' : `${label} · 그림의 칸으로 끌기`
    return <>
      <button type="button" className={`ed-rig-handle ed-rig-handle-${kind}`} aria-label={`${part.name} ${label} 끌기`} title={title} style={{ left: p.x + offset, top: p.y }}
        onPointerDown={(e) => downPoint(e, kind)} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; setPreview(null) }} />
      {props.reference ? <span aria-hidden="true" className={`ed-joint-name ed-ref-name-${kind}`} style={{ left: p.x + offset, top: p.y }}>{label}</span> : null}
    </>
  }
  const turnX = Math.max(10, Math.min(width - 10, pivot.x + Math.max(25, zoom * 2)))
  const turnY = Math.max(10, Math.min(height - 10, pivot.y - Math.max(25, zoom * 2)))
  const degrees = preview?.kind === 'turn' ? preview.current - preview.before : 0
  const turnGhost = preview?.kind === 'turn' ? <canvas ref={ghost} aria-hidden="true" width={props.width} height={props.height}
    className="ed-rig-turn-ghost" style={{ width, height, opacity: drawnTurnOpacity, transformOrigin: `${pivot.x}px ${pivot.y}px`, transform: `rotate(${flip ? degrees : -degrees}deg)` }} /> : null
  return <div ref={ref} className="ed-rig-handles" aria-label="부위 손잡이">
    {props.joined ? pointButton('anchor', 0) : <>{pointButton('anchor', -7)}{pointButton('pivot', 7)}</>}
    {!props.reference && rig.stage === 'motion' && part.placed ? <>
      {previewDrawnTurn && turnGhost ? <div className="ed-rig-turn-clip">{turnGhost}</div> : turnGhost}
      <span className="ed-rig-turn-line" style={{ left: pivot.x, top: pivot.y, width: Math.hypot(turnX - pivot.x, turnY - pivot.y), transform: `rotate(${Math.atan2(turnY - pivot.y, turnX - pivot.x)}rad)` }} />
      <button type="button" className="ed-rig-handle ed-rig-handle-turn" aria-label={`${part.name} ${bone ?? ''} 회전 손잡이`} title={turnWhy ?? '도는 점을 중심으로 끌어 돌리기 · Shift는 15°'} disabled={turnWhy !== null} style={{ left: turnX, top: turnY }}
        onPointerDown={downTurn} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; setPreview(null) }}>↻</button>
      <span className="ed-rig-turn-label" style={{ left: turnX, top: turnY + 11 }}>{turnWhy ?? `${preview?.kind === 'turn' ? preview.current : startAngle}° · Shift 15°`}</span>
    </> : null}
  </div>
}

type JointGeometry = { width: number; zoom: number; flip: boolean }

function jointPixel(point: Point, { width, zoom, flip }: JointGeometry): Point {
  const x = flip ? width - 1 - point.x : point.x
  return { x: (x + 0.5) * zoom, y: (point.y + 0.5) * zoom }
}

export function jointIndexAt(joints: readonly EditorRigJoint[], pointer: Point, geometry: JointGeometry, focusedJointId?: string): number | null {
  let best: number | null = null
  let focused = false
  let reach = Math.max(10, geometry.zoom * 2)
  for (const [index, joint] of joints.entries()) {
    const { x, y } = jointPixel(joint, geometry)
    const distance = Math.hypot(x - pointer.x, y - pointer.y)
    if (distance > reach || (distance === reach && focused)) continue
    // At the same distance, prefer the focused pivot, then the point drawn last.
    best = index
    focused = joint.kind === 'pivot' && joint.name === focusedJointId
    reach = distance
  }
  return best
}

/**
 * U5: the 관절 단계 skeleton under the joint dots: a bone line from each point to the pivot it hangs from, and the
 * joint's name (「왼 무릎」) by the point nearest the mouse. It takes no clicks: the joint tool drags through the canvas.
 */
export function JointBones(props: { joints: EditorRigJoint[]; drag: { kind: EditorRigJoint['kind']; name: string; x: number; y: number } | null; focusedJointId?: string; width: number; height: number; zoom: number; flip: boolean }): React.JSX.Element {
  const { width, zoom, flip, focusedJointId } = props
  const ref = useRef<HTMLDivElement>(null)
  const pointer = useRef<{ clientX: number; clientY: number } | null>(null)
  const [near, setNear] = useState<number | null>(null)
  const joints = props.joints.map((j) => (props.drag && props.drag.kind === j.kind && props.drag.name === j.name ? { ...j, x: props.drag.x, y: props.drag.y } : j))
  const px = (j: Point): Point => jointPixel(j, props)

  useLayoutEffect(() => {
    const hit = ref.current?.parentElement?.querySelector<HTMLDivElement>('.ed-hit')
    if (!hit) return
    const update = (): void => {
      const last = pointer.current
      setNear(last ? jointIndexAt(props.joints, canvasPoint(last, hit), { width, zoom, flip }, focusedJointId) : null)
    }
    const move = (e: PointerEvent): void => {
      pointer.current = { clientX: e.clientX, clientY: e.clientY }
      update()
    }
    const leave = (): void => {
      pointer.current = null
      setNear(null)
    }
    update()
    hit.addEventListener('pointermove', move)
    hit.addEventListener('pointerleave', leave)
    return () => { hit.removeEventListener('pointermove', move); hit.removeEventListener('pointerleave', leave) }
  }, [props.joints, width, zoom, flip, focusedJointId])

  const pivots = new Map(joints.filter((j) => j.kind === 'pivot').map((j) => [j.name, px(j)]))
  const gap = 5
  const lines = joints.flatMap((j, i) => {
    const a = j.from ? pivots.get(j.from) : undefined
    if (!a) return []
    const b = px(j)
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (length <= gap * 2) return []
    const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length
    return [<line key={i} x1={a.x + ux * gap} y1={a.y + uy * gap} x2={b.x - ux * gap} y2={b.y - uy * gap} />]
  })
  const shown = props.drag ? null : near !== null ? joints[near] : null
  const at = shown && (shown.kind !== 'pivot' || shown.name !== focusedJointId) ? px(shown) : null
  return (
    <div ref={ref} className="ed-joint-bones">
      <svg width={props.width * zoom} height={props.height * zoom} aria-hidden="true">
        <g className="ed-joint-outline">{lines}</g>
        <g className="ed-joint-stroke">{lines}</g>
      </svg>
      {shown && at ? <span className="ed-joint-name" role="status" style={{ left: at.x + 10, top: at.y - 22 }}>{shown.label}</span> : null}
    </div>
  )
}
