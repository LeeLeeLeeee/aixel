import { useEffect, useMemo, useState } from 'react'
import type { EffectPreview, StageCompare } from '../../shared/effectStage'
import {
  COLOR_PRESET_LABELS, COLOR_PRESETS, SET_PHASE_LABELS, SET_TEMPLATE_LABELS, setSentText,
  type ColorSwap, type EffectChoice, type EffectSetView, type SetPhase, type SetPhaseView, type SetPreview
} from '../../shared/effectSets'
import { effectColors, recolorEffect, swapMap } from '../../shared/effectTemplates'
import type { PathListItem } from '../../shared/effectPaths'
import type { StartShape } from '../../shared/startShapes'
import { TopBar } from '../common/TopBar'
import { EffectSendDialog } from './EffectSendDialog'
import { EffectStageHost } from './EffectStage'
import { EffectThumb, useLoadedImages } from './EffectThumb'
import { openPathEditor } from './pathNav'
import { buildSetSequence, frameImages, phaseStageEffect, sequenceCaption, travelOf } from './setSequence'
import type { TimedPoint } from '../../shared/effects/paths'
import './effectSet.css'

const METHOD_WORDS = { values: '값', frames: '그림', layers: '레이어' } as const
const methodWord = (p: SetPhaseView): string => METHOD_WORDS[p.method ?? 'frames']

/** 묶음 화면이 다른 화면을 여는 길(App이 줌). 경로 그리기는 `openPathEditor`로 엽니다(M33e). */
export interface EffectSetScreenProps {
  root: string
  setId: string
  onBack: () => void
  /** [편집]: 그 이펙트의 편집기나 프레임 단계. 돌아오면 이 묶음으로. */
  onEdit: (assetId: string) => void
  /** 색 변형으로 만든 새 묶음 열기. */
  onOpenSet: (setId: string) => void
}

export function EffectSetScreen(props: EffectSetScreenProps): React.JSX.Element {
  const { root, setId, onBack } = props
  const [view, setView] = useState<EffectSetView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [comparing, setComparing] = useState<SetPhase | null>(null)
  const [sending, setSending] = useState(false)

  const act = async (work: Promise<{ ok: true; value: EffectSetView } | { ok: false; error: string }>): Promise<void> => {
    setBusy(true)
    const r = await work
    setBusy(false)
    if (!r.ok) return setError(r.error)
    setError(null)
    setView(r.value)
  }
  const reload = (): void => void act(window.aixelEffectSets.read(root, setId))
  useEffect(reload, [root, setId])

  if (!view) {
    return (
      <div className="app">
        <TopBar crumbs={[{ label: '라이브러리', onClick: onBack }, { label: '스킬 그림 묶음' }]} root={root} />
        <main className="page"><p className="hint">{error ? `묶음을 읽지 못했습니다 · ${error}` : '묶음을 읽는 중입니다…'}</p></main>
      </div>
    )
  }

  const { file, phases } = view
  const filled = phases.filter((p) => p.ref).length
  const sendWhy = filled === 0 ? '한 칸 이상 넣으면 보낼 수 있음' : null
  const newer = phases.filter((p) => p.newer !== null)
  const origin = file.variantOf ? ` · 원본: ${file.variantOf.name}` : file.template ? ` · 템플릿 「${SET_TEMPLATE_LABELS[file.template]}」에서 시작` : ''
  const entries = phases.flatMap((p) => p.ref ? [{ assetId: p.ref.assetId, version: p.ref.version }] : [])
  // W65: what went to the game is read from the set's sent record, so the flow, the orange button and the dialog agree.
  const sentNow = view.sent?.current === true

  return (
    <div className="app effect-set-screen">
      <TopBar crumbs={[{ label: '라이브러리', onClick: onBack }, { label: file.name }, { label: '스킬 그림 묶음' }]} root={root} />
      <div className="effect-set-head">
        <button type="button" className="btn" disabled={busy || !view.canUndo} onClick={() => void act(window.aixelEffectSets.undo(root, setId))}>되돌리기</button>
        <button type="button" className="btn" disabled={busy || !view.canRedo} onClick={() => void act(window.aixelEffectSets.redo(root, setId))}>다시 하기</button>
        <span className="hint effect-set-head-text" data-testid="set-head">스킬 그림 묶음 · {file.version}판{view.changed ? ' · 저장 안 한 고친 것 있음' : ''}{origin}</span>
        {/* 4-7: with changes not saved, saving is the next step, so it takes the one orange button. */}
        <button type="button" className={view.changed ? 'btn btn-primary' : 'btn'} disabled={busy || !view.changed} onClick={() => void act(window.aixelEffectSets.saveVersion(root, setId))}>판으로 저장</button>
        <button type="button" className={view.changed || sentNow ? 'btn' : 'btn btn-primary'} disabled={busy || !!sendWhy}
          title={sendWhy ?? undefined} onClick={() => setSending(true)}>게임에 보내기</button>
      </div>
      <nav className="effect-flow" aria-label="흐름">
        <span className="hint">흐름</span>
        <span>단계 채우기 <span className="chip chip-work">{filled}/4{filled < 4 ? ` · ${sendWhy ?? '보낼 수 있음'}` : ''}</span></span><span aria-hidden="true">→</span>
        <span>이어 보기 <span className="chip chip-wait">{filled ? '지금' : '아직'}</span></span><span aria-hidden="true">→</span>
        <span>보내기 <span className={view.sent ? 'chip chip-work' : 'chip chip-wait'} data-testid="set-sent">{view.sent ? setSentText(view.sent) : '아직'}</span></span>
      </nav>
      <main className="effect-set-main">
        <section className="effect-set-left">
          <div className="effect-set-phases">
            {phases.map((p) => (
              <PhaseCard key={p.phase} root={root} setId={setId} phase={p} busy={busy} canSend={!sendWhy} comparing={comparing === p.phase}
                setName={file.name} onAct={act} onEdit={props.onEdit} onCompare={(on) => setComparing(on ? p.phase : null)} />
            ))}
          </div>
          <section className="card" aria-label="알림">
            <h2>알림</h2>
            {newer.map((p) => (
              <p key={p.phase} className="effect-set-note">
                <span className="chip chip-changed">고를 수 있음</span> {SET_PHASE_LABELS[p.phase]}: {p.name}에 새 {p.newer}판이 있습니다
                <span className="hint"> · 올리지 않으면 묶음은 {p.ref?.version}판을 그대로 씁니다. 올린 뒤에도 [되돌리기]로 돌아갑니다</span>
              </p>
            ))}
            {phases.filter((p) => p.problem).map((p) => (
              <p key={p.phase} className="effect-set-note"><span className="chip chip-blocked">고칠 것</span> {SET_PHASE_LABELS[p.phase]}: {p.problem} <span className="hint">· [바꾸기]로 다른 이펙트를 넣습니다</span></p>
            ))}
            <p className="hint" role="status">{error ?? ''}</p>
          </section>
          <SetVariant root={root} view={view} onMade={props.onOpenSet} />
        </section>
        <SetPreviewPanel root={root} setId={setId} view={view} comparing={comparing} onStopCompare={() => setComparing(null)} onView={setView} onError={setError} />
      </main>
      {sending ? (
        <EffectSendDialog root={root} setId={file.setId} title={file.name} entries={entries} defaultGameId={view.gameId} setSent={view.sent}
          onClose={() => setSending(false)}
          onEdit={(assetId) => { setSending(false); props.onEdit(assetId) }} onSent={reload} />
      ) : null}
    </div>
  )
}

function PhaseCard({ root, setId, setName, phase: p, busy, canSend, comparing, onAct, onEdit, onCompare }: {
  root: string
  setId: string
  setName: string
  phase: SetPhaseView
  busy: boolean
  canSend: boolean
  comparing: boolean
  onAct: (work: Promise<{ ok: true; value: EffectSetView } | { ok: false; error: string }>) => Promise<void>
  onEdit: (assetId: string) => void
  onCompare: (on: boolean) => void
}): React.JSX.Element {
  const label = SET_PHASE_LABELS[p.phase]
  const [picking, setPicking] = useState<'swap' | 'new' | null>(null)
  const [choices, setChoices] = useState<EffectChoice[] | null>(null)
  const [shapes, setShapes] = useState<StartShape[] | null>(null)
  const [pick, setPick] = useState('')
  const effect = useMemo(() => p.effect ? phaseStageEffect(p.effect) : null, [p.effect])

  const open = (kind: 'swap' | 'new'): void => {
    setPicking(kind)
    setPick('')
    if (kind === 'swap') void window.aixelEffectSets.choices(root).then((r) => setChoices(r.ok ? r.value : []))
    else void window.aixelStartShapes.list(root).then((r) => setShapes(r.ok ? r.value : []))
  }
  const put = async (): Promise<void> => {
    if (!pick) return
    if (picking === 'swap') await onAct(window.aixelEffectSets.setPhase(root, setId, p.phase, pick))
    else {
      const r = await window.aixelEffectSets.newPhaseEffect(root, setId, p.phase, pick)
      await onAct(Promise.resolve(r.ok ? { ok: true as const, value: r.value.view } : r))
    }
    setPicking(null)
  }

  return (
    <section className="card effect-phase" aria-label={label}>
      <h2>{label}</h2>
      <EffectThumb effect={effect} label={p.name ?? `${label} 비어 있음`} empty="비어 있음" />
      <div className="effect-phase-name">
        <strong>{p.name ?? '이펙트 없음'}</strong>
        <span className="hint">{p.ref ? `${methodWord(p)} · ${p.ref.version}판${p.newer ? '을 씀' : ''}` : canSend ? '없어도 보낼 수 있음' : '비어 있음'}</span>
      </div>
      <div className="effect-phase-state">
        {p.newer !== null ? (
          <>
            <span><span className="chip chip-changed">새 {p.newer}판 있음</span> <span className="hint">고를 수 있음</span></span>
            <button type="button" className="btn" aria-pressed={comparing} onClick={() => onCompare(!comparing)}>
              {comparing ? '비교 끝내기' : `${p.ref?.version}판과 ${p.newer}판 비교`}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => { onCompare(false); void onAct(window.aixelEffectSets.upgrade(root, setId, p.phase)) }}>{p.newer}판으로 올리기</button>
          </>
        ) : p.ref ? <span className="hint">가장 새 판을 씀</span> : null}
        {p.problem ? <span className="hint hint-warn">{p.problem}</span> : null}
      </div>
      <div className="effect-phase-actions">
        {p.ref ? <button type="button" className="btn" onClick={() => onEdit(p.ref!.assetId)}>편집</button> : null}
        <button type="button" className="btn" aria-pressed={picking === 'swap'} onClick={() => picking === 'swap' ? setPicking(null) : open('swap')}>{p.ref ? '바꾸기' : '고르기'}</button>
        {p.ref ? null : <button type="button" className="btn" aria-pressed={picking === 'new'} onClick={() => picking === 'new' ? setPicking(null) : open('new')}>새로</button>}
        {p.ref ? <button type="button" className="btn" disabled={busy} onClick={() => void onAct(window.aixelEffectSets.setPhase(root, setId, p.phase, null))}>비우기</button> : null}
      </div>
      {picking ? (
        <div className="effect-phase-pick">
          <select className="input input-sm" aria-label={picking === 'swap' ? `${label}에 넣을 이펙트` : `${label} 시작 모양`} value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">{picking === 'swap' ? '이펙트 고르기' : '시작 모양 고르기'}</option>
            {picking === 'swap'
              ? (choices ?? []).map((c) => <option key={c.assetId} value={c.assetId}>{c.name} · {METHOD_WORDS[c.method]} · {c.latestVersion}판</option>)
              : (shapes ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}{s.builtin ? '' : ' · 내가 만듦'}</option>)}
          </select>
          <button type="button" className="btn" disabled={busy || !pick} onClick={() => void put()}>{picking === 'swap' ? '넣기' : '만들어 넣기'}</button>
          <span className="hint">{picking === 'swap' ? (choices && !choices.length ? '판으로 저장한 이펙트가 없습니다' : '가장 새 판으로 넣습니다') : '값 이펙트를 1판으로 만들어 넣습니다'}</span>
        </div>
      ) : null}
      {p.phase === 'travel' ? <TravelPath root={root} setId={setId} setName={setName} phase={p} busy={busy} onAct={onAct} /> : null}
    </section>
  )
}

/** 날아감 칸의 길(M33e 경로): 그리기는 경로 화면에서, 고르기는 저장된 경로 목록에서. 실제 게임 투사체는 곧게 날아갑니다. */
function TravelPath({ root, setId, setName, phase: p, busy, onAct }: {
  root: string
  setId: string
  setName: string
  phase: SetPhaseView
  busy: boolean
  onAct: (work: Promise<{ ok: true; value: EffectSetView } | { ok: false; error: string }>) => Promise<void>
}): React.JSX.Element {
  const [paths, setPaths] = useState<PathListItem[] | null>(null)
  const [picking, setPicking] = useState(false)
  const [pick, setPick] = useState('')
  const path = p.ref?.path ?? null
  useEffect(() => {
    if (!path && !picking) return
    void window.aixelEffectPath.list(root).then((r) => setPaths(r.ok ? r.value.paths : []))
  }, [root, path?.pathId, picking])
  // Projectile paths first: they are the ones drawn for 날아감.
  const listed = [...(paths ?? [])].sort((a, b) => Number(b.use === 'projectile') - Number(a.use === 'projectile'))
  const name = path ? paths?.find((x) => x.pathId === path.pathId)?.name ?? '경로' : null
  const put = async (): Promise<void> => {
    const chosen = listed.find((x) => x.pathId === pick)
    if (!chosen) return
    await onAct(window.aixelEffectSets.setTravelPath(root, setId, { pathId: chosen.pathId, revision: chosen.revision }))
    setPicking(false)
  }
  return (
    <div className="effect-phase-path">
      <span className="hint" data-testid="travel-path">길 · {path ? `${name} ${path.revision}판` : '곧게'}</span>
      <button type="button" className="btn" disabled={!p.ref} aria-pressed={picking} onClick={() => { setPicking(!picking); setPick('') }}>길 고르기</button>
      <button type="button" className="btn" disabled={!p.ref}
        onClick={() => openPathEditor({ use: 'projectile', open: path, target: { kind: 'setTravel', setId, name: setName } })}>{path ? '길 고치기' : '길 그리기'}</button>
      {path ? <button type="button" className="btn" disabled={busy} onClick={() => void onAct(window.aixelEffectSets.setTravelPath(root, setId, null))}>곧게로 되돌리기</button> : null}
      {picking ? (
        <div className="effect-phase-pick">
          <select className="input input-sm" aria-label="날아감 길" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">{paths === null ? '읽는 중' : listed.length ? '경로 고르기' : '저장한 경로가 없습니다'}</option>
            {listed.map((x) => <option key={x.pathId} value={x.pathId}>{x.name} · {x.revision}판{x.use === 'projectile' ? ' · 투사체' : ''}</option>)}
          </select>
          <button type="button" className="btn" disabled={busy || !pick} onClick={() => void put()}>이 길 쓰기</button>
        </div>
      ) : null}
      <span className="hint">{path ? '미리 보기 전용 · 게임에서는 곧게 날아감 · 길은 안내로 보냄' : '미리 보기 전용 · 게임에서는 곧게 날아갑니다'}</span>
    </div>
  )
}

function SetPreviewPanel({ root, setId, view, comparing, onStopCompare, onView, onError }: {
  root: string
  setId: string
  view: EffectSetView
  comparing: SetPhase | null
  onStopCompare: () => void
  onView: (view: EffectSetView) => void
  onError: (error: string | null) => void
}): React.JSX.Element {
  const { file, phases } = view
  const [preview, setPreview] = useState<SetPreview>(file.preview)
  useEffect(() => setPreview(file.preview), [file.setId])
  const images = useLoadedImages(useMemo(() => frameImages(phases), [phases]))
  // 날아감 길: the body flies along it in this preview, and the distance and time come from it.
  const pathRef = phases.find((p) => p.phase === 'travel')?.ref?.path ?? null
  const [pathPoints, setPathPoints] = useState<TimedPoint[] | null>(null)
  useEffect(() => {
    setPathPoints(null)
    if (!pathRef) return
    let live = true
    void window.aixelEffectPath.get(root, pathRef).then((r) => {
      if (!live) return
      if (r.ok && r.value.kind === 'timed') setPathPoints(r.value.points)
      else if (!r.ok) onError(`날아감 길을 읽지 못했습니다 · ${r.error}`)
    })
    return () => { live = false }
  }, [root, pathRef?.pathId, pathRef?.revision])
  const sequence = useMemo(() => buildSetSequence(phases, preview, images, pathPoints), [phases, preview, images, pathPoints])
  const travel = travelOf(preview, pathPoints)

  // 판 비교: the phase's pinned version on the stage, against its newest version.
  const target = comparing ? phases.find((p) => p.phase === comparing) ?? null : null
  const [newerEffect, setNewerEffect] = useState<StageCompare['effect']>(null)
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => {
    setNewerEffect(null)
    setPicked(target?.newer ? `v${target.newer}` : null)
    if (!target?.ref || target.newer === null) return
    let live = true
    void window.aixelEffectSets.phaseEffect(root, target.ref.assetId, target.newer).then((r) => {
      if (live && r.ok) setNewerEffect(phaseStageEffect(r.value))
    })
    return () => { live = false }
  }, [root, target?.ref?.assetId, target?.ref?.version, target?.newer])
  const compare: StageCompare | null = target?.newer ? {
    choices: [{ key: `v${target.newer}`, label: `${target.newer}판` }], picked, onPick: setPicked, effect: picked ? newerEffect : null
  } : null

  const save = (next: SetPreview): void => {
    setPreview(next)
    void window.aixelEffectSets.savePreview(root, setId, next).then((r) => r.ok ? onView(r.value) : onError(r.error))
  }
  // The chain is placed from the attacker: the cast is at the attacker, the hit at the target.
  const stagePreview: EffectPreview = { ...preview.stage, attach: 'attacker' }
  const hostAsset = phases.find((p) => p.ref)?.ref?.assetId ?? null
  const shown = target?.effect ? phaseStageEffect(target.effect) : sequence.effect
  const strip = sequence.parts

  return (
    <section className="card effect-set-preview" aria-label="이어 보기">
      <h2>{target ? `${SET_PHASE_LABELS[target.phase]} · ${target.ref?.version}판과 ${target.newer}판 비교` : '이어 보기'}</h2>
      {target ? <p className="hint">묶음이 쓰는 {target.ref?.version}판과 새 {target.newer}판을 같은 무대에서 견줍니다. <button type="button" className="btn btn-sm" onClick={onStopCompare}>이어 보기로 돌아가기</button></p> : null}
      {hostAsset ? (
        <EffectStageHost root={root} assetId={hostAsset} effect={shown} compare={compare}
          caption={target ? undefined : (_scene, effectMs) => sequenceCaption(strip, effectMs)}
          targetDistance={Math.max(16, travel.distance)} preview={stagePreview} narrow
          onPreview={(stage) => save({ ...preview, stage: { ...stage, attach: preview.stage.attach } })} />
      ) : <p className="hint effect-set-empty">단계 칸에 이펙트를 넣으면 여기서 이어 봅니다.</p>}
      <div className="effect-set-strip" aria-label="단계 시간">
        {strip.map((part) => (
          <span key={part.phase} style={{ flex: Math.max(1, part.ms) }}>{SET_PHASE_LABELS[part.phase]} {part.ms}ms</span>
        ))}
      </div>
      <div className="effect-set-fields">
        <label className="hint">비행 거리
          <input className="input input-sm" type="number" min={0} max={1024} value={travel.distance} aria-label="비행 거리" disabled={!!pathPoints}
            onChange={(e) => save({ ...preview, distance: Math.max(0, Math.min(1024, Math.round(e.currentTarget.valueAsNumber || 0))) })} />
          칸</label>
        <label className="hint">비행 시간
          <input className="input input-sm" type="number" min={0} max={10000} step={50} value={travel.travelMs} aria-label="비행 시간" disabled={!!pathPoints}
            onChange={(e) => save({ ...preview, travelMs: Math.max(0, Math.min(10000, Math.round(e.currentTarget.valueAsNumber || 0))) })} />
          ms</label>
        {pathPoints ? <span className="hint">비행 거리와 시간은 날아감 길에서 정합니다.</span> : null}
      </div>
      <p className="hint">시전 컷, 비행 거리, 비행 시간은 미리 보기 설정입니다. 실제 속도와 판정은 game-workbench의 스킬 값입니다. 게임의 투사체는 곧게 날아갑니다. 비어 있는 단계는 이어 보기에서 빠집니다.</p>
    </section>
  )
}

const PRESET_SWAPS: ColorSwap[] = COLOR_PRESETS.map((preset) => ({ kind: 'preset', preset }))

function SetVariant({ root, view, onMade }: { root: string; view: EffectSetView; onMade: (setId: string) => void }): React.JSX.Element {
  const values = view.phases.flatMap((p) => p.effect?.kind === 'values' ? [{ phase: p, file: p.effect.file }] : [])
  const frames = view.phases.flatMap((p) => p.effect?.kind === 'frames' ? [p.effect.colors] : [])
  const layered = view.phases.some((p) => p.effect?.kind === 'layers')
  // The same colours the main side swaps: every value colour and every frame effect's palette colour.
  const colors = useMemo(() => [...new Set([...values.flatMap((v) => effectColors(v.file)), ...frames.flat()])], [view])
  const [swap, setSwap] = useState<ColorSwap>(PRESET_SWAPS[0])
  const [direct, setDirect] = useState<Record<string, string>>({})
  const chosen: ColorSwap = swap.kind === 'map' ? { kind: 'map', map: direct } : swap
  const label = swap.kind === 'preset' ? COLOR_PRESET_LABELS[swap.preset] : '새 색'
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const map = useMemo(() => swapMap(colors, chosen), [colors, JSON.stringify(chosen)])
  const before = values.map((v) => ({ key: v.phase.phase, effect: phaseStageEffect({ kind: 'values', file: v.file, palettes: {} }) }))
  const after = values.map((v) => ({ key: v.phase.phase, effect: phaseStageEffect({ kind: 'values', file: recolorEffect(v.file, map), palettes: {} }) }))
  const newName = name.trim() || `${view.file.name} ${label}`

  const make = async (): Promise<void> => {
    setBusy(true)
    const r = await window.aixelEffectSets.makeVariant(root, view.file.setId, { name: newName, swap: chosen })
    setBusy(false)
    if (!r.ok) return setError(r.error)
    onMade(r.value.file.setId)
  }

  return (
    <section className="card" aria-label="묶음 색 변형">
      <details>
        <summary><strong>묶음 색 변형 만들기</strong></summary>
        <div className="effect-variant">
          <div className="pill-row">
            <span className="hint">색 맞바꾸기</span>
            {PRESET_SWAPS.map((s) => s.kind === 'preset' ? (
              <button key={s.preset} type="button" className="pill" aria-pressed={swap.kind === 'preset' && swap.preset === s.preset} onClick={() => setSwap(s)}>→ {COLOR_PRESET_LABELS[s.preset]}</button>
            ) : null)}
            <button type="button" className="pill" aria-pressed={swap.kind === 'map'} onClick={() => setSwap({ kind: 'map', map: {} })}>색마다 직접</button>
          </div>
          {swap.kind === 'map' ? (
            <div className="effect-variant-direct">
              {colors.map((c) => (
                <label key={c} className="hint"><span className="swatch" style={{ background: c }} />{c} →
                  <input type="color" aria-label={`${c}의 새 색`} value={direct[c] ?? c} onChange={(e) => setDirect({ ...direct, [c]: e.currentTarget.value })} />
                </label>
              ))}
            </div>
          ) : null}
          <div className="effect-variant-compare">
            <div><div className="effect-variant-row">{before.map((b) => <EffectThumb key={b.key} effect={b.effect} width={88} height={56} label={`원본 ${SET_PHASE_LABELS[b.key]}`} />)}</div><span>원본 · {view.file.name}</span></div>
            <span className="hint" aria-hidden="true">→</span>
            <div><div className="effect-variant-row">{after.map((a) => <EffectThumb key={a.key} effect={a.effect} width={88} height={56} label={`새 ${SET_PHASE_LABELS[a.key]}`} />)}</div><span>새 묶음 · {newName}</span></div>
          </div>
          <label className="hint">새 묶음 이름 <input className="input input-sm" aria-label="새 묶음 이름" placeholder={newName} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <div className="effect-variant-foot">
            <span className="hint">
              이펙트 {values.length + frames.length}개를 색을 바꿔 복제해 새 묶음 1개를 만들고 「원본: {view.file.name}」을 적습니다. 원본을 고쳐도 따라 바뀌지 않습니다.
            </span>
            <button type="button" className="btn" disabled={busy || layered || values.length + frames.length === 0} onClick={() => void make()}>{newName} 만들기</button>
          </div>
          {layered ? <p className="hint">레이어 이펙트는 색 변형을 아직 쓸 수 없습니다.</p> : null}
          <p className="hint" role="status">{error ?? ''}</p>
        </div>
      </details>
    </section>
  )
}

