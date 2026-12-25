import { useEffect, useState } from 'react'
import { fitZoom } from '../../../common/pictureZoom'
import { TRAIL_PARTS, trailWords, type TrailKind, type TrailPartId, type TrailRigView, type TrailTurns, type TrailView } from '../../../../shared/trail'
import { useSize } from './trailDrag'
import { turnedBox } from './trailGeometry'
import type { TrailAct } from './TrailStep'

/** In the order they are picked. */
const ROLES: Record<TrailKind, readonly TrailPartId[]> = { snake: ['head', 'body', 'tail'], walk: ['body', 'head', 'tail'] }
/** A shape id for each part. */
type Picks = Partial<Record<TrailPartId, string>>

export interface TrailRigWork {
  kind: TrailKind
  rig: TrailRigView
  turns: TrailTurns
  picks: Picks
  role: TrailPartId
  /** Picks the parts were not made from yet. */
  changed: boolean
  /** The first part that has no picture yet and none picked. */
  missing: TrailPartId | null
  pick: (shapeId: string) => void
  apply: () => Promise<boolean>
  bar: React.ReactNode
}

/** W221: which part of a confirmed 06 or 08 is each part of the snake or of the body on legs. Nothing is guessed from names. */
export function useTrailRig(view: TrailView | null, act: TrailAct, shown: { rig: TrailRigView; turns: TrailTurns } | null): TrailRigWork | null {
  const [picked, setPicked] = useState<{ hash: string; stageId: string; picks: Picks } | null>(null)
  const [aim, setAim] = useState<TrailPartId | null>(null)
  if (!view || !shown) return null
  const { rig, turns } = shown
  const { doc, hash } = view
  const roles = ROLES[doc.kind]
  const words = trailWords(doc.kind)
  const made: Picks = {}
  const turned: Partial<Record<TrailPartId, boolean>> = {}
  for (const id of TRAIL_PARTS) {
    const from = doc.parts[id]?.from
    if (!from || !('shapeId' in from) || from.stageId !== rig.stageId || !rig.parts.some(({ shapeId }) => shapeId === from.shapeId)) continue
    made[id] = from.shapeId
    turned[id] = from.turns !== turns || from.tilt !== rig.tilt
  }
  const picks = picked?.hash === hash && picked.stageId === rig.stageId ? picked.picks : made
  // Only what changed is sent, so a joint moved by hand on another part stays.
  const parts: Picks = Object.fromEntries(TRAIL_PARTS.flatMap((id) => picks[id] && (picks[id] !== made[id] || turned[id]) ? [[id, picks[id]]] : []))
  const role = aim ?? roles.find((id) => !picks[id]) ?? roles[0]
  return {
    kind: doc.kind, rig, turns, picks, role, changed: Object.keys(parts).length > 0,
    missing: roles.find((id) => !picks[id] && !doc.parts[id]) ?? null,
    pick: (shapeId) => {
      const others = Object.fromEntries(Object.entries(picks).filter(([, id]) => id !== shapeId))
      const next: Picks = { ...others, [role]: shapeId }
      setPicked({ hash, stageId: rig.stageId, picks: next })
      setAim(roles.find((id) => !next[id]) ?? role)
    },
    apply: () => act((now) => ({ kind: 'reuse', hash: now.hash, source: { stageId: rig.stageId, turns, ...(rig.tilt && { tilt: rig.tilt }) }, parts })),
    bar: <div className="wa-seg" role="group" aria-label="고를 부위">{roles.map((id) => <button key={id} type="button" className="trail-role" data-part={id}
      aria-pressed={role === id} onClick={() => setAim(id)}>{words[id]}</button>)}</div>
  }
}

/** The alpha of each part's picture, to find the one painted under the pointer. */
function usePaint(rig: TrailRigView): Record<string, ImageData> {
  const [paint, setPaint] = useState<Record<string, ImageData>>({})
  useEffect(() => {
    let left = false
    void Promise.all(rig.parts.map(async ({ shapeId, picture }) => {
      const image = new Image()
      image.src = picture
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      context.drawImage(image, 0, 0)
      return [shapeId, context.getImageData(0, 0, canvas.width, canvas.height)] as const
    })).then((read) => { if (!left) setPaint(Object.fromEntries(read)) }, () => undefined)
    return () => { left = true }
  }, [rig])
  return paint
}

/** The parts where 06 or 08 put them. A press gives the part under it to the part being picked. */
export function TrailRig({ work: { kind, rig, turns, picks, role, pick } }: { work: TrailRigWork }): React.JSX.Element {
  const words = trailWords(kind)
  const [ref, room] = useSize()
  const paint = usePaint(rig)
  const [over, setOver] = useState<string | null>(null)
  const size = turns % 2 ? { width: rig.height, height: rig.width } : { width: rig.width, height: rig.height }
  const zoom = fitZoom(size, { width: room.width - 80, height: room.height - 80 })
  /** Front to back, the parts painted under the pointer. */
  const under = (event: React.MouseEvent<HTMLElement>): string[] => {
    const frame = event.currentTarget.getBoundingClientRect()
    const at = { x: Math.floor((event.clientX - frame.left) / zoom), y: Math.floor((event.clientY - frame.top) / zoom), width: 1, height: 1 }
    const { x, y } = turnedBox(at, size, (4 - turns) % 4 as TrailTurns)
    return rig.parts.toReversed().filter(({ shapeId, box }) => {
      const [px, py] = [x - box.x, y - box.y]
      return px >= 0 && py >= 0 && px < box.width && py < box.height && !!paint[shapeId]?.data[(py * box.width + px) * 4 + 3]
    }).map(({ shapeId }) => shapeId)
  }
  /** A part picked for another role is passed over while one is under it, and pressing the picked one reaches the next. */
  const reached = (all: string[]): string | null => {
    const free = all.filter((shapeId) => !TRAIL_PARTS.some((id) => id !== role && picks[id] === shapeId))
    const found = free.length ? free : all
    return found[found.indexOf(picks[role] ?? '') + 1] ?? found[0] ?? null
  }
  return <div ref={ref} className="trail-room">
    <div className="trail-picture trail-rig" style={{ width: size.width * zoom, height: size.height * zoom }}
      onPointerMove={(event) => setOver(reached(under(event)))} onPointerLeave={() => setOver(null)}
      onClick={(event) => {
        // A key press on a part is that part's own.
        if (event.detail === 0) return
        const found = reached(under(event))
        if (found) pick(found)
      }}>
      {rig.parts.map(({ shapeId, label, picture, box }) => {
        const at = turnedBox(box, rig, turns)
        const mine = TRAIL_PARTS.find((id) => picks[id] === shapeId)
        return <button key={shapeId} type="button" className="trail-rig-part" data-shape={shapeId} data-part={mine} data-over={over === shapeId || undefined}
          aria-label={mine ? `${label} · ${words[mine]}` : label} aria-pressed={!!mine} onClick={(event) => { if (event.detail === 0) pick(shapeId) }}
          style={{ left: at.x * zoom, top: at.y * zoom, width: at.width * zoom, height: at.height * zoom }}>
          <img src={picture} alt="" draggable={false} style={{
            width: box.width * zoom, height: box.height * zoom,
            left: (at.width - box.width) * zoom / 2, top: (at.height - box.height) * zoom / 2, transform: `rotate(${turns * 90}deg)`
          }} />
          {(mine || over === shapeId) && <span className="trail-tag">{mine ? words[mine] : label}</span>}
        </button>
      })}
    </div>
    <p className="trail-way" aria-hidden="true">{words[role]}로 쓸 부위를 누르세요 · {kind === 'walk' ? '앞이' : '머리가'} 오른쪽을 보는 그림 →</p>
  </div>
}
