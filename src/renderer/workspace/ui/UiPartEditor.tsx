import { useMemo, useRef, type CSSProperties, type PointerEvent } from 'react'
import { linePoints } from '../../../core/methods/pixel/tools/line'
import { leastSize, paintPicture, partOfPicture, pictureName, pictureOf, resizedPicture, sliceOf, maxSide, unpackPicture, withPicture, withSlice, type UiEdges, type UiParts, type UiPictureKey } from '../../../shared/ui'
import { DragHandle } from '../effects/DragHandle'
import { useUiPreview, type UiGesture } from './useUiEdits'
import { UiPicture, useBoxSize } from './UiPicture'

export type UiTool = 'lines' | 'pencil' | 'eraser' | 'picker'
/** Which four lines are on the picture: the corners that keep their shape, or the place of a bar's fill. */
export type UiLines = 'slice' | 'inset'

const SIDES = ['왼쪽', '위쪽', '오른쪽', '아래쪽'] as const
const LINES: Readonly<Record<UiLines, string>> = { slice: '모서리 선', inset: '채움 자리 선' }

/** One picture large, with its lines to drag and its cells to paint. */
export function UiPartEditor({ gesture, saved, picture: key, tool, lines, color, disabled, onPickColor }: {
  gesture: UiGesture; saved: UiParts; picture: UiPictureKey; tool: UiTool; lines: UiLines; color: string | null
  disabled: boolean; onPickColor: (color: string) => void
}): React.JSX.Element | null {
  const box = useRef<HTMLDivElement>(null)
  const room = useBoxSize(box)
  const parts = useUiPreview(gesture, saved)
  const stroke = useRef<{ id: number; last: { x: number; y: number }; points: { x: number; y: number }[]; color: string | null; erase: boolean; zoom: number } | null>(null)
  const picture = pictureOf(parts, key)
  const cells = useMemo(() => picture && unpackPicture(picture), [picture])
  const still = pictureOf(saved, key)
  if (!picture || !cells || !still) return <div className="ui-editor" ref={box} />
  const { width, height } = picture
  // While its corner is dragged the picture keeps the zoom it had.
  const zoom = Math.max(2, Math.min(24, Math.floor(Math.min((room.width - 150) / still.width, (room.height - 64) / still.height))))
  const name = pictureName(key)

  const place = (event: PointerEvent<HTMLDivElement>, scale: number): { x: number; y: number } => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: Math.floor((event.clientX - rect.left) / scale), y: Math.floor((event.clientY - rect.top) / scale) }
  }
  const paint = (event: PointerEvent<HTMLDivElement>): void => {
    const active = stroke.current
    if (active?.id !== event.pointerId) return
    const next = place(event, active.zoom)
    active.points.push(...linePoints(active.last, next))
    active.last = next
    const points = [...active.points]
    gesture.show((parts) => {
      const base = pictureOf(parts, key)
      return base ? withPicture(parts, key, paintPicture(base, points, active.color)) : parts
    })
  }
  const press = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || stroke.current) return
    const at = place(event, zoom)
    if (tool === 'picker') {
      const found = cells.cells[at.y * width + at.x]
      if (found) onPickColor(found)
      return
    }
    if (disabled || (tool === 'pencil' && !color)) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const erase = tool === 'eraser'
    stroke.current = { id: event.pointerId, last: at, points: [at], color: erase ? null : color, erase, zoom }
    paint(event)
  }
  const lift = (cancel: boolean): void => {
    const active = stroke.current
    if (!active) return
    stroke.current = null
    if (cancel) gesture.cancel()
    else gesture.drop(active.erase ? `${name} 지우기` : `${name} 칠하기`)
  }

  return <div className="ui-editor" ref={box}>
    <div className="ui-sheet" data-tool={tool} style={{ width: width * zoom, height: height * zoom, '--ui-zoom': `${zoom}px` } as CSSProperties}>
      <UiPicture cells={cells} scale={zoom} label={`${name} 그림`} />
      {tool === 'lines' ? null : <div className="ui-paint" role="application" aria-label={`${name} 칠하기`} aria-disabled={disabled}
        onPointerDown={press} onPointerMove={paint} onPointerUp={(event) => { paint(event); lift(false) }}
        onPointerCancel={() => lift(true)} onLostPointerCapture={() => lift(true)} />}
      <EdgeLines gesture={gesture} parts={parts} picture={key} kind={lines} zoom={zoom} disabled={disabled || tool !== 'lines'} />
      {tool === 'lines' ? <SizeHandle gesture={gesture} saved={saved} picture={key} zoom={zoom} width={width} height={height} disabled={disabled} /> : null}
    </div>
  </div>
}

function EdgeLines({ gesture, parts, picture: key, kind, zoom, disabled }: {
  gesture: UiGesture; parts: UiParts; picture: UiPictureKey; kind: UiLines; zoom: number; disabled: boolean
}): React.JSX.Element | null {
  const edgesOf = (whole: UiParts): UiEdges | null => kind === 'inset' ? whole.bar?.inset ?? null : sliceOf(whole, key)
  const put = (whole: UiParts, next: UiEdges): UiParts => kind === 'inset' ? whole.bar ? { ...whole, bar: { ...whole.bar, inset: next } } : whole : withSlice(whole, key, next)
  const edges = edgesOf(parts)
  const picture = pictureOf(parts, key)
  if (!edges || !picture || key === 'pointer' || key === 'bubble-tail') return null
  const sides = [picture.width, picture.height, picture.width, picture.height]
  const move = (side: number, by: number) => (parts: UiParts): UiParts => {
    const from = edgesOf(parts)
    const picture = pictureOf(parts, key)
    if (!from || !picture || !by) return parts
    const size = side % 2 === 0 ? picture.width : picture.height
    const next: UiEdges = [...from]
    next[side] = Math.max(0, Math.min(size - from[(side + 2) % 4] - 1, from[side] + by))
    return next[side] === from[side] ? parts : put(parts, next)
  }
  const reason = `${pictureName(key)} ${LINES[kind]} 옮기기`
  return <>{SIDES.map((name, side) => {
    const across = side % 2 === 0
    const at = side < 2 ? edges[side] : sides[side] - edges[side]
    const inward = side < 2 ? 1 : -1
    return <DragHandle key={name} name={`${kind}-${side}`} label={`${name} ${LINES[kind]}`} value={`${edges[side]}px`} disabled={disabled}
      className={`ui-line ui-line-${across ? 'across' : 'down'} ui-line-${kind}`} style={across ? { left: at * zoom } : { top: at * zoom }}
      start={() => ({
        move: (dx, dy) => gesture.show(move(side, inward * Math.round((across ? dx : dy) / zoom))),
        end: () => gesture.drop(reason), cancel: gesture.cancel
      })}
      nudge={(dx, dy, big) => {
        const by = across ? dx : dy
        if (by) gesture.nudge(move(side, inward * by * (big ? 8 : 1)))
      }}
      settle={() => gesture.drop(reason)}><span className="ui-line-tag">{edges[side]}</span></DragHandle>
  })}</>
}

function SizeHandle({ gesture, saved, picture: key, zoom, width, height, disabled }: {
  gesture: UiGesture; saved: UiParts; picture: UiPictureKey; zoom: number; width: number; height: number; disabled: boolean
}): React.JSX.Element {
  const reason = partOfPicture(key) === 'button' ? '단추 그림 크기 바꾸기' : `${pictureName(key)} 그림 크기 바꾸기`
  const least = leastSize(saved, key)
  const resize = (dx: number, dy: number) => (parts: UiParts): UiParts => {
    const base = pictureOf(parts, key)
    return base && (dx || dy) ? resizedPicture(parts, key, base.width + dx, base.height + dy) : parts
  }
  return <DragHandle name="picture-size" label="그림 크기" value={`${width}×${height}px, ${least.width}×${least.height}부터 ${maxSide(key)}까지`} disabled={disabled}
    className="ui-handle ui-handle-size" style={{ left: width * zoom, top: height * zoom }}
    start={() => ({
      move: (dx, dy) => gesture.show(resize(Math.round(dx / zoom), Math.round(dy / zoom))),
      end: () => gesture.drop(reason), cancel: gesture.cancel
    })}
    nudge={(dx, dy, big) => gesture.nudge(resize(dx * (big ? 8 : 1), dy * (big ? 8 : 1)))}
    settle={() => gesture.drop(reason)} />
}
