import { useEffect, useState } from 'react'
import { MANNEQUIN_TEMPLATES, type MannequinTemplateId } from '../../shared/mannequin'
import type { MannequinDocKind, MannequinLibraryItem } from '../../shared/mannequinLibrary'
import { defaultMotions } from '../../shared/mannequinMotion'
import { useFocusCount } from '../useFocus'

const DEFAULTS = (Object.keys(MANNEQUIN_TEMPLATES) as MannequinTemplateId[]).flatMap(defaultMotions)

function itemWords(item: MannequinLibraryItem): string {
  if (item.problem) return `읽지 못함 · ${item.problem}`
  const template = item.template ? MANNEQUIN_TEMPLATES[item.template].label : ''
  const count = item.kind === 'poses' ? `자세 ${item.count}개` : `컷 ${item.count}개 · ${item.totalMs ?? 0}ms`
  return `${template} · ${count} · ${item.version ? `확정한 판 v${item.version}` : '확정한 판 없음'}`
}

/** M10b 「자세와 동작」: the library's 자세 모음 and 모형 동작 (never sent to the game), and 「기본 동작에서 시작」. */
export function MannequinCard({ root, onOpen }: { root: string; onOpen: (kind: MannequinDocKind, id: string) => void }): React.JSX.Element {
  const [items, setItems] = useState<MannequinLibraryItem[] | null>(null)
  const [error, setError] = useState('')
  const [start, setStart] = useState(DEFAULTS[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const focus = useFocusCount()
  useEffect(() => {
    let active = true
    void window.aixelMannequinLibrary.list(root).then((r) => {
      if (!active) return
      if (r.ok) setItems(r.value)
      else setError(r.error)
    })
    return () => { active = false }
  }, [root, focus])
  const begin = (): void => {
    setBusy(true)
    setError('')
    void window.aixelMannequinLibrary.startMotion(root, start).then((r) => {
      setBusy(false)
      if (r.ok) onOpen('motion', r.value)
      else setError(r.error)
    })
  }
  return (
    <section className="card mannequin-card">
      <h2>자세와 동작</h2>
      <p className="hint">3D 모형의 자세 모음과 동작입니다. 캐릭터의 「동작」에서 「모형 동작에서」를 골라 적용합니다.</p>
      {items === null ? <p className="hint">읽는 중입니다…</p> : null}
      {(['poses', 'motion'] as const).map((kind) => {
        const rows = (items ?? []).filter((i) => i.kind === kind)
        return (
          <div key={kind} className="mannequin-group">
            <span className="hint">{kind === 'poses' ? '자세 모음' : '동작'}</span>
            {items && rows.length === 0 ? <p className="hint">{kind === 'motion' ? '아직 동작이 없습니다. 아래에서 기본 동작으로 시작합니다.' : '자세 모음이 없습니다.'}</p> : null}
            {rows.map((item) => (
              <div key={item.id} className="mannequin-row">
                <button type="button" className="name name-link" disabled={item.problem !== null} onClick={() => onOpen(item.kind, item.id)}>{item.name}</button>
                <span className="hint">{itemWords(item)}</span>
              </div>
            ))}
          </div>
        )
      })}
      <div className="mannequin-start">
        <select className="input" value={start} aria-label="기본 동작" onChange={(e) => setStart(e.target.value)}>
          {DEFAULTS.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <button type="button" className="btn" disabled={busy || !start} onClick={begin}>기본 동작에서 시작</button>
      </div>
      <p className="hint">{error || (busy ? '동작을 만드는 중입니다…' : '고른 기본 동작을 복사해 새 동작을 엽니다.')}</p>
    </section>
  )
}
