import { useEffect, useRef, useState } from 'react'
import type { EditorRigPart } from '../../shared/editor'
import { typesText } from './Canvas'
import { cellsCanvas } from './paint'

interface Props {
  parts: EditorRigPart[]
  width: number
  height: number
  zoom: number
  flip: boolean
  selected: string | null
  blocked: boolean
  onSelect: (id: string) => void
  onMove: (id: string, to: number) => void
}

type Phase = 'closed' | 'ready' | 'opening' | 'open' | 'closing'
type Drag = { kind: 'opening'; x: number; y: number } | { kind: 'part'; id: string; y: number; from: number }

/** The layers are only a view; a completed layer drag sends one reorder action. */
export function RigLayers(props: Props): React.JSX.Element | null {
  const [phase, setPhase] = useState<Phase>('closed')
  const [gap, setGap] = useState(0)
  const [angle, setAngle] = useState(0)
  const [hover, setHover] = useState<string | null>(null)
  const drag = useRef<Drag | null>(null)
  const blocked = useRef(props.blocked)
  blocked.current = props.blocked
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const parts = props.parts.filter((p) => p.frameOrder !== null).sort((a, b) => a.frameOrder! - b.frameOrder!)
  const width = props.width * props.zoom
  const height = props.height * props.zoom

  useEffect(() => {
    const down = (e: KeyboardEvent): void => {
      if (e.key !== 'Alt' || e.repeat || e.defaultPrevented || blocked.current) return
      if (typesText(e.target) || e.target instanceof HTMLInputElement) return
      if (timer.current) clearTimeout(timer.current)
      setPhase('ready')
    }
    const close = (): void => {
      drag.current = null
      setHover(null)
      setPhase((p) => p === 'closed' ? p : 'closing')
      timer.current = setTimeout(() => { setPhase('closed'); setGap(0); setAngle(0) }, 200)
    }
    const up = (e: KeyboardEvent): void => { if (e.key === 'Alt') close() }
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

  if (phase === 'closed') return null
  const expanded = phase === 'opening' || phase === 'open'
  const matrixOf = (index: number): DOMMatrix => {
    let matrix = new DOMMatrix()
    if (expanded) {
      matrix = matrix.translate(width / 2, height / 2 + ((parts.length - 1) / 2 - index) * gap)
        .rotate(angle).skewX(-22).scale(0.72, 0.55).translate(-width / 2, -height / 2)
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
    drag.current = { kind: 'part', id: picked.id, y: e.clientY, from: picked.frameOrder }
  }
  const move = (e: React.PointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (current?.kind === 'opening') {
      const dx = e.clientX - current.x, dy = e.clientY - current.y
      const limit = Math.max(4, Math.min(28, height * 0.65 / Math.max(1, parts.length - 1)))
      setGap(Math.max(4, Math.min(limit, Math.hypot(dx, dy) / 5)))
      setAngle(Math.max(-25, Math.min(25, dx / 5)))
      return
    }
    if (current?.kind === 'part') return
    if (phase === 'open') setHover(pick(e)?.id ?? null)
  }
  const up = (e: React.PointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    drag.current = null
    if (current?.kind === 'opening') return setPhase('open')
    if (current?.kind !== 'part') return
    const to = Math.max(0, Math.min(parts.length - 1, current.from + Math.round((current.y - e.clientY) / Math.max(4, gap))))
    if (to !== current.from) props.onMove(current.id, to)
  }
  const name = parts.find((p) => p.id === hover)?.name
  return (
    <div className={`ed-rig-layers ${expanded ? 'is-expanded' : ''}`} data-phase={phase} aria-label="부위 층 펼쳐 보기"
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null }} onPointerLeave={() => !drag.current && setHover(null)}>
      {parts.map((part, i) => <Layer key={part.id} part={part} width={props.width} height={props.height} zoom={props.zoom}
        matrix={matrixOf(i)} highlighted={part.id === hover || part.id === props.selected} />)}
      {expanded ? <span className="ed-rig-layers-label">{name ? `${name} · 끌어 순서 바꾸기` : '부위를 가리키거나 끌어 순서 바꾸기'} · Option을 떼면 정면</span> : null}
    </div>
  )
}

function Layer({ part, width, height, zoom, matrix, highlighted }: { part: EditorRigPart; width: number; height: number; zoom: number; matrix: DOMMatrix; highlighted: boolean }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(cellsCanvas(width, height, part.cells), 0, 0)
  }, [part.cells, width, height])
  return <canvas ref={ref} width={width} height={height} data-part={part.id} aria-hidden="true" className="ed-rig-layer" style={{ width: width * zoom, height: height * zoom, transform: matrix.toString(), filter: highlighted ? 'brightness(1.35) drop-shadow(0 0 3px #fff)' : undefined }} />
}
