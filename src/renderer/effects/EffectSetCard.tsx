import { useEffect, useState } from 'react'
import { setSentText, type EffectSetSummary } from '../../shared/effectSets'
import { useFocusCount } from '../useFocus'
import { useEffectSetNav } from './effectSetNav'

/**
 * 라이브러리의 스킬 그림 묶음 목록과 시작 모양 관리 입구. 새 묶음은 「새 에셋 → 이펙트 → 스킬 그림 묶음」에서 만듭니다:
 * W65 「새 묶음 만들기」(`onNew`)가 옆 새 에셋 칸을 그리로 돌립니다.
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
      <p className="hint">시전 → 날아감 → 맞음 → 사라짐 이펙트를 묶어 이어 봅니다.</p>
      <div className="pill-row">
        <button type="button" className="btn" onClick={onNew}>새 묶음 만들기</button>
        <span className="hint">오른쪽 「새 에셋 만들기」가 스킬 그림 묶음으로 바뀝니다.</span>
      </div>
      <div className="mannequin-group">
        {list === null ? <p className="hint">{error ?? '읽는 중입니다…'}</p> : null}
        {list?.length === 0 ? <p className="hint">아직 묶음이 없습니다.</p> : null}
        {(list ?? []).map((s) => (
          <div key={s.setId} className="mannequin-row pal-row">
            <button type="button" className="name name-link" onClick={() => nav?.openSet(s.setId)}>{s.name}</button>
            <span className="hint">{s.version}판 · 단계 {s.filled}/4 · {setSentText(s.sent)}{s.newer ? ` · 새 판 있음 ${s.newer}` : ''}{s.variantOf ? ` · 원본: ${s.variantOf}` : ''}</span>
          </div>
        ))}
      </div>
      <div className="mannequin-start">
        <button type="button" className="btn" onClick={() => nav?.openStartShapes()}>시작 모양 관리</button>
        <span className="hint">값으로 만드는 이펙트의 시작점 목록</span>
      </div>
    </section>
  )
}
