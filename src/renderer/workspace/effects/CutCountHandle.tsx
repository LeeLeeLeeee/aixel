import { useState } from 'react'
import { EFFECT_MAX_CUTS, type EffectFramesView } from '../../../shared/effectStage'
import { DragHandle } from './DragHandle'

/** 더할 컷은 좁게 보여, 화면 안에서 여러 장을 더할 수 있습니다. */
const ADDED_WIDTH = 60

/** 시간표 끝을 끌어 컷 수를 정합니다. 누르거나 Enter를 누르면 숫자로 적습니다. */
export function CutCountHandle({ cuts, columnWidth, hasReference, disabledWhy, onCount, onNote }: {
  cuts: EffectFramesView['frames']
  columnWidth: number
  hasReference: boolean
  disabledWhy: string | null
  onCount(count: number): void
  onNote(problem: string): void
}): React.JSX.Element {
  const [held, setHeld] = useState<number | null>(null)
  const [typed, setTyped] = useState<number | null>(null)
  const now = cuts.length
  const wanted = held ?? typed ?? now
  const problemOf = (count: number): string | null => {
    if (!Number.isInteger(count) || count < 1 || count > EFFECT_MAX_CUTS) return `1–${EFFECT_MAX_CUTS}장으로 적어 주세요.`
    const removed = cuts.slice(count)
    if (removed.some(({ locked }) => locked)) return '잠긴 컷은 지울 수 없습니다.'
    if (removed.some(({ blank, visibleDrawing }) => !blank && !visibleDrawing)) return '미리보기에 숨겨진 그림이 있는 컷은 지울 수 없습니다.'
    if (removed.some(({ blank }) => !blank)) return '그림이 있는 컷은 지울 수 없습니다.'
    return count > now && !hasReference ? '컷을 더하려면 먼저 참고할 그림을 한 컷 그려 주세요.' : null
  }
  const problem = problemOf(wanted)
  const count = problem && (!Number.isInteger(wanted) || wanted < 1 || wanted > EFFECT_MAX_CUTS) ? now : wanted
  const left = Math.min(count, now) * columnWidth
  const limit = (next: number): number => Math.max(1, Math.min(EFFECT_MAX_CUTS, next))
  const words = problem ?? (count > now ? `뒤에 ${count - now}컷 더하기` : count < now ? `끝의 빈 컷 ${now - count}장 지우기` : `현재 ${now}컷`)
  return <>
    {count > now ? Array.from({ length: count - now }, (_, index) =>
      <span key={index} className="fx-count-added" style={{ width: ADDED_WIDTH }}>{now + index + 1}</span>) : null}
    {count < now ? <span className="fx-count-removed" style={{ left, width: (now - count) * columnWidth }} /> : null}
    <div className="fx-count-grip" style={{ transform: `translateX(${left - now * columnWidth}px)` }}>
    <DragHandle className="fx-count-handle" label="컷 수 바꾸기" value={disabledWhy ?? `${now}컷 · 끌거나 눌러 적기`} disabled={!!disabledWhy}
      start={() => {
        let latest = now, moved = false
        setTyped(null)
        return {
          move: (dx) => {
            moved ||= Math.abs(dx) >= 4
            latest = limit(now + Math.round(dx / (dx < 0 ? columnWidth : ADDED_WIDTH)))
            if (moved) setHeld(latest)
          },
          end: () => {
            setHeld(null)
            if (!moved) return setTyped(now)
            if (latest === now) return
            const why = problemOf(latest)
            if (why) onNote(why)
            else onCount(latest)
          },
          cancel: () => setHeld(null)
        }
      }}
      nudge={(dx, dy) => setTyped(limit(now + (dx || -dy)))}
      onKey={(key) => { if (key === 'Enter') setTyped(now); return key === 'Enter' }}>↔</DragHandle>
    {held !== null || typed !== null ? <span className={left < 280 ? 'fx-count-tag is-right' : 'fx-count-tag'}>
      {typed !== null ? <input type="number" className="input input-sm" aria-label="전체 컷 수" autoFocus min={1} max={EFFECT_MAX_CUTS}
        value={Number.isNaN(typed) ? '' : typed} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setTyped(event.currentTarget.valueAsNumber)}
        onBlur={() => setTyped(null)} onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key !== 'Enter' && event.key !== 'Escape') return
          event.preventDefault()
          if (event.key === 'Enter' && problem) return
          setTyped(null)
          if (event.key === 'Enter' && typed !== now) onCount(typed)
        }} /> : <b>{count}컷</b>}
      <span role="status">{words}</span>
    </span> : null}
    </div>
  </>
}
