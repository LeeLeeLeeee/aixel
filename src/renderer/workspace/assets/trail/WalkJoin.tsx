import { useState } from 'react'
import { fitZoom } from '../../../common/pictureZoom'
import { legLengths, WALK_COUNTS, WALK_PART_WORDS, WALK_REACH, walkTrail, type TrailPart, type TrailView, type WalkDoc } from '../../../../shared/trail'
import { arrowMove, followPointer, useSize } from './trailDrag'
import type { Spot } from './trailGeometry'
import { gaitOf } from './walkGait'
import { layLeg, middle, movedLegJoint, movedLegs, strideIn, turnedKnee, walkBounds, withoutPair, withPair } from './walkGeometry'
import type { TrailAct } from './TrailStep'

type LegPart = 'head' | 'tail'
type Joint = 'front' | 'back'
type Points = Pick<TrailPart, 'front' | 'back'>
/** What is changed; the rest of the work stays. */
type Change = Partial<Pick<WalkDoc, 'legs' | 'stride'>> & { points?: Partial<Record<LegPart, Points>> }

/** Screen px the parts of a leg are shown in, beside the body. */
const PART_ROOM = 132
const JOINT_WORDS: Record<LegPart, Record<Joint, string>> = { head: { front: '몸 쪽 관절', back: '무릎 쪽 관절' }, tail: { front: '무릎 쪽 관절', back: '발끝' } }
/** As the checks name it, counted from the front. */
const legName = (leg: number): string => `${leg % 2 ? '오른쪽' : '왼쪽'} ${Math.floor(leg / 2) + 1}번째 다리`

const changed = (doc: WalkDoc, { points, ...rest }: Change): WalkDoc => ({
  ...doc, ...rest, parts: { ...doc.parts, ...(points?.head && { head: { ...doc.parts.head!, ...points.head } }), ...(points?.tail && { tail: { ...doc.parts.tail!, ...points.tail } }) }
})

/**
 * W222: the body with its legs as they stand. A hip, a foot and a knee are dragged on the picture, the joints of the leg's
 * two pictures beside it, and the line over the front foot to where that foot is put down next. Every leg uses the same two pictures.
 */
export function WalkJoin({ doc: saved, images, act }: { doc: WalkDoc; images: TrailView['images']; act: TrailAct }): React.JSX.Element {
  const [ref, room] = useSize()
  const [drag, setDrag] = useState<Change | null>(null)
  const [focus, setFocus] = useState<string | null>(null)
  const [both, setBoth] = useState(true)
  const doc = drag ? changed(saved, drag) : saved
  const { legs, stride, parts } = doc
  const [upper, body, lower] = [parts.head!, parts.body!, parts.tail!]
  const lengths = legLengths(parts)
  // The picture keeps its place and size while something on it is dragged.
  const bounds = walkBounds(saved)
  const zoom = fitZoom(bounds, { width: room.width - PART_ROOM * 2 - 120, height: room.height - 170 })
  const place = ({ x, y }: Spot): { left: number; top: number } => ({ left: (x - bounds.x) * zoom, top: (y - bounds.y) * zoom })

  const save = (make: (now: WalkDoc) => Change): Promise<boolean> => act(({ hash, doc: now }) => {
    if (now.kind !== 'walk') return null
    const change = make(now)
    return { kind: 'edit', hash, doc: { kind: 'walk', legs: change.legs ?? now.legs, stride: change.stride ?? now.stride, points: change.points ?? {} } }
  })
  /** A handle that changes the work by whole px, dragged or pressed with an arrow key. */
  const handle = (key: string, scale: number, make: (now: WalkDoc, dx: number, dy: number) => Change) => ({
    'data-joint': key,
    onFocus: () => setFocus(key), onBlur: () => setFocus(null),
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      const by = (dx: number, dy: number) => [Math.round(dx / scale), Math.round(dy / scale)] as const
      followPointer(event, (dx, dy) => setDrag(make(saved, ...by(dx, dy))), (moved) => {
        const [dx, dy] = moved ? by(...moved) : [0, 0]
        if (!dx && !dy) return setDrag(null)
        void save((now) => make(now, dx, dy)).finally(() => setDrag(null))
      })
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      const by = arrowMove(event)
      if (by) void save((now) => make(now, by[0], by[1]))
    }
  })
  // As the game stands it: a foot too far for its leg is put where the leg gets to.
  const gait = gaitOf(walkTrail(doc)!)
  const lays = gait.legs.map(({ hip, home, bend }) => {
    const [x, y] = [body.width / 2, body.height / 2]
    return { bend, ...layLeg({ x: hip.x + x, y: hip.y + y }, { x: home.x + x, y: home.y + y }, lengths, bend) }
  })
  /** A leg's picture put with its two joints on two spots. */
  const limb = (id: LegPart, from: Spot, to: Spot, bend: 1 | -1): React.CSSProperties => {
    const part = parts[id]!
    const [front, back] = [middle(part.front!), middle(part.back!)]
    const own = Math.atan2(back.y - front.y, back.x - front.x)
    const at = place(from)
    return {
      left: at.left - front.x * zoom, top: at.top - front.y * zoom, width: part.width * zoom, height: part.height * zoom,
      transformOrigin: `${front.x * zoom}px ${front.y * zoom}px`, transform: `rotate(${Math.atan2(to.y - from.y, to.x - from.x)}rad) scaleY(${bend}) rotate(${-own}rad)`
    }
  }
  const active = focus?.match(/^(hip|foot|knee)-(\d)$/)
  const chosen = active ? Number(active[2]) : null
  const front = place(middle(legs[0].foot))
  const reachAcross = (lengths[0] + lengths[1]) * WALK_REACH * 2 * zoom
  const reach = chosen !== null && active![1] === 'foot' ? lays[chosen].hip : null

  return <div ref={ref} className="trail-room">
    {room.width > 0 && <div className="trail-picture trail-walk" style={{ width: bounds.width * zoom, height: bounds.height * zoom }}>
      {lays.map((leg, i) => <div key={i} className="trail-limb">
        <img src={images.tail} alt="" draggable={false} style={limb('tail', leg.knee, leg.foot, leg.bend)} />
        <img src={images.head} alt="" draggable={false} style={limb('head', leg.hip, leg.knee, leg.bend)} />
      </div>)}
      <img src={images.body} alt={WALK_PART_WORDS.body} draggable={false} style={{ ...place({ x: 0, y: 0 }), width: body.width * zoom, height: body.height * zoom }} />
      {reach && <span className="trail-reach" style={{ ...place(reach), width: reachAcross, height: reachAcross }} />}
      {legs.map((leg, i) => {
        const { knee, foot: drawn } = lays[i]
        const name = legName(i)
        const tag = (key: string, text: string) => focus === key && <span className="trail-tag">{text}</span>
        const [hip, foot] = [`hip-${i}`, `foot-${i}`]
        const short = Math.hypot(middle(leg.foot).x - drawn.x, middle(leg.foot).y - drawn.y) > 0.75
        const turn = (): void => void save((now) => ({ legs: turnedKnee(now.legs, i, both) }))
        return <div key={i} role="group" aria-label={name}>
          <button type="button" className="trail-ring trail-hip" aria-label={`${name} 붙는 곳 ${leg.hip.join(', ')}`} style={place(middle(leg.hip))}
            {...handle(hip, zoom, (now, dx, dy) => ({ legs: movedLegs(now, i, 'hip', dx, dy, both) }))}>{tag(hip, `붙는 곳 ${leg.hip.join(', ')}`)}</button>
          <button type="button" className="trail-knee" data-joint={`knee-${i}`} aria-label={`${name} 무릎 뒤집기`} title="누르면 무릎이 반대쪽으로 굽습니다"
            style={place(knee)} onFocus={() => setFocus(`knee-${i}`)} onBlur={() => setFocus(null)} onClick={turn}>{tag(`knee-${i}`, '무릎 뒤집기')}</button>
          <button type="button" className="trail-dot trail-foot" data-short={short || undefined} aria-label={`${name} 발 ${leg.foot.join(', ')}`} style={place(middle(leg.foot))}
            {...handle(foot, zoom, (now, dx, dy) => ({ legs: movedLegs(now, i, 'foot', dx, dy, both) }))}>{tag(foot, short ? '다리가 닿지 않습니다' : `발 ${leg.foot.join(', ')}`)}</button>
        </div>
      })}
      <div className="trail-stride" style={{ left: front.left, top: front.top - 30, width: stride * zoom }}>
        <span className="trail-tag">보폭 {stride}px{gait.limit < stride && ` · 이 다리로는 ${Math.floor(gait.limit)}px까지`}</span>
        <button type="button" className="trail-corner" aria-label={`보폭 ${stride}px`} title="발이 한 번에 내딛는 거리입니다"
          {...handle('stride', zoom, (now, dx) => ({ stride: strideIn(now.stride + dx) }))} />
      </div>
    </div>}
    <div className="trail-leg-parts">{(['head', 'tail'] as const).map((id) => {
      const part = id === 'head' ? upper : lower
      const own = fitZoom(part, { width: PART_ROOM, height: PART_ROOM })
      return <figure key={id} data-part={id}>
        <figcaption>{WALK_PART_WORDS[id]}</figcaption>
        <div className="trail-picture" style={{ width: part.width * own, height: part.height * own }}>
          <img src={images[id]} alt={WALK_PART_WORDS[id]} draggable={false} style={{ width: '100%', height: '100%' }} />
          {(['front', 'back'] as const).map((joint) => {
            const key = `${id}-${joint}`
            const word = JOINT_WORDS[id][joint]
            const at = middle(part[joint]!)
            return <button key={joint} type="button" className={joint === 'front' ? 'trail-ring trail-hip' : 'trail-dot'} aria-label={`${WALK_PART_WORDS[id]} ${word} ${part[joint]!.join(', ')}`}
              style={{ left: at.x * own, top: at.y * own }}
              {...handle(key, own, (now, dx, dy) => ({ points: { [id]: movedLegJoint(now.parts[id]!, joint, dx, dy) } }))}>
              {focus === key && <span className="trail-tag">{word} {part[joint]!.join(', ')}</span>}
            </button>
          })}
        </div>
      </figure>
    })}</div>
    <div className="trail-walk-bar">
      <button type="button" className="ws-btn" aria-pressed={both} title="맞은편 다리도 거울처럼 함께 움직입니다" onClick={() => setBoth((on) => !on)}>좌우 같이</button>
      <button type="button" className="ws-btn" disabled={legs.length === WALK_COUNTS.at(-1)} onClick={() => void save((now) => ({ legs: withPair(now.legs, now.parts.body!) }))}>다리 한 쌍 더하기</button>
      <button type="button" className="ws-btn" disabled={legs.length === WALK_COUNTS[0]}
        // The chosen leg stays chosen while this is pressed.
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => void save((now) => ({ legs: withoutPair(now.legs, chosen === null ? now.legs.length / 2 - 1 : Math.floor(chosen / 2)) }))}>{chosen === null ? '맨 뒤' : `${Math.floor(chosen / 2) + 1}번째`} 쌍 빼기</button>
    </div>
    <p className="trail-way" aria-hidden="true">앞 →</p>
  </div>
}
