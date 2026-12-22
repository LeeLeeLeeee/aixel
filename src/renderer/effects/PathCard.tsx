import { useEffect, useRef, useState } from 'react'
import { PATH_USES, type PathRef, type PathUse } from '../../shared/effects/paths'
import type { PathListItem } from '../../shared/effectPaths'
import { useFocusCount } from '../useFocus'
import { openPathEditor } from './pathNav'
import { PATH_USE_WORDS } from './pathDraft'
import './pathEditor.css'

interface PathCardProps {
  root: string
  use?: PathUse
  onEdit?: (ref: PathRef) => void
  onNew?: (use: PathUse) => void
  onPick?: (ref: PathRef) => Promise<void>
}

export function PathCard({ root, use: initialUse = 'weaponTip', onEdit, onNew, onPick }: PathCardProps): React.JSX.Element {
  const [list, setList] = useState<{ paths: PathListItem[]; problems: string[] } | null>(null)
  const [loadError, setLoadError] = useState('')
  const [removeError, setRemoveError] = useState('')
  const [removing, setRemoving] = useState(false)
  const [use, setUse] = useState<PathUse>(initialUse)
  const [picked, setPicked] = useState<PathRef | null>(null)
  const [revisions, setRevisions] = useState<number[]>([])
  const [picking, setPicking] = useState(false)
  const focus = useFocusCount()
  useEffect(() => {
    if (removing) return
    let live = true
    void window.aixelEffectPath.list(root).then((r) => {
      if (!live) return
      if (r.ok) { setList(r.value); setLoadError('') } else setLoadError(r.error)
    }).catch((error: unknown) => {
      if (live) setLoadError(error instanceof Error ? error.message : String(error))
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
      setPicked((current) => current?.pathId === path.pathId ? null : current)
      setList((current) => current && { ...current, paths: current.paths.filter(({ pathId }) => pathId !== path.pathId) })
    } catch (error: unknown) {
      setRemoveError(error instanceof Error ? error.message : String(error))
    } finally {
      setRemoving(false)
    }
  }
  const choose = async (path: PathListItem): Promise<void> => {
    setRemoveError('')
    setPicking(true)
    try {
      const result = await window.aixelEffectPath.revisions(root, path.pathId)
      if (!result.ok) throw new Error(result.error)
      const revision = result.value[0]
      if (revision === undefined) throw new Error('저장한 판이 없습니다.')
      setRevisions(result.value)
      setPicked({ pathId: path.pathId, revision })
    } catch (error: unknown) {
      setRemoveError(error instanceof Error ? error.message : String(error))
    } finally {
      setPicking(false)
    }
  }
  const apply = async (): Promise<void> => {
    if (!onPick || !picked) return
    setRemoveError('')
    setPicking(true)
    try {
      await onPick(picked)
    } catch (error: unknown) {
      setRemoveError(error instanceof Error ? error.message : String(error))
    } finally {
      setPicking(false)
    }
  }
  const busy = removing || picking
  const error = removeError || loadError
  return (
    <section className="card pal-card" aria-label="경로">
      {!onPick ? <h2>경로</h2> : null}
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
        {[...(list?.paths ?? [])].sort((a, b) => Number(b.use === initialUse) - Number(a.use === initialUse)).map((p) => {
          const ref = { pathId: p.pathId, revision: p.revision }
          const edit = (chosen: PathRef) => onEdit ? onEdit(chosen) : openPathEditor({ open: chosen })
          return <div key={p.pathId} className="mannequin-row pal-row">
            <div className="path-list-label">
              <button type="button" className="name name-link" disabled={busy} aria-pressed={onPick ? picked?.pathId === p.pathId : undefined}
                onClick={() => onPick ? void choose(p) : edit(ref)}>{p.name}</button>
              <span className="hint">{PATH_USE_WORDS[p.use]} · {p.revision}판</span>
            </div>
            {onPick ? <button type="button" className="btn btn-sm" aria-label={`${p.name} 경로 고치기`} disabled={busy}
              onClick={() => edit(picked?.pathId === p.pathId ? picked : ref)}>고치기</button> : null}
            <button type="button" className="btn btn-sm" aria-label={`${p.name} 경로 지우기`} disabled={busy}
              onClick={() => void remove(p)}>지우기</button>
          </div>
        })}
      </div>
      {onPick && picked ? <div className="mannequin-start">
        <label>붙일 경로 판 <select className="input" value={picked.revision} disabled={busy}
          onChange={(event) => setPicked({ ...picked, revision: Number(event.target.value) })}>
          {revisions.map((revision) => <option key={revision} value={revision}>{revision}판</option>)}
        </select></label>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void apply()}>이 경로 쓰기</button>
      </div> : null}
      <div className="mannequin-start">
        <select className="input" aria-label="새 경로의 쓰임" value={use} disabled={busy} onChange={(e) => setUse(e.target.value as PathUse)}>
          {PATH_USES.map((u) => <option key={u} value={u}>{PATH_USE_WORDS[u]}</option>)}
        </select>
        <button type="button" className="btn" disabled={busy} onClick={() => onNew ? onNew(use) : openPathEditor({ use })}>새 경로 그리기</button>
      </div>
    </section>
  )
}

export function PathPicker({ onClose, ...props }: PathCardProps & { onClose: () => void }): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return <dialog ref={dialog} className="card path-use-dialog path-picker" aria-labelledby="path-picker-title"
    onCancel={(event) => { event.preventDefault(); onClose() }}>
    <h2 id="path-picker-title">경로 고르기</h2>
    <PathCard {...props} />
    <button type="button" className="btn" onClick={onClose}>닫기</button>
  </dialog>
}
