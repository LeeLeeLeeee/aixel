import { useEffect, useRef, useState } from 'react'
import type { Point } from '../../core/methods/pixel/tools'
import type { EditorAction, EditorRigJoint, EditorRigPart, EditorView } from '../../shared/editor'
import { jointIndexAt } from './RigHandles'
import { nextPartAt, partsAt, RANGE_STRENGTH, type RangeMode } from './partRange'

export type RigTool = 'part' | 'anchor' | 'pivot' | 'move' | 'joint'

export function useRigTools({ view, zoom, flip, act, setNote, initialPartId, initialJointId }: {
  view: EditorView | null
  zoom: number
  flip: boolean
  act: (action: EditorAction) => void
  setNote: (note: { text: string; refused: boolean }) => void
  initialPartId?: string
  initialJointId?: string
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

  const onRigCell = (kind: 'down' | 'move' | 'up', cell: Point, pointer: Point, tool: RigTool): void => {
    if (!view || !rig) return
    const owner = rig.owners[cell.y * view.width + cell.x] ?? null
    if (tool === 'part') {
      if (kind !== 'down') return
      // W70b 부위 범위 보기: on a cell where parts lie over each other, pressing again picks the next one down.
      const stack = partsAt(rig, cell.y * view.width + cell.x)
      const picked = nextPartAt(stack, partId)
      if (!picked) return setNote({ text: '이 칸은 어느 부위에도 없습니다', refused: false })
      setPartId(picked.id)
      return setNote({ text: `${picked.name} 고름`, refused: false })
    }
    if (tool === 'anchor' || tool === 'pivot') {
      if (kind !== 'down') return
      if (!part) return setNote({ text: '옮길 부위를 먼저 고르세요', refused: true })
      const before = part[tool]
      if (before.x === cell.x && before.y === cell.y) return
      if (joined(part)) {
        if (tool === 'anchor') return act({ type: 'rigPoint', partId: part.id, which: 'both', before, after: cell })
        // The 도는 점 tool on a joined point splits it: the pivot gets its own cell and handle.
        splitPivot(part.id)
        setNote({ text: `${part.name}의 도는 점을 나눠 옮겼습니다 · 「도는 점 합치기」로 다시 붙는 점에 합칩니다`, refused: false })
      }
      return act({ type: 'rigPoint', partId: part.id, which: tool, before, after: cell })
    }
    if (tool === 'move') {
      if (kind === 'down') moving.current = new Map()
      if (owner && part && owner !== part.id) moving.current.set(`${cell.x},${cell.y}`, cell)
      if (kind !== 'up') return
      if (!part) return setNote({ text: '칸을 받을 부위를 먼저 고르세요', refused: true })
      const cells = [...moving.current.values()].map((c) => ({ x: c.x, y: c.y, from: rig.owners[c.y * view.width + c.x] ?? '' })).filter((c) => c.from)
      moving.current = new Map()
      if (cells.length === 0) return setNote({ text: '옮길 칸이 없습니다. 다른 부위의 칸을 끌어 주세요', refused: false })
      return act({ type: 'rigMoveCells', to: part.id, cells })
    }
    if (kind === 'down') {
      const index = jointIndexAt(rig.joints, pointer, { width: view.width, zoom, flip }, focusedJointId)
      if (index === null) return setNote({ text: '가까운 관절이 없습니다. 관절 점 가까이를 눌러 끌어 주세요', refused: false })
      setFocusedJointId(undefined)
      return setJointDrag({ ...rig.joints[index] })
    }
    if (!jointDrag) return
    if (kind === 'move') return setJointDrag({ ...jointDrag, x: cell.x, y: cell.y })
    const before = rig.joints.find((j) => j.kind === jointDrag.kind && j.name === jointDrag.name)
    setJointDrag(null)
    if (!before || (before.x === cell.x && before.y === cell.y)) return
    act({ type: 'rigJoint', kind: jointDrag.kind, name: jointDrag.name, before: { x: before.x, y: before.y }, after: cell })
  }

  return {
    rig, part, setPartId, boneId, setBoneId, joined, splitPivot, joinPivot, rangeMode, setRange, rangeStrength, setRangeStrength, pointView, setPointView,
    orderScope, setOrderScope, jointDrag, focusedJointId, onRigCell
  }
}
