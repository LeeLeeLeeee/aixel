import { useEffect, useMemo, useRef, useState } from 'react'
import type { EditorRigPart } from '../../shared/editor'
import { typesText } from './Canvas'
import { RIG_LAYERS_KEY } from './editorKeys'
import { cellsCanvas } from './paint'
import { fitLayerDrag, fitLayerSpacing, layerBounds, LAYER_WIDTH } from './rigLayersLayout'

interface Props {
  parts: EditorRigPart[]
  width: number
  height: number
  zoom: number
  flip: boolean
  selected: string | null
  blocked: boolean
  /** W81 「부위 펼치기」: kept spread without holding Option. */
  pinned?: boolean
  onSelect: (id: string) => void
  onMove: (id: string, to: number) => void
}

type Phase = 'closed' | 'ready' | 'opening' | 'open' | 'closing'
type Drag = { kind: 'opening'; x: number; y: number } | { kind: 'part'; id: string; x: number; from: number }

/** The layers are only a view; a completed layer drag sends one reorder action. */
export function RigLayers(props: Props): React.JSX.Element | null {
  const [phase, setPhase] = useState<Phase>('closed')
  const [gap, setGap] = useState(0)
  const [hover, setHover] = useState<string | null>(null)
  const [moving, setMoving] = useState<{ id: string; dx: number } | null>(null)
  const drag = useRef<Drag | null>(null)
  const blocked = useRef(props.blocked)
  blocked.current = props.blocked
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const parts = useMemo(() => props.parts.filter((p) => p.frameOrder !== null).sort((a, b) => a.frameOrder! - b.frameOrder!), [props.parts])
  const width = props.width * props.zoom
  const height = props.height * props.zoom
  const boxes = useMemo(() => parts.map((part) => layerBounds(part.cells, props.width, props.zoom, props.flip)), [parts, props.width, props.zoom, props.flip])
  const layout = fitLayerSpacing(boxes, width, height, gap)

  useEffect(() => {
    const down = (e: KeyboardEvent): void => {
      if (e.key !== RIG_LAYERS_KEY || e.shiftKey || e.repeat || e.defaultPrevented || blocked.current) return
      if (typesText(e.target) || e.target instanceof HTMLInputElement) return
      if (timer.current) clearTimeout(timer.current)
      setPhase('ready')
    }
    const close = (): void => {
      drag.current = null
      setMoving(null)
      setHover(null)
      setPhase((p) => p === 'closed' ? p : 'closing')
      timer.current = setTimeout(() => { setPhase('closed'); setGap(0) }, 200)
    }
    const up = (e: KeyboardEvent): void => { if (e.key === RIG_LAYERS_KEY) close() }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', close)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  useEffect(() => {
    if (!props.pinned) return
    if (timer.current) clearTimeout(timer.current)
    setGap((g) => g || 12)
    setPhase('open')
    return () => { setPhase('closed'); setGap(0) }
  }, [props.pinned])

  if (phase === 'closed') return null
  const expanded = phase === 'opening' || phase === 'open'
  const matrixOf = (index: number): DOMMatrix => {
    let matrix = new DOMMatrix()
    if (expanded) {
      const dx = (index - (parts.length - 1) / 2) * layout.gap + layout.x
      const dy = -(index - (parts.length - 1) / 2) * layout.gap * layout.rise + layout.y
      const box = boxes[index]
      const move = moving?.id === parts[index].id && box ? fitLayerDrag({ left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy }, width, height, moving.dx, layout.rise) : 0
      matrix = matrix.translate(width / 2 + dx + move, height / 2 + dy - move * layout.rise)
        .scale(LAYER_WIDTH, 1).translate(-width / 2, -height / 2)
    }
    return props.flip ? matrix.translate(width, 0).scale(-1, 1) : matrix
  }
  const pick = (e: React.PointerEvent<HTMLDivElement>): EditorRigPart | null => {
    const rect = e.currentTarget.getBoundingClientRect()
    const point = new DOMPoint(e.clientX - rect.left, e.clientY - rect.top)
    for (let i = parts.length - 1; i >= 0; i--) {
      const local = point.matrixTransform(matrixOf(i).inverse())
      const x = Math.floor(local.x / props.zoom), y = Math.floor(local.y / props.zoom)
      if (x < 0 || y < 0 || x >= props.width || y >= props.height) continue
      if (parts[i].cells[y * props.width + x]) return parts[i]
    }
    return null
  }
  const down = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || phase === 'closing') return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    if (phase === 'ready') {
      drag.current = { kind: 'opening', x: e.clientX, y: e.clientY }
      setPhase('opening')
      return
    }
    if (phase !== 'open') return
    const picked = pick(e)
    if (!picked || picked.frameOrder === null) return
    props.onSelect(picked.id)
    setHover(picked.id)
    drag.current = { kind: 'part', id: picked.id, x: e.clientX, from: picked.frameOrder }
    setMoving({ id: picked.id, dx: 0 })
  }
  const move = (e: React.PointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (current?.kind === 'opening') {
      const dx = e.clientX - current.x, dy = e.clientY - current.y
      setGap(Math.max(4, Math.hypot(dx, dy) / 5))
      return
    }
    if (current?.kind === 'part') {
      setMoving({ id: current.id, dx: e.clientX - current.x })
      return
    }
    if (phase === 'open') setHover(pick(e)?.id ?? null)
  }
  const up = (e: React.PointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    drag.current = null
    setMoving(null)
    if (current?.kind === 'opening') return setPhase('open')
    if (current?.kind !== 'part') return
    const to = Math.max(0, Math.min(parts.length - 1, current.from + Math.round((e.clientX - current.x) / Math.max(4, layout.gap))))
    if (to !== current.from) props.onMove(current.id, to)
  }
  const name = parts.find((p) => p.id === hover)?.name
  return (
    <div className={`ed-rig-layers ${expanded ? 'is-expanded' : ''} ${moving ? 'is-dragging' : ''}`} data-phase={phase} aria-label="부위 층 펼쳐 보기"
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; setMoving(null) }} onPointerLeave={() => !drag.current && setHover(null)}>
      {parts.map((part, i) => <Layer key={part.id} part={part} width={props.width} height={props.height} zoom={props.zoom}
        matrix={matrixOf(i)} highlighted={part.id === hover || part.id === props.selected} dragging={part.id === moving?.id} />)}
      {expanded ? <span className="ed-rig-layers-label">↙ 뒤 · 앞 ↗ · {name ? `${name} · 좌우로 끌어 순서 바꾸기` : '부위를 가리키거나 좌우로 끌어 순서 바꾸기'}{props.pinned ? '' : ' · Option을 떼면 정면'}</span> : null}
    </div>
  )
}

function Layer({ part, width, height, zoom, matrix, highlighted, dragging }: { part: EditorRigPart; width: number; height: number; zoom: number; matrix: DOMMatrix; highlighted: boolean; dragging: boolean }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(cellsCanvas(width, height, part.cells), 0, 0)
  }, [part.cells, width, height])
  return <canvas ref={ref} width={width} height={height} data-part={part.id} data-dragging={dragging} aria-hidden="true" className="ed-rig-layer" style={{ width: width * zoom, height: height * zoom, transform: matrix.toString(), filter: highlighted ? 'brightness(1.35) drop-shadow(0 0 3px #fff)' : undefined }} />
}
