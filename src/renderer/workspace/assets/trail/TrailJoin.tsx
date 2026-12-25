import { useState } from 'react'
import { fitZoom } from '../../../common/pictureZoom'
import { TRAIL_JOINTS, TRAIL_PART_WORDS, TRAIL_PARTS, type SnakeDoc, type TrailPart, type TrailPartId, type TrailView } from '../../../../shared/trail'
import { arrowMove, followPointer, useSize } from './trailDrag'
import { movedJoint, type Spot } from './trailGeometry'
import type { TrailAct } from './TrailStep'

/** Screen px within which a dot joins the ring, and past which a joined part comes off. */
const SNAP = 24
type Joint = 'front' | 'back'
type EndPart = 'head' | 'tail'
type Drag = { kind: 'part'; id: EndPart; dx: number; dy: number } | { kind: 'joint'; id: TrailPartId; joint: Joint; points: Pick<TrailPart, 'front' | 'back'>; joins: boolean }

const WORDS: Record<Joint, string> = { front: '앞 연결점', back: '뒤 연결점' }

/**
 * The head and the tail are drawn beside the body until their dot is put in its ring. The picture is dragged to join
 * or take off; a dot or a ring is dragged to move that joint on its own picture, a whole px at a time.
 */
export function TrailJoin({ doc, images, act }: { doc: SnakeDoc; images: TrailView['images']; act: TrailAct }): React.JSX.Element {
  const [ref, room] = useSize()
  const [drag, setDrag] = useState<Drag | null>(null)
  const [focus, setFocus] = useState<string | null>(null)
  const { joined, parts } = doc
  const [head, body, tail] = [parts.head!, parts.body!, parts.tail!]
  const gap = Math.max(6, Math.ceil(body.width * 0.4))
  // Source px from the body's top left.
  const together: Record<EndPart, Spot> = {
    head: { x: body.front![0] - head.back![0], y: body.front![1] - head.back![1] },
    tail: { x: body.back![0] - tail.front![0], y: body.back![1] - tail.front![1] }
  }
  const apart: Record<EndPart, Spot> = { head: { x: body.width + gap, y: together.head.y }, tail: { x: -gap - tail.width, y: together.tail.y } }
  const left = Math.min(0, apart.tail.x, together.tail.x)
  const right = Math.max(body.width, apart.head.x + head.width, together.head.x + head.width)
  const top = Math.min(0, together.head.y, together.tail.y)
  const bottom = Math.max(body.height, together.head.y + head.height, together.tail.y + tail.height)
  const zoom = fitZoom({ width: right - left, height: bottom - top }, { width: room.width - 112, height: room.height - 112 })
  const place = (id: TrailPartId): Spot => {
    const spot = id === 'body' ? { x: 0, y: 0 } : joined[id] ? together[id] : apart[id]
    return drag?.kind === 'part' && drag.id === id ? { x: spot.x + drag.dx / zoom, y: spot.y + drag.dy / zoom } : spot
  }

  const edit = (change: { joined?: Partial<SnakeDoc['joined']>; points?: (doc: SnakeDoc) => Partial<Record<TrailPartId, Pick<TrailPart, 'front' | 'back'>>> }): void => {
    void act(({ hash, doc: now }) => now.kind === 'snake' ? { kind: 'edit', hash, doc: { count: now.count, joined: { ...now.joined, ...change.joined }, points: change.points?.(now) ?? {} } } : null)
  }
  /** From the ring, in screen px, where a part's own joint would be after moving that far. */
  const fromRing = (id: EndPart, dx: number, dy: number): number => {
    const spot = joined[id] ? together[id] : apart[id]
    return Math.hypot((spot.x - together[id].x) * zoom + dx, (spot.y - together[id].y) * zoom + dy)
  }
  const dragPart = (id: EndPart) => (event: React.PointerEvent<HTMLElement>): void => followPointer(event,
    (dx, dy) => setDrag({ kind: 'part', id, dx, dy }), (moved) => {
      setDrag(null)
      if (!moved) return
      const near = fromRing(id, ...moved) <= SNAP
      if (near !== joined[id]) edit({ joined: { [id]: near } })
    })
  const dragJoint = (id: TrailPartId, joint: Joint) => (event: React.PointerEvent<HTMLElement>): void => {
    const step = (dx: number, dy: number): Extract<Drag, { kind: 'joint' }> => ({
      kind: 'joint', id, joint, points: movedJoint(id, parts[id]!, joint, Math.round(dx / zoom), Math.round(dy / zoom)),
      joins: id !== 'body' && !joined[id] && fromRing(id, dx, dy) <= SNAP
    })
    followPointer(event, (dx, dy) => setDrag(step(dx, dy)), (moved) => {
      setDrag(null)
      if (!moved) return
      const { points, joins } = step(...moved)
      if (joins) return edit({ joined: { [id]: true } })
      edit({ points: () => ({ [id]: points }) })
    })
  }
  const pressJoint = (id: TrailPartId, joint: Joint) => (event: React.KeyboardEvent): void => {
    const by = arrowMove(event)
    if (by) edit({ points: (now) => ({ [id]: movedJoint(id, now.parts[id]!, joint, by[0], by[1]) }) })
  }

  return <div ref={ref} className="trail-room">
    <div className="trail-picture" style={{ width: (right - left) * zoom, height: (bottom - top) * zoom }}>
      {TRAIL_PARTS.map((id) => {
        const part = parts[id]!
        const spot = place(id)
        const word = TRAIL_PART_WORDS[id]
        const style = { left: (spot.x - left) * zoom, top: (spot.y - top) * zoom, width: part.width * zoom, height: part.height * zoom }
        const picture = <><img src={images[id]} alt={word} draggable={false} style={{ width: '100%', height: '100%' }} /><span className="trail-level" /></>
        return id === 'body' ? <div key={id} className="trail-part" data-part={id} style={style}>{picture}</div>
          : <button key={id} type="button" className="trail-part" data-part={id} style={style} aria-label={`${word} 그림`} aria-pressed={joined[id]}
            title={joined[id] ? '몸통에서 멀리 끌면 떨어집니다' : '몸통의 고리로 끌면 붙습니다'} onPointerDown={dragPart(id)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              edit({ joined: { [id]: !joined[id] } })
            }}>{picture}</button>
      })}
      {(['body', 'tail', 'head'] as const).flatMap((id) => TRAIL_JOINTS[id].map((joint) => {
        const moving = drag?.kind === 'joint' && drag.id === id ? drag : null
        const part = { ...parts[id]!, ...moving?.points }
        const spot = place(id)
        const [x, y] = part[joint]!
        const key = `${id}-${joint}`
        const active = moving ? moving.joint === joint : !drag && focus === key
        const length = id === 'body' ? ` · 길이 ${part.front![0] - part.back![0]}px` : ''
        return <button key={key} type="button" className={id === 'body' ? 'trail-ring' : 'trail-dot'} data-joint={key}
          data-full={id === 'body' ? joined[joint === 'front' ? 'head' : 'tail'] : undefined}
          aria-label={`${TRAIL_PART_WORDS[id]} ${WORDS[joint]} ${x}, ${y}${length}`}
          style={{ left: (spot.x + x - left) * zoom, top: (spot.y + y - top) * zoom }}
          onFocus={() => setFocus(key)} onBlur={() => setFocus(null)} onPointerDown={dragJoint(id, joint)} onKeyDown={pressJoint(id, joint)}>
          {active && <span className="trail-tag">{moving?.joins ? '붙이기' : `${x}, ${y}${length}`}</span>}
        </button>
      }))}
    </div>
    <p className="trail-way" aria-hidden="true">앞 →</p>
  </div>
}
