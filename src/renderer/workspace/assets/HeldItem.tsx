import { useState } from 'react'
import type { HolderPicture, HoldSide } from '../../../shared/kinds'
import type { CellPoint } from '../../../shared/stages'
import { DragHandle } from '../../scene/DragHandle'
import './finishDirect.css'

const HAND_NAMES = { left: '왼손', right: '오른손' }
const SIDES = ['left', 'right'] as const

/** The item in the holder's hand. Where both hands are known it is dragged to the other one (쥐는 손). */
export function HeldItem({ src, width, height, grip, anchor, hand, side, layer, picture, disabled, onHand }: {
  src: string
  width: number
  height: number
  grip: CellPoint
  anchor: CellPoint
  hand: CellPoint
  /** The hand it is in now, or null where the picture does not say which one it is. */
  side: HoldSide | null
  layer: 'front' | 'back' | undefined
  picture: HolderPicture
  disabled: boolean
  onHand: (side: HoldSide) => void
}): React.JSX.Element {
  const [drag, setDrag] = useState<{ x: number; y: number; side: HoldSide } | null>(null)
  const left = picture.hands?.left?.at
  const right = picture.hands?.right?.at
  const hands = left && right ? { left, right } : null
  const corner = { x: (drag?.x ?? hand.x) - grip.x, y: (drag?.y ?? hand.y) - grip.y }
  const place = {
    left: `${corner.x * 100 / picture.width}%`, top: `${corner.y * 100 / picture.height}%`,
    width: `${width * 100 / picture.width}%`, height: `${height * 100 / picture.height}%`
  }
  return <>
    <img className="f3-held-item" src={src} alt="손에 쥔 아이템" draggable={false} style={{ ...place, zIndex: layer === 'back' && !drag ? 0 : 2 }} />
    <span className="f3-mark f3-mark-anchor" title="기준점" style={{ zIndex: 3,
      left: `${(corner.x + anchor.x) * 100 / picture.width}%`, top: `${(corner.y + anchor.y) * 100 / picture.height}%` }} />
    {drag && hands ? SIDES.map((name) => <span key={name} className="fd-drop" data-near={drag.side === name || undefined}
      style={{ left: `${(hands[name].x + 0.5) * 100 / picture.width}%`, top: `${(hands[name].y + 0.5) * 100 / picture.height}%` }}>
      <span className="fd-tag">{HAND_NAMES[name]}</span>
    </span>) : null}
    {hands && side ? <DragHandle className="fd-held" aria-label="쥐는 손 끌기" title="다른 손으로 끌기" style={place} aria-disabled={disabled}
      start={(element) => {
        if (disabled) return null
        const bounds = element.parentElement?.getBoundingClientRect()
        if (!bounds?.width) return null
        const scale = picture.width / bounds.width
        return (dx, dy, commit, keyboard) => {
          const at = { x: hand.x + dx * scale, y: hand.y + dy * scale }
          const far = (name: HoldSide): number => Math.hypot(hands[name].x - at.x, hands[name].y - at.y)
          const near = keyboard ? !dx ? side : (hands.left.x < hands.right.x) === (dx < 0) ? 'left' : 'right'
            : far('left') === far('right') ? side : far('left') < far('right') ? 'left' : 'right'
          if (!commit) return setDrag({ ...at, side: near })
          setDrag(null)
          // An arrow key names the hand, even the one shown now: an undo may be about to change it.
          if (keyboard ? dx : near !== side) onHand(near)
        }
      }} cancel={() => setDrag(null)} /> : null}
  </>
}
