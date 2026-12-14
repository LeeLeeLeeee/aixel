import { EMPTY_BATCH_ROW, type BatchOutcome, type BatchRow } from './libraryModel'

export const OUTCOME_CHIPS: Record<BatchOutcome['state'], { className: string; words: string }> = {
  made: { className: 'chip chip-work', words: '만듦' },
  failed: { className: 'chip chip-blocked', words: '못 만듦' },
  noDesign: { className: 'chip chip-changed', words: '시안 못 보냄' }
}

/**
 * W66 (U6a) 「여러 개 한꺼번에」: one line per asset (name, request); the kind, game, palette and AI above are the same for all.
 * W66 (U6b): on the new-asset screen the section says that, so the table keeps only its lines.
 */
export function BatchRows({ rows, onChange, busy, outcomes, nameOf, duplicateWarnings }: {
  rows: readonly BatchRow[]
  onChange: (rows: BatchRow[]) => void
  busy: boolean
  outcomes: readonly BatchOutcome[]
  duplicateWarnings: readonly string[]
  /** The name an empty name cell gets from its request, shown in the cell. */
  nameOf: (request: string) => string
}): React.JSX.Element {
  const set = (i: number, row: BatchRow): void => onChange(rows.map((old, j) => (j === i ? row : old)))
  return (
    <div className="batch-rows">
      <table className="batch-table" aria-label="만들 에셋">
        <thead>
          <tr><th className="batch-no">줄</th><th>이름 (비우면 자동)</th><th>요청 글</th><th aria-label="줄 빼기" /></tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const auto = row.request.trim() ? nameOf(row.request.trim()) : ''
            return (
              <tr key={i}>
                <td className="batch-no hint">{i + 1}</td>
                {/* 리뷰 3: a line whose asset is made keeps its words; the next press only asks for its design. */}
                <td><input className="input" aria-label={`${i + 1}번째 이름`} maxLength={40} disabled={busy || !!row.assetId} value={row.name}
                  title={row.assetId ? '에셋은 만들었습니다. 다시 누르면 시안 요청만 보냅니다.' : undefined}
                  placeholder={auto ? `자동: ${auto}` : ''} onChange={(e) => set(i, { ...row, name: e.target.value })} /></td>
                <td><textarea className="input batch-request" rows={1} aria-label={`${i + 1}번째 요청 글`} disabled={busy || !!row.assetId} value={row.request}
                  title={row.assetId ? '에셋은 만들었습니다. 다시 누르면 시안 요청만 보냅니다.' : undefined}
                  placeholder={i === rows.length - 1 ? '예: 녹슨 투구를 쓴 마른 경비병' : ''} onChange={(e) => set(i, { ...row, request: e.target.value })} /></td>
                <td><button type="button" className="btn btn-sm" disabled={busy || rows.length <= 1} onClick={() => onChange(rows.filter((_, j) => j !== i))}>빼기</button></td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="pill-row batch-foot">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onChange([...rows, EMPTY_BATCH_ROW])}>줄 더하기</button>
        <span className="hint">요청 글이 빈 줄은 만들지 않습니다. 요청 글은 두 줄까지 늘어납니다.</span>
      </div>
      {duplicateWarnings.length ? <p className="hint hint-warn" role="status">{duplicateWarnings.join(' ')}</p> : null}
      {rows.some((row) => row.assetId) ? <p className="hint">흐린 줄은 에셋을 이미 만든 줄입니다. 다시 누르면 시안 요청만 보냅니다.</p> : null}
      {outcomes.length ? <ul className="batch-results" aria-label="한꺼번에 만든 결과">
        {outcomes.map((o, i) => <li key={i}><span className={OUTCOME_CHIPS[o.state].className}>{OUTCOME_CHIPS[o.state].words}</span> {o.name} · {o.text}</li>)}
      </ul> : null}
    </div>
  )
}
