import { useEffect, useState } from 'react'
import { PATH_USES, type PathUse } from '../../shared/effects/paths'
import type { PathListItem } from '../../shared/effectPaths'
import { useFocusCount } from '../useFocus'
import { openPathEditor } from './pathNav'
import { PATH_USE_WORDS } from './pathDraft'

/** M33e 라이브러리의 경로 목록: 경로마다 마지막 판, 새 경로 그리기. */
export function PathCard({ root }: { root: string }): React.JSX.Element {
  const [list, setList] = useState<{ paths: PathListItem[]; problems: string[] } | null>(null)
  const [loadError, setLoadError] = useState('')
  const [removeError, setRemoveError] = useState('')
  const [removing, setRemoving] = useState(false)
  const [use, setUse] = useState<PathUse>('weaponTip')
  const focus = useFocusCount()
  useEffect(() => {
    if (removing) return
    let live = true
    void window.aixelEffectPath.list(root).then((r) => {
      if (!live) return
      if (r.ok) { setList(r.value); setLoadError('') } else setLoadError(r.error)
    })
    return () => { live = false }
  }, [root, focus, removing])
  const remove = async (path: PathListItem): Promise<void> => {
    if (!window.confirm(`「${path.name}」 경로의 모든 판을 지울까요?`)) return
    setRemoveError('')
    setRemoving(true)
    try {
      const result = await window.aixelEffectPath.remove(root, { pathId: path.pathId, revision: path.revision })
      if (!result.ok) return setRemoveError(result.error)
      setList((current) => current && { ...current, paths: current.paths.filter(({ pathId }) => pathId !== path.pathId) })
    } catch (error: unknown) {
      setRemoveError(error instanceof Error ? error.message : String(error))
    } finally {
      setRemoving(false)
    }
  }
  const error = removeError || loadError
  return (
    <section className="card pal-card" aria-label="경로">
      <h2>경로</h2>
      <div className="mannequin-group">
        {list === null && !error ? <p className="hint">경로 읽는 중</p> : null}
        {error ? <p className="hint hint-warn" role="status">{error}</p> : null}
        {list?.problems.length ? (
          <details className="hint hint-warn">
            <summary>읽지 못한 경로 {list.problems.length}개</summary>
            {list.problems.map((problem, i) => <p key={i}>{problem}</p>)}
          </details>
        ) : null}
        {list && !list.paths.length ? <p className="hint">경로 없음</p> : null}
        {list?.paths.map((p) => (
          <div key={p.pathId} className="mannequin-row pal-row">
            <button type="button" className="name name-link" onClick={() => openPathEditor({ open: { pathId: p.pathId, revision: p.revision } })}>{p.name}</button>
            <span className="hint">{`${PATH_USE_WORDS[p.use]} · ${p.revision}판`}</span>
            <button type="button" className="btn btn-sm" aria-label={`${p.name} 경로 지우기`} disabled={removing}
              onClick={() => void remove(p)}>지우기</button>
          </div>
        ))}
      </div>
      <div className="mannequin-start">
        <select className="input" aria-label="새 경로의 쓰임" value={use} onChange={(e) => setUse(e.target.value as PathUse)}>
          {PATH_USES.map((u) => <option key={u} value={u}>{PATH_USE_WORDS[u]}</option>)}
        </select>
        <button type="button" className="btn" onClick={() => openPathEditor({ use })}>새 경로 그리기</button>
      </div>
    </section>
  )
}
