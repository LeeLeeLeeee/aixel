import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { JUMP_LIMIT, jumpPx, type CutJump, type PartJump, type SequenceRoom, type Shift } from '../../../shared/sequence'
import { followDrag } from './drag'
import type { LineCut } from './line'
import type { CutPicture } from './pictures'

const [BLUE, RED, GREEN] = ['#5db7ff', '#ff5a4d', '#5fd48a']
const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value))

const tinted = new WeakMap<HTMLImageElement, HTMLCanvasElement>()
function blue(image: HTMLImageElement): HTMLCanvasElement {
  const known = tinted.get(image)
  if (known) return known
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.drawImage(image, 0, 0)
    ctx.globalCompositeOperation = 'source-atop'
    ctx.fillStyle = BLUE
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  tinted.set(image, canvas)
  return canvas
}

/** The spot of the floor the person dropped at `at` stands on. */
export function standAt(room: SequenceRoom, at: Shift): Shift {
  const x = Math.round(clamp(at.x, 0, room.width))
  if (!room.floors.length) return { x, y: Math.round(clamp(at.y, 0, room.height)) }
  const under = room.floors.filter(({ left, right }) => x >= left && x < right)
  const [floor] = (under.length ? under : room.floors).toSorted((a, b) => Math.abs(a.y - at.y) - Math.abs(b.y - at.y))
  return { x: clamp(x, floor.left, floor.right), y: floor.y }
}

interface Props {
  room: SequenceRoom | null
  roomPictures: HTMLImageElement[] | null
  area: { width: number; height: number }
  zoom: number
  person: Shift
  setPerson: (at: Shift) => void
  shown: LineCut
  picture: CutPicture
  /** Set while a cut is being fixed: its neighbour, and how far the cut is dragged so far. */
  fixing: { neighbour: CutPicture | null; other: LineCut | null; offset: Shift } | null
  /** The two cuts of the jump to mark. */
  mark: { from: LineCut; jump: CutJump; offset: Shift } | null
  onOffset: (offset: Shift) => void
  onMoved: (offset: Shift) => void
}

export function SequenceCanvas(p: Props): React.JSX.Element {
  const { room, area, zoom, person, shown, picture, fixing, mark } = p
  const canvas = useRef<HTMLCanvasElement>(null)
  const [cam, setCam] = useState<Shift | null>(null)
  const [holding, setHolding] = useState(false)
  const view = { x: area.width / zoom, y: area.height / zoom }
  // A room smaller than the screen stands in its middle.
  const within = (at: number, size: number, seen: number): number => size <= seen ? (size - seen) / 2 : clamp(at, 0, size - seen)
  const wanted = cam ?? { x: person.x - view.x / 2, y: person.y - view.y * 0.8 }
  const at = room ? { x: within(wanted.x, room.width, view.x), y: within(wanted.y, room.height, view.y) } : wanted
  const toScreen = (x: number, y: number): [number, number] => [Math.round((x - at.x) * zoom), Math.round((y - at.y) * zoom)]
  /** Where a cut's cell (0, 0) is in the room: canvas middle on the person, floor row on the floor. */
  const cornerOf = ({ motion }: LineCut, by: Shift = { x: 0, y: 0 }): Shift =>
    ({ x: person.x - Math.floor(motion.width / 2) + by.x, y: person.y - motion.floor - 1 + by.y })

  useLayoutEffect(() => {
    const node = canvas.current
    const ctx = node?.getContext('2d')
    if (!node || !ctx) return
    const ratio = devicePixelRatio
    const [width, height] = [Math.round(area.width * ratio), Math.round(area.height * ratio)]
    if (node.width !== width || node.height !== height) Object.assign(node, { width, height })
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, area.width, area.height)
    const put = (image: HTMLImageElement | HTMLCanvasElement, corner: Shift): void => {
      const [x, y] = toScreen(corner.x, corner.y)
      const [w, h] = image instanceof HTMLImageElement ? [image.naturalWidth, image.naturalHeight] : [image.width, image.height]
      ctx.drawImage(image, x, y, w * zoom, h * zoom)
    }
    if (room) p.roomPictures?.forEach((image, i) => put(image, room.pictures[i]))
    else {
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, toScreen(0, person.y)[1], area.width, 1)
    }
    if (fixing?.neighbour && fixing.other) {
      ctx.globalAlpha = 0.55
      put(blue(fixing.neighbour.shown), cornerOf(fixing.other))
      ctx.globalAlpha = 0.8
    }
    put(picture.shown, cornerOf(shown, fixing?.offset))
    ctx.globalAlpha = 1
    if (!mark) return
    const corner = cornerOf(mark.from, mark.offset)
    const line = (part: PartJump, by: Shift, color: string, thick: number, down: number): number => {
      const [left, top] = toScreen(corner.x + part.from.left + by.x, corner.y + part.from.bottom + 1 + by.y)
      ctx.fillStyle = color
      ctx.fillRect(left, top + down, (part.from.right - part.from.left + 1) * zoom, thick)
      return top + down
    }
    for (const [name, part, atTop] of [['머리', mark.jump.head, true], ['발', mark.jump.foot, false]] as const) {
      const px = jumpPx(part)
      if (!part || px === null) continue
      const color = px > JUMP_LIMIT ? RED : GREEN
      const edge = atTop ? { ...part, from: { ...part.from, bottom: part.from.top - 1 } } : part
      line(edge, { x: 0, y: 0 }, BLUE, 2, atTop ? 0 : 2)
      const y = line(edge, part, color, 2, atTop ? 0 : 6)
      const text = `${name} ${px}px`
      ctx.font = '600 12px Inter, "Noto Sans KR", system-ui'
      ctx.textBaseline = 'middle'
      const [x] = toScreen(person.x + 26, 0)
      ctx.fillStyle = '#000d'
      ctx.fillRect(x, y - 10, ctx.measureText(text).width + 12, 20)
      ctx.fillStyle = px > JUMP_LIMIT ? '#ff9a8f' : '#86efac'
      ctx.fillText(text, x + 6, y)
    }
  })

  const onPerson = (event: PointerEvent): boolean => {
    const box = canvas.current!.getBoundingClientRect()
    const corner = cornerOf(shown, fixing?.offset)
    const [x, y] = [(event.clientX - box.left) / zoom + at.x - corner.x, (event.clientY - box.top) / zoom + at.y - corner.y]
    const { left, top, right, bottom } = picture.drawn
    return x >= left - 3 && x <= right + 4 && y >= top - 3 && y <= bottom + 4
  }
  const press = (event: PointerEvent): void => {
    if (event.button !== 0) return
    const start = { cam: at, person }
    const touched = onPerson(event)
    setHolding(true)
    if (touched && fixing) {
      let offset = fixing.offset
      return followDrag(event, (dx, dy) => {
        offset = { x: Math.round(dx / zoom), y: Math.round(dy / zoom) }
        p.onOffset(offset)
      }, (kept) => {
        setHolding(false)
        if (kept) p.onMoved(offset)
        else p.onOffset({ x: 0, y: 0 })
      })
    }
    // The room stays where it is while the person is carried over it.
    setCam(at)
    followDrag(event, (dx, dy) => {
      const by = { x: dx / zoom, y: dy / zoom }
      if (!touched) return setCam({ x: start.cam.x - by.x, y: start.cam.y - by.y })
      if (room) p.setPerson(standAt(room, { x: start.person.x + by.x, y: start.person.y + by.y }))
    }, (kept) => {
      setHolding(false)
      if (kept) return
      setCam(start.cam)
      p.setPerson(start.person)
    })
  }
  const keys = (event: KeyboardEvent): void => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (!step || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    if (fixing) return p.onMoved({ x: step[0], y: step[1] })
    if (room) p.setPerson(standAt(room, { x: person.x + step[0] * 8, y: person.y + step[1] * 8 }))
  }
  return <canvas ref={canvas} className="sq-canvas" tabIndex={0} data-holding={holding || undefined}
    aria-label={`${shown.motion.name} 컷 ${shown.n + 1}${room ? ` · ${room.name}` : ''}`} onPointerDown={press} onKeyDown={keys} />
}
