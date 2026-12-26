import { useEffect, useMemo, useRef, useState } from 'react'
import type { EffectPreview, StageCompare } from '../../shared/effectStage'
import {
  COLOR_PRESET_LABELS, COLOR_PRESETS, SET_PHASE_LABELS, SET_TEMPLATE_LABELS, setSentText,
  type ColorSwap, type EffectChoice, type EffectSetView, type SetPhase, type SetPhaseView, type SetPreview
} from '../../shared/effectSets'
import { effectColors, recolorEffect, swapMap } from '../../shared/effectTemplates'
import type { PathListItem } from '../../shared/effectPaths'
import type { StartShape } from '../../shared/startShapes'
import { LibraryEditorFrame } from '../library/LibraryEditorFrame'
import { EffectSendDialog } from './EffectSendDialog'
import { EffectStageHost, STAGE_H, STAGE_W } from './EffectStage'
import { EffectThumb, useLoadedImages } from './EffectThumb'
import { PathPicker } from './PathCard'
import { openPathEditor } from './pathNav'
import { buildSetSequence, frameImages, phaseStageEffect, sequenceCaption, travelOf } from './setSequence'
import { clamp, DragHandle } from '../scene/DragHandle'
import { HandleTags } from '../workspace/effects/HandleTags'
import { untilSaved } from '../common/pendingEdits'
import type { PathRef, PathUse, TimedPoint } from '../../shared/effects/paths'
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
  /** W144: 다른 단계나 보내기 창으로 옮김. 기다리던 [편집]은 열지 않습니다. */
  onMoved: () => void
  /** 색 변형으로 만든 새 묶음 열기. */
  onOpenSet: (setId: string) => void
}

export function EffectSetScreen(props: EffectSetScreenProps): React.JSX.Element {
  const { root, setId, onBack } = props
  const [view, setView] = useState<EffectSetView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selectedPhase, setSelectedPhase] = useState<SetPhase>('cast')
  const [comparing, setComparing] = useState<SetPhase | null>(null)
  const [sending, setSending] = useState(false)
  const details = useRef<HTMLDivElement>(null)

  const act = async (work: Promise<{ ok: true; value: EffectSetView } | { ok: false; error: string }>, changedPhase?: SetPhase): Promise<void> => {
    setBusy(true)
    const r = await work
    setBusy(false)
    if (!r.ok) return setError(r.error)
    if (changedPhase) setComparing((phase) => phase === changedPhase ? null : phase)
    setError(null)
    setView(r.value)
  }
  const reload = (): void => void act(window.aixelEffectSets.read(root, setId))
  useEffect(reload, [root, setId])

  const leave = (open: () => void): boolean => {
    // Phase edits are already written to the working copy.
    if (busy) return false
    open()
    return true
  }
  const close = (): void => { leave(onBack) }

  if (!view) {
    return (
      <LibraryEditorFrame onLeave={leave} top={{ root, crumbs: [{ label: '라이브러리', onClick: close }, { label: '스킬 그림 묶음' }] }}>
        <main className="page"><p className="hint">{error ? `묶음을 읽지 못했습니다 · ${error}` : '묶음 읽는 중'}</p></main>
      </LibraryEditorFrame>
    )
  }

  const { file, phases } = view
  const filled = phases.filter((p) => p.ref).length
  const sendWhy = filled === 0 ? '한 칸 이상 넣으면 보낼 수 있음' : null
  const selected = phases.find((p) => p.phase === selectedPhase)
  const origin = file.variantOf ? ` · 원본: ${file.variantOf.name}` : file.template ? ` · 템플릿 「${SET_TEMPLATE_LABELS[file.template]}」에서 시작` : ''
  const entries = phases.flatMap((p) => p.ref ? [{ assetId: p.ref.assetId, version: p.ref.version }] : [])
  // W65: what went to the game is read from the set's sent record, so the flow, the orange button and the dialog agree.
  const sentNow = view.sent?.current === true

  return (
    <LibraryEditorFrame className="effect-set-screen" onLeave={leave} top={{ root, crumbs: [
      { label: '라이브러리', onClick: close }, { label: file.name }, { label: '스킬 그림 묶음' }
    ] }}>
      <div className="effect-set-head">
        <button type="button" className="btn" disabled={busy || !view.canUndo} onClick={() => void act(window.aixelEffectSets.undo(root, setId))}>되돌리기</button>
        <button type="button" className="btn" disabled={busy || !view.canRedo} onClick={() => void act(window.aixelEffectSets.redo(root, setId))}>다시 하기</button>
        <span className="hint effect-set-head-text" data-testid="set-head">스킬 그림 묶음 · {file.version}판{view.changed ? ' · 저장 전 변경 있음' : ''}{origin}</span>
        {/* 4-7: with changes not saved, saving is the next step, so it takes the one orange button. */}
        <button type="button" className={view.changed ? 'btn btn-primary' : 'btn'} disabled={busy || !view.changed} onClick={() => void act(window.aixelEffectSets.saveVersion(root, setId))}>판으로 저장</button>
        <button type="button" className={view.changed || sentNow ? 'btn' : 'btn btn-primary'} disabled={busy || !!sendWhy}
          title={sendWhy ?? undefined} onClick={() => { props.onMoved(); setSending(true) }}>게임에 보내기</button>
      </div>
      <nav className="effect-flow" aria-label="흐름">
        <span className="hint">흐름</span>
        <span>단계 채우기 <span className="chip chip-work">{filled}/4{filled < 4 ? ` · ${sendWhy ?? '보낼 수 있음'}` : ''}</span></span><span aria-hidden="true">→</span>
        <span>이어 보기 <span className="chip chip-wait">{filled ? '지금' : '아직'}</span></span><span aria-hidden="true">→</span>
        <span>보내기 <span className={view.sent ? 'chip chip-work' : 'chip chip-wait'} data-testid="set-sent">{view.sent ? setSentText(view.sent) : '아직'}</span></span>
      </nav>
      <main className="effect-set-main">
        <SetPreviewPanel root={root} setId={setId} view={view} comparing={comparing} onView={setView} onError={setError} />
        <div className="effect-set-phases" role="group" aria-label="묶음 단계">
          {phases.map((p) => (
            <button key={p.phase} type="button" className="btn effect-phase-tab" aria-label={SET_PHASE_LABELS[p.phase]}
              aria-description={[p.name, p.problem ? '고칠 것' : p.newer !== null ? `새 ${p.newer}판` : null].filter(Boolean).join(' · ') || undefined}
              aria-pressed={selectedPhase === p.phase} onClick={() => {
                details.current?.scrollTo(0, 0)
                if (selectedPhase === p.phase) return
                props.onMoved()
                setSelectedPhase(p.phase)
                setComparing(null)
              }}>
              <strong>{selectedPhase === p.phase ? '✓ ' : ''}{SET_PHASE_LABELS[p.phase]}</strong>
              <span className="hint" title={p.name ?? undefined}>{p.name}</span>
              {p.problem ? <span className="hint hint-warn">고칠 것</span> : p.newer !== null ? <span className="hint">새 {p.newer}판</span> : null}
            </button>
          ))}
        </div>
        <div className="effect-set-details" ref={details}>
          {selected ? <PhaseCommands key={selected.phase} root={root} setId={setId} phase={selected} busy={busy} comparing={comparing === selected.phase}
            setName={file.name} onAct={act} onEdit={props.onEdit} onCompare={(on) => setComparing(on ? selected.phase : null)} /> : null}
          <div className="hint hint-warn" role="status">{error}</div>
          <SetVariant root={root} view={view} onMade={props.onOpenSet} />
        </div>
      </main>
      {sending ? (
        <EffectSendDialog root={root} setId={file.setId} title={file.name} entries={entries} defaultGameId={view.gameId} setSent={view.sent}
          onClose={() => setSending(false)}
          onEdit={(assetId) => { setSending(false); props.onEdit(assetId) }} onSent={reload} />
      ) : null}
    </LibraryEditorFrame>
  )
}

function PhaseCommands({ root, setId, setName, phase: p, busy, comparing, onAct, onEdit, onCompare }: {
  root: string
  setId: string
  setName: string
  phase: SetPhaseView
  busy: boolean
  comparing: boolean
  onAct: (work: Promise<{ ok: true; value: EffectSetView } | { ok: false; error: string }>, changedPhase?: SetPhase) => Promise<void>
  onEdit: (assetId: string) => void
  onCompare: (on: boolean) => void
}): React.JSX.Element {
  const label = SET_PHASE_LABELS[p.phase]
  const [picking, setPicking] = useState<'swap' | 'new' | null>(null)
  const [choices, setChoices] = useState<EffectChoice[] | null>(null)
  const [shapes, setShapes] = useState<StartShape[] | null>(null)
  const [pick, setPick] = useState('')

  const open = (kind: 'swap' | 'new'): void => {
    setPicking(kind)
    setPick('')
    if (kind === 'swap') void window.aixelEffectSets.choices(root).then((r) => setChoices(r.ok ? r.value : []))
    else void window.aixelStartShapes.list(root).then((r) => setShapes(r.ok ? r.value : []))
  }
  const put = async (): Promise<void> => {
    if (!pick) return
    if (picking === 'swap') await onAct(window.aixelEffectSets.setPhase(root, setId, p.phase, pick), p.phase)
    else {
      const r = await window.aixelEffectSets.newPhaseEffect(root, setId, p.phase, pick)
      await onAct(Promise.resolve(r.ok ? { ok: true as const, value: r.value.view } : r))
    }
    setPicking(null)
  }

  return (
    <section className="effect-phase" aria-label={label}>
      <div className="effect-phase-actions">
        {p.ref ? <span className="hint">{methodWord(p)} · {p.ref.version}판{p.newer ? '을 씀' : ''}</span> : null}
        {p.ref ? <button type="button" className="btn" onClick={() => onEdit(p.ref!.assetId)}>편집</button> : null}
        <button type="button" className="btn" aria-pressed={picking === 'swap'} onClick={() => picking === 'swap' ? setPicking(null) : open('swap')}>{p.ref ? '바꾸기' : '고르기'}</button>
        {p.ref ? null : <button type="button" className="btn" aria-pressed={picking === 'new'} onClick={() => picking === 'new' ? setPicking(null) : open('new')}>새로</button>}
        {p.ref ? <button type="button" className="btn" disabled={busy} onClick={() => void onAct(window.aixelEffectSets.setPhase(root, setId, p.phase, null), p.phase)}>비우기</button> : null}
        {p.newer !== null ? (
          <>
            <button type="button" className="btn" aria-pressed={comparing} onClick={() => onCompare(!comparing)}>
              {comparing ? '비교 끝내기' : `${p.ref?.version}판과 ${p.newer}판 비교`}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void onAct(window.aixelEffectSets.upgrade(root, setId, p.phase), p.phase)}>{p.newer}판으로 올리기</button>
          </>
        ) : null}
        {p.problem ? <span className="hint hint-warn">{p.problem}</span> : null}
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
          <span className="hint">{picking === 'swap' ? (choices && !choices.length ? '저장한 이펙트 없음' : '가장 새 판 사용') : '값 이펙트 · 새 1판'}</span>
        </div>
      ) : null}
      {p.phase === 'travel' && p.ref ? <TravelPath root={root} setId={setId} setName={setName} phase={p} busy={busy} onAct={onAct} /> : null}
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
  const path = p.ref?.path ?? null
  useEffect(() => {
    if (!path && !picking) return
    void window.aixelEffectPath.list(root).then((r) => setPaths(r.ok ? r.value.paths : []))
  }, [root, path?.pathId, picking])
  const name = path ? paths?.find((x) => x.pathId === path.pathId)?.name ?? '경로' : null
  const put = async (ref: PathRef): Promise<void> => {
    const result = await window.aixelEffectSets.setTravelPath(root, setId, ref)
    if (!result.ok) throw new Error(result.error)
    await onAct(Promise.resolve(result))
    setPicking(false)
  }
  const draw = (use: PathUse, open?: PathRef): void => {
    setPicking(false)
    openPathEditor({ use, open, target: { kind: 'setTravel', setId, name: setName } })
  }
  return (
    <div className="effect-phase-path">
      <span className="hint" data-testid="travel-path">길 · {path ? `${name} ${path.revision}판` : '곧게'}</span>
      <button type="button" className="btn" disabled={busy} onClick={() => setPicking(true)}>경로 고르기</button>
      {path ? <button type="button" className="btn" disabled={busy} onClick={() => void onAct(window.aixelEffectSets.setTravelPath(root, setId, null))}>곧게로 되돌리기</button> : null}
      {picking ? <PathPicker root={root} use="projectile" onClose={() => setPicking(false)}
        onPick={put} onNew={draw} onEdit={(ref) => draw('projectile', ref)} /> : null}
      <span className="hint">{path ? '미리 보기 전용 · 길은 안내로 보냄' : '미리 보기 전용'}</span>
    </div>
  )
}

function SetPreviewPanel({ root, setId, view, comparing, onView, onError }: {
  root: string
  setId: string
  view: EffectSetView
  comparing: SetPhase | null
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
  const target = phases.find((p) => p.phase === comparing && p.ref && p.newer !== null)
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
    void untilSaved(window.aixelEffectSets.savePreview(root, setId, next)).then((r) => r.ok ? onView(r.value) : onError(r.error))
  }
  const [held, setHeld] = useState<'hit' | 'flight' | null>(null)
  const drop = (): void => { setHeld(null); setPreview(file.preview) }
  const change = (key: 'distance' | 'travelMs', value: number, commit: boolean): void => {
    const next = { ...preview, [key]: Math.round(clamp(value, 0, key === 'distance' ? 1024 : 10000)) }
    setHeld(commit ? null : key === 'distance' ? 'hit' : 'flight')
    if (!commit) return setPreview(next)
    if (next[key] !== file.preview[key]) save(next)
    else setPreview(next)
  }
  // The chain is placed from the attacker: the cast is at the attacker, the hit at the target.
  const stagePreview: EffectPreview = { ...preview.stage, attach: 'attacker' }
  const hostAsset = phases.find((p) => p.ref)?.ref?.assetId ?? null
  const shown = target?.effect ? phaseStageEffect(target.effect) : sequence.effect
  const strip = sequence.parts
  // 비행 시간이 0이면 이어 보기에서는 빠지지만, 다시 늘릴 수 있게 막대에는 남깁니다.
  const bar = phases.flatMap(({ phase, ref }) => {
    const part = strip.find((item) => item.phase === phase)
    return part ? [{ phase, ms: part.ms }] : phase === 'travel' && ref ? [{ phase, ms: 0 }] : []
  })

  return (
    <section className="card effect-set-preview" aria-label="이어 보기">
      <h2>{target ? `${SET_PHASE_LABELS[target.phase]} · ${target.ref?.version}판과 ${target.newer}판 비교` : '이어 보기'}</h2>
      {hostAsset ? (
        <EffectStageHost root={root} assetId={hostAsset} effect={shown} compare={compare}
          caption={target ? undefined : (_scene, effectMs) => sequenceCaption(strip, effectMs)}
          targetDistance={Math.max(16, travel.distance)} mark={target ? undefined : ({ x, y, scale, facing, centred }) => {
            const way = facing === 'left' ? -1 : 1
            return <>
              <i data-avoid className="effect-set-body" style={{ left: `${Math.min(x, x + way * travel.distance * scale) / STAGE_W * 100}%`, top: `${(y - 24) / STAGE_H * 100}%`,
                width: `${travel.distance * scale / STAGE_W * 100}%`, height: `${48 / STAGE_H * 100}%` }} />
              <DragHandle data-handle="hit" className="effect-set-handle effect-set-hit" aria-label="맞는 자리 끌기" title={`맞는 자리 · 비행 거리 ${travel.distance}px`}
                aria-disabled={!!pathPoints || undefined} cancel={drop}
                style={{ left: `${clamp(x + way * travel.distance * scale, 12, STAGE_W - 12) / STAGE_W * 100}%`, top: `${y / STAGE_H * 100}%` }}
                start={(element) => {
                  if (pathPoints) return null
                  // 공격자와 대상이 가운데에서 함께 벌어지므로 끈 거리의 두 배가 늘어야 손잡이가 따라옵니다.
                  const per = STAGE_W / element.parentElement!.clientWidth / scale * (centred ? 2 : 1) * way
                  return (dx, dy, commit, keyboard) => change('distance', travel.distance + (keyboard ? dx * way - dy : dx * per), commit)
                }}>↔</DragHandle>
            </>
          }} preview={stagePreview} compact fixedAttachment
          onPreview={(stage) => save({ ...preview, stage: { ...stage, attach: preview.stage.attach } })} />
      ) : <p className="hint effect-set-empty">이어 볼 이펙트 없음</p>}
      <div className="effect-set-timing" data-tags={!target || undefined}>
        <div data-picture className="effect-set-strip" aria-label="단계 시간">
          {bar.map((part) => part.phase === 'travel' ? (
            <span key={part.phase} data-travel style={{ flex: part.ms }}>{SET_PHASE_LABELS[part.phase]} {part.ms}ms
              <DragHandle data-handle="flight" className="effect-set-handle effect-set-flight" aria-label="비행 시간 끌기" title="비행 시간"
                aria-disabled={!!pathPoints || undefined} cancel={drop} keyboardStep={50}
                start={(element) => {
                  if (pathPoints) return null
                  const whole = element.closest('.effect-set-strip')!.clientWidth
                  const at = bar.indexOf(part)
                  const sum = (items: typeof bar): number => items.reduce((ms, item) => ms + item.ms, 0)
                  const [before, after] = [sum(bar.slice(0, at)), sum(bar.slice(at + 1))]
                  const edge = element.parentElement!.offsetLeft + element.parentElement!.offsetWidth
                  // 막대는 늘 전체 너비이므로, 조각의 끝이 끈 자리에 오는 시간을 앞뒤 단계의 시간에서 거꾸로 셉니다.
                  const timeAt = (dx: number): number => {
                    const next = clamp(edge + dx, 0, whole - 12)
                    return after ? after * next / (whole - next) - before : part.ms + dx * 5
                  }
                  return (dx, dy, commit, keyboard) => change('travelMs', keyboard ? part.ms + dx - dy
                    : Math.round((part.ms + timeAt(dx) - timeAt(0)) / 10) * 10, commit)
                }} /></span>
          ) : <span key={part.phase} style={{ flex: Math.max(1, part.ms) }}>{SET_PHASE_LABELS[part.phase]} {part.ms}ms</span>)}
        </div>
      </div>
      <p data-avoid className="hint">{pathPoints ? '거리·시간 · 날아감 길 기준 · ' : ''}미리 보기 설정 · 게임의 속도와 판정은 스킬 값 기준 · 투사체는 직선 이동 · 빈 단계는 이어 보기에서 빠짐</p>
      <HandleTags of={file.setId} first={['hit', 'flight']} held={held} disabled={!!pathPoints} tags={target || !hostAsset ? [] : [
        { key: 'hit', label: '비행 거리', numbers: [{ unit: 'px', value: travel.distance, min: 0, max: 1024, save: (value) => change('distance', value, true) }] },
        ...bar.some(({ phase }) => phase === 'travel') ? [{ key: 'flight', label: '비행 시간', numbers: [{ unit: 'ms', value: travel.travelMs, min: 0, max: 10000, save: (value: number) => change('travelMs', value, true) }] }] : []
      ]} />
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
              색을 바꿔 이펙트 {values.length + frames.length}개 복제 · 새 묶음 1개 · 원본 {view.file.name} · 복제본은 따로 편집
            </span>
            <button type="button" className="btn" disabled={busy || layered || values.length + frames.length === 0} onClick={() => void make()}>{newName} 만들기</button>
          </div>
          {layered ? <p className="hint">레이어 이펙트 · 색 변형 불가</p> : null}
          <p className="hint" role="status">{error ?? ''}</p>
        </div>
      </details>
    </section>
  )
}

