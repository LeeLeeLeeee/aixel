import { useState } from 'react'
import type { PixelTaskAction, PixelTaskView } from '../../../shared/characterTasks'
import { overlapCellKey, pixelOverlapPicks } from '../../../shared/pixelMerge'
import type { OverlapCell, OverlapPick } from '../../../shared/runs'
import type { Mark } from '../Picture'

export type PixelClashView = NonNullable<PixelTaskView['clash']>
export type PixelClashAction = Extract<PixelTaskAction, { kind: 'accept' | 'discard' }>
type Keep = OverlapPick['keep']
type Choices = ReadonlyMap<string, Keep>

const noChoices: Choices = new Map()

export function pixelClashAction(clash: PixelClashView, choice: Choices | 'ai' | 'discard'): PixelClashAction | null {
  const { proposalHash, draftHash, overlaps, blockedWhy } = clash
  if (choice === 'discard') return { kind: 'discard', proposalHash }
  if (blockedWhy) return null
  return { kind: 'accept', proposalHash, draftHash, picks: pixelOverlapPicks(overlaps, choice) }
}

export function usePixelClash(clash: PixelClashView | null, reviewId?: string) {
  const key = clash ? JSON.stringify([reviewId, clash.proposalHash, clash.draftHash]) : null
  const [selection, setSelection] = useState<{ key: string; choices: Choices; cell: OverlapCell } | null>(null)
  if (selection && selection.key !== key) setSelection(null)
  const current = key === selection?.key ? selection : null
  const choices = current?.choices ?? noChoices
  const focus = current?.cell ?? null
  const focusedKey = focus ? overlapCellKey(focus) : null
  const marks: Mark[] = (clash?.overlaps ?? []).map((cell) => {
    const cellKey = overlapCellKey(cell)
    const focused = cellKey === focusedKey
    return { key: cellKey, cell, label: null, location: focused, strong: focused }
  })

  function onLocate(cell: OverlapCell): void {
    if (key === null) return
    setSelection((previous) => ({ key, cell, choices: previous?.key === key ? previous.choices : noChoices }))
  }

  function onKeep(cell: OverlapCell, keep: Keep): void {
    if (key === null) return
    setSelection((previous) => ({
      key, cell, choices: new Map(previous?.key === key ? previous.choices : noChoices).set(overlapCellKey(cell), keep)
    }))
  }

  return { choices, focus, marks, onLocate, onKeep }
}

function CellColor({ color, empty = '지움' }: { color: string | null; empty?: string }): React.JSX.Element {
  return <>{color ? <><span className="swatch" style={{ backgroundColor: color }} aria-hidden="true" /> {color}</> : empty}</>
}

type PixelClashProps = Pick<ReturnType<typeof usePixelClash>, 'choices' | 'focus' | 'onLocate' | 'onKeep'> & {
  clash: PixelClashView
  busy: boolean
  labelFor?: (cell: OverlapCell) => string | null
}

export function PixelClash({ clash, busy, labelFor, choices, focus, onLocate, onKeep }: PixelClashProps): React.JSX.Element {
  const focusedKey = focus ? overlapCellKey(focus) : null
  return (
    <section className="card" aria-label="겹친 칸">
      <h3>{clash.overlaps.length ? `겹친 칸 ${clash.overlaps.length.toLocaleString()}개` : '겹친 칸 없음'}</h3>
      {clash.blockedWhy ? <p className="hint hint-warn" role="status">{clash.blockedWhy}</p> : null}
      {clash.overlaps.length ? (
        <>
          <p className="hint">직접 칠한 그림을 유지하도록 골라 두었습니다. 바꿀 칸만 골라 주세요.</p>
          <ul className="overlap-list">
            {clash.overlaps.map((cell) => {
              const key = overlapCellKey(cell)
              const keep = choices.get(key) ?? 'mine'
              const label = labelFor?.(cell)
              return (
                <li key={key}>
                  <button type="button" className="btn" aria-pressed={key === focusedKey} onClick={() => onLocate(cell)}>
                    {label ? `${label} · ` : ''}위치 ({cell.x}, {cell.y})
                  </button>
                  <p className="hint">밑바탕 <CellColor color={cell.base} empty="투명" /> · 내 칠 <CellColor color={cell.mine} /> · 받은 결과 <CellColor color={cell.ai} /></p>
                  <div className="task-action-buttons">
                    <button type="button" className="btn" disabled={busy || !!clash.blockedWhy} aria-pressed={keep === 'mine'} onClick={() => onKeep(cell, 'mine')}>내 칠 유지</button>
                    <button type="button" className="btn" disabled={busy || !!clash.blockedWhy} aria-pressed={keep === 'ai'} onClick={() => onKeep(cell, 'ai')}>받은 결과로</button>
                  </div>
                  <p className="hint">선택 · {keep === 'mine' ? '내 칠 유지' : '받은 결과로'}</p>
                </li>
              )
            })}
          </ul>
        </>
      ) : null}
    </section>
  )
}

export function PixelClashActions({ clash, choices, busy, onAction }: {
  clash: PixelClashView
  choices: Choices
  busy: boolean
  onAction: (action: PixelClashAction) => void
}): React.JSX.Element {
  const disabled = busy || !!clash.blockedWhy
  // fix11b 리뷰 2: with cells to pick, the names say what each takes (the picture follows the picks).
  const picking = clash.overlaps.length > 0
  const act = (choice: Choices | 'ai' | 'discard'): void => {
    if (busy) return
    const action = pixelClashAction(clash, choice)
    if (action) onAction(action)
  }
  return (
    <>
      <button type="button" className="btn btn-primary" disabled={disabled} onClick={() => act(choices)}>{picking ? '고른 대로 받기' : '밑바탕으로 받기'}</button>
      <button type="button" className="btn" disabled={disabled} onClick={() => act('ai')}>{picking ? '겹친 칸 모두 받은 결과로' : '받아들이기'}</button>
      <button type="button" className="btn" disabled={busy} onClick={() => act('discard')}>버리기</button>
    </>
  )
}
