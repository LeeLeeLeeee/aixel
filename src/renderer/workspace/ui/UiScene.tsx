import { useRef, useState } from 'react'
import { hexRgb } from '../../../shared/layered/color'
import { barCells, bubbleCells, fillPlace, leastSize, sliced, UI_PART_LABELS, UI_PART_PICTURES, UI_PARTS, unpackPicture, type UiCells, type UiEdges, type UiPart, type UiParts } from '../../../shared/ui'
import { DragHandle } from '../effects/DragHandle'
import { useUiPreview, type UiGesture } from './useUiEdits'
import { UiPicture, useBoxSize } from './UiPicture'
import './ui.css'

type UiButtonState = 'normal' | 'hover' | 'pressed'
export interface UiUse { sizes: { [P in UiPart]?: { width: number; height: number } }; ratio: number }
export const UI_USE: UiUse = { sizes: {}, ratio: 0.7 }

/** A small game screen the parts are tried on, in picture pixels. */
export const UI_SCENE = { width: 320, height: 176 }
export const UI_PLACES: Readonly<Record<UiPart, { x: number; y: number; width: number; height: number | null }>> = {
  bar: { x: 8, y: 8, width: 112, height: null }, button: { x: 42, y: 32, width: 72, height: 24 },
  pointer: { x: 24, y: 40, width: 12, height: 12 }, bubble: { x: 8, y: 66, width: 112, height: 32 },
  window: { x: 136, y: 8, width: 176, height: 96 }, dialog: { x: 8, y: 114, width: 304, height: 54 }
}
const MARGIN = 8
const WORDS: Partial<Record<UiPart, string>> = { window: '소지품', dialog: '문은 잠겨 있다. 열쇠는 우물가 노인에게 있다고 한다.', button: '확인', bubble: '여기야!' }

/** The height Neo둥근모 is drawn at, so that its dots are the picture's dots. */
const UI_WORDS_PX = 16

/** The game writes on the middle of a picture: light words on a dark one, dark words on a light one. */
function wordColor({ width, height, cells }: UiCells): string {
  const middle = cells[Math.floor(height / 2) * width + Math.floor(width / 2)]
  if (!middle) return '#ffffff'
  const [r, g, b] = hexRgb(middle)
  return 0.299 * r + 0.587 * g + 0.114 * b > 128 ? '#1a1423' : '#ffffff'
}

/**
 * The set as the game shows it: a window and a dialog are pulled larger by their corner, a bar's fill is pulled shorter
 * and a button answers the pointer. `only`: the one part being drawn. The sizes tried here are not saved.
 */
export function UiScene({ gesture, saved, use, setUse, only, state = 'normal', picked, onPick, onOpen }: {
  gesture: UiGesture; saved: UiParts; use: UiUse; setUse: (next: UiUse) => void
  only?: UiPart; /** The button's picture being drawn: shown until the pointer is on it. */ state?: UiButtonState; picked: UiPart | null; onPick: (part: UiPart) => void; onOpen: (part: UiPart) => void
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const room = useBoxSize(box)
  const parts = useUiPreview(gesture, saved)
  const tail = only === 'bubble' && parts.bubble ? parts.bubble.tail.height - parts.bubble.slice[3] : 0
  const view = only ? { width: UI_PLACES[only].width + MARGIN * 2, height: (UI_PLACES[only].height ?? 16) + tail + MARGIN * 2 } : UI_SCENE
  const scale = Math.max(1, Math.floor(Math.min(room.width / view.width, room.height / view.height)))
  const seen = only ? { width: Math.max(view.width, Math.floor(room.width / scale)), height: Math.max(view.height, Math.floor(room.height / scale)) } : view
  return <div className="ui-scene-box" ref={box}>
    <div className={only ? 'ui-scene ui-scene-one' : 'ui-scene'} role="group" aria-label="게임에서 쓰인 모습" style={{ width: seen.width * scale, height: seen.height * scale }}>
      {UI_PARTS.filter((part) => parts[part] && (!only || part === only)).map((part) =>
        <UsedPart key={part} part={part} parts={parts} place={only ? { x: MARGIN, y: MARGIN } : UI_PLACES[part]} seen={seen} scale={scale}
          use={use} setUse={setUse} rest={state} picked={!only && picked === part} onPick={onPick} onOpen={onOpen} />)}
    </div>
  </div>
}

function UsedPart({ part, parts, place, seen, scale, use, setUse, rest, picked, onPick, onOpen }: {
  part: UiPart; parts: UiParts; place: { x: number; y: number }; seen: { width: number; height: number }; scale: number
  use: UiUse; setUse: (next: UiUse) => void; rest: UiButtonState; picked: boolean; onPick: (part: UiPart) => void; onOpen: (part: UiPart) => void
}): React.JSX.Element | null {
  const [over, setOver] = useState(false)
  const [down, setDown] = useState(false)
  const { window, dialog, bar, button, bubble, pointer } = parts
  const tail = part === 'bubble' && bubble ? bubble.tail.height - bubble.slice[3] : 0
  const state = down ? 'pressed' : over ? 'hover' : rest
  const least = leastSize(parts, UI_PART_PICTURES[part][0])
  const within = (size: { width: number; height: number }) => ({
    width: Math.max(least.width, Math.min(seen.width - place.x, size.width)), height: Math.max(least.height, Math.min(seen.height - place.y - tail, size.height))
  })
  const { width, height } = within(use.sizes[part] ?? { width: UI_PLACES[part].width, height: UI_PLACES[part].height ?? bar?.frame.picture.height ?? 0 })
  const plain = part === 'window' ? window : part === 'dialog' ? dialog : part === 'bubble' ? bubble
    : button && { picture: button[state], slice: button.slice }
  const cells = part === 'bar' ? bar && barCells(bar, width, use.ratio, height)
    : part === 'pointer' ? pointer && unpackPicture(pointer)
    : part === 'bubble' ? bubble && bubbleCells(bubble, width, height)
    : plain && sliced(unpackPicture(plain.picture), plain.slice, width, height)
  if (!cells) return null
  const label = UI_PART_LABELS[part]
  const resize = (next: { width: number; height: number }): void => setUse({ ...use, sizes: { ...use.sizes, [part]: within(next) } })
  const percent = Math.round(use.ratio * 100)
  const setRatio = (ratio: number): void => setUse({ ...use, ratio: Math.max(0, Math.min(1, ratio)) })
  const fill = bar && fillPlace(bar.inset, cells.width, cells.height)
  const slice: UiEdges = plain?.slice ?? [0, 0, 0, 0]
  const words = WORDS[part]
  return <div className={picked ? 'ui-used ui-used-picked' : 'ui-used'} data-part={part} data-state={part === 'button' ? state : undefined}
    style={{ left: place.x * scale, top: place.y * scale, width: cells.width * scale, height: cells.height * scale }}
    onPointerEnter={() => setOver(true)} onPointerLeave={() => { setOver(false); setDown(false) }}
    onPointerDown={() => { onPick(part); setDown(true) }} onPointerUp={() => setDown(false)} onDoubleClick={() => onOpen(part)}>
    <UiPicture cells={cells} scale={scale} label={part === 'bar' ? `${label} ${percent}%` : label} />
    {words ? <span className={`ui-words ui-words-${part}`} style={{ bottom: tail * scale, color: wordColor(cells), fontSize: UI_WORDS_PX * scale, padding: slice.map((_, i) => `${slice[(i + 1) % 4] * scale}px`).join(' ') }}>{words}</span> : null}
    {part === 'bar' && fill ? <DragHandle label="채움 끝" value={`${percent}%`} className="ui-handle ui-handle-fill" name="fill"
      style={{ left: (fill.x + Math.round(fill.width * use.ratio)) * scale, top: (fill.y + fill.height / 2) * scale }}
      start={() => ({ move: (dx) => setRatio(use.ratio + dx / scale / fill.width), end: () => undefined, cancel: () => setUse(use) })}
      nudge={(dx, _, big) => {
        if (!dx) return
        setRatio((percent + dx * (big ? 10 : 1)) / 100)
      }} /> : null}
    {part !== 'pointer' ? <DragHandle label={`${label} 늘리기`} value={`${cells.width}×${cells.height}`} className="ui-handle ui-handle-size" name={`size-${part}`}
      style={{ left: cells.width * scale, top: cells.height * scale }}
      start={() => ({ move: (dx, dy) => resize({ width: width + Math.round(dx / scale), height: height + Math.round(dy / scale) }), end: () => undefined, cancel: () => setUse(use) })}
      nudge={(dx, dy, big) => resize({ width: width + dx * (big ? 8 : 1), height: height + dy * (big ? 8 : 1) })} /> : null}
  </div>
}
