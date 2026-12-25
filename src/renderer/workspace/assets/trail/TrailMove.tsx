import { useEffect, useMemo, useRef, useState } from 'react'
import { fitZoom } from '../../../common/pictureZoom'
import { layTrail, TRAIL_COUNT, type SnakeTrail, type TrailPartId, type TrailPose, type TrailView } from '../../../../shared/trail'
import { arrowMove, followPointer, useSize } from './trailDrag'
import { clamp, countAt, previewWay } from './trailGeometry'
import type { TrailAct } from './TrailStep'
import { usePictures } from './usePictures'

/** Seconds for one time around. */
const ROUND = 9

/** The snake as the game lays it, around a way with straights and corners. Its tail is dragged to set the body's length. */
export function TrailMove({ trail, images, act }: { trail: SnakeTrail; images: TrailView['images']; act: TrailAct }): React.JSX.Element {
  const [ref, room] = useSize()
  const canvas = useRef<HTMLCanvasElement>(null)
  const handle = useRef<HTMLButtonElement>(null)
  const [playing, play] = useState(true)
  const [pulled, pull] = useState<number | null>(null)
  const count = pulled ?? trail.count
  const gone = useRef(0)
  const pictures = usePictures(images)
  const way = useMemo(() => previewWay(trail), [trail])
  const margin = Math.max(trail.head.width, trail.head.height, trail.body.height, trail.tail.height) / 2
  const zoom = fitZoom({ width: way.width + margin * 2, height: way.height + margin * 2 }, { width: room.width - 48, height: room.height - 48 })
  const origin = { x: (room.width - way.width * zoom) / 2, y: (room.height - way.height * zoom) / 2 }

  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context || !pictures || !room.width) return
    const ratio = window.devicePixelRatio
    canvas.current!.width = room.width * ratio
    canvas.current!.height = room.height * ratio
    let frame = 0
    let before: number | null = null
    const draw = (time: number): void => {
      if (playing && pulled === null && before !== null) gone.current += Math.min(time - before, 100) / 1000 * way.length / ROUND
      before = time
      const lay = layTrail(trail, count, (back) => way.at(gone.current - back))
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, room.width, room.height)
      context.strokeStyle = '#5c5c5c'
      context.setLineDash([4, 6])
      context.strokeRect(origin.x, origin.y, way.width * zoom, way.height * zoom)
      context.imageSmoothingEnabled = false
      const put = (id: TrailPartId, pose: TrailPose, [x, y]: readonly [number, number]): void => {
        context.save()
        context.translate(origin.x + pose.x * zoom, origin.y + pose.y * zoom)
        context.rotate(pose.angle)
        context.scale(pose.stretch * zoom, zoom)
        context.drawImage(pictures[id], -x, -y)
        context.restore()
      }
      const pieces = [
        { id: 'tail' as const, pose: lay.tail, pivot: trail.tail.front },
        ...lay.bodies.toReversed().map((pose) => ({ id: 'body' as const, pose, pivot: trail.body.front })),
        { id: 'head' as const, pose: lay.head, pivot: [trail.head.width / 2, trail.head.height / 2] as const }
      ]
      for (const { id, pose, pivot } of pieces.sort((a, b) => a.pose.depth - b.pose.depth)) put(id, pose, pivot)
      if (handle.current) {
        const { x, y, angle } = lay.tail
        handle.current.style.left = `${origin.x + (x - Math.cos(angle) * trail.tail.front[0]) * zoom}px`
        handle.current.style.top = `${origin.y + (y - Math.sin(angle) * trail.tail.front[0]) * zoom}px`
      }
      if (playing && pulled === null) frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [pictures, trail, way, count, pulled, playing, room.width, room.height, zoom, origin.x, origin.y])

  const save = (change: (now: number) => number): Promise<boolean> => act(({ hash, doc }) => {
    if (doc.kind !== 'snake') return null
    const next = clamp(change(doc.count), TRAIL_COUNT.min, TRAIL_COUNT.max)
    return next === doc.count ? null : { kind: 'edit', hash, doc: { count: next, joined: doc.joined, points: {} } }
  })
  return <div ref={ref} className="trail-room">
    <canvas ref={canvas} className="trail-move" role="img" aria-label={`몸통 ${count}개인 뱀이 직선과 모퉁이를 지나는 모습`} />
    <button ref={handle} type="button" className="trail-dot trail-tail-end" aria-label={`꼬리 끝 · 몸통 ${count}개`} title="꼬리를 끌면 몸통 수가 바뀝니다"
      onPointerDown={(event) => {
        const box = ref.current!.getBoundingClientRect()
        const [x, y] = [event.clientX - box.left, event.clientY - box.top]
        const at = (dx: number, dy: number): number => countAt(trail, way.at, gone.current - trail.tail.front[0], {
          x: (x + dx - origin.x) / zoom, y: (y + dy - origin.y) / zoom
        })
        pull(count)
        followPointer(event, (dx, dy) => pull(at(dx, dy)), (moved) => {
          if (!moved || Math.hypot(...moved) < 3) return pull(null)
          void save(() => at(...moved)).finally(() => pull(null))
        })
      }}
      onKeyDown={(event) => {
        const by = arrowMove(event)
        if (by) void save((now) => now + (by[0] || -by[1]))
      }}><span className="trail-tag">몸통 {count}</span></button>
    <button type="button" className="ws-btn trail-play" onClick={() => play((on) => !on)}>{playing ? '멈추기' : '움직이기'}</button>
  </div>
}
