import { EMPTY_BATCH_ROW, type BatchOutcome, type BatchRow } from './libraryModel'

const OUTCOME_CHIPS: Record<BatchOutcome['state'], { className: string; words: string }> = {
  made: { className: 'chip chip-work', words: '만듦' },
  failed: { className: 'chip chip-blocked', words: '못 만듦' },
  noDesign: { className: 'chip chip-changed', words: '시안 못 보냄' }
}

/**
 * W66 (U6a) 「여러 개 한꺼번에」: one line per asset (name, request); the kind, game, palette and AI above are the same for all.
 * Kept apart from the new-asset form so it can move to a screen of its own later (U6b).
 */
export function BatchRows({ rows, onChange, busy, outcomes, kindLabel }: {
  rows: readonly BatchRow[]
  onChange: (rows: BatchRow[]) => void
  busy: boolean
  outcomes: readonly BatchOutcome[]
  /** The kind every line is made as, e.g. 「캐릭터」. */
  kindLabel: string
}): React.JSX.Element {
  const set = (i: number, row: BatchRow): void => onChange(rows.map((old, j) => (j === i ? row : old)))
  return (
    <div className="batch-rows">
      <p className="hint">{`줄마다 ${kindLabel} 하나. 종류, 게임, 팔레트, 시안을 그릴 AI는 위에서 고른 것을 모두 같이 씁니다. 이름을 비우면 요청 글에서 짓습니다.`}</p>
      <table className="batch-table" aria-label="만들 에셋">
        <thead>
          <tr><th>이름</th><th>요청 글</th><th aria-label="줄 빼기" /></tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {/* 리뷰 3: a line whose asset is made keeps its words; the next press only asks for its design. */}
              <td><input className="input input-sm" aria-label={`${i + 1}번째 이름`} maxLength={40} disabled={busy || !!row.assetId} value={row.name}
                title={row.assetId ? '에셋은 만들었습니다. 다시 누르면 시안 요청만 보냅니다.' : undefined}
                onChange={(e) => set(i, { ...row, name: e.target.value })} /></td>
              <td><input className="input input-sm" aria-label={`${i + 1}번째 요청 글`} disabled={busy || !!row.assetId} value={row.request}
                title={row.assetId ? '에셋은 만들었습니다. 다시 누르면 시안 요청만 보냅니다.' : undefined}
                placeholder={i === 0 ? '예: 녹슨 투구를 쓴 마른 경비병' : ''} onChange={(e) => set(i, { ...row, request: e.target.value })} /></td>
              <td><button type="button" className="btn btn-sm" disabled={busy || rows.length <= 1} onClick={() => onChange(rows.filter((_, j) => j !== i))}>빼기</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onChange([...rows, EMPTY_BATCH_ROW])}>줄 더하기</button>
      {rows.some((row) => row.assetId) ? <p className="hint">흐린 줄은 에셋을 이미 만든 줄입니다. 다시 누르면 시안 요청만 보냅니다.</p> : null}
      {outcomes.length ? <ul className="batch-results" aria-label="한꺼번에 만든 결과">
        {outcomes.map((o, i) => <li key={i}><span className={OUTCOME_CHIPS[o.state].className}>{OUTCOME_CHIPS[o.state].words}</span> {o.name} · {o.text}</li>)}
      </ul> : null}
    </div>
  )
}
