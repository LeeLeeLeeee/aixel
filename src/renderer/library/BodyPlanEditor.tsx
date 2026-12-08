import { useEffect, useState } from 'react'
import { bodyPlanName } from '../../shared/bodyPlan'
import type { BodyPlanEdit, BodyPlanView } from '../../shared/mannequinLibrary'
import { EditorHeader } from '../editor/Editor'

/**
 * M11b 몸 틀 화면: a user plan's 이름, 체형 값 (범위와 기본값) and 부위 치수, two fixed-size previews, and 확정.
 * Each field writes when it is left or Enter is pressed; the reply is the plan read again. Parts, chains and
 * controls are not edited here (M11f).
 */
export function BodyPlanEditor({ root, id, onBack, onChanged }: { root: string; id: string; onBack: () => void; onChanged: () => void }): React.JSX.Element {
  const [view, setView] = useState<BodyPlanView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    void window.aixelMannequinLibrary.openBody(root, id).then((r) => {
      if (!active) return
      if (r.ok) setView(r.value)
      else setError(r.error)
    })
    return () => { active = false }
  }, [root, id])

  const send = (action: { type: 'edit'; edit: BodyPlanEdit } | { type: 'confirm' }): void => {
    if (!view || busy) return
    setBusy(true)
    void window.aixelMannequinLibrary.actBody(root, id, { ...action, hash: view.hash }).then((r) => {
      setBusy(false)
      if (!r.ok) return setError(r.error)
      setError('')
      setView(r.value)
      if (action.type === 'confirm') onChanged()
    })
  }
  const edit = (e: BodyPlanEdit): void => send({ type: 'edit', edit: e })

  if (!view) {
    return (
      <div className="app ed-app">
        <EditorHeader name={id} stage="몸 틀" onBack={onBack} />
        <p className="hint bp-note">{error || '몸 틀을 읽는 중입니다…'}</p>
      </div>
    )
  }
  const { draft } = view
  const state = view.confirmWhy ?? (view.version ? `확정한 판 v${view.version} · 작업본을 v${view.next}로 확정할 수 있습니다` : `확정한 판 없음 · v${view.next}로 확정할 수 있습니다`)
  const users = view.users.length === 0
    ? '이 틀을 쓰는 캐릭터가 없습니다.'
    : `이 틀을 쓰는 캐릭터 ${view.users.length}개는 확정해도 지금 읽는 판 그대로입니다: ${view.users.map((u) => `${u.name} v${u.version}`).join(', ')}`
  // Fields remount on each reply (key on the hash), so a rejected value goes back to the saved one.
  const num = (label: string, value: number, put: (n: number) => void): React.JSX.Element => (
    <input key={`${view.hash}-${label}`} className="input bp-num" type="number" step="0.05" defaultValue={value} aria-label={label} disabled={busy}
      onBlur={(e) => { const n = Number(e.target.value); if (n !== value) put(n) }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
  )

  return (
    <div className="app ed-app">
      <EditorHeader name={draft.label} stage="몸 틀" onBack={onBack}>
        <span className="ed-state">{busy ? '쓰는 중입니다…' : state}</span>
        <button type="button" className="ed-commit" disabled={busy || view.confirmWhy !== null} onClick={() => send({ type: 'confirm' })}>판 확정</button>
      </EditorHeader>
      <div className="bp-body">
        <section className="bp-fields">
          <p className="hint">{error || (view.from ? `시작한 틀: ${bodyPlanName({ template: view.from.id, templateVersion: view.from.version })}` : '')}</p>
          <label className="field-label" htmlFor="bp-label">이름</label>
          <input key={`${view.hash}-label`} id="bp-label" className="input" defaultValue={draft.label} disabled={busy}
            onBlur={(e) => { if (e.target.value !== draft.label) edit({ type: 'label', label: e.target.value }) }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
          <h3>체형 값</h3>
          <table className="bp-table">
            <thead><tr><th>값</th><th>최소</th><th>기본</th><th>최대</th></tr></thead>
            <tbody>
              {draft.body.map((b) => (
                <tr key={b.id}>
                  <td>{b.label}</td>
                  <td>{num(`${b.label} 최소`, b.min, (n) => edit({ type: 'body', id: b.id, min: n, max: b.max, value: b.value }))}</td>
                  <td>{num(`${b.label} 기본`, b.value, (n) => edit({ type: 'body', id: b.id, min: b.min, max: b.max, value: n }))}</td>
                  <td>{num(`${b.label} 최대`, b.max, (n) => edit({ type: 'body', id: b.id, min: b.min, max: n, value: b.value }))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>부위 치수</h3>
          <p className="hint">길이와 굵기 배율입니다(1이 처음 크기). 좌우 짝은 한 줄로 양쪽이 같이 바뀝니다.</p>
          <table className="bp-table">
            <thead><tr><th>부위</th><th>길이</th><th>굵기</th></tr></thead>
            <tbody>
              {draft.parts.map((p) => (
                <tr key={p.id}>
                  <td>{p.label}{p.pair ? ' (좌우)' : ''}</td>
                  <td>{num(`${p.label} 길이`, p.size.length, (n) => edit({ type: 'size', part: p.id, length: n, thick: p.size.thick }))}</td>
                  <td>{num(`${p.label} 굵기`, p.size.thick, (n) => edit({ type: 'size', part: p.id, length: p.size.length, thick: n }))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="bp-previews" aria-label="미리보기">
          <p className="hint">{users}</p>
          {view.previews.map((p) => (
            <figure key={p.label} className="bp-preview">
              <img className="bp-four" src={p.four} width={384} height={384} alt={`${p.label} 4배`} />
              <img className="bp-one" src={p.one} width={96} height={96} alt={`${p.label} 1배`} />
              <figcaption className="hint">{p.label} · 기본 체형</figcaption>
            </figure>
          ))}
        </section>
      </div>
    </div>
  )
}
