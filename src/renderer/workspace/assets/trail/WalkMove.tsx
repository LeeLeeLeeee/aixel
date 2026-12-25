import { useEffect, useMemo, useRef, useState } from 'react'
import { fitZoom } from '../../../common/pictureZoom'
import type { AssetViewpoint } from '../../../../shared/mannequin'
import type { TrailPartId, TrailView, WalkTrail } from '../../../../shared/trail'
import { bodyTurn, flat, legLight, legOrder, seen } from '../../../../shared/trailStand'
import { useSize } from './trailDrag'
import type { Spot } from './trailGeometry'
import { usePictures } from './usePictures'
import { gaitOf, standing, stepWalker, TICK, walkerLegs, walkerMiddle, type Walker } from './walkGait'
import { middle } from './walkGeometry'

/** Steps of one foot a second. */
const PACE = 1.6

/** W222: the body on its legs as the game steps it, round the floor by itself or after the pressed pointer; from the side to and fro. */
export function WalkMove({ trail, camera, images }: { trail: WalkTrail; camera: AssetViewpoint; images: TrailView['images'] }): React.JSX.Element {
  const [ref, room] = useSize()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [playing, play] = useState(true)
  const pictures = usePictures(images)
  const gait = useMemo(() => gaitOf(trail, camera), [trail, camera])
  const walker = useRef<Walker | null>(null)
  const corner = useRef(1)
  /** Where the pressed pointer is, in source px of the picture. */
  const lead = useRef<Spot | null>(null)
  const size = 2 * Math.max(...gait.legs.map(({ home }) => { const { x, y } = seen(home, camera); return Math.hypot(x, y) }), Math.hypot(trail.body.width, trail.body.height) / 2)
  const [width, height] = [size * 2.4, camera === 'side' ? 0 : size * 1.1]
  // The body is above the spot it stands on.
  const tall = gait.rise + trail.body.height / 2
  const over = camera === 'top-down' ? size / 2 : tall
  const zoom = fitZoom({ width: width + size, height: height + over + (camera === 'side' ? 8 : size / 2) }, { width: room.width - 32, height: room.height - 72 })
  const origin = { x: (room.width - width * zoom) / 2, y: (room.height - (height + over + (camera === 'side' ? 8 : size / 2)) * zoom) / 2 + over * zoom }

  useEffect(() => { walker.current = null; corner.current = 1 }, [gait])
  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context || !pictures || !room.width) return
    const ratio = window.devicePixelRatio
    canvas.current!.width = room.width * ratio
    canvas.current!.height = room.height * ratio
    // Along the floor's own lines in a quarter view.
    const corners: Spot[] = camera === 'side' ? [{ x: 0, y: 0 }, { x: width, y: 0 }]
      : camera === 'quarter' ? [{ x: width / 2 - height, y: height / 2 }, { x: width / 2, y: 0 }, { x: width / 2 + height, y: height / 2 }, { x: width / 2, y: height }]
        : [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]
    const step = Math.max(gait.stride, 4) * PACE * TICK
    const tick = (now: Walker): Walker => {
      const to = lead.current ?? corners[corner.current]
      const at = seen(now.at, camera)
      const [x, y] = [to.x - at.x, camera === 'side' ? 0 : to.y - at.y]
      const far = Math.hypot(x, y)
      if (far <= step && !lead.current) corner.current = (corner.current + 1) % corners.length
      return stepWalker(gait, now, flat(far <= step ? { x, y } : { x: x * step / far, y: y * step / far }, camera))
    }
    let frame = 0
    let before: number | null = null
    let owed = 0
    const draw = (time: number): void => {
      if (playing && before !== null) owed += Math.min(time - before, 100) / 1000
      before = time
      let now = walker.current ?? standing(gait, flat(corners[0], camera))
      for (; owed >= TICK; owed -= TICK) now = tick(now)
      walker.current = now
      const put = (id: TrailPartId, at: Spot, angle: number, flip: number, own: number, pivot: Spot, along = 1): void => {
        context.save()
        context.translate(origin.x + at.x * zoom, origin.y + at.y * zoom)
        context.rotate(angle)
        context.scale(zoom * along, zoom * flip)
        context.rotate(-own)
        context.drawImage(pictures[id], -pivot.x, -pivot.y)
        context.restore()
      }
      const limb = (id: 'head' | 'tail', from: Spot, to: Spot, side: number): void => {
        const [front, back] = [middle(trail[id].front), middle(trail[id].back)]
        const along = camera === 'side' ? Math.hypot(to.x - from.x, to.y - from.y) / Math.hypot(back.x - front.x, back.y - front.y) : 1
        put(id, from, Math.atan2(to.y - from.y, to.x - from.x), side, Math.atan2(back.y - front.y, back.x - front.x), front, along)
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, room.width, room.height)
      context.imageSmoothingEnabled = false
      // Marks on the floor, so a foot that is down is seen to stay.
      context.fillStyle = '#5c5c5c'
      const gap = Math.max(1, Math.round(gait.stride / 2)) * zoom
      const apart = gap < 12 ? gap * Math.ceil(12 / gap) : gap
      if (camera === 'side') {
        context.fillRect(0, origin.y, room.width, 2)
        for (let x = origin.x % apart; x < room.width; x += apart) context.fillRect(x - 1, origin.y, 2, 8)
      } else {
        const down = camera === 'quarter' ? apart / 4 : apart
        for (let y = origin.y % (down * 2) - down * 2, row = 0; y < room.height; y += down, row++) {
          for (let x = origin.x % apart - (camera === 'quarter' && row % 2 ? apart / 2 : 0); x < room.width; x += apart) context.fillRect(x - 1, y - 1, 2, 2)
        }
      }
      const legs = walkerLegs(gait, now)
      const leg = (i: number): void => {
        const { hip, knee, foot, side } = legs[i]
        const light = legLight(gait, i, now, gait.unit)
        context.save()
        if (light < 1) context.filter = `brightness(${light})`
        limb('tail', knee, foot, side)
        limb('head', hip, knee, side)
        context.restore()
      }
      const { behind, before: ahead } = legOrder(gait, now)
      behind.forEach(leg)
      put('body', walkerMiddle(gait, now), bodyTurn(camera, now), now.flip, 0, { x: trail.body.width / 2, y: trail.body.height / 2 })
      ahead.forEach(leg)
      if (playing) frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [pictures, trail, camera, gait, playing, room.width, room.height, width, height, zoom, origin.x, origin.y])

  const follow = (event: React.PointerEvent<HTMLElement>): void => {
    const box = event.currentTarget.getBoundingClientRect()
    lead.current = { x: (event.clientX - box.left - origin.x) / zoom, y: (event.clientY - box.top - origin.y) / zoom }
  }
  return <div ref={ref} className="trail-room">
    <canvas ref={canvas} className="trail-move trail-lead" role="img" aria-label={`다리 ${trail.count}개로 걷는 모습. 누르고 있으면 그쪽으로 걷습니다`}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        follow(event)
        play(true)
      }}
      onPointerMove={(event) => { if (lead.current) follow(event) }}
      onPointerUp={() => { lead.current = null }} onPointerCancel={() => { lead.current = null }} />
    <button type="button" className="ws-btn trail-play" onClick={() => play((on) => !on)}>{playing ? '멈추기' : '움직이기'}</button>
    <p className="trail-way">{camera === 'side' ? '누르고 좌우로 끌면 그쪽으로 걷습니다' : '누르고 끌면 그쪽으로 걷습니다'}</p>
  </div>
}
