import { Fragment, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { CutJump, SequenceMotion } from '../../../shared/sequence'
import { IconButton } from '../../common/IconButton'
import type { TimelinePlayback } from '../timeline/types'
import { followDrag } from './drag'
import { JumpWords } from './JumpWords'
import { lineCuts, loopRange, type Block, type Loop } from './line'
import type { CutPicture } from './pictures'

const CUT_WIDTH = 64

function Thumb({ picture, height }: { picture: CutPicture | undefined; height: number }): React.JSX.Element {
  if (!picture) return <span className="sq-thumb" style={{ height }} />
  const { drawn, shown } = picture
  const [w, h] = [drawn.right - drawn.left + 1, drawn.bottom - drawn.top + 1]
  return <svg className="sq-thumb" aria-hidden="true" height={height} viewBox={`${drawn.left} ${drawn.top} ${w} ${h}`}>
    <image href={shown.src} width={shown.naturalWidth} height={shown.naturalHeight} />
  </svg>
}

interface Props {
  motions: SequenceMotion[]
  pictures: ReadonlyMap<string, CutPicture>
  line: Block[]
  loop: Loop
  picked: number | null
  /** The cut on the canvas. */
  now: number
  playback: TimelinePlayback
  /** Of the boundary before block `at`. */
  jump: (at: number) => CutJump | null
  onAdd: (stageId: string, at: number) => void
  onMove: (from: number, to: number) => void
  onRemove: (at: number) => void
  onLoop: (loop: Loop) => void
  onBoundary: (at: number) => void
  onPick: (index: number) => void
}

/** 동작 꺼내기 and the line of motions, their boundaries and the part that loops. */
export function SequenceLine({ motions, pictures, line, loop, picked, now, playback, jump, ...on }: Props): React.JSX.Element {
  const row = useRef<HTMLDivElement>(null)
  const dragged = useRef(false)
  const [ghost, setGhost] = useState<{ stageId: string; x: number; y: number; over: boolean } | null>(null)
  const cuts = lineCuts(line, motions)
  const { from, to } = loopRange(cuts, loop)
  const looping = !loop.all && line.length > 1

  /** The place in the line under the pointer; null when it is elsewhere. */
  const placeAt = ({ clientX, clientY }: { clientX: number; clientY: number }): number | null => {
    const box = row.current?.getBoundingClientRect()
    if (!box || clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom) return null
    const at = [...row.current!.querySelectorAll('.sq-block')].findIndex((block) => {
      const { left, width } = block.getBoundingClientRect()
      return clientX < left + width / 2
    })
    return at < 0 ? line.length : at
  }
  const carry = (event: PointerEvent, stageId: string, drop: (at: number) => void): void => {
    dragged.current = false
    if (event.button !== 0) return
    followDrag(event, (dx, dy, e) => {
      dragged.current ||= Math.hypot(dx, dy) >= 5
      if (dragged.current) setGhost({ stageId, x: e.clientX, y: e.clientY, over: placeAt(e) !== null })
    }, (kept, last) => {
      setGhost(null)
      const at = kept && dragged.current && last ? placeAt(last) : null
      if (at !== null) drop(at)
    })
  }
  const setSide = (side: 'before' | 'after', count: number): void => {
    const block = side === 'before' ? loop.at - 1 : loop.at
    const most = cuts.filter((cut) => cut.block === block).length
    on.onLoop({ ...loop, [side]: Math.max(1, Math.min(most, count)) })
  }
  const handle = (side: 'before' | 'after'): React.JSX.Element => {
    const count = side === 'before' ? cuts.filter(({ block }, i) => block === loop.at - 1 && i >= from).length : cuts.filter(({ block }, i) => block === loop.at && i < to).length
    const out = side === 'before' ? -1 : 1
    return <span className={`sq-handle sq-handle-${side}`} role="slider" tabIndex={0}
      aria-label={side === 'before' ? '되풀이할 앞쪽 컷 수' : '되풀이할 뒤쪽 컷 수'} aria-valuemin={1} aria-valuenow={count}
      aria-valuemax={cuts.filter(({ block }) => block === (side === 'before' ? loop.at - 1 : loop.at)).length}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        followDrag(event, (dx) => setSide(side, count + out * Math.round(dx / CUT_WIDTH)), (kept) => { if (!kept) setSide(side, count) })
      }}
      onKeyDown={(event) => {
        const step = event.key === 'ArrowRight' ? out : event.key === 'ArrowLeft' ? -out : 0
        if (!step) return
        event.preventDefault()
        setSide(side, count + step)
      }} />
  }
  const nameKeys = (event: KeyboardEvent, at: number): void => {
    const next = event.key === 'ArrowLeft' ? at - 1 : event.key === 'ArrowRight' ? at + 1 : -1
    if (next < 0 || next >= line.length) return
    event.preventDefault()
    on.onMove(at, next > at ? next + 1 : next)
  }

  let index = -1
  return <div className="sq-line">
    <div className="sq-side">
      <div className="wt-controls sq-play">
        <IconButton className="wt-play" icon={playback.playing ? 'stop' : 'play'} label={playback.playing ? '멈춤' : '재생'} tip="above"
          pressed={playback.playing} onClick={playback.toggle} />
        <select className="wt-speed" aria-label="재생 속도" title="재생 속도" value={playback.speed} onChange={(event) => {
          const speed = Number(event.target.value)
          if (speed === 0.25 || speed === 0.5 || speed === 1 || speed === 2) playback.setSpeed(speed)
        }}>
          <option value={0.25}>0.25배</option><option value={0.5}>0.5배</option><option value={1}>1배</option><option value={2}>2배</option>
        </select>
      </div>
      <b className="sq-tray-name" id="sq-tray">동작 꺼내기</b>
      <div className="sq-tray" role="group" aria-labelledby="sq-tray">
        {motions.map(({ stageId, name, cuts: [first] }) => <button key={stageId} type="button" title="끌어서 줄에 놓기 · 누르면 줄 끝에 붙기"
          onPointerDown={(event) => carry(event, stageId, (at) => on.onAdd(stageId, at))}
          onClick={(event) => { if (event.detail === 0 || !dragged.current) on.onAdd(stageId, line.length) }}>
          <Thumb picture={pictures.get(first.preview)} height={22} />{name}
        </button>)}
      </div>
    </div>
    <div className="sq-row" ref={row} data-over={ghost?.over || undefined}>
      {line.map(({ key, stageId }, at) => {
        const motion = motions.find((one) => one.stageId === stageId)
        if (!motion) return null
        return <Fragment key={key}>
          {at > 0 && <button type="button" className="sq-boundary" aria-pressed={!loop.all && loop.at === at} onClick={() => on.onBoundary(at)}>
            <b>경계</b><span><JumpWords jump={jump(at)} /></span><span className="sq-dim">되풀이</span>
          </button>}
          <div className="sq-block" role="group" aria-label={`${at + 1}번째 ${motion.name}`}>
            <header>
              <button type="button" className="sq-name" title="끌어서 순서 바꾸기 · ← →" aria-label={`${motion.name} 순서 바꾸기`}
                onPointerDown={(event) => carry(event, stageId, (to) => on.onMove(at, to))} onKeyDown={(event) => nameKeys(event, at)}>{motion.name}</button>
              <button type="button" className="sq-remove" aria-label={`${motion.name} 빼기`} title={line.length > 1 ? '줄에서 빼기' : '줄에는 동작이 하나는 있어야 합니다'}
                disabled={line.length < 2} onClick={() => on.onRemove(at)}>×</button>
            </header>
            <div className="sq-cuts">{motion.cuts.map((cut, n) => {
              const i = ++index
              return <div key={cut.id} className="sq-cut" data-loop={i >= from && i < to || undefined}>
                <button type="button" aria-label={`${motion.name} 컷 ${n + 1}`} aria-pressed={i === picked} aria-current={i === now || undefined} onClick={() => on.onPick(i)}>
                  <small>{n + 1} · {cut.durationMs}</small>
                  <Thumb picture={pictures.get(cut.preview)} height={80} />
                </button>
                {looping && i === from && handle('before')}
                {looping && i === to - 1 && handle('after')}
              </div>
            })}</div>
          </div>
        </Fragment>
      })}
    </div>
    {ghost && <div className="sq-ghost" style={{ left: ghost.x, top: ghost.y }}>
      <Thumb picture={pictures.get(motions.find(({ stageId }) => stageId === ghost.stageId)?.cuts[0].preview ?? '')} height={64} />
    </div>}
  </div>
}
