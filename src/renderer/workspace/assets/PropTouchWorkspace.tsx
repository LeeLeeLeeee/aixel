import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { propCanvasPlan, type PropCanvasSide, type PropCanvasSize, type PropCanvasView } from '../../../shared/propCanvas'
import type { StageTarget } from '../../../shared/stages'
import { clamp, DragHandle } from '../../scene/DragHandle'
import { PropCanvasForm, usePropCanvasSize, type PropCanvasWork } from '../../stage/kinds/PropCanvasCard'
import { onSettingsArrival } from '../place'
import { HandleTags, type HandleTag } from '../effects/HandleTags'
import { draggedSize, floorCorners, type Edge, type Point } from './propEdges'
import { StageWorkspace, type StageWorkspaceProps } from './StageWorkspace'
import './finishDirect.css'

/** 손질 of a one-picture prop: the stage's own picture, or the canvas with its edges to drag while the size is being changed. */
export function PropTouchWorkspace({ target, view, draftHash, why, onOpen, src, ...frame }: StageWorkspaceProps & {
  target: StageTarget
  view: PropCanvasView
  draftHash: string | null
  why: string | null
  onOpen: (stageId: string, message?: string) => void
  src: string | null
}): React.JSX.Element {
  const work = usePropCanvasSize({ target, view, draftHash, why, onOpen })
  const { root, assetId, stageId } = target
  const { setOpen, unavailable } = work
  useEffect(() => unavailable ? undefined : onSettingsArrival(root, assetId, stageId, () => setOpen(true)), [root, assetId, stageId, unavailable, setOpen])
  return <StageWorkspace {...frame} right="wide" properties={<div className="fd-size-form"><PropCanvasForm work={work} numbers={false} /></div>}
    canvas={work.open && src ? <PropSizeCanvas view={view} work={work} src={src} /> : frame.canvas} />
}

function PropSizeCanvas({ view, work, src }: { view: PropCanvasView; work: PropCanvasWork; src: string }): React.JSX.Element {
  const picture = useRef<HTMLDivElement>(null)
  const alt = useRef(false)
  const [drag, setDrag] = useState<{ size: PropCanvasSize; side: PropCanvasSide; edge: Edge } | null>(null)
  const quarter = view.view === 'quarter'
  const chosen = typeof work.plan === 'string' ? { size: view.size, side: work.side } : { size: work.size, side: work.side }
  const now = drag ?? chosen
  const planOf = ({ size, side }: typeof chosen) => propCanvasPlan(work.settings, size, side)
  const boardOf = (value: typeof chosen) => {
    const plan = planOf(value)
    return typeof plan === 'string' ? { to: { width: view.width, height: view.height }, shift: { x: 0, y: 0 } } : plan
  }
  const { to, shift } = boardOf(now)
  // The picture keeps its place and size while an edge is dragged: only the kept size decides how large it is drawn.
  const kept = boardOf(chosen)
  const reach = (shiftBy: number, size: number, length: number): number =>
    Math.max(size / 2 + shiftBy, length - shiftBy - size / 2) + view.tileSize
  const fit = {
    '--f3-w': view.width, '--f3-h': view.height,
    width: `min(${12 * view.width}px, ${46 * view.width / reach(kept.shift.x, view.width, kept.to.width)}cqw, ${44 * view.width / reach(kept.shift.y, view.height, kept.to.height)}cqh)`
  } as CSSProperties
  const place = (x: number, y: number): CSSProperties =>
    ({ left: `${(x - shift.x) * 100 / view.width}%`, top: `${(y - shift.y) * 100 / view.height}%` })
  const corners = floorCorners(now.size, view.tileSize, quarter)
  const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const [a, b, c, d] = corners
  const edges: { edge: Edge; label: string; at: Point; symbol: string }[] = [
    { edge: 'up', label: '위쪽 여유 끌기', at: [to.width / 2, 0], symbol: '↕' },
    ...view.exitFrame ? [] : quarter ? [
      { edge: 'cols' as const, label: '가로 칸 끌기', at: mid(d, a), symbol: '↖' },
      { edge: 'rows' as const, label: '세로 칸 끌기', at: mid(a, b), symbol: '↗' }
    ] : [
      { edge: 'left' as const, label: '왼쪽으로 가로 칸 끌기', at: mid(d, a), symbol: '↔' },
      { edge: 'right' as const, label: '오른쪽으로 가로 칸 끌기', at: mid(b, c), symbol: '↔' },
      { edge: 'rows' as const, label: '세로 칸 끌기', at: [a[0] + (b[0] - a[0]) / 4, a[1]] as Point, symbol: '↕' }
    ]
  ]
  const track = (event: PointerEvent): void => { alt.current = event.altKey }
  const start = (edge: Edge) => () => {
    const width = picture.current?.getBoundingClientRect().width
    if (!width) return null
    const scale = view.width / width
    let last = chosen
    return (dx: number, dy: number, commit: boolean, keyboard: boolean): void => {
      const step = keyboard ? view.tileSize : scale
      const moved = keyboard && quarter && edge !== 'up'
        ? { size: { ...chosen.size, [edge]: clamp(chosen.size[edge as 'cols' | 'rows'] + (dy ? -dy : edge === 'cols' ? -dx : dx), 1, 8) }, side: edge === 'cols' ? 'left' as const : 'right' as const }
        : draggedSize(chosen.size, edge, dx * step, dy * step, view.tileSize, quarter, !keyboard && alt.current)
      const next = { size: moved.size, side: moved.side ?? chosen.side }
      // A size the prop cannot have (a door's fixed heights) keeps the last one that works.
      if (typeof planOf(next) !== 'string') last = next
      if (!commit) return setDrag({ ...last, edge })
      setDrag(null)
      if (last === chosen || JSON.stringify(last) === JSON.stringify(chosen)) return
      work.set({ cols: String(last.size.cols), rows: String(last.size.rows), heightAllowance: String(last.size.heightAllowance) })
      work.setSide(last.side)
    }
  }
  // 적은 크기가 이 소품에 안 맞으면 그림은 그대로 두고 오른쪽에 까닭을 보입니다. 이름표에는 적은 값이 남습니다.
  const typed = drag?.size ?? work.size
  const tags = edges.map(({ edge }): HandleTag => {
    const key = edge === 'up' ? 'heightAllowance' : edge === 'rows' ? 'rows' : 'cols'
    return { key: edge, label: edge === 'up' ? '위쪽 여유' : key === 'rows' ? '세로' : '가로', numbers: [{ unit: '칸', value: typed[key], min: edge === 'up' ? 0 : 1, max: 8, save: (value) => {
      work.set({ [key]: String(value) })
      if (edge === 'left' || quarter && edge === 'cols') work.setSide('left')
      if (edge === 'right' || quarter && edge === 'rows') work.setSide('right')
    } }] }
  })
  return <div className="f3-center" onPointerDownCapture={track} onPointerMoveCapture={track} onPointerUpCapture={track}>
    <div ref={picture} className="f3-picture fd-size" style={fit}>
      <div data-picture className="fd-board" style={{ ...place(0, 0), width: `${to.width * 100 / view.width}%`, height: `${to.height * 100 / view.height}%` }}>
        {quarter ? null : <div className="fd-tiles" style={{ backgroundSize: `${100 * view.tileSize / to.width}% ${100 * view.tileSize / to.height}%` }} />}
        <svg viewBox={`0 0 ${to.width} ${to.height}`} preserveAspectRatio="none" aria-hidden="true">
          <polygon points={corners.map((at) => at.join()).join(' ')} />
        </svg>
        <span data-avoid className="fd-tag fd-board-tag">{to.width}×{to.height}px · 바닥 {now.size.cols}×{now.size.rows}칸 · 위쪽 여유 {now.size.heightAllowance}칸</span>
      </div>
      <img src={src} alt="소품 작업본" draggable={false} />
      {edges.map(({ edge, label, at, symbol }) => <DragHandle key={edge} data-handle={edge} className="f3-handle fd-edge" data-edge={edge} aria-label={label} title={label}
        style={place(...at)} disabled={work.busy} start={start(edge)} cancel={() => setDrag(null)}>{symbol}</DragHandle>)}
    </div>
    <HandleTags of="size" tags={tags} first={edges.map(({ edge }) => edge).filter((edge) => edge !== 'left')} held={drag?.edge} disabled={work.busy} />
  </div>
}
