import { useEffect, useState } from 'react'
import { setSentText, type EffectSetSummary } from '../../shared/effectSets'
import { useFocusCount } from '../useFocus'
import { useEffectSetNav } from './effectSetNav'

/**
 * 라이브러리의 스킬 그림 묶음 목록과 시작 모양 관리 입구. 「새 묶음 만들기」는 새 에셋 만들기 화면에서 묶음 양식을 엽니다.
 */
export function EffectSetCard({ root, onNew }: { root: string; onNew: () => void }): React.JSX.Element {
  const nav = useEffectSetNav()
  const [list, setList] = useState<EffectSetSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const focus = useFocusCount()
  useEffect(() => {
    let live = true
    void window.aixelEffectSets.list(root).then((r) => {
      if (!live) return
      if (r.ok) setList(r.value)
      else setError(r.error)
    })
    return () => { live = false }
  }, [root, focus])
  return (
    <section className="card pal-card" aria-label="스킬 그림 묶음">
      <h2>스킬 그림 묶음</h2>
      <p className="hint">시전 → 날아감 → 맞음 → 사라짐</p>
      <div className="pill-row">
        <button type="button" className="btn" onClick={onNew}>새 묶음 만들기</button>
      </div>
      <div className="mannequin-group">
        {list === null ? <p className="hint">{error ?? '묶음 읽는 중'}</p> : null}
        {list?.length === 0 ? <p className="hint">묶음 없음</p> : null}
        {(list ?? []).map((s) => (
          <div key={s.setId} className="mannequin-row pal-row">
            <button type="button" className="name name-link" onClick={() => nav?.openSet(s.setId)}>{s.name}</button>
            <span className="hint">{s.version}판 · 단계 {s.filled}/4 · {setSentText(s.sent)}{s.newer ? ` · 새 판 있음 ${s.newer}` : ''}{s.variantOf ? ` · 원본: ${s.variantOf}` : ''}</span>
          </div>
        ))}
      </div>
      <div className="mannequin-start">
        <button type="button" className="btn" onClick={() => nav?.openStartShapes()}>시작 모양 관리</button>
      </div>
    </section>
  )
}
