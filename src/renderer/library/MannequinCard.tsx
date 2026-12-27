import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BodyPlanItem, BodyPlanList, BodyPlanSource, MannequinDocKind, MannequinLibraryItem } from '../../shared/mannequinLibrary'
import { bodyPlan } from '../../shared/bodyPlan'
import { bodyMotionDefaults } from '../../shared/bodyMotionDefaults'
import { inView, ViewFilter, viewWords, type ViewChoice } from '../mannequin/ViewFilter'
import { useFocusCount } from '../useFocus'
import { BodyPlanThumb } from './BodyPlanThumb'
import { BodySketchPanel } from './BodySketchPanel'

function itemWords(item: MannequinLibraryItem): string {
  if (item.problem) return `읽지 못함 · ${item.problem}`
  // The plan version the document reads (M11a 리뷰 4), not the newest one's name.
  const template = item.templateName ?? (item.templateVersion === null ? '몸 틀 이름 없음' : `몸 틀 이름 없음 · ${item.templateVersion}판`)
  const count = item.kind === 'poses' ? `자세 ${item.count}개` : `컷 ${item.count}개 · ${item.totalMs ?? 0}ms`
  return `${template} · ${count} · ${item.version ? `확정 ${item.version}판` : '확정 판 없음'}`
}

function planWords(item: BodyPlanItem): string {
  // 리뷰 2: a confirmed version that cannot be read is named with why; it is not offered.
  const broken = item.broken.length ? ` · 쓸 수 없는 확정판 ${item.broken.join(', ')}` : ''
  if (item.problem) return `작업본을 읽지 못함 · ${item.problem}${item.version ? ` · 확정 ${item.version}판` : ''}${broken}`
  const kept = item.builtIn ? '기본 몸 틀' : `라이브러리 · ${item.version ? `확정 ${item.version}판` : '확정 판 없음'}`
  const from = item.from ? bodyPlan(item.from.id, item.from.version) : null
  return `부위 ${item.parts}개 · ${kept}${item.from ? ` · 시작한 틀 ${from?.label ?? '이름 없음'} ${item.from.version}판` : ''}${broken}`
}

// Leaving a card ends that visit, even if the user comes back before the copy finishes.
function useCardVisit(active: boolean): () => boolean {
  const visit = useMemo(() => Symbol(), [active])
  const current = useRef<symbol | null>(null)
  useLayoutEffect(() => {
    current.current = active ? visit : null
    return () => { current.current = null }
  }, [active, visit])
  return () => current.current === visit
}

export function BodyPlanCard({ active, root, bodies, onOpenBody, onBodiesChanged, sketchId, newSketch, onSketch, onCloseSketch }: {
  active: boolean; root: string
  bodies: BodyPlanList | null; onOpenBody: (id: string) => void; onBodiesChanged: () => void
  sketchId?: string; newSketch: boolean; onSketch: (id?: string) => void
  onCloseSketch: () => void
}): React.JSX.Element {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [source, setSource] = useState('example:dragon')
  const stillHere = useCardVisit(active)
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
      if (stillHere()) onOpenBody(r.value)
    })
  }
  const plans = bodies?.items ?? []
  const controls = active ? (
    <>
      <h2>몸 틀</h2>
      <p className="hint">이미 만든 캐릭터는 쓰던 몸 틀 판 유지</p>
      <div className="mannequin-group">
        {bodies === null ? <p className="hint">몸 틀 읽는 중…</p> : null}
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
        <button type="button" className="btn" disabled={busy || !bodies} onClick={startBody}>복사해 새 몸 틀 만들기</button>
      </div>
      <p className="hint mannequin-note">{(bodies?.examples ?? []).find((e) => `example:${e.id}` === source)?.note ?? ''}</p>
    </>
  ) : null
  // Keep the form and its pending reply in this library while other tabs are open.
  return (
    <section hidden={!active} className={active ? 'card mannequin-card' : undefined}>
      {controls}
      <BodySketchPanel visible={active} root={root} sketchId={sketchId} startRequest={newSketch} onSketch={onSketch} onClose={onCloseSketch}
        onDraft={(id) => { onBodiesChanged(); if (stillHere()) onOpenBody(id) }} />
      <p className="hint mannequin-note" role="status">{error || (busy ? '만드는 중…' : '')}</p>
    </section>
  )
}

export function MannequinCard({ active, root, onOpen, onBoard, bodies }: {
  active: boolean; root: string; onOpen: (kind: MannequinDocKind, id: string) => void
  bodies: BodyPlanList | null
  onBoard: () => void
}): React.JSX.Element {
  const [items, setItems] = useState<MannequinLibraryItem[] | null>(null)
  const [error, setError] = useState('')
  const [choice, setChoice] = useState<ViewChoice>('all')
  const filter = choice === 'none' && !items?.some(item => item.kind === 'motion' && !item.viewpoints.length) ? 'all' : choice
  useEffect(() => { if (items && filter !== choice) setChoice(filter) }, [items, filter, choice])
  const [listError, setListError] = useState('')
  const [retry, setRetry] = useState(0)
  const defaults = bodyMotionDefaults(bodies?.items ?? [])
  const [selected, setStart] = useState('')
  const start = defaults.find((motion) => motion.id === selected)?.id ?? defaults[0]?.id ?? ''
  const plans = (bodies?.items ?? []).filter((item) => item.confirmed && item.version !== null)
  const [planId, setPlanId] = useState('humanoid')
  const body = plans.find((item) => item.id === planId) ?? plans[0]
  const plan = body?.version ? { template: body.id, templateVersion: body.version } : null
  const [busy, setBusy] = useState('')
  const focus = useFocusCount()
  useEffect(() => {
    let active = true
    void window.aixelMannequinLibrary.list(root, true).then((r) => {
      if (!active) return
      if (r.ok) {
        setItems(r.value)
        setListError('')
      }
      else setListError(r.error)
    })
    return () => { active = false }
  }, [root, focus, retry])
  const stillHere = useCardVisit(active)
  const begin = (kind: MannequinDocKind, blank = false): void => {
    if (busy || !plan) return
    setBusy('만드는 중…')
    setError('')
    const api = window.aixelMannequinLibrary
    const create = kind === 'poses' ? api.startPoseSet(root, plan) : api.startMotion(root, blank ? plan : start, blank && filter !== 'all' && filter !== 'none' ? filter : undefined)
    void create.then((r) => {
      setBusy('')
      if (!r.ok) return setError(r.error)
      setRetry((n) => n + 1)
      if (stillHere()) onOpen(kind, r.value)
    })
  }
  const remove = (item: MannequinLibraryItem): void => {
    if (busy || item.removeWhy) return
    if (!window.confirm(`「${item.name}」 ${item.kind === 'poses' ? '자세 모음' : '동작'}을 지울까요?`)) return
    setBusy('지우는 중…')
    setError('')
    void window.aixelMannequinLibrary.remove(root, item.kind, item.id).then((r) => {
      setBusy('')
      setRetry((n) => n + 1)
      if (!r.ok) setError(r.error)
    })
  }
  return (
    <section className="card mannequin-card">
      <h2>자세·동작</h2>
      <button type="button" className="btn" onClick={onBoard}>동작 관리</button>
      <p className="hint">캐릭터 동작을 고를 때 쓰는 재료 · 동작 › 동작 고르기</p>
      {listError ? <div className="lib-empty">
        <p className="hint" role="status">자세·동작 읽기 실패</p>
        <button type="button" className="btn" onClick={() => { setListError(''); setRetry((n) => n + 1) }}>다시 시도</button>
        <details><summary>오류 상세</summary><p className="hint">{listError}</p></details>
      </div> : items === null ? <p className="hint">자세·동작 읽는 중…</p> : null}
      {(['poses', 'motion'] as const).map((kind) => {
        const all = (items ?? []).filter((i) => i.kind === kind)
        const rows = kind === 'poses' ? all : all.filter(item => inView(item, filter))
        return (
          <div key={kind} className="mannequin-group">
            <span className="hint">{kind === 'poses' ? '자세 모음' : '동작'}</span>
            {kind === 'motion' && all.length > 0 && <ViewFilter rows={all} choice={filter} onPick={setChoice} />}
            {items && rows.length === 0 ? <p className="hint">{kind === 'motion' ? '동작 없음' : '자세 모음 없음'}</p> : null}
            {rows.map((item) => (
              <div key={item.id} className="mannequin-row">
                <button type="button" className="name name-link" disabled={!!busy || item.problem !== null} onClick={() => onOpen(item.kind, item.id)}>{item.name}</button>
                <span className="hint">{kind === 'motion' && <span className="mb-tag" data-none={!item.viewpoints.length || undefined}>{viewWords(item.viewpoints)} · </span>}{itemWords(item)}</span>
                <button type="button" className="btn" disabled={!!busy || !!item.removeWhy} onClick={() => remove(item)}
                  aria-label={`${item.name} 지우기`}>지우기</button>
                {item.removeWhy ? <span className="hint">{item.removeWhy}</span> : null}
              </div>
            ))}
          </div>
        )
      })}
      <div className="mannequin-start">
        <select className="input" value={body?.id ?? ''} aria-label="몸 틀 고르기" onChange={(e) => setPlanId(e.target.value)}>
          {plans.map((item) => <option key={item.id} value={item.id}>{item.confirmed?.label}</option>)}
        </select>
        <button type="button" className="btn" disabled={!!busy || !plan} onClick={() => begin('poses')}>새 자세 모음 만들기</button>
        <button type="button" className="btn" disabled={!!busy || !plan} onClick={() => begin('motion', true)}>빈 동작 만들기</button>
      </div>
      <div className="mannequin-start">
        <select className="input" value={start} aria-label="기본 동작" onChange={(e) => setStart(e.target.value)}>
          {defaults.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <button type="button" className="btn" disabled={!!busy || !start} onClick={() => begin('motion')}>복사해 새 동작 만들기</button>
      </div>
      <p className="hint mannequin-note" role="status">{error || busy}</p>
    </section>
  )
}
