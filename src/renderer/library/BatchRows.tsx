import type { LibraryStyle } from '../../shared/styles'
import { EMPTY_BATCH_ROW, styleKey, styleRef, type BatchOutcome, type BatchRow } from './libraryModel'

export const OUTCOME_CHIPS: Record<BatchOutcome['state'], { className: string; words: string }> = {
  made: { className: 'chip chip-work', words: '만듦' },
  failed: { className: 'chip chip-blocked', words: '못 만듦' },
  noDesign: { className: 'chip chip-changed', words: '에셋 만듦 · 시안 요청 실패' }
}

/**
 * W66 (U6a) 「여러 개 한꺼번에」: one line per asset (name, request); the kind, game, palette and AI above are the same for all.
 * W66 (U6b): on the new-asset screen the section says that, so the table keeps only its lines.
 */
export function BatchRows({ rows, onChange, busy, outcomes, nameOf, duplicateWarnings, styleSettings }: {
  rows: readonly BatchRow[]
  onChange: (rows: BatchRow[]) => void
  busy: boolean
  outcomes: readonly BatchOutcome[]
  duplicateWarnings: readonly string[]
  styleSettings?: { styles: LibraryStyle[]; labelFor: (row: BatchRow) => string }
  /** The generated name shown in an empty name cell. */
  nameOf: (request: string, index: number) => string
}): React.JSX.Element {
  const set = (i: number, row: BatchRow): void => onChange(rows.map((old, j) => (j === i ? row : old)))
  return (
    <div className="batch-rows">
      <table className="batch-table" aria-label="만들 에셋">
        <thead>
          <tr><th className="batch-no">줄</th><th>이름 (비우면 자동)</th><th>요청 글</th>{styleSettings ? <th className="batch-style">화풍</th> : null}<th aria-label="줄 빼기" /></tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const auto = row.request.trim() ? nameOf(row.request.trim(), i) : ''
            const styleValue = row.style === undefined ? 'inherit' : row.style === null ? 'none' : styleKey(row.style)
            return (
              <tr key={i}>
                <td className="batch-no hint">{i + 1}<span className="batch-made" style={{ visibility: row.assetId ? 'visible' : 'hidden' }}>만듦</span></td>
                {/* 리뷰 3: a line whose asset is made keeps its words; the next press only asks for its design. */}
                <td><input className="input" aria-label={`${i + 1}번째 이름`} maxLength={40} disabled={busy || !!row.assetId} value={row.name}
                  placeholder={auto ? `자동: ${auto}` : ''} onChange={(e) => set(i, { ...row, name: e.target.value })} /></td>
                <td><textarea className="input batch-request" rows={1} aria-label={`${i + 1}번째 요청 글`} disabled={busy || !!row.assetId} value={row.request}
                  placeholder={i === rows.length - 1 ? '예: 녹슨 투구를 쓴 마른 경비병' : ''} onChange={(e) => set(i, { ...row, request: e.target.value })} /></td>
                {styleSettings ? <td className="batch-style">
                  {row.assetId ? <span>{row.styleLabel}</span> : <select className="input" aria-label={`${i + 1}번째 화풍`}
                    disabled={busy} value={styleValue} onChange={(event) => {
                      const value = event.target.value
                      const picked = styleSettings.styles.find((style) => styleKey(style) === value)
                      set(i, { ...row, style: picked ? styleRef(picked) : value === 'none' ? null : undefined,
                        styleLabel: picked ? `${picked.name} ${picked.version}판` : undefined })
                    }}>
                    <option value="inherit">묶음과 같음</option>
                    {row.style && !styleSettings.styles.some((style) => styleKey(style) === styleValue)
                      ? <option value={styleValue}>{styleSettings.labelFor(row)}</option> : null}
                    {styleSettings.styles.map((style) => <option key={styleKey(style)} value={styleKey(style)}>{style.name} {style.version}판</option>)}
                    <option value="none">고르지 않음</option>
                  </select>}
                </td> : null}
                <td><button type="button" className="btn btn-sm" disabled={busy || rows.length <= 1} onClick={() => onChange(rows.filter((_, j) => j !== i))}>빼기</button></td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div className="pill-row batch-foot">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onChange([...rows, EMPTY_BATCH_ROW])}>줄 더하기</button>
        {styleSettings ? <button type="button" className="btn" disabled={busy || !rows.some((row) => !row.assetId && row.style !== undefined)}
          onClick={() => onChange(rows.map((row) => row.assetId ? row : { ...row, style: undefined, styleLabel: undefined }))}>모든 줄 묶음 화풍으로</button> : null}
        <span className="hint">{rows.some((row) => row.assetId) ? '만든 줄 · 시안 요청만 다시' : '빈 줄은 건너뜀'}</span>
      </div>
      <p className="hint hint-warn batch-duplicate-warning" role="status">{duplicateWarnings.join(' ')}</p>
      {outcomes.length ? <ul className="batch-results" aria-label="한꺼번에 만든 결과">
        {outcomes.map((o, i) => <li key={i}><span className={OUTCOME_CHIPS[o.state].className}>{OUTCOME_CHIPS[o.state].words}</span> {o.name} · {o.text}</li>)}
      </ul> : null}
    </div>
  )
}
