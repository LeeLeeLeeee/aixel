import { useEffect, useMemo, useRef, useState } from 'react'
import { fitZoom } from '../../../common/pictureZoom'
import type { TrailPartId, TrailView, WalkTrail } from '../../../../shared/trail'
import { useSize } from './trailDrag'
import type { Spot } from './trailGeometry'
import { usePictures } from './usePictures'
import { gaitOf, standing, stepWalker, TICK, walkerLegs, type Walker } from './walkGait'
import { middle } from './walkGeometry'

/** Steps of one foot a second. */
const PACE = 1.6

/** W222: the body on its legs as the game steps it, round the floor by itself or after the pressed pointer. */
export function WalkMove({ trail, images }: { trail: WalkTrail; images: TrailView['images'] }): React.JSX.Element {
  const [ref, room] = useSize()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [playing, play] = useState(true)
  const pictures = usePictures(images)
  const gait = useMemo(() => gaitOf(trail), [trail])
  const walker = useRef<Walker | null>(null)
  const corner = useRef(1)
  /** Where the pressed pointer is, in source px of the floor. */
  const lead = useRef<Spot | null>(null)
  const size = 2 * Math.max(...gait.legs.map(({ home }) => Math.hypot(home.x, home.y)), Math.hypot(trail.body.width, trail.body.height) / 2)
  const [width, height] = [size * 2.4, size * 1.1]
  const zoom = fitZoom({ width: width + size, height: height + size }, { width: room.width - 32, height: room.height - 72 })
  const origin = { x: (room.width - width * zoom) / 2, y: (room.height - height * zoom) / 2 }

  useEffect(() => { walker.current = null; corner.current = 1 }, [gait])
  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context || !pictures || !room.width) return
    const ratio = window.devicePixelRatio
    canvas.current!.width = room.width * ratio
    canvas.current!.height = room.height * ratio
    const corners: Spot[] = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]
    const step = Math.max(gait.stride, 4) * PACE * TICK
    const tick = (now: Walker): Walker => {
      const to = lead.current ?? corners[corner.current]
      const [x, y] = [to.x - now.at.x, to.y - now.at.y]
      const far = Math.hypot(x, y)
      if (far <= step && !lead.current) corner.current = (corner.current + 1) % corners.length
      return stepWalker(gait, now, far <= step ? { x, y } : { x: x * step / far, y: y * step / far })
    }
    let frame = 0
    let before: number | null = null
    let owed = 0
    const draw = (time: number): void => {
      if (playing && before !== null) owed += Math.min(time - before, 100) / 1000
      before = time
      let now = walker.current ?? standing(gait, corners[0])
      for (; owed >= TICK; owed -= TICK) now = tick(now)
      walker.current = now
      const put = (id: TrailPartId, at: Spot, angle: number, flip: number, own: number, pivot: Spot): void => {
        context.save()
        context.translate(origin.x + at.x * zoom, origin.y + at.y * zoom)
        context.rotate(angle)
        context.scale(zoom, zoom * flip)
        context.rotate(-own)
        context.drawImage(pictures[id], -pivot.x, -pivot.y)
        context.restore()
      }
      const limb = (id: 'head' | 'tail', from: Spot, to: Spot, side: number): void => {
        const [front, back] = [middle(trail[id].front), middle(trail[id].back)]
        put(id, from, Math.atan2(to.y - from.y, to.x - from.x), side, Math.atan2(back.y - front.y, back.x - front.x), front)
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, room.width, room.height)
      context.imageSmoothingEnabled = false
      // Marks on the floor, so a foot that is down is seen to stay.
      context.fillStyle = '#5c5c5c'
      const gap = Math.max(1, Math.round(gait.stride / 2)) * zoom
      const apart = gap < 12 ? gap * Math.ceil(12 / gap) : gap
      for (let x = origin.x % apart; x < room.width; x += apart) for (let y = origin.y % apart; y < room.height; y += apart) context.fillRect(x - 1, y - 1, 2, 2)
      for (const { hip, knee, foot, side } of walkerLegs(gait, now)) {
        limb('tail', knee, foot, side)
        limb('head', hip, knee, side)
      }
      put('body', now.at, now.angle, now.flip, 0, { x: trail.body.width / 2, y: trail.body.height / 2 })
      if (playing) frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [pictures, trail, gait, playing, room.width, room.height, width, height, zoom, origin.x, origin.y])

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
    <p className="trail-way">누르고 끌면 그쪽으로 걷습니다</p>
  </div>
}
