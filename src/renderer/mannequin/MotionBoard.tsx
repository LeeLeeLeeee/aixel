/**
 * W125 동작 관리: the motions of one body plan as pictures. A press on a motion opens its whole sheet there, with what can
 * be done to it. The person's own come first, then the characters' own copies, then the app's basic motions.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { basicMotions } from '../../shared/basicMotions'
import { holdsPoses } from '../../shared/bodyPlan'
import type { CharacterCamera } from '../../shared/mannequin'
import type { BodyPlanList, MannequinDocView, MannequinLibraryItem, PreviewModel } from '../../shared/mannequinLibrary'
import type { MotionDoc } from '../../shared/mannequinMotion'
import type { PoseSession } from '../../shared/motionPose'
import type { Direction } from '../../shared/rig'
import { BodyPlanThumb } from '../library/BodyPlanThumb'
import { VIEW_LABELS } from '../library/direct/viewpoint'
import { LibraryEditorFrame } from '../library/LibraryEditorFrame'
import { MotionCard, type SheetModel } from './MotionSheet'
import { useLibraryMotions } from './useLibraryMotions'
import { inView, ViewFilter, ViewSet, type ViewChoice } from './ViewFilter'

export interface MotionBoardSettings {
  filter: ViewChoice
  plan: string
  /** The open motion's id, or a basic motion's. */
  motion: string
  model: string
  camera: CharacterCamera
  zoom: 1 | 2 | 4
  joints: boolean
  floor: boolean
  direction: Direction
}

const defaults: MotionBoardSettings = { filter: 'all', plan: '', motion: '', model: '', camera: 'top-down', zoom: 1, joints: false, floor: true, direction: 's' }
const planKey = (id: string, version: number): string => `${id}/${version}`
const noPlans: unknown[] = []
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

export function MotionBoard({ root, bodies, initial, onLibrary, onBack, onEdit }: {
  root: string
  bodies: BodyPlanList | null
  initial?: MotionBoardSettings
  onLibrary: () => void
  onBack: () => void
  onEdit: (settings: MotionBoardSettings) => void
}): React.JSX.Element {
  const [settings, setSettings] = useState(initial ?? defaults)
  const [models, setModels] = useState<PreviewModel[]>([])
  const [session, setSession] = useState<{ assetId: string; value: PoseSession } | null>(null)
  const [reads, setReads] = useState(0)
  const { motions, error, loading } = useLibraryMotions(root, reads)
  const items = motions?.items ?? null
  const [saving, setBusy] = useState(false)
  const busy = saving || loading
  const [note, setNote] = useState('')
  const [naming, setNaming] = useState('')
  const plans = bodies?.documents ?? noPlans

  useEffect(() => {
    let active = true
    void window.aixelMannequinLibrary.previews(root).then((result) => {
      if (!active) return
      if (result.ok) setModels(result.value)
      else setNote(`캐릭터 모형 읽기 실패 · ${result.error}`)
    })
    return () => { active = false }
  }, [root])

  const groups = new Map<string, { id: string; version: number; label: string }>()
  for (const { id, version, confirmed, label } of bodies?.items ?? []) if (version !== null) groups.set(planKey(id, version), { id, version, label: confirmed?.label ?? label })
  for (const { template, templateVersion, templateName } of items ?? []) {
    if (template && templateVersion !== null && !groups.has(planKey(template, templateVersion))) groups.set(planKey(template, templateVersion), { id: template, version: templateVersion, label: templateName ?? template })
  }
  const planId = groups.has(settings.plan) ? settings.plan : (groups.keys().next().value ?? '')
  const plan = groups.get(planId)
  const ref = useMemo(() => plan && { template: plan.id, templateVersion: plan.version }, [plan?.id, plan?.version])
  const camera = settings.filter === 'all' || settings.filter === 'none' ? undefined : settings.filter
  const compatible = models.filter((model) => ref && holdsPoses(ref, model.fit) && (!camera || model.camera === camera))
  const character = compatible.find(({ assetId }) => assetId === settings.model)
  const basicCamera = character?.camera ?? camera ?? settings.camera
  const basics = useMemo(() => ref ? basicMotions(ref, basicCamera) : [], [ref, bodies, basicCamera])
  const rows = (items ?? []).filter((row) => row.template && row.templateVersion !== null && planKey(row.template, row.templateVersion) === planId && motions?.views.has(row.id))
  const all = [...rows, ...basics]
  const filter = settings.filter === 'none' && !all.some(row => inView(row, 'none')) ? 'all' : settings.filter
  // Forget an emptied 'none' choice, or the next blank motion would bring it back.
  useEffect(() => { if (items && motions && filter !== settings.filter) setSettings((current) => ({ ...current, filter })) }, [items, motions, filter, settings.filter])
  useEffect(() => {
    if (!character) return
    let active = true
    window.aixelMotions.pose({ root, assetId: character.assetId }, { type: 'list' }).then(
      (value) => { if (active) setSession({ assetId: character.assetId, value }) },
      (error: unknown) => { if (active) setNote(`캐릭터 모형 읽기 실패 · ${messageOf(error)}`) })
    return () => { active = false }
  }, [root, character?.assetId])
  const own = character && session?.assetId === character.assetId ? session.value : null
  const model = useMemo((): SheetModel | null => character ? own && { character, session: own } : { camera: settings.camera }, [character, own, settings.camera])

  const change = (patch: Partial<MotionBoardSettings>): void => setSettings((current) => ({ ...current, ...patch }))
  const pick = (motion: string): void => { setNaming(''); setNote(''); change({ motion: motion === settings.motion ? '' : motion }) }
  const run = async (work: () => Promise<{ ok: true; value: unknown } | { ok: false; error: string }>, done?: (value: unknown) => void): Promise<void> => {
    if (busy) return
    setBusy(true)
    setNote('')
    try {
      const result = await work()
      if (!result.ok) return setNote(result.error)
      done?.(result.value)
      setReads((n) => n + 1)
    } finally { setBusy(false) }
  }
  const api = window.aixelMannequinLibrary
  /** A new motion opens on the board with its name ready to change. */
  const added = (id: unknown): void => { change({ motion: String(id) }); setNaming(String(id)) }
  const rename = (view: MannequinDocView, name: string | null): void => {
    setNaming('')
    const document = view.document as MotionDoc
    if (!name?.trim() || name.trim() === document.name) return
    void run(() => api.act(root, 'motion', view.id, { type: 'edit', hash: view.hash, reason: `이름을 「${name.trim()}」로`, document: { ...document, name: name.trim() } }))
  }
  const remove = (item: MannequinLibraryItem): void => {
    const started = item.startedBy?.length ? `\n${item.startedBy.join(', ')} 동작이 여기서 시작했습니다. 그 캐릭터의 자세와 그림은 바뀌지 않습니다.` : ''
    if (window.confirm(`「${item.name}」 동작을 지울까요?${started}`)) void run(() => api.remove(root, 'motion', item.id), () => change({ motion: '' }))
  }

  const card = (key: string, name: string, motion: MotionDoc, viewpoints: CharacterCamera[], words: string, actions: React.ReactNode, view?: MannequinDocView): React.JSX.Element =>
    <MotionCard key={key} id={key} name={name} words={words} viewpoints={viewpoints} motion={motion} open={key === settings.motion} onPick={() => pick(key)}
      actions={view && naming === key ? <NameField name={name} onDone={(next) => rename(view, next)} /> : actions}
      root={root} docId={view?.id} hash={view?.hash} model={model} plans={plans} look={settings} zoom={settings.zoom}
      direction={settings.direction} onDirection={(direction) => change({ direction })} />
  const saved = (item: MannequinLibraryItem): React.JSX.Element => {
    const view = motions!.views.get(item.id)!
    return card(item.id, item.name, view.document as MotionDoc, item.viewpoints, item.owner?.name ?? '', <>
      <ViewSet item={item} busy={busy} onChange={next => void run(() => api.setViewpoints(root, item.id, next))} />
      <button type="button" className="btn" disabled={busy} onClick={() => onEdit({ ...settings, plan: planId, motion: item.id, model: character?.assetId ?? item.owner?.assetId ?? '' })}>자세 고치기</button>
      <button type="button" className="btn" disabled={busy} onClick={() => void run(() => api.copyMotion(root, item.id), added)}>복사해서 바꾸기</button>
      <button type="button" className="btn" disabled={busy} onClick={() => setNaming(item.id)}>이름 바꾸기</button>
      <button type="button" className="btn" disabled={busy || !!item.removeWhy} onClick={() => remove(item)}>지우기</button>
      {item.removeWhy ? <small>{item.removeWhy}</small> : null}
    </>, view)
  }
  // Changing a tag can remove the open row from this filter. Keep it until the person closes it.
  const visible = rows.filter(row => row.id === settings.motion || inView(row, filter))
  const mine = visible.filter((row) => !row.owner)
  const owned = visible.filter((row) => row.owner)

  return (
    <LibraryEditorFrame className="ed-app motion-board" top={{ root, crumbs: [
      { label: '라이브러리', onClick: onLibrary }, { label: '자세·동작', onClick: onBack }
    ], after: <><span className="crumb-sep">/</span><h1 className="ed-title">동작 관리</h1></> }}>
      <div className="mb-top">
        <div className="mb-plans" role="group" aria-label="몸 틀">
          {Array.from(groups, ([key, { id, version, label }]) => <button key={key} type="button" className="body-thumb-pick" aria-label={label} aria-pressed={key === planId}
            onClick={() => change({ plan: key, filter: filter === 'none' ? 'all' : filter, motion: '', model: '' })}>
            <BodyPlanThumb id={id} version={version} label={label} /><span className="body-thumb-name">{label}</span>
          </button>)}
        </div>
        <div className="mb-tools">
          <label>모형 <select aria-label="모형" className="input" value={character?.assetId ?? ''} onChange={(event) => change({ model: event.target.value })}>
            <option value="">몸 틀 기본 모형</option>
            {compatible.map((c) => <option key={c.assetId} value={c.assetId}>{c.name} · {c.version}판</option>)}
          </select></label>
          {character || camera ? null : <label>시점 <select aria-label="시점" className="input" value={settings.camera} onChange={(event) => change({ camera: event.target.value as CharacterCamera })}>
            {Object.entries(VIEW_LABELS).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select></label>}
          <label>배율 <select aria-label="배율" className="input" value={settings.zoom} onChange={(event) => change({ zoom: Number(event.target.value) as MotionBoardSettings['zoom'] })}>
            {[1, 2, 4].map((zoom) => <option key={zoom} value={zoom}>{zoom}배</option>)}
          </select></label>
          <label><input type="checkbox" checked={settings.joints} onChange={(event) => change({ joints: event.target.checked })} />관절 점</label>
          <label title="옆모습에서 보입니다"><input type="checkbox" checked={settings.floor} onChange={(event) => change({ floor: event.target.checked })} />바닥선</label>
        </div>
      </div>
      {items && <ViewFilter rows={all} choice={filter} onPick={next => {
        const camera = next === 'all' || next === 'none' ? undefined : next
        change({ filter: next, motion: '', camera: camera ?? settings.camera, model: camera && camera !== character?.camera ? '' : settings.model })
      }} />}
      <main className="mb-main">
        <p className="mb-note" role="status" aria-label="동작 관리 알림">{note || error || (!items ? '동작 읽는 중…' : '')}</p>
        {items && ref ? <>
          <section aria-label="내 동작">
            <h2>내 동작</h2>
            {mine.map(saved)}
            <button type="button" className="mb-new" disabled={busy} onClick={() => void run(() => api.startMotion(root, ref, camera), added)}>＋ 빈 동작</button>
            {mine.length ? null : <p className="hint">아래 기본 동작을 눌러 내 동작으로 만들 수 있습니다.</p>}
          </section>
          {owned.length ? <section aria-label="캐릭터 동작"><h2>캐릭터 동작</h2>{owned.map(saved)}</section> : null}
          <section aria-label="기본 동작">
            <h2>기본 동작</h2>
            {basics.filter(row => inView(row, filter)).map(({ id, name, doc, viewpoints }) => card(id, name, doc, viewpoints, '', <button type="button" className="btn" disabled={busy} onClick={() => void run(() => api.startBasic(root, ref, id, basicCamera), added)}>복사해서 바꾸기</button>))}
          </section>
          {items.filter((row) => row.problem).map((row) => <p className="hint" key={row.id}>{row.name} · {row.problem}</p>)}
        </> : null}
      </main>
    </LibraryEditorFrame>
  )
}

/** Enter saves, Esc or leaving the field stops (null). */
export function NameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }): React.JSX.Element {
  const field = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  const finish = (value: string | null): void => {
    if (done.current) return
    done.current = true
    onDone(value)
  }
  useEffect(() => { field.current?.select() }, [])
  return <><input ref={field} className="input mb-name-field" aria-label="동작 이름" title="Enter 저장 · Esc 취소" maxLength={80} defaultValue={name} autoFocus
    onBlur={() => finish(null)}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Enter') finish(event.currentTarget.value)
      if (event.key === 'Escape') finish(null)
    }} /><small>Enter 저장 · Esc 취소</small></>
}
