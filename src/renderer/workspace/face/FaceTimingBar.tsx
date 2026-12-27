import { useRef, useState } from 'react'
import type { FaceCut, FaceMotionView } from '../../../shared/face'
import { playMs } from '../../../shared/facePlay'
import type { FaceSize } from '../../../shared/faceShape'
import { moveEdge } from '../../../shared/faceTiming'
import { DragHandle } from '../../scene/DragHandle'
import { CutPicture, FacePane, type FaceBox } from './FacePane'
import '../../mannequin/cutTiming.css'

const STEP = 10
/** Three or more reused cuts in a row take one card. */
const FOLD = 3

type Card = { from: number; to: number }
export function cutCards(cuts: readonly FaceCut[]): Card[] {
  const cards: Card[] = []
  for (let i = 0; i < cuts.length; i++) {
    let end = i
    while (cuts[i].same && cuts[end + 1]?.same) end++
    if (end - i + 1 < FOLD) end = i
    cards.push({ from: i, to: end })
    i = end
  }
  return cards
}

/** The whole expression in one width: its cuts as cards, and their times on a bar whose edges are dragged. */
export function FaceTimingBar({ size, box, motion, rest, picked, time, locked, onPick, onCuts }: {
  size: FaceSize
  box: FaceBox
  motion: FaceMotionView
  rest: string
  picked: number
  /** Where it plays now; null when it stands still. */
  time: number | null
  locked: boolean
  onPick: (index: number) => void
  onCuts: (cuts: FaceCut[]) => Promise<unknown>
}): React.JSX.Element {
  const track = useRef<HTMLDivElement>(null)
  const [moving, setMoving] = useState<FaceCut[] | null>(null)
  const cuts = moving ?? motion.cuts
  const whole = playMs(cuts)
  const numberOf = (id: string): number => cuts.findIndex((cut) => cut.id === id) + 1
  const starts = cuts.map((_, i) => playMs(cuts.slice(0, i)))
  const sameText = ({ from, to }: Card): string => {
    const at = cuts.slice(from, to + 1).map(({ same }) => numberOf(same!))
    const [low, high] = [Math.min(...at), Math.max(...at)]
    return `= ${low === high ? low : `${low}~${high}`}컷`
  }
  const grab = (index: number) => () => {
    const from = motion.cuts
    const cell = track.current!.clientWidth / whole
    return (dx: number, _dy: number, commit: boolean, keyboard: boolean): void => {
      const next = moveEdge(from, index, Math.round((from[index].ms + (keyboard ? dx * STEP : dx / cell)) / STEP) * STEP)
      if (next[index].ms === from[index].ms) return setMoving(null)
      setMoving(next)
      if (commit) void onCuts(next).finally(() => setMoving((current) => current === next ? null : current))
    }
  }
  return <>
    <div className="fw-cuts">{cutCards(cuts).map((card) => {
      const { from, to } = card
      const cut = cuts[from]
      const name = from === to ? `${from + 1}` : `${from + 1} – ${to + 1}`
      const word = cut.same ? sameText(card) : cut.id === motion.peak ? '정점' : from === 0 ? '평온' : motion.pictures[cut.id] ? '' : '그릴 컷'
      return <button key={cut.id} type="button" className="fw-cut" data-link={!!cut.same} data-peak={cut.id === motion.peak} aria-current={picked >= from && picked <= to}
        aria-label={`${name}컷 ${word}`} onClick={() => onPick(from)}>
        <b>{name}</b>
        {from === to ? <FacePane size={size} box={box} className="fw-cut-picture">{() => <CutPicture size={size} motion={motion} cut={cut.same ?? cut.id} dim={rest} />}</FacePane> : <span className="fw-cut-picture">↻</span>}
        <small>{word || '\u00a0'}</small>
        {!cut.same && !motion.pictures[cut.id] && <i />}
      </button>
    })}</div>
    <div className="cut-timing fw-timing">
      <div className="ct-caption"><strong>재생 시간</strong>{moving && <em>{picked + 1}컷 {cuts[picked].ms}ms</em>}<span>{whole} ms</span></div>
      <div className="ct-track" ref={track}>
        {cuts.map((cut, i) => <div key={cut.id} className="ct-slice" data-tone={cut.same ? 'after' : cut.ms <= 80 ? 'fast' : undefined} style={{ flex: `${cut.ms} 1 0` }}>
          <button type="button" className="ct-pick" aria-pressed={i === picked} aria-label={`${i + 1}컷 ${cut.ms}ms`} onClick={() => onPick(i)}>{i + 1}</button>
          {i < cuts.length - 1 && <DragHandle className="ct-grip" disabled={locked} aria-label={`${i + 1}컷과 ${i + 2}컷 사이`} onFocus={() => onPick(i)} start={grab(i)} cancel={() => setMoving(null)} />}
          {(i === 0 || (starts[i] - starts[i - 1]) / whole > 0.035) && <span className="ct-tick">{starts[i]}</span>}
        </div>)}
        {time !== null && <span className="ct-head" style={{ left: `${Math.min(time / whole, 1) * 100}%` }} />}
      </div>
    </div>
  </>
}
