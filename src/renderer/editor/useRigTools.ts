import { useEffect, useMemo, useRef, useState } from 'react'
import { roundHalfEven } from '../../core/methods/pixel/rigSolve'
import { rightName } from '../../shared/bodyPlan'
import type { Point } from '../../core/methods/pixel/tools'
import type { EditorAction, EditorRigJoint, EditorRigPart, EditorView } from '../../shared/editor'
import { cellInGuideSpans, guideSpans, type GuideChoice, type GuideGroup, type GuideShape } from '../../shared/partGuides'
import { guideHandles, jointIndexAt, type GuideHandle } from './RigHandles'
import { nextPartAt, partsAt, RANGE_STRENGTH, type RangeMode } from './partRange'
import type { PixelGeometry } from './pixelCanvas'

export type RigTool = 'part' | 'anchor' | 'pivot' | 'move' | 'joint' | 'guide'

export function useRigTools({ view, zoom, flip, act, setNote, initialPartId, initialJointId, hiddenParts, symmetric = false }: {
  view: EditorView | null
  zoom: number
  flip: boolean
  act: (action: EditorAction) => void
  setNote: (note: { text: string; refused: boolean }) => void
  initialPartId?: string
  initialJointId?: string
  /** W81 F2b: parts hidden from view in the work screen. */
  hiddenParts?: ReadonlySet<string>
  symmetric?: boolean
}) {
  const [partId, setPartId] = useState<string | null>(initialPartId ?? null)
  const [boneId, setBoneId] = useState<string | null>(null)
  // W70b 부위 범위 보기: on by default in the part stage; null until the person picks.
  const [pickedRange, setRange] = useState<RangeMode | null>(null)
  const [rangeStrength, setRangeStrength] = useState(RANGE_STRENGTH)
  const [pointView, setPointView] = useState(true)
  // W70b 붙는 점 하나로: parts the person split with 「도는 점 나누기」 while the two points still share a cell.
  const [splitParts, setSplitParts] = useState<ReadonlySet<string>>(new Set())
  const [orderScope, setOrderScope] = useState<'frame' | 'all'>('frame')
  const [focusedJointId, setFocusedJointId] = useState(initialJointId)
  /** W81 F2b: the joint picked in the work screen's rows (kind and name: end points can share a cell). */
  const [pickedJoint, setPickedJoint] = useState<{ kind: EditorRigJoint['kind']; name: string } | null>(null)
  const [jointDrag, setJointDrag] = useState<EditorRigJoint | null>(null)
  const moving = useRef<Map<string, Point>>(new Map())
  const rig = view?.rig ?? null
  const part = rig?.parts.find((p) => p.id === partId) ?? null
  const rangeMode: RangeMode = pickedRange ?? (rig?.stage === 'parts' ? 'part' : 'none')

  useEffect(() => {
    if (rig && !rig.parts.some((p) => p.id === partId)) setPartId(rig.parts[0]?.id ?? null)
  }, [rig, partId])

  /** One 붙는 점 handle moves both points while they share a cell, unless the person split them. */
  const joined = (p: Pick<EditorRigPart, 'id' | 'anchor' | 'pivot'>): boolean => p.anchor.x === p.pivot.x && p.anchor.y === p.pivot.y && !splitParts.has(p.id)
  const splitPivot = (id: string): void => setSplitParts((now) => new Set(now).add(id))
  const joinPivot = (p: EditorRigPart): void => {
    setSplitParts((now) => {
      const next = new Set(now)
      next.delete(p.id)
      return next
    })
    if (p.anchor.x === p.pivot.x && p.anchor.y === p.pivot.y) return
    act({ type: 'rigPoint', partId: p.id, which: 'pivot', before: p.pivot, after: p.anchor, join: true })
  }

  const moveJoint = (joint: EditorRigJoint, cell: Point): void => {
    if (!view || !rig) return
    const bounded = (p: Point): Point => ({
      x: Math.min(view.width - 1, Math.max(0, p.x)), y: Math.min(view.height - 1, Math.max(0, p.y))
    })
    const before = { x: joint.x, y: joint.y }
    const after = bounded(cell)
    if (before.x === after.x && before.y === after.y) return
    const right = rightName(joint.name)
    const other = right === joint.name ? joint.name.replace(/_r(?=_|$)/, '_l') : right
    const twin = symmetric && other !== joint.name ? rig.joints.find((item) => item.kind === joint.kind && item.name === other) : undefined
    const mirror = twin ? {
      name: twin.name, before: { x: twin.x, y: twin.y },
      after: bounded({ x: twin.x - (after.x - before.x), y: twin.y + (after.y - before.y) })
    } : undefined
    act({ type: 'rigJoint', kind: joint.kind, name: joint.name, before, after, mirror })
  }

  const onRigCell = (kind: 'down' | 'move' | 'up', cell: Point, pointer: Point, tool: Exclude<RigTool, 'guide'>, pixels: PixelGeometry | null): void => {
    if (!view || !rig) return
    const owner = rig.owners[cell.y * view.width + cell.x] ?? null
    if (tool === 'part') {
      if (kind !== 'down') return
      // W70b 부위 범위 보기: on a cell where parts lie over each other, pressing again picks the next one down.
      // W81 F2b 리뷰 5: a part hidden from view is not picked.
      const stack = partsAt(rig, cell.y * view.width + cell.x).filter((p) => !hiddenParts?.has(p.id))
      const picked = nextPartAt(stack, partId)
      if (!picked) return setNote({ text: '부위 없는 픽셀', refused: false })
      setPartId(picked.id)
      return setNote({ text: `${picked.name} 고름`, refused: false })
    }
    if (tool === 'anchor' || tool === 'pivot') {
      if (kind !== 'down') return
      if (!part) return setNote({ text: '부위 고르기 먼저', refused: true })
      const before = part[tool]
      if (before.x === cell.x && before.y === cell.y) return
      if (joined(part)) {
        if (tool === 'anchor') return act({ type: 'rigPoint', partId: part.id, which: 'both', before, after: cell })
        // The 도는 점 tool on a joined point splits it: the pivot gets its own cell and handle.
        splitPivot(part.id)
        setNote({ text: `${part.name} 도는 점 나눔 · 되돌리려면 「도는 점 합치기」`, refused: false })
      }
      return act({ type: 'rigPoint', partId: part.id, which: tool, before, after: cell })
    }
    if (tool === 'move') {
      if (kind === 'down') moving.current = new Map()
      if (owner && part && owner !== part.id) moving.current.set(`${cell.x},${cell.y}`, cell)
      if (kind !== 'up') return
      if (!part) return setNote({ text: '받을 부위 고르기 먼저', refused: true })
      const cells = [...moving.current.values()].map((c) => ({ x: c.x, y: c.y, from: rig.owners[c.y * view.width + c.x] ?? '' })).filter((c) => c.from)
      moving.current = new Map()
      if (cells.length === 0) return setNote({ text: '옮길 픽셀 없음 · 다른 부위의 픽셀 끌기', refused: false })
      return act({ type: 'rigMoveCells', to: part.id, cells })
    }
    if (kind === 'down') {
      const index = jointIndexAt(rig.joints, pointer, { width: view.width, height: view.height, zoom, flip, pixels }, pickedJoint ?? focusedJointId)
      if (index === null) return setNote({ text: '가까운 관절 없음 · 관절 점 가까이 끌기', refused: false })
      setFocusedJointId(undefined)
      return setJointDrag({ ...rig.joints[index] })
    }
    if (!jointDrag) return
    if (kind === 'move') return setJointDrag({ ...jointDrag, x: cell.x, y: cell.y })
    const before = rig.joints.find((j) => j.kind === jointDrag.kind && j.name === jointDrag.name)
    setJointDrag(null)
    if (before) moveJoint(before, cell)
  }

  return {
    rig, part, setPartId, boneId, setBoneId, joined, splitPivot, joinPivot, rangeMode, setRange, rangeStrength, setRangeStrength, pointView, setPointView,
    orderScope, setOrderScope, jointDrag, focusedJointId, setFocusedJointId, pickedJoint, setPickedJoint, onRigCell, moveJoint
  }
}

const NO_CHOICES = { singles: [], groups: [] }
const NO_GUIDES: GuideGroup[] = []
export const GUIDE_SHAPES = { capsule: '원통', circle: '원', rect: '사각형' } as const

const half = (value: number): number => Math.round(value * 2) / 2
const length = (value: number): number => Math.max(.5, half(value))
const shift = (point: Point, delta: Point): Point => ({ x: point.x + delta.x, y: point.y + delta.y })
const sameParts = (a: string[], b: string[]): boolean => a.length === b.length && a.every((id) => b.includes(id))

export function newGuideShape(kind: GuideShape['kind'], start: Point, end: Point): GuideShape {
  if (kind === 'capsule') return { kind, from: start, to: end, thickness: 5 }
  if (kind === 'circle') return { kind, center: start, radius: length(Math.hypot(end.x - start.x, end.y - start.y)) }
  const x = Math.round(start.x), y = Math.round(start.y)
  const dx = Math.round(end.x) - x, dy = Math.round(end.y) - y
  return { kind, center: { x: x + dx / 2, y: y + dy / 2 }, width: Math.abs(dx) + 1, height: Math.abs(dy) + 1 }
}

type GuideDimension = 'thickness' | 'radius' | 'width' | 'height'

function sizeGuide(shape: GuideShape, key: GuideDimension, value: number): GuideShape {
  return key in shape ? { ...shape, [key]: length(value) } : shape
}

function rectPixelRange(center: number, size: number, limit: number): { first: number; last: number } {
  // The cut includes pixel centers on both edges and clips them to the canvas.
  const first = Math.max(0, Math.ceil(center - size / 2))
  const last = Math.min(limit - 1, Math.floor(center + size / 2))
  return { first, last }
}

function guideDimensions(shape: GuideShape | undefined, view: Pick<EditorView, 'width' | 'height'> | null):
  { key: GuideDimension; value: number; min: number; max?: number }[] {
  if (!shape || !view) return []
  if (shape.kind === 'capsule') return [{ key: 'thickness', value: shape.thickness, min: .5 }]
  if (shape.kind === 'circle') return [{ key: 'radius', value: shape.radius, min: .5 }]
  return (['width', 'height'] as const).map((key) => {
    const axis = key === 'width' ? 'x' : 'y'
    const { first, last } = rectPixelRange(shape.center[axis], shape[key], view[key])
    return { key, value: Math.max(0, last - first + 1), min: 1, max: view[key] }
  })
}

export function dragGuide(shape: GuideShape, handle: GuideHandle, point: Point, delta: Point): GuideShape {
  if (handle === 'center') return shape.kind === 'capsule'
    ? { ...shape, from: shift(shape.from, delta), to: shift(shape.to, delta) }
    : { ...shape, center: shift(shape.center, delta) }
  if (shape.kind === 'circle') return sizeGuide(shape, 'radius', Math.hypot(point.x - shape.center.x, point.y - shape.center.y))
  if (shape.kind === 'rect') return handle === 'width' ? sizeGuide(shape, 'width', 2 * Math.abs(point.x - shape.center.x))
    : sizeGuide(shape, 'height', 2 * Math.abs(point.y - shape.center.y))
  if (handle === 'from' || handle === 'to') return { ...shape, [handle]: point }
  const dx = shape.to.x - shape.from.x, dy = shape.to.y - shape.from.y
  const span = Math.hypot(dx, dy)
  const x = point.x - (shape.from.x + shape.to.x) / 2
  const y = point.y - (shape.from.y + shape.to.y) / 2
  return sizeGuide(shape, 'thickness', 2 * Math.abs(span ? (y * dx - x * dy) / span : y))
}

type GuideDrag = { id: string; start: Point; shape: GuideShape; index: number; handle: GuideHandle | null }

export function useGuideTools({ view, zoom, flip, enabled, act, partId, groupId }: {
  view: EditorView | null
  zoom: number
  flip: boolean
  enabled: boolean
  act: (action: EditorAction, settled?: () => void) => void
  partId?: string
  groupId?: string
}) {
  const rig = view?.rig
  const groups = rig?.guides?.groups ?? NO_GUIDES
  const choices = rig?.guideChoices ?? NO_CHOICES
  const presets = [...choices.groups, ...choices.singles]
  const [target, setTarget] = useState<{ id: string; parts?: string[] } | null>(null)
  const [index, setIndex] = useState<number | null>(null)
  const [kind, setKind] = useState<GuideShape['kind']>('capsule')
  const [choosing, setChoosing] = useState<'new' | 'change' | null>(null)
  const [outsideId, setOutsideId] = useState<string | null>(null)
  const [preview, setPreview] = useState<GuideShape | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const drag = useRef<GuideDrag | null>(null)

  const preset = presets.find(({ id }) => id === groupId)
  const initial = groups.find(({ id }) => id === groupId)
    ?? (preset ? groups.find(({ parts }) => sameParts(parts, preset.parts)) : groups.find(({ parts }) => partId && parts.includes(partId)))
  const preferred = preset ?? choices.singles.find(({ id }) => id === partId)
  const pickedParts = target?.parts
  const selected = target ? groups.find(({ id }) => id === target.id)
    ?? (pickedParts ? groups.find(({ parts }) => sameParts(parts, pickedParts)) : undefined)
    : initial ?? (preferred ? undefined : groups[0])
  const parts = selected?.parts ?? pickedParts ?? preferred?.parts ?? presets[0]?.parts ?? []
  const titleOf = (parts: string[]): string => presets.find((choice) => sameParts(choice.parts, parts))?.label
    ?? parts.map((id) => rig?.partNames?.[id] ?? rig?.parts.find((part) => part.id === id)?.name ?? id).join(' · ')
  const at = selected ? Math.min(index ?? selected.shapes.length - 1, selected.shapes.length - 1) : -1
  const shape = selected?.shapes[at]
  const cancel = (): boolean => {
    if (!drag.current) return false
    drag.current = null
    setPreview(null)
    return true
  }
  useEffect(() => {
    drag.current = null
    setPreview(null)
  }, [enabled, flip, zoom])

  const apply = (edit: Extract<EditorAction, { type: 'rigGuide' }>['edit'], shape?: GuideShape): void => {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    const action: EditorAction = edit.kind === 'order' ? { type: 'rigGuide', edit } : { type: 'rigGuide', edit, shape }
    act(action, () => {
      savingRef.current = false
      setSaving(false)
    })
  }

  const choose = (choice: GuideChoice): void => {
    cancel()
    setChoosing(null)
    setOutsideId(null)
    setIndex(null)
    if (selected && choosing === 'change') {
      setTarget({ id: selected.id })
      if (!sameParts(selected.parts, choice.parts)) apply({ kind: 'setParts', id: selected.id, parts: choice.parts })
      return
    }
    setTarget({ id: choice.id, parts: choice.parts })
  }

  const selectGroup = (group: GuideGroup, outside = false): void => {
    cancel()
    setTarget({ id: group.id })
    setIndex(null)
    setChoosing(null)
    setOutsideId(outside && outsideId !== group.id ? group.id : null)
  }

  const onCell = (event: 'down' | 'move' | 'up', _cell: Point, raw: Point): void => {
    if (!enabled || savingRef.current || !view || !parts.length || !rig?.guideContext) return
    const x = raw.x / zoom - .5
    const pointer = { x: flip ? view.width - 1 - x : x, y: raw.y / zoom - .5 }
    const point = { x: half(pointer.x), y: half(pointer.y) }
    if (event === 'down') {
      const handle = shape && guideHandles(shape)
        .map(({ id, point }) => ({ id, distance: Math.hypot(point.x - pointer.x, point.y - pointer.y) * zoom }))
        .filter(({ distance }) => distance <= 7)
        .sort((a, b) => a.distance - b.distance)[0]?.id
      const initial = handle && shape ? shape : newGuideShape(kind, point, point)
      drag.current = { id: selected?.id ?? crypto.randomUUID(), start: point, shape: initial, index: handle ? at : -1, handle: handle ?? null }
      setPreview(initial)
      return
    }
    const active = drag.current
    if (!active) return
    const delta = { x: point.x - active.start.x, y: point.y - active.start.y }
    const next = active.handle ? dragGuide(active.shape, active.handle, point, delta) : newGuideShape(active.shape.kind, active.start, point)
    if (event === 'move') return setPreview(next)
    cancel()
    if (active.handle) {
      if (delta.x === 0 && delta.y === 0) return
      if (active.handle === 'center') return apply({ kind: 'moveShape', id: active.id, index: active.index, delta })
      return apply({ kind: 'resizeShape', id: active.id, index: active.index, shape: next })
    }
    setTarget({ id: active.id, parts })
    setIndex(null)
    if (selected) return apply({ kind: 'addShape', id: active.id, shape: next })
    return apply({ kind: 'addGroup', id: active.id, parts }, next)
  }

  const rows = useMemo(() => view && enabled ? groups.map((group) => {
    const spans = guideSpans(group.shapes, view.width, view.height)
    const points = group.parts.flatMap((id) => rig?.guideJoints?.[id] ?? [])
    const outside = points.filter(({ x, y }) => !cellInGuideSpans(spans, roundHalfEven(x), roundHalfEven(y)))
    const slots = rig?.guideSlots ?? []
    const ranks = slots.flatMap((id, rank) => group.parts.includes(id) ? [rank] : [])
    return { group, name: titleOf(group.parts), rank: ranks.length ? ranks[0] + 1 : null, outside, back: (ranks[0] ?? 0) > 0,
      front: (ranks.at(-1) ?? slots.length - 1) < slots.length - 1 }
  }) : [], [view, rig, enabled, choices, groups])
  const dimensions = guideDimensions(shape, view)

  return {
    rows, choices, selected, parts, title: titleOf(parts), kind, at, shape, dimensions, preview, choosing, outsideId,
    available: !!rig?.guideContext, saving, onCell, cancel, choose, selectGroup, setChoosing,
    setKind: (kind: GuideShape['kind']) => { cancel(); setKind(kind) },
    selectShape: (index: number) => { cancel(); setIndex(index) },
    size: (key: GuideDimension, delta: -1 | 1) => {
      if (!view || !selected || !shape) return
      const dimension = dimensions.find((row) => row.key === key)
      if (!dimension) return
      if (shape.kind === 'rect' && (key === 'width' || key === 'height')) {
        const count = dimension.value + delta
        if (count < dimension.min || count > view[key]) return
        const axis = key === 'width' ? 'x' : 'y'
        const limit = view[key]
        const { first, last } = rectPixelRange(shape.center[axis], shape[key], limit)
        const farEdge = last === limit - 1 && (first > 0 || shape.center[axis] > (limit - 1) / 2)
        const start = shape.center[axis] - (count - 1) / 2
        const centered = Math.max(0, Math.min(limit - count, delta > 0 ? Math.floor(start) : Math.ceil(start)))
        const nextFirst = farEdge ? limit - count : first === 0 ? 0 : centered
        // Both edges are covered at full size. Keep the far-edge anchor within the same pixel range.
        const offset = farEdge && count === limit ? .5 : 0
        const center = { ...shape.center, [axis]: nextFirst + (count - 1) / 2 + offset }
        return apply({ kind: 'resizeShape', id: selected.id, index: at, shape: { ...shape, center, [key]: count } })
      }
      const value = dimension.value + delta / 2
      if (value >= dimension.min) apply({ kind: 'resizeShape', id: selected.id, index: at, shape: sizeGuide(shape, key, value) })
    },
    deleteShape: () => {
      if (selected && shape) apply({ kind: 'deleteShape', id: selected.id, index: at })
    },
    deleteGroup: (group: GuideGroup) => {
      if (selected?.id === group.id) {
        cancel()
        setTarget(null)
        setIndex(null)
      }
      apply({ kind: 'deleteGroup', id: group.id })
    },
    order: (id: string, delta: -1 | 1) => apply({ kind: 'order', id, delta })
  }
}
