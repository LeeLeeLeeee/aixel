import { projectDrawMotion } from '../../../shared/drawMotion'
import { roomWords } from '../../../shared/motionPlan'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { motionForBody, motionGround, onPlanOf, withCurls } from '../../../shared/bodyMotion'
import { isGameMotionName } from '../../../shared/gameMotionNames'
import { reverseTurn, turnMismatch } from '../../../shared/bodyTurn'
import { lockFeet, screenDrag } from '../../../shared/footLock'
import { CutTiming, dragTime, timedCuts, type TimeDrag } from '../../mannequin/CutTiming'
import { clamp, DragHandle } from '../../scene/DragHandle'
import { HandleTags, type HandleTag } from '../effects/HandleTags'
import { curlTag } from '../../mannequin/curlTag'
import { PoseRings, type PoseRing } from './PoseRings'
import { MotionPath } from './MotionPath'
import type { MotionSketchView } from '../../../shared/motionSketch'
import { partDef, ROOT_MOVE, rootAngles, type MannequinPose } from '../../../shared/mannequin'
import { ringValue, rootMove, screenTurn } from '../../../shared/mannequinHandles'
import { partMiddle } from '../../../shared/partCurl'
import type { MannequinDocAction, MannequinDocView } from '../../../shared/mannequinLibrary'
import { cameraFor, projectJoints, toScreen } from '../../../shared/mannequinModel'
import { copyToOtherSide, cutPose, flipPose, motionLength, type Ease, type MotionDoc } from '../../../shared/mannequinMotion'
import { cutRgba, sheetFrame } from '../../../shared/mannequinSheet'
import { changedCutOrder, changedCutsMessage, drawnWhole, poseDirectionFit, type PoseAction, type PoseDirection, type PoseSession } from '../../../shared/motionPose'
import { projectMotion } from '../../../shared/motionPoseChecks'
import { checkPhysics, type Feel, type PhysicsCheck } from '../../../shared/motionPhysics'
import { CHECK_WORDS, cutBetween, fixPhysics, fixWords, groundBody, issueWords, liftLeap, physicsIssues } from '../../../shared/physicsFix'
import physicsRules from '../../../../resources/rules/motionPhysics.json'
import { basisOf, templateById, templateMotion, templateValues } from '../../../shared/motionTemplates'
import { partNamesIn } from '../../../shared/partNames'
import { DIRECTION_WORDS } from '../../../shared/rig'
import { AGY_NO_MOTION, RUN_TOOL_LABELS, type RunView } from '../../../shared/runs'
import { PIXELIZATION_MODELS } from '../../../shared/styles'
import { RunButton, type useRunChoice } from '../../common/RunChoice'
import { isEnded } from '../../stage/words'
import { rememberSentGame, useSendGame } from '../../stage/useSendGameName'
import { asking, askPose } from './poseReading'
import { TurnSelect } from './MotionSketchWork'
import { SketchCell } from './SketchCell'
import { drawDirections, polishDirections } from './startPolish'
import { NameField } from '../../mannequin/MotionBoard'
import { CurlHandle } from '../../mannequin/CurlHandle'
import { addLater, saveLater, type LaterEdit } from '../../mannequin/laterEdits'
import { untilSaved } from '../../common/pendingEdits'
import { PoseMotionEditor } from '../../mannequin/PoseMotionEditor'
import './motionPose.css'

interface Props {
  root: string
  assetId: string
  initial: PoseSession
  initialDetails: boolean
  initialDirection?: PoseDirection['dir']
  hasTrail: boolean
  pickAI: ReturnType<typeof useRunChoice>
  runs: RunView[]
  onPolish: (stageId: string, error: string) => void
  onDirection: (base: boolean) => void
  onBack: () => void
}

export function MotionPoseWork({ root, assetId, initial, initialDetails, initialDirection, hasTrail, onBack, onDirection, onPolish, pickAI, runs }: Props) {
  const worker = { type: 'cli' as const, choice: pickAI.choice }
  const workerWhy = pickAI.why
  const [session, update] = useState(initial)
  const view = session.view!
  const doc = view.document as MotionDoc
  const { fit, directions } = session
  const copy = session.copies.find(c => c.id === view.id)!
  const [index, select] = useState(0)
  const i = Math.min(index, doc.cuts.length - 1)
  const cut = doc.cuts[i]
  const key = doc.keys[cut.id]
  // A sketch shows the motion from the side, so the model beside it starts there too.
  const [dir, choose] = useState(directions.find(d => d.dir === initialDirection)?.dir ?? directions.find(d => copy.sketch && d.dir === 'e')?.dir ?? directions[0].dir)
  const [sketch, setSketch] = useState<MotionSketchView>()
  const chip = directions.find(d => d.dir === dir)!
  const source = directions.find(d => d.dir === (chip.flip ?? dir))!
  const [saving, wait] = useState(false)
  // Drawn whole from the model sheet; only a motion already made from 부위 goes on with them.
  const whole = drawnWhole(session)
  const [prompt, write] = useState(copy.request)
  const [runId, track] = useState(asking.get(view.id)?.runId ?? '')
  const [asked, mark] = useState(false)
  const busy = saving || !!runId
  const games = useSendGame(root, assetId, true)
  const targetGame = games.gameId ?? games.own
  const modelWhy = session.modelSendWhy ?? (!targetGame ? '모형을 받을 게임을 골라 주세요.' : undefined)
  const [sent, setSent] = useState<{ gameId: string; version: number } | null>(null)
  const cards = useRef<HTMLDivElement>(null)
  const [msDrag, setMsDrag] = useState<TimeDrag | null>(null)
  const timed = timedCuts(doc.cuts, msDrag)
  const [note, setNote] = useState('')
  const [readError, setReadError] = useState<string | null>(null)
  const [readAttempt, setReadAttempt] = useState(0)
  /** The AI's whole answer behind the one-line result. */
  const [answer, setAnswer] = useState<{ text: string; expanded: boolean }>()
  const tell = (text: string, full = '', expanded = false) => { setNote(text); setAnswer({ text: full, expanded }) }
  const [naming, name] = useState(false)
  const [details, more] = useState(initialDetails)
  const [locked, lock] = useState(true)
  const [parallel, compare] = useState(false)
  const [playing, play] = useState(false)
  const playbackKey = `aixel.pose.played:${root}|${assetId}|${view.id}`
  const [played, remember] = useState(() => localStorage.getItem(playbackKey)?.split(' ') ?? [])
  const seen = played.includes(view.hash)
  const startPlayback = () => { select(0); play(true) }
  const [part, pick] = useState('')
  const [held, hold] = useState<string | null>(null)
  const [preview, show] = useState<MannequinPose | null>(null)
  const [pictures, render] = useState(directions)
  const [values, change] = useState(doc.from?.values ?? {})
  // An older 판 keeps its own values; one this app no longer has starts from the newest.
  const template = doc.from && (templateById(doc.from.template, doc.from.version) ?? templateById(doc.from.template))
  const canvas = useRef<HTMLCanvasElement>(null)
  const facing = useMemo(() => poseDirectionFit(session, source), [session, dir])
  const project = (draft: MotionDoc) => whole && source.carry
    ? projectDrawMotion(facing, draft, source.amount, source.carry, doc)
    : projectMotion(facing, draft, source.amount)
  const frames = useMemo(() => project(doc), [facing, doc, source.amount, source.carry, whole])
  const ground = motionGround(doc)
  const feel: Feel = copy.feel ?? 'game'
  const moving = useMemo(() => ({ size: session.size, feel }), [session.size, feel])
  const [lifted, lift] = useState<MotionDoc | null>(null)
  const saved = useMemo(() => checkPhysics(facing, doc, moving, frames), [facing, doc, moving, frames])
  const physics = useMemo(() => lifted ? checkPhysics(facing, lifted, moving, project(lifted)) : saved, [facing, lifted, moving, saved, source.amount, source.carry, whole])
  // 관절 범위 is told with the pictures.
  const issues = useMemo(() => physicsIssues(physics).filter(({ check }) => check !== 'limits'), [physics])
  const off = useMemo(() => new Set(issues.filter(({ check }) => check === 'arc' || check === 'drift').map(({ cut }) => cut)), [issues])
  const righted = useMemo(() => issues.length && !lifted ? fixPhysics(fit, doc, { ...moving, betweens: true }) : doc, [fit, doc, moving, issues, lifted])
  const wrong = useMemo(() => {
    const out = new Map<number, string[]>()
    for (const issue of issues) out.set(issue.cut, [...out.get(issue.cut) ?? [], issueWords(issue, fit.scale)])
    // A missing cut in between is told where it is missing too; only a person adds one.
    for (const { kind, cut, to, text } of physics.advice) if (kind === 'gap') out.set(cut, [...out.get(cut) ?? [], `${cut + 1}→${to! + 1}컷 · ${text}`])
    return out
  }, [issues, physics, fit])
  const box = useMemo(() => sheetFrame(facing, frames.map(f => f.pose), null, ground, frames.map(f => f.model)), [frames])
  const { pose, model } = useMemo(() => {
    if (!preview) return frames[i]
    // What the character's rest pose and a new walk add to the pose shows while dragging too, so nothing jumps.
    return project({ ...doc, keys: { ...doc.keys, [cut.id]: { pose: preview, ease: key?.ease ?? 'step' } } })[i]
  }, [preview, frames, i])
  const joints = projectJoints(box.fit, model).filter(j => j.kind === 'joint')
  const selected = partDef(model.template, part)
  const label = (id: string) => partDef(model.template, id)?.label ?? id
  const curlPart = selected?.curl && model.parts.find(p => p.id === part)
  const curlAt = curlPart && toScreen(box.fit, cameraFor(box.fit.view), partMiddle(curlPart).applyMatrix4(model.world.get(part)!))
  const picture = pictures.find(p => p.dir === source.dir)
  const ready = directions.filter(d => d.ready && !d.registered && !d.kept).map(d => DIRECTION_WORDS[d.dir]).join(' · ')
  const kept = directions.filter(d => d.kept).map(d => DIRECTION_WORDS[d.dir]).join(', ')
  const drag = useRef<{ x: number; y: number; id: string; next?: MannequinPose } | null>(null)
  const move = (index: number) => { play(false); select(index) }
  const act = async (action: MannequinDocAction) => {
    const result = await window.aixelMannequinLibrary.act(root, 'motion', view.id, action)
    if (!result.ok) throw new Error(result.error)
    return result.value
  }
  const run = async (job: () => Promise<PoseSession>, message = '') => {
    if (!busy) await go(job, message)
  }
  const go = async (job: () => Promise<PoseSession>, message = '') => {
    play(false)
    wait(true)
    tell('')
    try {
      const data = await job()
      if (!data.view) return onBack()
      update(data)
      change((data.view.document as MotionDoc).from?.values ?? {})
      tell(message)
    } catch (error) {
      tell(error instanceof Error ? error.message : String(error))
    } finally {
      wait(false)
    }
  }
  const request = (action: PoseAction, message?: string) => run(() => window.aixelMotions.pose({ root, assetId }, action), message)
  // W233: arrow keys pressed during a save are saved after it. They are taken until the screen shows that it is over.
  const waiting = useRef<LaterEdit[]>([])
  const taking = useRef(false)
  const looping = useRef(false)
  const latest = useRef(view)
  latest.current = view
  useLayoutEffect(() => { if (!busy) taking.current = false })
  const saveAll = (first: () => Promise<MannequinDocView>, message?: string) => {
    taking.current = looping.current = true
    return untilSaved(go(async () => {
      try {
        latest.current = await saveLater(waiting.current, await first(), (document, reason, { hash }) =>
          act({ type: 'edit', hash, reason, document: withCurls(document as MotionDoc, facing) }))
        return { ...session, view: latest.current }
      } finally {
        waiting.current = []
        looping.current = false
      }
    }, message))
  }
  const save = async (action: MannequinDocAction, message?: string) => {
    if (!busy) await saveAll(() => act(action), message)
  }
  const history = (type: 'undo' | 'redo') => save({ type, hash: view.hash })
  const edit = (document: MotionDoc, reason: string) => save({ type: 'edit', hash: view.hash, reason, document: withCurls(document, facing) })
  const right = () => save({ type: 'edit', hash: view.hash, reason: '움직임 고치기', document: righted }, `고침 · ${fixWords(doc, righted).join(' · ')}`)
  const liftTo = (cuts: number[], top: number, commit: boolean) => {
    const next = liftLeap(fit, doc, moving, cuts, top)
    const words = `떠 있는 시간 ${(cuts.reduce((sum, n) => sum + next.cuts[n].ms, 0) / 1000).toFixed(2)}초 · 전체 ${(motionLength(next.cuts) / 1000).toFixed(2)}초`
    if (!commit) { lift(next); return tell(words) }
    lift(null)
    void save({ type: 'edit', hash: view.hash, reason: '뛰는 높이', document: next }, words)
  }
  const patch = (changes: Partial<typeof cut>, at = i) => doc.cuts.map((c, n) => n === at ? { ...c, ...changes } : c)
  const saveTime = (id: string, ms: number) => {
    void edit({ ...doc, cuts: patch({ ms, held: 'person' }, doc.cuts.findIndex(c => c.id === id)) }, '컷 시간')
  }
  const setPose = (pose: MannequinPose, reason: string, ease: Ease = key?.ease ?? 'linear') =>
    edit({ ...doc, cuts: patch({ held: 'person' }), keys: { ...doc.keys, [cut.id]: { pose, ease } } }, reason)
  // 화면에 보이는 자세: 동작이 건드리지 않은 관절은 캐릭터의 기본 자세를 따릅니다.
  const poseIn = (document: MotionDoc, n: number, support: string[]) => {
    const start = cutPose(document, n)
    const standing: MannequinPose = { ...cutPose(motionForBody(document, facing), n), ...start }
    /** 바뀐 값만 적습니다. 기본 자세까지 적으면 다른 컷의 그 관절이 0으로 바뀝니다. */
    const changedFrom = (next: MannequinPose): MannequinPose =>
      ({ ...start, ...Object.fromEntries(Object.entries(next).filter(([name, value]) => value !== standing[name])) })
    const moved = (next: MannequinPose): MannequinPose => changedFrom(locked ? lockFeet(fit, standing, next, support) : next)
    const curled = (next: MannequinPose): MannequinPose => {
      // 곧게 편 벤드는 값이 빠져 오므로 0으로 적습니다.
      const straight = selected!.curl!.map(({ name }) => `${part}.${name}`).filter(name => next[name] === undefined && standing[name])
      return { ...moved(next), ...Object.fromEntries(straight.map(name => [name, 0])) }
    }
    return { start, standing, moved, curled }
  }
  const { start, standing, moved, curled } = poseIn(doc, i, frames[i].support)
  /** 저장 중에 누른 화살표는 누를 때의 컷과 부위에, 앞의 저장이 남긴 자세에 이어서 적습니다. */
  const later = (handle: string, reason: string, change: (at: ReturnType<typeof poseIn>) => MannequinPose) => {
    if (!taking.current) return
    addLater(waiting.current, { of: `${cut.id}/${part}/${handle}`, reason: () => reason, apply: saved => {
      const document = saved as MotionDoc
      const n = document.cuts.findIndex(({ id }) => id === cut.id)
      if (n < 0) return document
      const pose = change(poseIn(document, n, projectMotion(facing, document, source.amount)[n].support))
      return { ...document, cuts: document.cuts.map((c, k) => k === n ? { ...c, held: 'person' } : c),
        keys: { ...document.keys, [cut.id]: { pose, ease: document.keys[cut.id]?.ease ?? 'linear' } } }
    } })
    if (!looping.current) void saveAll(async () => latest.current)
  }
  const setAngle = (name: string, value: number, min: number, max: number, reason: string) => {
    const next = Math.min(max, Math.max(min, value))
    if (!Number.isFinite(value) || Math.abs(next - (standing[name] ?? 0)) < (name === 'root.y' ? 0.001 : 0.5)) return
    void setPose({ ...start, [name]: next }, reason)
  }
  const toggle = () => {
    if (!key) return setPose(cutPose(doc, i), '키로 고정')
    if (!i) return
    const keys = { ...doc.keys }
    delete keys[cut.id]
    return edit({ ...doc, keys, cuts: patch({ held: 'person' }) }, '사이 컷으로')
  }

  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (!ctx || !el) return
    const { width, height } = box
    const image = ctx.createImageData(width, height)
    image.data.set(cutRgba(box.fit, pose, width, height, false, ground, model))
    ctx.putImageData(image, 0, 0)
  }, [box, pose, details])
  useEffect(() => {
    let live = true
    render(directions)
    const timer = setTimeout(() => {
      void window.aixelMotions.pose({ root, assetId }, { type: 'preview', id: view.id }).then(
        data => { if (live && view.hash === data.view?.hash) render(data.directions) },
        error => { if (live) tell(String(error)) })
    }, 120)
    return () => { live = false; clearTimeout(timer) }
  }, [session, whole])
  useEffect(() => {
    if (!playing) return
    const timer = setTimeout(() => {
      if (i + 1 < doc.cuts.length) return select(i + 1)
      if (!seen) {
        const next = [...played, view.hash]
        remember(next)
        try { localStorage.setItem(playbackKey, next.join(' ')) } catch { /* Still seen in this editor if storage is full. */ }
      }
      if (doc.loop) return select(0)
      play(false)
    }, cut.ms)
    return () => clearTimeout(timer)
  }, [playing, cut, view.hash])
  useEffect(() => {
    if (details || busy) return
    const keydown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select')) return
      if (e.key === ',') move(Math.max(0, i - 1))
      if (e.key === '.') move(Math.min(doc.cuts.length - 1, i + 1))
      if (!busy && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey ? view.redoReason : view.undoReason) void history(e.shiftKey ? 'redo' : 'undo')
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })

  const ask = async () => {
    wait(true)
    mark(true)
    play(false)
    try {
      track(await askPose({ root, assetId }, session, worker, prompt))
      tell('자세 잡기 대기')
    } catch (error) {
      tell(`자세 잡기 안 됨 · ${String(error)}`)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    if (!runId) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async (): Promise<void> => {
      try {
        const [item] = await window.aixelRuns.batchRuns(root, [runId])
        if (!live) return
        if (!item) throw new Error('저장된 실행을 찾을 수 없습니다.')
        if (item.state === 'queued' || item.state === 'running') {
          tell(item.stopping ? '멈추는 중' : item.state === 'queued' ? '자세 잡기 대기' : '자세 잡는 중')
          timer = setTimeout(() => void read(), 600)
          return
        }
        const data = await window.aixelMotions.pose({ root, assetId }, { type: 'open', id: view.id })
        if (!live) return
        const same = data.view?.hash === asking.get(view.id)?.hash
        asking.delete(view.id)
        if (!data.view) return onBack()
        update(data)
        change((data.view.document as MotionDoc).from?.values ?? {})
        if (item.state === 'done') tell(same ? '자세 잡기 끝 · 바뀐 자세 없음' : '자세 잡기 끝', item.message ?? '', same)
        else tell(`자세 잡기 안 됨 · ${item.failure?.reason ?? '취소'}`)
        track('')
      } catch (error) {
        if (live) setReadError(error instanceof Error ? error.message : String(error))
      }
    }
    void read()
    return () => { live = false; clearTimeout(timer) }
  }, [root, assetId, view.id, runId, readAttempt])
  useEffect(() => {
    if (!copy.sketch) return
    let live = true
    // The motion opens without its sketch.
    void window.aixelMotions.sketch({ root, assetId }, { type: 'list' }).then(list => { if (live) setSketch(list.find(s => s.id === copy.sketch)) }, () => undefined)
    return () => { live = false }
  }, [root, assetId, copy.sketch])
  const sketchAt = (id: string) => sketch?.cuts.findIndex(c => c.id === id) ?? -1
  const turned = turnMismatch(doc)
  const reversed = turned ? reverseTurn(doc) : doc
  const turnBack = () => edit({ ...reversed, cuts: doc.cuts.map(c => reversed.keys[c.id] === doc.keys[c.id] ? c : { ...c, held: 'person' as const }) }, '도는 방향 뒤집기')
  const poseNote = readError === null ? note : <>자세 상태를 읽지 못했습니다 · {readError}{' '}
    <button type="button" onClick={() => { setReadError(null); setReadAttempt((attempt) => attempt + 1) }}>다시 읽기</button></>
  if (details) return <PoseMotionEditor root={root} kind="motion" id={view.id} previewAssetId={assetId} poseCopy={{ cutId: cut.id, direction: dir, elevation: facing.view.elevation }}
    onBack={() => { more(false); void request({ type: 'open', id: view.id }) }} />
  const keep = async (as: string | null) => {
    name(false)
    if (!as?.trim()) return
    if (turned && !window.confirm(`${turned}. 이대로 저장할까요?`)) return
    const result = await window.aixelMannequinLibrary.copyMotion(root, view.id, as)
    if (!result.ok) return tell(`내 동작으로 저장 안 됨 · ${result.error}`)
    const saved = await window.aixelMannequinLibrary.open(root, 'motion', result.value)
    tell(`내 동작 「${saved.ok ? (saved.value.document as MotionDoc).name : as}」 저장 · 다른 캐릭터의 「+ 동작」에서 고를 수 있습니다`)
  }
  // 고른 관절의 각도와 높이. 끄는 동안의 값은 `preview`에 있습니다.
  const shown = preview ? { ...standing, ...preview } : standing
  const joint = joints.find(j => j.part === part)
  const place = (j: { x: number; y: number }): React.CSSProperties =>
    ({ left: `${100 * (chip.flip ? 1 - (j.x + .5) / box.width : (j.x + .5) / box.width)}%`, top: `${100 * (j.y + .5) / box.height}%` })
  const who = !selected ? '' : selected.parent ? selected.label : '몸 전체'
  const rings: PoseRing[] = !selected ? [] : (selected.parent ? selected.angles : rootAngles()).map(({ name, label, min, max }) => {
    const key = `${selected.parent ? part : 'root'}.${name}`
    return { key, label, min, max, value: Math.round(shown[key] ?? 0),
      turn: screenTurn(box.fit, model, pose, selected.parent ? part : null, name, !!chip.flip) }
  })
  const drop = () => { drag.current = null; hold(null); show(null) }
  const turn = (key: string, value: number, commit: boolean, reason: string) => {
    if (value === (standing[key] ?? 0)) return commit ? drop() : show(null)
    const turned = { ...standing, [key]: value }
    const next = moved(turned)
    if (!commit) { hold(key); return show(next) }
    drop()
    void setPose(next, reason)
  }
  const laterTurn = (key: string, steps: number) => {
    if (key === 'height') return later(key, '높이 끌기', at => at.moved({ ...at.standing, 'root.y': +clamp((at.standing['root.y'] ?? 0) + steps * .01, ...ROOT_MOVE.y).toFixed(3) }))
    const { label, min, max } = rings.find(r => r.key === key)!
    later(key, `${label} 끌기`, at => at.moved({ ...at.standing, [key]: clamp(Math.round(at.standing[key] ?? 0) + steps, min, max) }))
  }
  const heightNow = +(shown['root.y'] ?? 0).toFixed(3)
  const curlClear = joint && curlAt && canvas.current ? Math.hypot(curlAt.x - joint.x - .5, curlAt.y - joint.y - .5) * canvas.current.clientHeight / box.height : null
  const tags: HandleTag[] = playing ? [] : [
    ...rings.map(({ key, label, min, max, value }) => ({ key, label: `${who} ${label}`, numbers: [{ unit: '°', value, min, max, save: (next: number) => setAngle(key, next, min, max, `${label} 값`) }] })),
    ...(selected && curlPart ? [curlTag(selected, preview ?? standing, (key, next, { min, max, label }) => setAngle(key, next, min, max, `${label} 값`))] : []),
    ...(selected && !selected.parent ? [{ key: 'height', label: '바닥에서 높이', numbers: [{ unit: '키', value: heightNow, min: ROOT_MOVE.y[0], max: ROOT_MOVE.y[1], step: 0.01,
      save: (next: number) => setAngle('root.y', next, ...ROOT_MOVE.y, '높이 값') }] }] : [])
  ]
  const opposite = copyToOtherSide(fit, cutPose(doc, i), part)
  const questions = doc.cuts.filter((_, n) => pictures.some(d => d.warnings?.[n]?.length)).length
  const confirmed = !!copy.version && !!view.confirmWhy && doc.cuts.every((c, n) =>
    JSON.stringify(c.support) === JSON.stringify(copy.confirmed?.[n]?.support)) &&
    directions.every(d => !d.registered || d.amount === (copy.amounts?.[d.dir] ?? 0))
  const mismatch = changedCutOrder(directions, doc.cuts)
  const polishedStage = source.polishedStage ?? directions.find(d => d.polishedStage)?.polishedStage
  const polish = (type: 'confirm' | 'confirmCuts') => run(async () => {
    const asset = { root, assetId }
    const data = confirmed && type === 'confirm' && !ready ? session
      : await window.aixelMotions.pose(asset, { type, id: view.id, hash: view.hash })
    const stageId = data.directions.find(d => d.dir === source.dir)?.stageId ?? data.directions.find(d => d.stageId)?.stageId
    if (!stageId) throw new Error('기준 방향의 부위 판을 먼저 확정해 주세요.')
    onPolish(stageId, await polishDirections(asset, data, worker))
    return data
  })
  const runOf = (d: PoseDirection) => runs.find(r => r.target.stageId === d.stageId && (!isEnded(r) || r.decision === 'waiting'))
  // The same directions `drawDirections` asks for: one being drawn or waiting to be taken is not asked again (W148).
  const pending = directions.filter(d => !d.flip && !d.kept && d.drawable && !d.drawn && !runOf(d))
  const undrawn = pending.length
  const drawOne = pending.find(d => d.dir === source.dir)
  const hasPicture = directions.some(d => d.drawn)
  const together = hasPicture || directions.some(runOf) ? `남은 ${undrawn}방향 그리기` : `${undrawn}방향 모두 그리기`
  const waitingStage = directions.find(d => !d.drawn && runOf(d)?.decision === 'waiting')?.stageId
  const drawnStage = whole ? source.stageId ?? directions[0].stageId : undefined
  const draw = (only?: PoseDirection) => run(async () => {
    const asset = { root, assetId }
    const data = await window.aixelMotions.pose(asset, { type: 'draw', id: view.id, hash: view.hash })
    const requested = only ? [only] : pending
    const targets = data.directions.filter(d => requested.some(p => p.dir === d.dir))
    const stageId = targets.find(d => d.dir === source.dir)?.stageId ?? targets[0]?.stageId ?? drawnStage
    onPolish(stageId!, await drawDirections(asset, targets, worker))
    return data
  })
  const sendModel = () => {
    if (!targetGame || modelWhy) return
    if (hasTrail && !window.confirm('모형을 보내면 이전에 보낸 묶음을 교체합니다. 모형에는 이동 방식의 부위가 빠지지만 게임에 이미 설치한 부위는 남습니다. 새 부위도 보내려면 모형을 가져온 뒤 「게임에 보내기」를 다시 눌러 주세요.\n\n모형을 보낼까요?')) return
    void run(async () => {
      const result = await window.aixelMotions.pose({ root, assetId }, { type: 'sendModel', id: view.id, hash: view.hash, gameId: targetGame })
      if (result.modelSentVersion === undefined) throw new Error('모형 묶음 번호를 읽을 수 없습니다.')
      setSent({ gameId: targetGame, version: result.modelSentVersion })
      rememberSentGame(root, assetId, games.gameId)
      return result
    }, `${games.gameName}에 모형을 보냈습니다.`)
  }
  const openGame = async () => {
    if (!sent) return
    try {
      const result = await window.aixelExport.openWorkbench({ root, assetId, gameId: sent.gameId }, sent.version)
      if (!result.ok) tell(result.error)
    } catch (error) {
      tell(error instanceof Error ? error.message : String(error))
    }
  }
  // A drawn motion whose pose is as confirmed already has its pictures.
  const lack = whole ? pictures.find(p => p.lack && (!p.drawn || !confirmed))?.lack : undefined
  const status = whole ? '자세 정함' : directions[0].ready ? '자세 정함 · 다듬기에서 그림을 확정해 주세요' : '자세 정함 · 부위 판 대기'
  return <main className="motion-pose" aria-busy={busy}>
    <header>
      <button disabled={saving} onClick={onBack}>‹ 동작</button>
      <strong>{copy.name} / 자세</strong>
      <span>한 주기 {motionLength(timed) / 1000}초 · {doc.loop ? '반복' : '한 번'} · {doc.cuts.length}컷
        {doc.hit && ` · 타격 컷 ${doc.cuts.findIndex(c => c.id === doc.hit!.cutId) + 1}`}</span>
      <button disabled={busy || !view.undoReason} onClick={() => history('undo')}>{view.undoReason === 'AI 편집' ? 'AI 편집 되돌리기' : '되돌리기'}</button>
      <button disabled={busy || !view.redoReason} onClick={() => history('redo')}>다시</button>
      <button disabled={busy} onClick={() => { play(false); more(true) }}>더 보기</button>
      {naming ? <NameField name={copy.name} onDone={(name) => void keep(name)} />
        : <button disabled={busy} title="다른 캐릭터의 「+ 동작」에서 고를 수 있게 저장" onClick={() => name(true)}>내 동작으로 저장</button>}
      <button disabled={busy} onClick={() => {
        const message = directions.some(d => d.registered) ? '편집을 버리고 등록한 자세로 돌아갈까요?' : '이 사본을 버릴까요? 원본과 확정 판은 남습니다.'
        if (window.confirm(message)) void request({ type: 'discard', id: view.id })
      }}>사본 버리기</button>
      {whole && drawnStage && <button disabled={busy} onClick={() => onPolish(drawnStage, '')}>그림 보기</button>}
      {!session.modelSendWhy && games.others && games.picker(busy, () => setSent(null))}
      <button className="mp-send-model" type="button" disabled={busy || !!modelWhy}
        aria-describedby={modelWhy ? 'mp-model-send-reason' : undefined} onClick={sendModel}>모형으로 게임에서 해 보기</button>
      {sent && <button type="button" disabled={busy} onClick={() => void openGame()}>game-workbench에서 열기</button>}
      {modelWhy && <span id="mp-model-send-reason">{modelWhy}</span>}
      {whole ? <>
        {wrong.size > 0 && !confirmed && <span className="mp-left">어긋난 컷 {wrong.size}</span>}
        {undrawn > 0 ? <span className="mp-draw">
          {seen ? <span>✓ 한 주기 확인</span> : <>
            <button type="button" disabled={busy || playing} onClick={startPlayback}>
              {playing ? `재생 중 · ${i + 1}/${doc.cuts.length}컷` : '▶ 먼저 한 주기 보기 · 원래 속도'}
            </button>
            <span aria-hidden="true">→</span>
          </>}
          <RunButton pick={pickAI} className={waitingStage || lack ? '' : 'primary'} label={drawOne ? `자세 정하고 그리기 · ${DIRECTION_WORDS[drawOne.dir]} 1방향` : together}
            generations={drawOne ? 1 : undrawn} note="한 방향을 먼저 확정하면 나머지를 그릴 때 그 그림을 참고합니다."
            disabled={busy || !!workerWhy || !seen} title={!seen ? '원래 속도로 한 주기를 재생하세요' : workerWhy ?? undefined} onClick={() => void draw(drawOne)} />
          {drawOne && undrawn > 1 && <button type="button" disabled={busy || !!workerWhy || !seen} onClick={() => void draw()}>{together}</button>}
        </span>
          : waitingStage && confirmed ? null : <button className={waitingStage ? '' : 'primary'} disabled={busy || confirmed || !seen}
            title={!seen ? '원래 속도로 한 주기를 재생하세요' : undefined} onClick={() => void draw()}>{confirmed ? '자세 정함' : '바뀐 자세 정하기'}</button>}
        {waitingStage && <button className="primary" disabled={busy} onClick={() => onPolish(waitingStage, '')}>받을 결과 보기</button>}
      </> : <>
      <button className="primary" disabled={busy || mismatch || !seen || (confirmed && (!ready || !directions[0].ready))}
        title={!seen ? '원래 속도로 한 주기를 재생하세요' : undefined}
        onClick={() => request({ type: 'confirm', id: view.id, hash: view.hash }, status)}>
        {confirmed ? ready ? '방향 등록' : '자세 정함' : '자세 정하기'} · {ready || (directions.some(d => d.registered) ? '등록됨' : '부위 판 대기')} {doc.cuts.length}컷</button>
      {!mismatch && directions[0].ready && <RunButton pick={pickAI} label={confirmed && !ready ? '다듬기' : '자세 정하고 다듬기'}
        disabled={busy || !!workerWhy || !seen} title={workerWhy ?? undefined} onClick={() => void polish('confirm')} />}
      {polishedStage && !mismatch && <button disabled={busy} onClick={() => onPolish(polishedStage, '')}>다듬기 열기</button>}
      </>}
    </header>
    {lack && <p role="status" className="mp-lack">모형이나 무기가 캔버스 밖으로 나갑니다. 그리기 전에 넓혀 주세요. 발 위치는 그대로입니다.{' '}
      <button className="primary" disabled={busy} onClick={() => void request({ type: 'widen', id: view.id }, `캔버스 넓힘 · ${roomWords(lack)}`)}>캔버스 넓히기 · {roomWords(lack)}</button></p>}
    {whole && undrawn > 0 && (pickAI.fromAgy || hasPicture) && <p role="status">
      {hasPicture && '먼저 확정한 방향의 그림을 참고합니다. 확정 전의 수정은 반영되지 않습니다. '}
      {pickAI.fromAgy && <>{AGY_NO_MOTION} 이번에는 {RUN_TOOL_LABELS[pickAI.choice.tool]}({pickAI.choice.model ?? PIXELIZATION_MODELS[pickAI.choice.tool]})로 그립니다.</>}
    </p>}
    <nav>
      {directions.map(d => <button key={d.dir} aria-pressed={dir === d.dir} onClick={() => choose(d.dir)}>
        {DIRECTION_WORDS[d.dir]} · {d.flip ? `${DIRECTION_WORDS[d.flip]} 뒤집기` : d.kept ? '지금 그림 유지' : whole ? !d.drawable ? '방향 그림 없음' : d.drawn ? '그림 있음' : d.registered ? '자세 끝' : '자세' : !d.ready ? '부위 판 없음' : d.registered ? '자세 끝' : '자세'}</button>)}
      {!(whole ? source.drawable : source.ready) && <button disabled={busy} onClick={() => onDirection(source === directions[0])}>
        {source === directions[0] ? '부위 만들기' : '방향 만들기'}</button>}
      <button aria-pressed={parallel} onClick={() => compare(!parallel)}>방향 나란히</button>
      <label>과장 <input key={source.dir + source.amount} type="range" min="0" max="1" step=".01" defaultValue={source.amount} disabled={busy}
        onChange={e => tell(`${DIRECTION_WORDS[source.dir]} 과장 ${e.target.value}`)}
        onBlur={e => { if (+e.target.value !== source.amount) void request({ type: 'look', id: view.id, dir: source.dir, amount: +e.target.value }) }}
        onPointerUp={e => e.currentTarget.blur()} /> {source.amount}</label>
      {template && <details><summary>틀 ▾</summary><section>
        {templateValues(template, session.weapon).map(v => <label key={v.id} title={v.hint}>{v.label}
          {isGameMotionName(template.name, 'idle') && v.id === 'cuts' ? <select value={values[v.id] ?? v.value}
            onChange={e => change({ ...values, [v.id]: +e.target.value })}>
            {v.choices?.map(cuts => <option key={cuts} value={cuts}>{cuts}컷</option>)}
          </select> : <><input type="number" min={v.min} max={v.max} step={v.step} value={values[v.id] ?? v.value}
            onChange={e => change({ ...values, [v.id]: +e.target.value })} />{v.unit}</>}</label>)}
        <button disabled={busy || doc.cuts.some(c => c.held)} title="고친 컷은 잠금을 풀고 다시 만드세요"
          onClick={() => {
            const made = onPlanOf(templateMotion(template, values, basisOf(fit, doc.from?.basis.hand), true), fit)
            const next = template.id === 'humanoid-fall' ? groundBody(fit, made, moving) : made
            void edit({ ...next, name: copy.name }, '틀 값')
          }}>값으로 다시 만들기</button>
      </section></details>}
      <details className="mp-checks"><summary>움직임{physics.gravity && ` · 중력 ${physics.gravity.used.toFixed(1)}배`} · {wrong.size ? `어긋난 컷 ${wrong.size}` : '맞음'}{physics.advice.length > 0 && ` · 제안 ${physics.advice.length}개`} ▾</summary><section>
        {physics.advice.map(({ kind, cut, to, text }) => <p key={`${kind}-${cut}`}>{cut + 1}{to !== undefined && `→${to + 1}`}컷 · {text}</p>)}
        <label>느낌 <select value={feel} disabled={busy} onChange={e => void request({ type: 'feel', id: view.id, feel: e.target.value as Feel })}>
          {(['real', 'game', 'big'] as const).map(id => <option key={id} value={id}>{physicsRules.feel[id].label} · 중력 {physicsRules.feel[id].min}~{physicsRules.feel[id].max}배</option>)}</select></label>
        {(Object.keys(CHECK_WORDS) as PhysicsCheck[]).map(check => <p key={check}>{CHECK_WORDS[check]} · {physics.checks[check] === null ? `해당 없음 (${physics.notes[check] ?? '잴 것이 없음'})`
          : physics.checks[check]!.length ? `어긋남 ${physics.checks[check]!.length}` : '맞음'}</p>)}
      </section></details>
      {issues.length > 0 && <button disabled={busy || righted === doc} title={righted === doc ? '자세를 바꿔야 풀리는 것만 남았습니다' : '높이, 시간, 위치와 밀린 다리를 앱이 계산해 맞춥니다. 잠근 컷은 그대로 둡니다'} onClick={() => void right()}>고치기</button>}
      {doc.turn && <TurnSelect value={doc.turn} disabled={busy} onChange={turn => void edit({ ...doc, turn }, '도는 방향')} />}
      <input aria-label="자세 요청" placeholder="어떤 자세인가요?" value={prompt} onChange={e => write(e.target.value)} />
      {runId ? <button onClick={() => window.aixelRuns.cancelRun(runId)}>멈추기</button>
        : <button disabled={busy || !!workerWhy} title={workerWhy ?? undefined} onClick={ask}>{asked ? '다시 잡기' : '자세 잡기'} · AI</button>}
    </nav>
    <div role="status">{mismatch ? <>{changedCutsMessage}
      {polishedStage && <button disabled={busy || !seen || !!workerWhy} title={workerWhy ?? undefined}
        onClick={() => void polish('confirmCuts')}>새 구성으로 바뀐 컷만 다시 다듬기</button>}
      {!seen && '원래 속도로 한 주기를 먼저 재생하세요.'}
      {poseNote}
      <button disabled={busy} onClick={() => request({ type: 'restoreCuts', id: view.id, hash: view.hash })}>등록한 컷 구성으로 되돌리기</button>
    </> : poseNote || (confirmed ? status : whole ? '관절을 끌어 컷마다 자세를 고칩니다 · 오른쪽 모형 시트를 보고 AI가 모든 컷을 새로 그립니다' : '관절을 끌어 컷마다 자세를 고칩니다 · 놓으면 1배 초안이 바뀝니다')}{questions > 0 && ` · 물을 컷 ${questions}`}
      {answer?.text && <details className="mp-answer" open={answer.expanded}><summary>AI 답 ▾</summary><p>{answer.text}</p></details>}
      {turned && <p className="mp-turned">{turned}{!turnMismatch(reversed) && <button disabled={busy} onClick={() => void turnBack()}>도는 방향 뒤집기</button>}</p>}
      {kept && <p>{kept} {copy.name}은(는) 바꾸지 않고 지금 그림을 그대로 씁니다.</p>}</div>
    <div className="mp-stage" onPointerDown={e => { if (e.target === e.currentTarget || e.target === canvas.current) pick('') }}>
      {sketch && sketchAt(cut.id) >= 0 && <div data-avoid className="mp-sketch"><SketchCell sheet={sketch.sheet} index={sketchAt(cut.id)} filled={!key} />
        <small>시안 {sketchAt(cut.id) + 1}번{!key && ' · 사이 컷'}</small></div>}
      <div data-picture className="mp-model" style={{ aspectRatio: box.width / box.height, '--shape': box.width / box.height } as React.CSSProperties}>
        <canvas ref={canvas} width={box.width} height={box.height} style={{ transform: chip.flip ? 'scaleX(-1)' : '' }} />
        {joints.map(j => <button key={j.part} aria-label={j.label} title={j.label} className="mp-dot" aria-pressed={part === j.part}
          disabled={busy || playing} data-support={frames[i].support.includes(j.part)}
          style={place(j)} onClick={() => pick(j.part)}
          onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId)
            pick(j.part)
            drag.current = { id: j.part, x: e.clientX, y: e.clientY }
          }}
          onPointerMove={e => {
            const grab = drag.current
            if (!grab || grab.id !== j.part) return
            const dx = (e.clientX - grab.x) * (chip.flip ? -1 : 1)
            const dy = e.clientY - grab.y
            const def = partDef(model.template, j.part)
            const vertical = Math.abs(dy) > Math.abs(dx)
            const angle = def?.angles[e.shiftKey || vertical || def.angles.length < 2 ? 0 : 1]
            const scale = box.height / canvas.current!.clientHeight / box.fit.scale
            const result = angle && def?.parent ? ringValue({ ...fit, rest: standing }, j.part, angle.name,
              standing[`${j.part}.${angle.name}`] ?? 0, vertical ? -dy : dx, false)
              : rootMove(standing, standing, screenDrag(facing.view, dx * scale, dy * scale))
            hold(angle ? `${j.part}.${angle.name}` : null)
            tell(result.stopped ?? '')
            grab.next = moved(result.rest)
            show(grab.next)
          }}
          onPointerCancel={drop}
          onPointerUp={() => {
            if (drag.current?.next) void setPose(drag.current.next, `${j.label} 끌기`)
            drop()
          }} />)}
        {joint && !playing && <div className="mp-turn" style={place(joint)}>
          <PoseRings key={part} rings={rings} clear={curlClear === null ? [] : [curlClear]} name={who} disabled={busy} onCancel={drop}
            onLater={laterTurn}
            onTurn={(key, value, commit) => turn(key, value, commit, `${rings.find(r => r.key === key)!.label} 끌기`)}
            height={selected?.parent ? undefined : { start: () => {
              const scale = box.height / canvas.current!.clientHeight / box.fit.scale
              const rise = Math.max(.2, screenDrag(facing.view, 0, -1).y)
              return (dy, commit, keyboard) => turn('root.y', +clamp((standing['root.y'] ?? 0) - (keyboard ? dy * .01 : dy * scale / rise), ...ROOT_MOVE.y).toFixed(3), commit, '높이 끌기')
            } }} />
        </div>}
        {selected && curlPart && curlAt && !playing && <CurlHandle key={cut.id + part} def={selected} part={curlPart} world={model.world.get(part)!} pose={standing} locked={busy} tagged
          onLater={change => later('curl', `${selected.label} 벤드`, at => at.curled(change(at.standing)))}
          onDragging={on => hold(on ? 'curl' : null)}
          at={{ left: `${100 * (chip.flip ? 1 - curlAt.x / box.width : curlAt.x / box.width)}%`, top: `${100 * curlAt.y / box.height}%` }}
          planeDelta={(dx, dy) => {
            const scale = box.height / canvas.current!.clientHeight / box.fit.scale
            return screenDrag(facing.view, dx * scale * (chip.flip ? -1 : 1), dy * scale)
          }}
          onPreview={next => show(next && curled(next))}
          onCommit={next => {
            void setPose(curled(next), `${selected.label} 벤드`)
            show(null)
          }} />}
      </div>
      <HandleTags of={part} tags={tags} first={[...tags.slice(selected?.parent ? 0 : -1), ...tags].slice(0, 3).map(t => t.key)}
        held={held === 'root.y' ? 'height' : held} disabled={busy} />
      <div data-avoid className="mp-images">
        <strong>{whole ? '모형 시트' : '픽셀 초안'} · {i + 1}번 컷</strong>
        {!playing && wrong.has(i) && <p className="mp-reasons">{wrong.get(i)!.map(text => <span key={text}>{text}</span>)}</p>}
        {(parallel ? directions : [chip]).map(d => {
          const p = pictures.find(p => p.dir === (d.flip ?? d.dir))!
          const src = p.pictures?.[i]
          if (p.kept) return <div key={d.dir}>{DIRECTION_WORDS[d.dir]} · 지금 그림 유지</div>
          if (p.sheet) return <div key={d.dir}>{DIRECTION_WORDS[d.dir]}
            <div className="mp-sheet-at"><img className="mp-sheet" src={p.sheet[i]} alt={`${DIRECTION_WORDS[d.dir]} 모형 시트`} style={{ transform: d.flip ? 'scaleX(-1)' : '' }} />
              {!playing && d.dir === dir && p.sheetAt && <MotionPath result={physics} saved={saved.path} sheet={p.sheetAt} view={facing.view} off={off} index={i} flip={!!d.flip} disabled={busy}
                wrong={wrong} onCut={move} onLift={liftTo} onCancel={() => { lift(null); tell('') }} />}</div></div>
          if (p.models) return <div key={d.dir}>{DIRECTION_WORDS[d.dir]} · 부위 판 없음
            <img src={p.models[i]} alt={`${DIRECTION_WORDS[d.dir]} 모형`} style={{ transform: d.flip ? 'scaleX(-1)' : '' }} /></div>
          return <div key={d.dir}>{DIRECTION_WORDS[d.dir]} {src ? [1, 2].map(scale => <span key={scale}>{scale}배 <img src={src} alt={`${DIRECTION_WORDS[d.dir]} ${scale}배 초안`}
            style={{ zoom: scale, transform: d.flip ? 'scaleX(-1)' : '' }} /></span>) : p.error ?? (whole && p.drawable ? '모형 시트 그리는 중' : p.ready ? '초안 그리는 중' : '부위 판 없음 · 모형만 표시')}</div>
        })}
        <button onClick={playing ? () => move(0) : startPlayback}>{playing ? '■ 멈춤' : '▶ 원래 속도'}</button>
      </div>
    </div>
    <fieldset disabled={busy || playing}>
      <details><summary>좌우 대칭 ▾</summary>
      <button disabled={!opposite} onClick={() => opposite && setPose(opposite, '좌우 대칭')}>좌우 대칭</button>
      <button onClick={() => setPose(flipPose(fit, cutPose(doc, i)), '좌우 뒤집기')}>좌우 뒤집기</button></details>
      <button disabled={!i} onClick={() => setPose(cutPose(doc, i - 1), '이전 컷 복사')}>이전 컷 복사</button>
      <label>사이 컷 채우기 <select disabled={!key} value={key?.ease ?? 'linear'} onChange={e => setPose(key.pose, '사이 컷 채우기', e.target.value as Ease)}>
        <option value="step">유지</option><option value="linear">직선</option><option value="smooth">부드럽게</option></select></label>
      <button aria-pressed={locked} onClick={() => lock(!locked)}>디딤 고정 · {locked ? '켬' : '끔'}</button>
      <details><summary>디딤발 ▾</summary>{model.template.contacts.map(id => <button key={id} aria-pressed={frames[i].support.includes(id)}
        onClick={() => edit({ ...doc, cuts: patch({ held: 'person', support: frames[i].support.includes(id) ? frames[i].support.filter(x => x !== id) : [...frames[i].support, id] }) }, '디딤발')}>{label(id)}</button>)}</details>

    </fieldset>
    <div ref={cards} className="mp-cuts" aria-label="컷별 디딤과 물을 것">
      {timed.map((c, n) => <article key={c.id} aria-current={n === i}>
        <button aria-pressed={i === n} onClick={() => move(n)}>{doc.keys[c.id] ? '◆' : '◇'} {n + 1}{sketch?.cuts[sketchAt(c.id)]?.star ? ' ★' : ''}{c.held ? ' · 잠금' : ''}</button>
        <DragHandle disabled={busy || playing} className="mp-time" aria-label={`${n + 1}번 시간 끌기`} title="방향키 10ms"
          start={() => dragTime(c, { preview: setMsDrag, save: saveTime })} cancel={() => setMsDrag(null)}>{c.ms}ms ↔</DragHandle>
        {i === n && <div>
          <button disabled={!i || busy || playing} onClick={toggle}>{key ? '◇ 사이로' : '◆ 키로'}</button>
          {cut.held && <button disabled={busy} onClick={() => edit({ ...doc, cuts: patch({ held: undefined }) }, '잠금 풀기')}>잠금 풀기</button>}
        </div>}
        <button onClick={() => move(n)}>{picture?.pictures?.[n] && <img src={picture.pictures[n]} alt="" />}{picture?.sheet?.[n] && <img className="mp-sheet" src={picture.sheet[n]} alt="" />}디딤 · {frames[n].support.map(label).join(' ') || '없음'}</button>
        {wrong.has(n) && <button className="mp-alert" aria-expanded={i === n} onClick={() => move(n)}>어긋남 {wrong.get(n)!.length}</button>}
        {i === n && wrong.get(n)?.map(text => <span className="mp-why" key={text}>{text}</span>)}
        {i === n && (issues.some(({ check, cut: at }) => check === 'jerk' && at === n) ||
          physics.advice.some(({ kind, cut }) => kind === 'gap' && cut === n)) && cutBetween(doc, n) &&
          <button disabled={busy} title="앞뒤 컷의 가운데 자세로 컷을 하나 더합니다" onClick={() => void edit(cutBetween(doc, n)!, '컷 더하기')}>다음 컷 사이에 컷 더하기</button>}
        {pictures.some(d => d.warnings?.[n]?.length) && <strong>물을 것</strong>}
        {pictures.flatMap(d => d.warnings?.[n]?.map((message, k) => <button className="mp-alert" key={d.dir + k} onClick={() => { choose(d.dir); move(n) }}>{DIRECTION_WORDS[d.dir]} · {partNamesIn(message)}</button>) ?? [])}
      </article>)}
    </div>
    <CutTiming cuts={timed} scale={msDrag?.scale} index={i} cards={cards} playing={playing} disabled={busy || playing}
      pick={move} preview={setMsDrag} save={saveTime} />
  </main>
}
