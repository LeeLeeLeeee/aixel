import { useEffect, useState } from 'react'
import { PATH_USES, PATH_USE_LABELS, type PathUse } from '../../shared/effects/paths'
import type { PathListItem } from '../../shared/effectPaths'
import { useFocusCount } from '../useFocus'
import { openPathEditor } from './pathNav'

/** M33e 라이브러리의 경로 목록: 경로마다 마지막 판, 새 경로 그리기. */
export function PathCard({ root }: { root: string }): React.JSX.Element {
  const [list, setList] = useState<{ paths: PathListItem[]; problems: string[] } | null>(null)
  const [error, setError] = useState('')
  const [use, setUse] = useState<PathUse>('weaponTip')
  const focus = useFocusCount()
  useEffect(() => {
    let live = true
    void window.aixelEffectPath.list(root).then((r) => {
      if (!live) return
      if (r.ok) { setList(r.value); setError('') } else setError(r.error)
    })
    return () => { live = false }
  }, [root, focus])
  return (
    <section className="card pal-card" aria-label="경로">
      <h2>경로</h2>
      <p className="hint">무기 끝 길, 투사체 길, 이펙트 모양을 선으로 그립니다. 베기 궤적, 프레임 이펙트 밑그림, 묶음 날아감 길에 씁니다.</p>
      <div className="mannequin-group">
        {list === null && !error ? <p className="hint">읽는 중입니다…</p> : null}
        {error ? <p className="hint hint-warn">{error}</p> : null}
        {list?.problems.length ? <p className="hint hint-warn" role="status">읽지 못한 경로 {list.problems.length}개 · {list.problems.join(', ')}</p> : null}
        {list && !list.paths.length ? <p className="hint">아직 경로가 없습니다.</p> : null}
        {list?.paths.map((p) => (
          <div key={p.pathId} className="mannequin-row pal-row">
            <button type="button" className="name name-link" onClick={() => openPathEditor({ open: { pathId: p.pathId, revision: p.revision } })}>{p.name}</button>
            <span className="hint">{`${PATH_USE_LABELS[p.use]} · 판 ${p.revision}`}</span>
          </div>
        ))}
      </div>
      <div className="mannequin-start">
        <select className="input" aria-label="새 경로의 쓰임" value={use} onChange={(e) => setUse(e.target.value as PathUse)}>
          {PATH_USES.map((u) => <option key={u} value={u}>{PATH_USE_LABELS[u]}</option>)}
        </select>
        <button type="button" className="btn" onClick={() => openPathEditor({ use })}>새 경로 그리기</button>
      </div>
    </section>
  )
}
