/** W245: the expressions of an upper body or a face, from 얼굴 자리 to the motions that are sent. */
import { useState } from 'react'
import { FACE_LIMITS, FACE_PART_LABELS, type FaceCheck, type FaceExpressionView, type FaceJob, type FaceValues } from '../../../shared/face'
import { cutAt, playMs } from '../../../shared/facePlay'
import { changedParts } from '../../../shared/faceShape'
import { RunPopover, useRunChoice } from '../../common/RunChoice'
import { SendBox } from '../assets/SendBox'
import type { WorkspaceCheck, WorkspaceCommand } from '../contract'
import { WorkspaceFrame } from '../WorkspaceFrame'
import { FaceConcepts } from './FaceConcepts'
import { FaceHeader, type FaceTab } from './FaceHeader'
import { FaceModel } from './FaceModel'
import { CutPicture, faceBox, FaceLines, FacePane } from './FacePane'
import { FaceTiles } from './FaceTiles'
import { FaceTimingBar } from './FaceTimingBar'
import { messageOf, useFaces, usePlay } from './useFaces'
import { faceMotion } from '../../../shared/faceTiming'
import './face.css'

type Step = 'rest' | 'concepts' | 'peaks' | 'motions'
const STEP_NAMES: Record<Step, string> = { rest: '얼굴 자리', concepts: '시안', peaks: '정점', motions: '표정' }
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}초`

export function FaceWork({ root, assetId, assetName, onLibrary, onStage, onSendDetails }: {
  root: string
  assetId: string
  assetName: string
  onLibrary: () => void
  onStage: (stageId: string) => void
  onSendDetails: (confirmOld: boolean) => void
}): React.JSX.Element {
  const faces = useFaces(root, assetId)
  const { view, act, start } = faces
  const pick = useRunChoice('none', null, { root, assetId })
  const drawer = useRunChoice('none', null, { root, assetId, exclude: 'claude' })
  const [went, setWent] = useState<Step | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [cutId, setCutId] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [playing, setPlaying] = useState(true)
  const [slow, setSlow] = useState(false)
  const [compare, setCompare] = useState(false)
  const [overlay, setOverlay] = useState(false)
  const [beside, setBeside] = useState(true)
  /** null: only while lines are moved. */
  const [area, setArea] = useState<boolean | null>(null)
  const [modelled, setModelled] = useState(false)
  const [pair, setPair] = useState<boolean | null>(null)
  const [word, setWord] = useState(false)
  /** Lines before each change, newest last, of what is open. */
  const [past, setPast] = useState<{ of: string; back: FaceValues[]; ahead: FaceValues[] }>({ of: '', back: [], ahead: [] })

  const list = view?.expressions ?? []
  const used = list.filter(({ use }) => use)
  const done = used.length > 0 && used.every(({ peak, motion }) => peak?.confirmed && motion)
  const first: Step = !view?.rest?.confirmed ? 'rest' : done ? 'motions' : used.some(({ peak }) => peak) ? 'peaks' : 'concepts'
  const step = went ?? first
  const open = step === 'peaks' || step === 'motions' ? list.find(({ id }) => id === openId) : undefined
  const peak = step === 'peaks' ? open?.peak : null
  const motion = step === 'motions' ? open?.motion : null
  const index = motion ? Math.max(0, motion.cuts.findIndex(({ id }) => id === cutId)) : 0
  const cut = motion?.cuts[index]
  const drawn = cut && (cut.same ?? cut.id)
  const together = pair ?? view?.front ?? false

  const moving = step === 'motions' ? used.filter((face) => face.motion) : []
  const tried = modelled && step === 'peaks' && !open && view?.rest ? new Map(used.flatMap((face) => face.peak
    ? [[face.id, faceMotion(view.rest!.values, face.peak.edited ?? face.peak.values, face.timing, view)] as const] : [])) : null
  const whole = motion ? playMs(motion.cuts) : tried ? Math.max(0, ...[...tried.values()].map(({ cuts }) => playMs(cuts))) : Math.max(0, ...moving.map((face) => playMs(face.motion!.cuts)))
  const time = usePlay(whole, slow, tried ? true : playing && (motion ? true : moving.length > 0))

  const go = (next: Step, id: string | null = null): void => {
    setWent(next); setOpenId(id); setCutId(null); setWord(false); setCompare(false); setOverlay(false); setSending(false); setModelled(false)
    setPlaying(next === 'motions' && !id)
  }
  const run = (jobs: FaceJob[]): void => { void start(jobs, jobs[0].type === 'concept' ? drawer.choice : pick.choice) }

  if (!view) return <WorkspaceFrame root={root} crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: assetName }]} tasks={[]} state="" next={null} tools={null} palette={null}
    header={<FaceHeader groups={[]} title="표정" state={faces.note || '읽는 중'} next={null} />} canvas={<div className="fw-canvas" />} checks={null} info=""
    undo={{ id: 'undo', label: '되돌리기', run: () => {}, disabledWhy: '되돌릴 것 없음' }} redo={{ id: 'redo', label: '다시 하기', run: () => {}, disabledWhy: '다시 할 것 없음' }} />

  // ── 선 고치기 ──
  const editing = step === 'rest' ? 'rest' : peak ? `peak/${open!.id}` : motion ? `cut/${open!.id}/${drawn}` : ''
  const values = step === 'rest' ? view.rest?.values : peak ? peak.edited ?? peak.values : motion && drawn ? motion.values[drawn] : undefined
  const save = (next: FaceValues): Promise<unknown> => step === 'rest' ? act({ type: 'rest-save', values: next })
    : peak ? act({ type: 'peak-save', id: open!.id, values: next })
      : act({ type: 'cut-values', id: open!.id, cut: drawn!, values: next })
  const history = past.of === editing ? past : { of: editing, back: [], ahead: [] }
  const change = (next: FaceValues): Promise<unknown> => {
    setPast({ of: editing, back: [...history.back, values!], ahead: [] })
    return save(next)
  }
  const undo = (): void => {
    setPast({ of: editing, back: history.back.slice(0, -1), ahead: [...history.ahead, values!] })
    void save(history.back.at(-1)!)
  }
  const redo = (): void => {
    setPast({ of: editing, back: [...history.back, values!], ahead: history.ahead.slice(0, -1) })
    void save(history.ahead.at(-1)!)
  }

  // ── 지금 할 일 ──
  const busy = faces.going.length > 0
  const counted = (n: number, of: number): string => n === of ? `끝 · ${n}` : `${n} / ${of}`
  const names = (parts: string[]): string => parts.length > 2 ? `${parts.length}곳` : parts.join('과 ')
  const stop: WorkspaceCommand = { id: 'stop', label: '멈춤', run: faces.stop }
  const whyAI = view.why ?? pick.why
  const openRun = open && faces.runOf(open.id)
  const failure = step === 'rest' ? faces.failureOf(null, ['rest']) : open ? faces.failureOf(open.id, step === 'peaks' ? ['peak', 'redraw', 'word'] : ['cuts', 'word']) : null
  const ask = (id: string, label: string, jobs: FaceJob[], why: string | null = null): WorkspaceCommand => {
    const ai = jobs[0]?.type === 'concept' ? drawer : pick
    return { id, label, ai, run: () => run(jobs), disabledWhy: why ?? view.why ?? ai.why }
  }
  const waiting = busy ? '그리는 중' : null
  let [title, state, next, along]: [string, string, WorkspaceCommand | null, WorkspaceCommand[]] = [STEP_NAMES[step], '', null, busy ? [stop] : []]
  const doing = faces.going.length ? `그리는 중 ${faces.going.length}` : ''
  if (step === 'rest') {
    state = busy ? '얼굴 자리 읽는 중' : view.stale ? '손질이 바뀜' : ''
    if (!view.rest || view.stale) next = ask('read', '얼굴 자리 읽기', [{ type: 'rest' }], waiting)
    else {
      if (!busy) along = [{ id: 'reread', label: '다시 읽기', run: () => run([{ type: 'rest' }]), disabledWhy: whyAI }]
      next = { id: 'rest-confirm', label: '얼굴 자리 확정', disabledWhy: waiting, run: () => void act({ type: 'rest-confirm' }).then((read) => { if (read) go('concepts') }) }
    }
  } else if (step === 'concepts') {
    const missing = used.filter(({ id, concept }) => !concept && !faces.runOf(id))
    const ready = used.filter(({ concept }) => concept)
    const wanted = ready.filter(({ peak }) => !peak)
    state = doing || `고른 표정 ${used.length}`
    next = missing.length ? ask('concepts', `시안 ${missing.length}장 그리기`, missing.map(({ id }) => ({ type: 'concept', id })))
      : wanted.length || !ready.length ? { ...ask('peaks', `정점 ${wanted.length}장 그리기`, wanted.map(({ id }) => ({ type: 'peak', id })), waiting ?? (wanted.length ? null : '표정을 골라 주세요')),
        run: () => { run(wanted.map(({ id }) => ({ type: 'peak', id }))); go('peaks') } }
        : { id: 'to-peaks', label: '정점 보기', run: () => go('peaks') }
  } else if (step === 'peaks' && !open) {
    const missing = used.filter(({ id, peak, concept }) => !peak && concept && !faces.runOf(id))
    const edited = used.filter(({ peak }) => peak?.edited)
    const blocked = used.find(({ peak }) => peak?.checks.some(({ level }) => level === 'block'))
    const ready = used.filter(({ peak }) => peak)
    const left = ready.reduce((sum, face) => sum + (face.motion ? face.motion.cuts.filter((one) => !one.same && !face.motion!.pictures[one.id]).length
      : new Set(faceMotion(view.rest!.values, face.peak!.edited ?? face.peak!.values, face.timing, view).cuts.map((one) => one.same ?? one.id)).size - 2), 0)
    state = doing || `다음에 그릴 컷 ${left}`
    next = missing.length ? ask('peaks', `정점 ${missing.length}장 그리기`, missing.map(({ id }) => ({ type: 'peak', id })), waiting)
      : { ...ask('peaks-confirm', `정점 ${ready.length}장 확정하고 움직임 그리기`, [{ type: 'cuts', id: '' }],
        waiting ?? (!ready.length ? '정점이 없습니다' : edited.length ? `${edited[0].name}의 바꾼 선이 남아 있습니다` : blocked ? `${blocked.name}에 막힘이 있습니다` : null)),
      run: () => void act({ type: 'peaks-confirm', ids: ready.map(({ id }) => id) }).then((read) => {
        if (!read) return
        const jobs = read.expressions.flatMap(({ id, use, motion }): FaceJob[] => use && motion?.cuts.some((one) => !one.same && !motion.pictures[one.id]) ? [{ type: 'cuts', id }] : [])
        go('motions')
        if (jobs.length) run(jobs)
      }) }
  } else if (peak && open) {
    const parts = peak.edited ? changedParts(peak.values, peak.edited) : []
    title = `${open.name} 정점`
    state = openRun ? '그리는 중' : ''
    if (openRun) along = [stop]
    else if (peak.edited) {
      along = [{ id: 'cancel', label: '바꾼 선 취소', run: () => { setPast({ of: '', back: [], ahead: [] }); void act({ type: 'peak-cancel', id: open.id }) } }]
      next = ask('redraw', `${names(parts.map((part) => FACE_PART_LABELS[part]))} 다시 그리기`, [{ type: 'redraw', id: open.id }])
    } else {
      along = [{ id: 'again', label: '처음부터 다시', run: () => run([{ type: 'peak', id: open.id }]), disabledWhy: whyAI }]
      next = { id: 'back', label: '정점 모두 보기', run: () => go('peaks') }
    }
  } else if (step === 'motions' && !open) {
    const left = moving.flatMap((face) => face.motion!.cuts.some((one) => !one.same && !face.motion!.pictures[one.id]) ? [{ type: 'cuts', id: face.id } as FaceJob] : [])
    const blocked = moving.find((face) => face.motion!.checks.some(({ level }) => level === 'block'))
    const why = waiting ?? (!moving.length ? '움직이는 표정이 없습니다' : blocked ? `${blocked.name}에 막힘이 있습니다` : null)
    const fresh = moving.filter((face) => !face.motion!.confirmed)
    const confirm = async (): Promise<boolean> => !fresh.length || !!await act({ type: 'motions-confirm', ids: fresh.map(({ id }) => id) })
    state = doing || (fresh.length ? '' : '모두 확정함')
    if (left.length) next = ask('cuts', '남은 컷 그리기', left, waiting)
    else {
      if (!busy && fresh.length) along = [{ id: 'confirm', label: '확정만', run: () => void confirm(), disabledWhy: why }]
      next = { id: 'send', label: fresh.length ? '확정하고 보내기' : '게임에 보내기', disabledWhy: why, run: () => void confirm().then((ok) => { if (ok) setSending(true) }) }
    }
  } else if (motion && open && cut) {
    const left = motion.cuts.filter((one) => !one.same && !motion.pictures[one.id])
    title = `${open.name} 박자`
    state = openRun ? '그리는 중' : left.length ? `그릴 컷 ${left.length}` : ''
    const end = index === 0 || index === motion.cuts.length - 1
    along = openRun ? [stop] : [{ id: 'drop', label: `${index + 1}컷 빼기`, disabledWhy: end ? '평온은 빼지 못합니다' : cut.id === motion.peak ? '정점은 빼지 못합니다' : null,
      run: () => { setCutId(motion.cuts[index - 1].id); void act({ type: 'cut-remove', id: open.id, cut: cut.id }) } }]
    next = left.length ? ask('new-cuts', left.length > 1 ? `새 컷 ${left.length}장 그리기` : '새 컷 그리기', [{ type: 'cuts', id: open.id }], openRun ? '그리는 중' : null)
      : { id: 'back', label: '표정 모두 보기', run: () => go('motions') }
  }

  // ── 지도 ──
  const readyRest = !!view.rest?.confirmed && !view.stale
  const tab = (id: Step, word: string, finished: boolean, why: string | null): FaceTab => ({
    id, name: STEP_NAMES[id], word, status: step === id ? '지금' : finished ? '끝' : id === first ? '필요' : '선택', current: step === id && !open, why, open: () => go(id)
  })
  const stageTab = (id: string, name: string): FaceTab => ({ id, name, word: '끝', status: '끝', open: () => onStage(id) })
  const conceptCount = used.filter(({ concept }) => concept).length
  const peakCount = used.filter(({ peak }) => peak?.confirmed).length
  const motionCount = used.filter(({ motion }) => motion?.confirmed).length
  const groups = [
    { title: '그림', tabs: [stageTab('01-design', '시안'), stageTab('02-pixel', '픽셀화'), stageTab('04-touch', '손질')] },
    { title: '표정', tabs: [
      tab('rest', readyRest ? '끝' : view.stale ? '손질이 바뀜' : '남음', readyRest, null),
      tab('concepts', counted(conceptCount, used.length), conceptCount === used.length, view.rest?.confirmed ? null : '얼굴 자리를 먼저 확정해 주세요'),
      tab('peaks', counted(peakCount, used.length), peakCount === used.length, used.some(({ peak }) => peak) || busy ? null : '시안을 먼저 골라 주세요'),
      tab('motions', counted(motionCount, used.length), motionCount === used.length, used.some(({ motion }) => motion) ? null : '정점을 먼저 확정해 주세요')
    ] }
  ]

  // ── 검사 ──
  const textOf = (check: FaceCheck, face: FaceExpressionView): string => {
    const at = check.cut && face.motion ? face.motion.cuts.findIndex(({ id }) => id === check.cut) : -1
    return at < 0 ? check.text : `${check.text} · ${at + 1}컷`
  }
  const marksOf = (face: FaceExpressionView): FaceCheck[] => (step === 'motions' ? face.motion?.checks : face.peak?.checks) ?? []
  const checks: WorkspaceCheck[] = step === 'rest' || step === 'concepts' ? [] : (open ? [open] : used).flatMap((face) => marksOf(face).map((check, i) => ({
    id: `${face.id}/${i}`, level: check.level === 'block' ? 'block' as const : 'warn' as const, label: textOf(check, face), where: face.name, spot: { frameId: check.cut }
  })))

  // ── 그림 ──
  const toggle = (label: string, on: boolean, set: (on: boolean) => void): React.JSX.Element =>
    <button type="button" className="ws-btn" aria-pressed={on} onClick={() => set(!on)}>{label}</button>
  const concept = open?.concepts.find(({ id }) => id === open.concept)?.picture ?? null
  const showArea = area ?? !!peak?.edited
  const speed = <button type="button" className="ws-btn" aria-pressed={slow} onClick={() => setSlow(!slow)}>느리게</button>
  const wordButton = toggle('말로 고치기', word, setWord)
  const pairButton = toggle(view.front ? '좌우 함께' : '두 쪽 함께', together, setPair)
  const say = (at: [number, number], text: string): void => { setWord(false); run([{ type: 'word', id: open!.id, at, text, ...(motion && { cut: drawn }) }]) }
  const gif = (ids: string[], late: boolean): void => {
    void window.aixelFaces.saveGif({ root, assetId }, { ids, slow: late }).then((saved) => { if (saved) faces.say('GIF 저장함') }, (error: unknown) => faces.say(messageOf(error)))
  }
  let tools: React.ReactNode = null
  let canvas: React.ReactNode
  let timeline: React.ReactNode = null
  if (step === 'rest') {
    tools = view.rest && !view.stale ? pairButton : null
    canvas = view.rest && !view.stale ? <FaceModel key="rest" size={view} box={faceBox(view, [view.rest.values], 2)} picture={view.picture} drawn={view.rest.values} values={view.rest.values} together={together} locked={busy} onChange={change} />
      : <FacePane size={view}>{() => <img className="fw-px" src={view.picture} alt="평온" draggable={false} />}</FacePane>
  } else if (step === 'concepts') {
    canvas = <FaceConcepts view={view} faces={faces} onAsk={(id, reason) => run([{ type: 'concept', id, ...(reason && { reason }) }])} />
  } else if (step === 'peaks' && !open) {
    tools = <>{toggle('시안과 나란히', beside, setBeside)}{toggle('▶ 모형으로 움직여 보기', modelled, setModelled)}{modelled && speed}</>
    canvas = <FaceTiles view={view} shown={used} faces={faces} checks={marksOf} poses={used.flatMap(({ peak }) => peak ? [peak.values] : view.rest ? [view.rest.values] : [])}
      sub={({ concepts, concept }) => beside ? concepts.find(({ id }) => id === concept)?.picture : null}
      picture={(face) => {
        const model = tried?.get(face.id)
        if (model) return <><img className="fw-px" data-dim="true" src={view.picture} alt="" draggable={false} /><FaceLines size={view} values={model.values[cutAt(model.cuts, time)]} /></>
        return <img className="fw-px" data-dim={face.peak ? undefined : true} src={face.peak?.picture ?? view.picture} alt={face.peak ? `${face.name} 정점` : ''} draggable={false} />
      }}
      foot={(face) => <button type="button" className="ws-btn" disabled={!face.peak} onClick={() => go('peaks', face.id)}>고치기</button>} />
  } else if (peak && open) {
    tools = <>{toggle('평온과 비교', compare, setCompare)}{toggle('시안 겹쳐 보기', overlay, setOverlay)}{toggle('바뀌는 곳', showArea, setArea)}<span className="fw-space" />{pairButton}{wordButton}</>
    canvas = <><FaceModel key={editing} size={view} box={faceBox(view, [view.rest!.values, peak.values], 2)} picture={peak.picture} under={compare ? view.picture : null} ghost={overlay ? concept : null} area={showArea ? peak.area : null}
      drawn={peak.values} values={peak.edited ?? peak.values} rest={view.rest!.values} together={together} locked={!!openRun} word={word} onChange={change} onWord={say} />
    {concept && <figure className="fw-concept"><img src={concept} alt="" draggable={false} /><figcaption>시안</figcaption></figure>}</>
  } else if (step === 'motions' && !open) {
    const ids = moving.map(({ id }) => id)
    const shut = { popoverTarget: 'face-gif', popoverTargetAction: 'hide' } as const
    tools = <>{toggle(playing ? '❚❚ 함께 재생' : '▶ 함께 재생', playing, setPlaying)}{speed}<span className="fw-space" />
      {ids.length > 0 && <RunPopover popoverId="face-gif" label="GIF로 저장" className="ws-btn"><div className="fw-menu">
        <button type="button" className="ws-menu-item" {...shut} onClick={() => gif(ids, false)}>나란히</button><button type="button" className="ws-menu-item" {...shut} onClick={() => gif(ids, true)}>나란히 · 느리게</button>
        {moving.map(({ id, name }) => <button key={id} type="button" className="ws-menu-item" {...shut} onClick={() => gif([id], false)}>{name}</button>)}
      </div></RunPopover>}</>
    canvas = <FaceTiles view={view} shown={moving} faces={faces} checks={(face) => marksOf(face).map((check) => ({ ...check, text: textOf(check, face) }))}
      poses={moving.flatMap((face) => Object.values(face.motion!.values))}
      picture={(face) => <CutPicture size={view} motion={face.motion!} cut={cutAt(face.motion!.cuts, time)} dim={view.picture} />}
      foot={(face) => <><span>{seconds(playMs(face.motion!.cuts))}</span><button type="button" className="ws-btn" onClick={() => go('motions', face.id)}>박자</button></>} />
  } else if (motion && open && cut && drawn) {
    const box = faceBox(view, Object.values(motion.values))
    const near = [motion.cuts[index - 1], motion.cuts[index + 1]]
    const before = near[0] ? near[0].same ?? near[0].id : motion.cuts[0].id
    const under = motion.pictures[before] ?? view.picture
    const rests = drawn === motion.cuts[0].id
    const side = (one: typeof cut | undefined, number: number): React.ReactNode => one ? <button type="button" className="fw-near" aria-label={`${number}컷 보기`} onClick={() => setCutId(one.id)}>
      <FacePane size={view} box={box}>{() => <CutPicture size={view} motion={motion} cut={one.same ?? one.id} dim={view.picture} />}</FacePane><span className="fw-tag">{number}컷 · {one.ms}ms</span></button> : <span className="fw-near" />
    const full = Object.keys(motion.values).length >= FACE_LIMITS.pictures || motion.cuts.length >= FACE_LIMITS.cuts
    tools = <>{toggle(playing ? '❚❚ 재생' : '▶ 재생', playing, setPlaying)}{speed}{toggle('앞 컷 겹쳐 보기', overlay, setOverlay)}{toggle('바뀌는 곳', showArea, setArea)}<span className="fw-space" />{pairButton}{wordButton}
      <button type="button" className="ws-btn" disabled={index === motion.cuts.length - 1 || full || !!openRun} title={full ? '컷을 더 넣을 자리가 없습니다' : undefined} onClick={() => {
        const had = new Set(motion.cuts.map(({ id }) => id))
        void act({ type: 'cut-add', id: open.id, after: cut.id }).then((read) => setCutId(read?.expressions.find(({ id }) => id === open.id)?.motion?.cuts.find(({ id }) => !had.has(id))?.id ?? cut.id))
      }}>＋ 사이 컷</button></>
    canvas = playing ? <FacePane size={view} box={box}>{() => <CutPicture size={view} motion={motion} cut={cutAt(motion.cuts, time)} dim={view.picture} />}</FacePane>
      : <div className="fw-three">{side(near[0], index)}
        <div className="fw-here"><FaceModel key={editing} size={view} box={box} picture={motion.pictures[drawn] ?? under} bare={!!motion.pictures[drawn]} dim={!motion.pictures[drawn]} ghost={overlay ? motion.pictures[before] : null} ghostFits="cells"
          area={showArea ? motion.areas[drawn] : null} drawn={motion.values[drawn]} values={motion.values[drawn]} rest={view.rest!.values} together={together} locked={!!openRun || rests || drawn === motion.peak} word={word && !!motion.pictures[drawn]} onChange={change} onWord={say} />
          <span className="fw-tag" data-tone={motion.pictures[drawn] ? undefined : 'new'}>{index + 1}컷 · {motion.pictures[drawn] ? '' : '새 컷 '}{cut.ms}ms</span></div>
        {side(near[1], index + 2)}</div>
    timeline = <FaceTimingBar size={view} box={faceBox(view, Object.values(motion.values), 2, false)} motion={motion} rest={view.picture} picked={index} time={playing ? time : null} locked={!!openRun}
      onPick={(at) => { setPlaying(false); setCutId(motion.cuts[at].id) }} onCuts={(cuts) => act({ type: 'cuts-save', id: open.id, cuts })} />
  }

  const pictures = motion ? `그림 ${Object.keys(motion.values).length}장 · 재생 ${motion.cuts.length}컷` : `${view.width} × ${view.height}`
  const locked = !!openRun || (step === 'rest' && busy)
  return <WorkspaceFrame root={root} tasks={[]} state={state} next={null} tools={null} palette={null}
    crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: assetName }]}
    crumbMenus={open ? [{ id: 'face', label: open.name, menuLabel: '표정', items: used.filter((face) => step === 'peaks' ? face.peak : face.motion).map((face) => ({ id: face.id, label: face.name, on: face === open, run: () => go(step, face.id) })) }] : undefined}
    header={<FaceHeader groups={groups} title={title} state={view.why ?? (state || failure || '')} tone={view.why || view.stale || (!state && failure) ? 'warn' : undefined} along={along} next={next} />}
    bar={tools} canvas={<div className="fw-canvas" data-step={open ? 'one' : step}>{canvas}</div>} timeline={timeline} primaryShortcut
    side={sending ? <SendBox root={root} assetId={assetId} onClose={() => setSending(false)} onSent={() => faces.say('게임에 보냄')} onStage={onStage} onDetails={onSendDetails} /> : undefined}
    checks={checks} closeChecksOnPick onCheck={(check) => {
      const [id] = check.id.split('/')
      go(step, id)
      if (check.spot?.frameId) setCutId(check.spot.frameId)
    }}
    undo={{ id: 'undo', label: '되돌리기', key: '⌘Z', run: undo, disabledWhy: locked ? '그리는 중' : history.back.length ? null : '되돌릴 것 없음' }}
    redo={{ id: 'redo', label: '다시 하기', key: '⇧⌘Z', run: redo, disabledWhy: locked ? '그리는 중' : history.ahead.length ? null : '다시 할 것 없음' }}
    note={faces.note} info={`${pictures}${view.colors ? ` · ${view.colors}색` : ''}`} />
}
