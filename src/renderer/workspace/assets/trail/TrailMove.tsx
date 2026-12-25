import { useEffect, useMemo, useRef, useState } from 'react'
import { fitZoom } from '../../../common/pictureZoom'
import type { AssetViewpoint } from '../../../../shared/mannequin'
import { TRAIL_COUNT, type SnakeTrail, type TrailView } from '../../../../shared/trail'
import { crawl, crawled, crawler, longestSnake, quarterPieces, sidePieces, topPieces, type Crawler, type Sides } from './snakePieces'
import { arrowMove, followPointer, useSize } from './trailDrag'
import { clamp, countAt, previewWay, type Spot } from './trailGeometry'
import type { TrailAct } from './TrailStep'
import { usePictures } from './usePictures'

/** Seconds for one time around. */
const ROUND = 9

interface Way { width: number; height: number; length: number; at: (distance: number) => Spot; seen: (spot: Spot) => Spot; corners: Spot[] }

const seenAsIs = (spot: Spot): Spot => spot
/** The way of the view from above turned to go along the lines of a quarter view's floor; `at` is on the floor as it is. */
function slantedWay(trail: SnakeTrail): Way {
  const { width, height, length, at } = previewWay(trail)
  const turned = ({ x, y }: Spot): Spot => ({ x: (x - y + height) * Math.SQRT1_2, y: (x + y) * Math.SQRT1_2 })
  const seen = ({ x, y }: Spot): Spot => ({ x, y: y / 2 })
  const across = (width + height) * Math.SQRT1_2
  return { width: across, height: across / 2, length, seen, at: (distance) => turned(at(distance)),
    corners: [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }].map((corner) => seen(turned(corner))) }
}
/** To and fro on a level floor, long enough for the longest snake to lie straight. */
function levelWay(trail: SnakeTrail): Way {
  const width = longestSnake(trail, TRAIL_COUNT.max) * 1.25
  return { width, height: 0, length: width * 2, seen: seenAsIs, corners: [{ x: 0, y: 0 }, { x: width, y: 0 }],
    at: (distance) => { const d = ((distance % (width * 2)) + width * 2) % (width * 2); return { x: d < width ? d : width * 2 - d, y: 0 } } }
}
const roundWay = (trail: SnakeTrail): Way => {
  const way = previewWay(trail)
  return { ...way, seen: seenAsIs, corners: [{ x: 0, y: 0 }, { x: way.width, y: 0 }, { x: way.width, y: way.height }, { x: 0, y: way.height }] }
}

/**
 * The snake as the game lays it, around a way with straights and corners. Its tail is dragged to set the body's length.
 * W223: in a quarter view the way goes along the floor's own lines, and from the side to and fro on the floor.
 */
export function TrailMove({ trail, camera, images, act }: { trail: SnakeTrail; camera: AssetViewpoint; images: TrailView['images']; act: TrailAct }): React.JSX.Element {
  const [ref, room] = useSize()
  const canvas = useRef<HTMLCanvasElement>(null)
  const handle = useRef<HTMLButtonElement>(null)
  const [playing, play] = useState(true)
  const [pulled, pull] = useState<number | null>(null)
  const count = pulled ?? trail.count
  const gone = useRef(0)
  const pictures = usePictures(images)
  const way = useMemo(() => camera === 'top-down' ? roundWay(trail) : camera === 'quarter' ? slantedWay(trail) : levelWay(trail), [trail, camera])
  const snake = useRef<Crawler | null>(null)
  const sides = useRef<Sides>([])
  // From the side it starts where the longest snake is seen whole; one that only grew stays where it is.
  useEffect(() => { snake.current = null; sides.current = []; if (camera === 'side') gone.current = way.width * 0.8 }, [camera, way.width])
  const margin = Math.max(trail.head.width, trail.head.height, trail.body.height, trail.tail.height) / (camera === 'side' ? 1 : 2)
  // At a slant the pieces lie above their way.
  const rise = camera === 'quarter' ? trail.body.height / 2 : 0
  const zoom = fitZoom({ width: way.width + margin * 2, height: way.height + rise + margin * 2 }, { width: room.width - 48, height: room.height - 48 })
  const origin = { x: (room.width - way.width * zoom) / 2, y: (room.height - (way.height - rise) * zoom) / 2 }

  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context || !pictures || !room.width) return
    const ratio = window.devicePixelRatio
    canvas.current!.width = room.width * ratio
    canvas.current!.height = room.height * ratio
    let frame = 0
    let before: number | null = null
    const draw = (time: number): void => {
      const seconds = playing && pulled === null && before !== null ? Math.min(time - before, 100) / 1000 : 0
      before = time
      const from = way.at(gone.current)
      gone.current += seconds * way.length / ROUND
      const path = (back: number): Spot => way.at(gone.current - back)
      if (camera === 'side') snake.current = crawl(trail, snake.current ?? crawler(from.x, way.length), snake.current ? way.at(gone.current).x - from.x : 0, seconds)
      const pieces = camera === 'side' ? sidePieces(trail, count, snake.current!, sides.current)
        : camera === 'quarter' ? quarterPieces(trail, count, path, sides.current) : topPieces(trail, count, path)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, room.width, room.height)
      context.strokeStyle = '#5c5c5c'
      context.setLineDash([4, 6])
      context.beginPath()
      way.corners.forEach(({ x, y }) => context.lineTo(origin.x + x * zoom, origin.y + y * zoom))
      context.closePath()
      context.stroke()
      context.imageSmoothingEnabled = false
      for (const { id, pivot, matrix: [a, b, c, d, x, y] } of pieces) {
        context.save()
        context.translate(origin.x, origin.y)
        context.scale(zoom, zoom)
        context.transform(a, b, c, d, x, y)
        context.drawImage(pictures[id], -pivot[0], -pivot[1])
        context.restore()
      }
      const { pivot, matrix: [a, b, c, d, x, y] } = pieces.find(({ id }) => id === 'tail')!
      if (handle.current) {
        // The left end of the tail's picture, on the line of its joint.
        const down = trail.tail.front[1] - pivot[1]
        handle.current.style.left = `${origin.x + (x - a * pivot[0] + c * down) * zoom}px`
        handle.current.style.top = `${origin.y + (y - b * pivot[0] + d * down) * zoom}px`
      }
      if (playing && pulled === null) frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [pictures, trail, camera, way, count, pulled, playing, room.width, room.height, zoom, origin.x, origin.y])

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
        const lain = snake.current
        const path = camera === 'side' && lain ? (back: number): Spot => ({ x: crawled(lain, back), y: 0 }) : (back: number): Spot => way.seen(way.at(gone.current - back))
        const at = (dx: number, dy: number): number => countAt(trail, (d) => path(-d), -trail.tail.front[0], { x: (x + dx - origin.x) / zoom, y: camera === 'side' ? 0 : (y + dy - origin.y) / zoom })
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
