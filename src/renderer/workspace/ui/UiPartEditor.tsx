import { useMemo, useRef, type CSSProperties, type PointerEvent } from 'react'
import { linePoints } from '../../../core/methods/pixel/tools/line'
import { leastSize, paintPicture, partOfPicture, pictureName, pictureOf, resizedPicture, sliceOf, UI_SIDE, unpackPicture, withPicture, withSlice, type UiEdges, type UiParts, type UiPictureKey } from '../../../shared/ui'
import { DragHandle } from '../effects/DragHandle'
import { useShown, type Draft } from '../effects/draft'
import { UiPicture, useBoxSize } from './UiPicture'

export type UiTool = 'lines' | 'pencil' | 'eraser' | 'picker'
/** Which four lines are on the picture: the corners that keep their shape, or the place of a bar's fill. */
export type UiLines = 'slice' | 'inset'

const SIDES = ['왼쪽', '위쪽', '오른쪽', '아래쪽'] as const
const LINES: Readonly<Record<UiLines, string>> = { slice: '모서리 선', inset: '채움 자리 선' }

/** One picture large, with its lines to drag and its cells to paint. */
export function UiPartEditor({ draft, saved, picture: key, tool, lines, color, disabled, onPickColor }: {
  draft: Draft<UiParts>; saved: UiParts; picture: UiPictureKey; tool: UiTool; lines: UiLines; color: string | null
  disabled: boolean; onPickColor: (color: string) => void
}): React.JSX.Element | null {
  const box = useRef<HTMLDivElement>(null)
  const room = useBoxSize(box)
  const parts = useShown(draft, saved)
  const stroke = useRef<{ id: number; last: { x: number; y: number }; points: { x: number; y: number }[]; from: UiParts } | null>(null)
  const picture = pictureOf(parts, key)
  const cells = useMemo(() => picture && unpackPicture(picture), [picture])
  const still = pictureOf(saved, key)
  if (!picture || !cells || !still) return <div className="ui-editor" ref={box} />
  const { width, height } = picture
  // While its corner is dragged the picture keeps the zoom it had.
  const zoom = Math.max(2, Math.min(24, Math.floor(Math.min((room.width - 150) / still.width, (room.height - 64) / still.height))))
  const name = pictureName(key)

  const place = (event: PointerEvent<HTMLDivElement>): { x: number; y: number } => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: Math.floor((event.clientX - rect.left) / zoom), y: Math.floor((event.clientY - rect.top) / zoom) }
  }
  const paint = (event: PointerEvent<HTMLDivElement>): void => {
    const active = stroke.current
    if (active?.id !== event.pointerId) return
    const next = place(event)
    active.points.push(...linePoints(active.last, next))
    active.last = next
    draft.show(withPicture(active.from, key, paintPicture(pictureOf(active.from, key)!, active.points, tool === 'eraser' ? null : color)))
  }
  const press = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || stroke.current) return
    const at = place(event)
    if (tool === 'picker') {
      const found = cells.cells[at.y * width + at.x]
      if (found) onPickColor(found)
      return
    }
    if (disabled || (tool === 'pencil' && !color)) return
    const from = draft.from(saved)
    if (!from) return
    event.currentTarget.setPointerCapture(event.pointerId)
    stroke.current = { id: event.pointerId, last: at, points: [at], from }
    paint(event)
  }
  const lift = (cancel: boolean): void => {
    if (!stroke.current) return
    stroke.current = null
    if (cancel) draft.cancel()
    else draft.drop(tool === 'eraser' ? `${name} 지우기` : `${name} 칠하기`)
  }

  return <div className="ui-editor" ref={box}>
    <div className="ui-sheet" data-tool={tool} style={{ width: width * zoom, height: height * zoom, '--ui-zoom': `${zoom}px` } as CSSProperties}>
      <UiPicture cells={cells} scale={zoom} label={`${name} 그림`} />
      {tool === 'lines' ? null : <div className="ui-paint" role="application" aria-label={`${name} 칠하기`} aria-disabled={disabled}
        onPointerDown={press} onPointerMove={paint} onPointerUp={(event) => { paint(event); lift(false) }}
        onPointerCancel={() => lift(true)} onLostPointerCapture={() => lift(true)} />}
      <EdgeLines draft={draft} saved={saved} parts={parts} picture={key} kind={lines} zoom={zoom} disabled={disabled || tool !== 'lines'} />
      {tool === 'lines' ? <SizeHandle draft={draft} saved={saved} picture={key} zoom={zoom} width={width} height={height} disabled={disabled} /> : null}
    </div>
  </div>
}

function EdgeLines({ draft, saved, parts, picture: key, kind, zoom, disabled }: {
  draft: Draft<UiParts>; saved: UiParts; parts: UiParts; picture: UiPictureKey; kind: UiLines; zoom: number; disabled: boolean
}): React.JSX.Element | null {
  const edgesOf = (whole: UiParts): UiEdges | null => kind === 'inset' ? whole.bar?.inset ?? null : sliceOf(whole, key)
  const put = (whole: UiParts, next: UiEdges): UiParts => kind === 'inset' ? whole.bar ? { ...whole, bar: { ...whole.bar, inset: next } } : whole : withSlice(whole, key, next)
  const edges = edgesOf(parts)
  const picture = pictureOf(parts, key)
  if (!edges || !picture) return null
  const sides = [picture.width, picture.height, picture.width, picture.height]
  const moved = (from: UiEdges, side: number, by: number): UiEdges => {
    const next: UiEdges = [...from]
    next[side] = Math.max(0, Math.min(sides[side] - from[(side + 2) % 4] - 1, from[side] + by))
    return next
  }
  const reason = `${pictureName(key)} ${LINES[kind]} 옮기기`
  return <>{SIDES.map((name, side) => {
    const across = side % 2 === 0
    const at = side < 2 ? edges[side] : sides[side] - edges[side]
    const inward = side < 2 ? 1 : -1
    return <DragHandle key={name} name={`${kind}-${side}`} label={`${name} ${LINES[kind]}`} value={`${edges[side]}px`} disabled={disabled}
      className={`ui-line ui-line-${across ? 'across' : 'down'} ui-line-${kind}`} style={across ? { left: at * zoom } : { top: at * zoom }}
      start={() => {
        const from = draft.from(saved)
        const base = from && edgesOf(from)
        if (!from || !base) return null
        return {
          move: (dx, dy) => draft.show(put(from, moved(base, side, inward * Math.round((across ? dx : dy) / zoom)))),
          end: () => draft.drop(reason), cancel: () => draft.cancel()
        }
      }}
      nudge={(dx, dy, big) => {
        const from = draft.from(saved)
        const base = from && edgesOf(from)
        const by = across ? dx : dy
        if (from && base && by) draft.show(put(from, moved(base, side, inward * by * (big ? 8 : 1))))
      }}
      settle={() => draft.drop(reason)}><span className="ui-line-tag">{edges[side]}</span></DragHandle>
  })}</>
}

function SizeHandle({ draft, saved, picture: key, zoom, width, height, disabled }: {
  draft: Draft<UiParts>; saved: UiParts; picture: UiPictureKey; zoom: number; width: number; height: number; disabled: boolean
}): React.JSX.Element {
  const reason = partOfPicture(key) === 'button' ? '단추 그림 크기 바꾸기' : `${pictureName(key)} 그림 크기 바꾸기`
  const least = leastSize(saved, key)
  return <DragHandle name="picture-size" label="그림 크기" value={`${width}×${height}px, ${least.width}×${least.height}부터 ${UI_SIDE.max}까지`} disabled={disabled}
    className="ui-handle ui-handle-size" style={{ left: width * zoom, top: height * zoom }}
    start={() => {
      const from = draft.from(saved)
      const base = from && pictureOf(from, key)
      if (!from || !base) return null
      return {
        move: (dx, dy) => draft.show(resizedPicture(from, key, base.width + Math.round(dx / zoom), base.height + Math.round(dy / zoom))),
        end: () => draft.drop(reason), cancel: () => draft.cancel()
      }
    }}
    nudge={(dx, dy, big) => {
      const from = draft.from(saved)
      const base = from && pictureOf(from, key)
      if (from && base) draft.show(resizedPicture(from, key, base.width + dx * (big ? 8 : 1), base.height + dy * (big ? 8 : 1)))
    }}
    settle={() => draft.drop(reason)} />
}
