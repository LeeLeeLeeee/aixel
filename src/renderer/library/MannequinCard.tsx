import { useEffect, useState } from 'react'
import type { BodyPlanItem, BodyPlanList, BodyPlanSource, MannequinDocKind, MannequinLibraryItem } from '../../shared/mannequinLibrary'
import { bodyPlanName } from '../../shared/bodyPlan'
import { bodyMotionDefaults } from '../../shared/bodyMotionDefaults'
import { useFocusCount } from '../useFocus'
import { BodyPlanThumb } from './BodyPlanThumb'
import { BodySketchPanel } from './BodySketchPanel'

function itemWords(item: MannequinLibraryItem): string {
  if (item.problem) return `읽지 못함 · ${item.problem}`
  // The plan version the document reads (M11a 리뷰 4), not the newest one's name.
  const template = item.templateName ?? item.template ?? ''
  const count = item.kind === 'poses' ? `자세 ${item.count}개` : `컷 ${item.count}개 · ${item.totalMs ?? 0}ms`
  return `${template} · ${count} · ${item.version ? `확정한 ${item.version}판` : '확정한 판 없음'}`
}

function planWords(item: BodyPlanItem): string {
  // 리뷰 2: a confirmed version that cannot be read is named with why; it is not offered.
  const broken = item.broken.length ? ` · 쓸 수 없는 확정판 ${item.broken.join(', ')}` : ''
  if (item.problem) return `작업본을 읽지 못함 · ${item.problem}${item.version ? ` · 확정한 ${item.version}판` : ''}${broken}`
  const kept = item.builtIn ? '앱에 든 틀' : `라이브러리 · ${item.version ? `확정한 ${item.version}판` : '확정한 판 없음'}`
  return `부위 ${item.parts}개 · ${kept}${item.from ? ` · ${bodyPlanName({ template: item.from.id, templateVersion: item.from.version })}에서 시작` : ''}${broken}`
}

/**
 * M10b 「자세와 동작」: the library's 자세 모음 and 모형 동작 (never sent to the game), and 「기본 동작에서 시작」.
 * M11b 「몸 틀」: the app's and the library's body plans; a new plan starts from an example or a plan's newest version.
 */
export function MannequinCard({ root, onOpen, bodies, onOpenBody, onBodiesChanged, sketchId, newSketch, onSketch }: {
  root: string; onOpen: (kind: MannequinDocKind, id: string) => void
  bodies: BodyPlanList | null; onOpenBody: (id: string) => void; onBodiesChanged: () => void
  sketchId?: string; newSketch: boolean; onSketch: (id?: string) => void
}): React.JSX.Element {
  const [items, setItems] = useState<MannequinLibraryItem[] | null>(null)
  const [error, setError] = useState('')
  const defaults = bodyMotionDefaults(bodies?.items ?? [])
  const [selected, setStart] = useState('')
  const start = defaults.find((motion) => motion.id === selected)?.id ?? defaults[0]?.id ?? ''
  const [busy, setBusy] = useState(false)
  const [source, setSource] = useState('example:dragon')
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
  const startBody = (): void => {
    const [kind, rest] = [source.slice(0, source.indexOf(':')), source.slice(source.indexOf(':') + 1)]
    const at = rest.lastIndexOf('@')
    const from: BodyPlanSource = kind === 'example' ? { example: rest } : { plan: { id: rest.slice(0, at), version: Number(rest.slice(at + 1)) } }
    setBusy(true)
    setError('')
    void window.aixelMannequinLibrary.startBody(root, from, '').then((r) => {
      setBusy(false)
      if (!r.ok) return setError(r.error)
      onBodiesChanged()
      onOpenBody(r.value)
    })
  }
  const plans = bodies?.items ?? []
  return (
    <section className="card mannequin-card">
      <h2>몸 틀</h2>
      <p className="hint">캐릭터의 3D 모형이 따르는 몸의 관절과 부위 구성입니다. 확정한 판은 바뀌지 않고, 캐릭터는 만들 때의 판을 계속 읽습니다.</p>
      <div className="mannequin-group">
        {bodies === null ? <p className="hint">읽는 중입니다…</p> : null}
        {plans.map((item) => (
          <div key={item.id} className="mannequin-row mannequin-plan-row">
            <BodyPlanThumb id={item.id} version={item.version} label={item.label} />
            <span className="mannequin-plan-words">
            {item.builtIn
              ? <span className="name">{item.label}</span>
              : <button type="button" className="name name-link" disabled={item.problem !== null} onClick={() => onOpenBody(item.id)}>{item.label}</button>}
            <span className="hint">{planWords(item)}</span>
            </span>
          </div>
        ))}
      </div>
      <div className="mannequin-start">
        <select className="input" value={source} aria-label="새 몸 틀의 시작" onChange={(e) => setSource(e.target.value)}>
          <optgroup label="예시 몸">
            {(bodies?.examples ?? []).map((e) => <option key={e.id} value={`example:${e.id}`}>{e.label}</option>)}
          </optgroup>
          <optgroup label="있는 틀의 최신 판">
            {plans.flatMap((p) => (p.version !== null && p.confirmed ? [<option key={p.id} value={`plan:${p.id}@${p.version}`}>{p.confirmed.label} {p.version}판</option>] : []))}
          </optgroup>
        </select>
        <button type="button" className="btn" disabled={busy || !bodies} onClick={startBody}>새 몸 틀</button>
      </div>
      <p className="hint">{(bodies?.examples ?? []).find((e) => `example:${e.id}` === source)?.note ?? '고른 틀을 복사해 라이브러리에 새 몸 틀을 만듭니다.'}</p>
      <BodySketchPanel root={root} sketchId={sketchId} startRequest={newSketch} onSketch={onSketch} onDraft={(id) => { onBodiesChanged(); onOpenBody(id) }} />
      <h2>몸, 자세, 동작</h2>
      <p className="hint">3D 모형의 자세 모음과 동작입니다. 캐릭터의 「동작」 맨 위 「동작 고르기」에서 골라 이 캐릭터에 짓습니다.</p>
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
          {defaults.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <button type="button" className="btn" disabled={busy || !start} onClick={begin}>기본 동작에서 시작</button>
      </div>
      <p className="hint">{error || (busy ? '동작을 만드는 중입니다…' : '고른 기본 동작을 복사해 새 동작을 엽니다.')}</p>
    </section>
  )
}
