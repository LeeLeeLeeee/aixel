import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CharacterTasksView } from '../../../shared/characterTasks'
import type { MotionList, MotionSummary, MotionView, PickInfo, PickRequest } from '../../../shared/motions'
import { basisOf, defaultValues, templateMotion, templatesFor, type MotionTemplate } from '../../../shared/motionTemplates'
import type { Direction } from '../../../shared/rig'
import { Editor } from '../../editor/Editor'
import { saveTool, useRunChoice } from '../../common/RunChoice'
import { RUN_TOOL_LABELS, type RunTool } from '../../../shared/runs'
import { useAssetRuns } from '../../common/TopBar'
import { motionConfirmWhy } from '../../stage/motionChecks'
import { WorkspaceRows } from '../WorkspaceFrame'
import type { WorkspaceCommand, WorkspaceTask } from '../contract'
import { SendBox } from './SendBox'
import type { CharacterSlots } from './types'

const PARTS = '06-parts'
const POSE_STAGES = ['mannequin', '05-joints', PARTS]
/** The templates offered first, in the order of the design (걷기 · 대기 · 뛰기 · 공격). */
const FIRST = ['걷기', '대기', '뛰기', '공격']

/** Where the character's work screen is: the pose, a motion's cuts, or making a new motion over the pose. */
export type CharacterPlace = { kind: 'pose' } | { kind: 'motion'; stageId: string } | { kind: 'new'; name: string }

/** What the screen was asked to open (App): the pose task, a motion (null: the first one), or the send box. */
export type CharacterWant = { kind: 'pose'; resume: boolean } | { kind: 'motion'; stageId: string | null } | { kind: 'send' }

interface Read {
  tasks: CharacterTasksView
  list: MotionList
}

/** The place a character's work screen was left on (app side, like the editor's place; not the library's records). */
const lastKey = (root: string, assetId: string): string => `aixel.workspace.character:${root}|${assetId}`
const placeKey = (place: CharacterPlace): string => place.kind === 'motion' ? place.stageId : place.kind === 'new' ? `new:${place.name}` : 'pose'
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** Base motions (a direction's motion follows its base by name) in the order made. */
function baseMotions(list: MotionList): MotionSummary[] {
  return list.motions.filter(({ direction }) => !direction)
}

type Job = PickInfo['jobs'][number]
/** A press that stopped or left directions (as the motion picker's 「이어서 만들기」): what can go on. */
function canResume(list: MotionList, j: Job): boolean {
  const ready = (dir: Direction | null): boolean => dir === null
    ? !!list.pick?.ready.find(({ stageId }) => stageId === PARTS)?.version
    : !!list.pick?.ready.find(({ stageId }) => stageId === `08-parts-${dir}`)?.version
  return !j.running && (!!j.steps?.some((s) => s.state === 'waiting' || (s.state === 'stopped' && s.retry)) || j.later.some(ready))
}
/** The press of `name` when it did not finish (stopped, or directions left), else null. */
function unfinishedJob(list: MotionList, name: string): Job | null {
  const j = list.pick?.jobs.find((x) => x.name === name) ?? null
  if (!j || j.running) return null
  return j.stop || j.later.length || j.steps?.some((st) => st.state !== 'built') ? j : null
}
/** Its stop and the directions not built, in a line. */
function stopWords(j: Job): string {
  const left = (j.steps ?? []).filter((st) => st.state !== 'built').map((st) => st.label)
  return [`「${j.name}」 멈춤`, j.stop?.text, left.length ? `남은 방향 ${left.join(', ')}` : null].filter(Boolean).join(' · ')
}

/** The motion stage of `name` in `dir` (null: the base direction). */
function motionIn(list: MotionList, name: string, dir: Direction | null): MotionSummary | null {
  return list.motions.find((m) => dir ? m.direction?.dir === dir && m.direction.of === name : !m.direction && m.name === name) ?? null
}

/**
 * W81 F 캐릭터 작업 화면: 자세 확인, 첫 동작, 동작 컷과 게임에 보내기를 한 작업 화면에서. The picture is always the
 * editor's (06 부위 for the pose, the motion's own stage for its cuts); this screen picks which, says the path's choices
 * (「걷기 ▾ · 기준 방향 ▾」), the tasks, the next action, and runs the same commands as the old screens: the task's
 * confirm, 「이 캐릭터에 만들기」 with a 기본 동작, and the old send.
 */
export function CharacterWork({ root, assetId, want, onLibrary, onOld, onOldMotion, onRedoCuts, onRecut }: {
  root: string
  assetId: string
  want: CharacterWant
  onLibrary: () => void
  /** A task the work screen does not draw yet (디자인, 픽셀): its own screen. */
  onOld: (stageId: string) => void
  /** 「고른 컷만 다시 요청」: the motion's request goes through the motion screen's own dialog. */
  onRedoCuts: (stageId: string, frameIds: string[]) => void
  /** The motion's checks the work screen does not list yet (그림 검사 지적, 계획 검사): the motion screen. */
  onOldMotion: (stageId: string) => void
  /** The 울타리 changed: the pose task cuts the parts again (its choices and comparison). */
  onRecut: () => void
}): React.JSX.Element {
  const [read, setRead] = useState<Read | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [place, setPlace] = useState<CharacterPlace | null>(null)
  const [sendOpen, setSendOpen] = useState(want.kind === 'send')
  const [dir, setDir] = useState<Direction | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNoteAt] = useState<{ text: string; at: string } | null>(null)
  /** Bumped after a confirm or a build so the editor opens the stage again. */
  const [opened, setOpened] = useState(0)
  /** The motion a 「○○ 만들기」 started: opened when its build is done. */
  const [building, setBuilding] = useState<string | null>(null)
  /** The AI that draws the new motion's cuts, as on the old 「이 캐릭터에 만들기」. */
  const runChoice = useRunChoice()
  const runs = useAssetRuns(root, assetId)
  /** The open motion's review and confirm state, read again for each draft and when its runs end. */
  const [motion, setMotion] = useState<MotionView | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const motionStage = place?.kind === 'motion' ? place.stageId : null
  const stageRuns = motionStage ? runs.filter((run) => run.target.stageId === motionStage) : []
  const motionRun = stageRuns.find((run) => run.state === 'queued' || run.state === 'running') ?? null
  /** The last run on this motion, when it failed: why, in its own words. */
  const lastFailure = stageRuns[0]?.state === 'failed' ? stageRuns[0].failure?.reason ?? null : null
  useEffect(() => {
    setMotion(null)
    if (!motionStage || motionRun) return
    let live = true
    const timer = setTimeout(() => {
      window.aixelMotions.open({ root, assetId, stageId: motionStage }).then((view) => { if (live) setMotion(view) }, () => undefined)
    }, 300)
    return () => { live = false; clearTimeout(timer) }
  }, [root, assetId, motionStage, draft, !!motionRun])
  const onDraft = useCallback((hash: string) => setDraft(hash), [])
  // 리뷰 1: the pose read again whenever its draft changes; confirming and making wait until it is read.
  const [poseDraft, setPoseDraft] = useState<string | null>(null)
  const [poseReading, setPoseReading] = useState(false)
  const poseSeen = useRef<string | null>(null)
  const onPoseDraft = useCallback((hash: string) => setPoseDraft(hash), [])
  useEffect(() => {
    if (!poseDraft) return
    if (poseSeen.current === null || poseSeen.current === poseDraft) {
      poseSeen.current = poseDraft
      return
    }
    poseSeen.current = poseDraft
    setPoseReading(true)
    let live = true
    const timer = setTimeout(() => { void load().finally(() => { if (live) setPoseReading(false) }) }, 300)
    return () => { live = false; clearTimeout(timer) }
  }, [poseDraft])
  // 리뷰 3: an edit refused after its editor closed is said on the place shown now.
  const placeRef = useRef('')
  placeRef.current = place ? placeKey(place) : ''
  const onLost = useCallback((text: string) => setNoteAt({ text: `떠난 화면의 편집 저장 안 됨 · ${text}`, at: placeRef.current }), [])
  // As on the motion screen: the picture review goes to the other model than the one that drew the cuts.
  const builder = motion?.producer ?? null
  const checkTool: RunTool = builder === 'claude' ? 'codex' : builder === 'codex' ? 'claude' : runChoice.choice.tool === 'agy' ? 'codex' : runChoice.choice.tool
  const review = async (): Promise<void> => {
    if (!motionStage || !motion?.draftHash) return
    setBusy('그림 검토 요청 중')
    try {
      const worker = { type: 'cli' as const, choice: { tool: checkTool, model: null, account: null, effort: null } }
      const answer = await window.aixelRuns.startRun({ target: { root, assetId, stageId: motionStage }, task: { kind: 'check', question: '그림만 보고 동작 검토' }, worker, seenDraftHash: motion.draftHash })
      if (!answer.ok) throw new Error(answer.error)
    } catch (e) {
      setNote(messageOf(e))
    } finally {
      setBusy(null)
    }
  }

  const placeNow = place ? placeKey(place) : ''
  const setNote = (text: string, at = placeNow): void => setNoteAt({ text, at })
  const load = useCallback(async (): Promise<Read | null> => {
    try {
      const [tasks, list] = await Promise.all([
        window.aixelStages.readCharacterTasks({ root, assetId }),
        window.aixelMotions.list({ root, assetId })
      ])
      if (!tasks.ok) throw new Error(tasks.error)
      const next = { tasks: tasks.view, list }
      setRead(next)
      setError(null)
      return next
    } catch (e) {
      setError(messageOf(e))
      return null
    }
  }, [root, assetId])
  useEffect(() => { void load() }, [load])

  // The first place, once read: the asked motion, the first motion, or the pose (no motion yet: making the first).
  useEffect(() => {
    if (!read || place) return
    const motions = baseMotions(read.list)
    // Back on the same character: the motion it was left on (the editor brings back its cut, layer and zoom).
    const left = localStorage.getItem(lastKey(root, assetId))
    // A motion whose making stopped before it was built: the place that says so and goes on making it.
    const motionPlace = (stageId: string): CharacterPlace => {
      const m = read.list.motions.find((x) => x.stageId === stageId)
      const base = m?.direction ? motionIn(read.list, m.direction.of, null) : m
      return base && base.version === null && unfinishedJob(read.list, base.name) ? { kind: 'new', name: base.name } : { kind: 'motion', stageId }
    }
    // 리뷰 8: only a plain opening (the library's row) goes back to where the character was left.
    const resume = want.kind === 'pose' && want.resume
    if (resume && left && read.list.motions.some(({ stageId }) => stageId === left)) return setPlace(motionPlace(left))
    if (want.kind === 'motion') {
      const stageId = want.stageId ?? motions[0]?.stageId
      return setPlace(stageId ? motionPlace(stageId) : { kind: 'new', name: '걷기' })
    }
    const poseDone = read.tasks.pose?.status === 'confirmed'
    setPlace(resume && poseDone && motions.length === 0 ? { kind: 'new', name: '걷기' } : { kind: 'pose' })
  }, [read, place, want, root, assetId])
  useEffect(() => {
    if (!place) return
    if (place.kind === 'motion') localStorage.setItem(lastKey(root, assetId), place.stageId)
    else localStorage.removeItem(lastKey(root, assetId))
  }, [place, root, assetId])

  // While a motion is being made, read again every second; open it when its build is done.
  const job = building ? read?.list.pick?.jobs.find((j) => j.name === building) ?? null : null
  useEffect(() => {
    if (!building) return
    const timer = setInterval(() => {
      void load().then((next) => {
        const done = next?.list.pick?.jobs.find((j) => j.name === building)
        if (!done || done.running) return
        setBuilding(null)
        // 리뷰 6: a press that stopped opens nothing; the new-motion place says why and offers 「이어서 만들기」.
        const left = next ? unfinishedJob(next.list, building) : null
        const made = next ? motionIn(next.list, building, dir) ?? motionIn(next.list, building, null) : null
        if (left || !made) {
          setPlace({ kind: 'new', name: building })
          if (left) setNoteAt({ text: stopWords(left), at: `new:${building}` })
        } else setPlace({ kind: 'motion', stageId: made.stageId })
      })
    }, 1000)
    return () => clearInterval(timer)
  }, [building, load, dir])

  // One target object per stage: the editor opens its session again when the target changes.
  const editorStage = place?.kind === 'motion' ? place.stageId : PARTS
  const target = useMemo(() => ({ root, assetId, stageId: editorStage }), [root, assetId, editorStage])
  const fit = read?.list.pick?.fit ?? null
  const templates = useMemo(() => fit ? templatesFor(fit) : [], [fit])

  if (!read || !place) return <main className="page"><p className="hint">{error ? `캐릭터 읽기 실패 · ${error}` : '캐릭터 읽는 중'}</p></main>

  const { tasks, list } = read
  const motions = baseMotions(list)
  const poseTask = tasks.tasks.find(({ id }) => id === 'pose') ?? null
  const posePrepared = tasks.stages.some(({ def, versions, draft }) => def.id === PARTS && (versions.length > 0 || !!draft))
  const poseConfirmed = tasks.pose?.status === 'confirmed'
  const current = place.kind === 'motion' ? list.motions.find(({ stageId }) => stageId === place.stageId) ?? null : null
  const currentBase = current?.direction ? motionIn(list, current.direction.of, null) : current
  const directions = list.pick?.directions ?? [{ dir: null, label: '기준 방향' }]
  const shownDir = current?.direction?.dir ?? (place.kind === 'new' ? dir : null)
  const dirLabel = directions.find((d) => d.dir === shownDir)?.label ?? '기준 방향'
  const going = list.pick?.jobs.find((j) => j.running) ?? null

  const openMotion = (stageId: string): void => {
    setSendOpen(false)
    const m = list.motions.find((x) => x.stageId === stageId)
    const base = m?.direction ? motionIn(list, m.direction.of, null) : m
    setPlace(base && base.version === null && unfinishedJob(list, base.name) ? { kind: 'new', name: base.name } : { kind: 'motion', stageId })
  }
  const template = (name: string): MotionTemplate | null => templates.find((t) => t.name === name) ?? null
  const newNames = FIRST.filter((name) => template(name) && !motions.some((m) => m.name === name))

  const confirmPose = async (): Promise<void> => {
    if (!poseTask?.confirmHash || busy) return
    setBusy('자세 확정 중')
    try {
      const r = await window.aixelStages.confirmTask({ root, assetId, taskId: 'pose' }, { confirmHash: poseTask.confirmHash })
      setNote(r.ok ? r.message ?? '자세를 확정함' : r.error)
      const next = await load()
      if (r.ok && next && baseMotions(next.list).length === 0) {
        setPlace({ kind: 'new', name: '걷기' })
        setNote('자세 확정', 'new:걷기')
      }
      setOpened((n) => n + 1)
    } finally {
      setBusy(null)
    }
  }
  const resumeMaking = async (name: string): Promise<void> => {
    if (busy) return
    setBusy(`${name} 이어서 만드는 중`)
    try {
      saveTool(runChoice.choice.tool)
      const started = await window.aixelMotions.resumePick({ root, assetId }, name, { type: 'cli', choice: runChoice.choice })
      setBuilding(started.job.name)
      setNote(`「${started.job.name}」 이어서 만드는 중`)
      await load()
    } catch (e) {
      setNote(messageOf(e))
    } finally {
      setBusy(null)
    }
  }
  const make = async (name: string): Promise<void> => {
    const t = template(name)
    if (!t || !fit || busy) return
    setBusy(`${name} 만드는 중`)
    try {
      const doc = templateMotion(t, defaultValues(t, !!list.pick?.weapon), basisOf(fit))
      const request: PickRequest = { name, motion: { kind: 'template', doc }, skipCutCleanup: false }
      saveTool(runChoice.choice.tool)
      const started = await window.aixelMotions.pick({ root, assetId }, request, { type: 'cli', choice: runChoice.choice })
      setBuilding(started.job.name)
      setNote(`「${started.job.name}」 만드는 중`)
      await load()
    } catch (e) {
      setNote(messageOf(e))
    } finally {
      setBusy(null)
    }
  }

  // ── 하는 일 ──
  const taskStatus = (id: 'design' | 'pixel' | 'pose'): string => {
    const task = tasks.tasks.find((t) => t.id === id)
    if (!task) return '없음'
    return task.versions.length ? `끝 · ${task.versions.length}판` : task.hasDraft ? '작업본' : '남음'
  }
  const firstStage = (id: 'design' | 'pixel'): string | null => tasks.tasks.find((t) => t.id === id)?.representativeStageId ?? null
  const taskRows: WorkspaceTask[] = [
    ...(['design', 'pixel'] as const).flatMap((id) => {
      const stageId = firstStage(id)
      return stageId ? [{ id, label: id === 'design' ? '디자인 고르기' : '픽셀 손질', status: taskStatus(id), open: () => onOld(stageId) }] : []
    }),
    { id: 'pose', label: '자세 확인', status: poseConfirmed ? taskStatus('pose') : '지금', current: place.kind === 'pose',
      open: () => { setSendOpen(false); setPlace({ kind: 'pose' }) }, disabledWhy: posePrepared ? null : '모형 맞추기 먼저' }
  ]
  const motionRows: WorkspaceTask[] = [
    ...motions.map((m) => ({ id: m.stageId, label: m.name, status: m.version ? `끝 · ${m.version}판` : '작업본',
      current: currentBase?.stageId === m.stageId && !sendOpen, open: () => openMotion(m.stageId) })),
    { id: 'new', label: motions.length ? '새 동작 만들기' : '첫 동작 만들기', status: motions.length ? '' : '지금',
      current: place.kind === 'new', open: () => { setSendOpen(false); setPlace({ kind: 'new', name: newNames[0] ?? '걷기' }) },
      disabledWhy: poseConfirmed ? (newNames.length ? null : '기본 동작 모두 만듦') : '자세 확정 먼저' }
  ]
  const sendRows: WorkspaceTask[] = [{ id: 'send', label: '게임에 보내기', status: sendOpen ? '지금' : '', current: sendOpen, open: () => setSendOpen(true) }]

  // ── 경로의 고르기 ──
  const motionMenu: WorkspaceCommand[] = [
    ...motions.map((m) => ({ id: m.stageId, label: m.name, on: currentBase?.stageId === m.stageId, run: () => openMotion(m.stageId) })),
    ...newNames.map((name) => ({ id: `new-${name}`, label: `새 동작 · ${name}`, disabledWhy: poseConfirmed ? null : '자세 확정 먼저',
      run: () => { setSendOpen(false); setPlace({ kind: 'new', name }) } }))
  ]
  const dirMenu: WorkspaceCommand[] = directions.map((d) => {
    const there = place.kind === 'motion' && currentBase ? motionIn(list, currentBase.name, d.dir) : null
    return {
      id: d.dir ?? 'base', label: d.label, on: d.dir === shownDir,
      disabledWhy: place.kind === 'motion' && !there ? '이 방향 동작 없음' : null,
      run: () => { setDir(d.dir); if (there) openMotion(there.stageId) }
    }
  })
  const motionLabel = place.kind === 'new' ? (motions.length ? '새 동작' : '동작 없음') : place.kind === 'pose' ? (motions.length ? '자세' : '동작 없음') : currentBase?.name ?? '동작'
  const crumbMenus = [
    { id: 'motion', label: motionLabel, menuLabel: '동작', items: motionMenu, disabledWhy: motionMenu.length ? null : '동작 없음' },
    ...(place.kind !== 'pose' ? [{ id: 'dir', label: dirLabel, menuLabel: '방향', items: dirMenu }] : [])
  ]

  // ── 자리마다 다른 것 ──
  const sendBox = sendOpen ? <SendBox root={root} assetId={assetId} onClose={() => setSendOpen(false)}
    onFixMotions={(names: string[]) => {
      const m = motions.find((x) => names.includes(x.name))
      if (m) openMotion(m.stageId)
      else setSendOpen(false)
    }}
    onSent={(n) => { setNote(`${n}번째 묶음을 보냄`); void load() }} /> : undefined
  const sendNext: WorkspaceCommand = { id: 'send', label: '게임에 보내기', run: () => setSendOpen(true), disabledWhy: sendOpen ? '확인 칸에서 보내기' : null }
  const tasksMenu = [{ tasks: taskRows }, { title: '동작', tasks: motionRows }, { tasks: sendRows }]
  const stageId = place.kind === 'motion' ? place.stageId : PARTS
  let slots: CharacterSlots
  if (place.kind === 'new') {
    const t = template(place.name)
    const cuts = t ? templateMotion(t, defaultValues(t, !!list.pick?.weapon), basisOf(fit!)).cuts.length : 0
    const makeWhy = poseReading ? '자세 읽는 중' : !poseConfirmed ? '자세 확정 먼저' : !t ? '이 몸에 맞는 기본 동작 없음' : going ? `「${going.name}」 만드는 중` : busy ?? runChoice.why
    // 리뷰 6: a press of this name that stopped goes on from where it stopped, not as a new motion.
    const left = unfinishedJob(list, place.name)
    const made = motions.some((m) => m.name === place.name)
    const next: WorkspaceCommand = left
      ? { id: 'resume', label: `${place.name} 이어서 만들기`, run: () => void resumeMaking(place.name),
        disabledWhy: poseReading ? '자세 읽는 중' : going ? `「${going.name}」 만드는 중` : !canResume(list, left) ? '이어서 만들 방향 없음 · 동작 화면에서 확인' : busy ?? runChoice.why }
      : { id: 'make', label: `${place.name} 만들기`, run: () => void make(place.name), disabledWhy: made ? '이미 만든 동작' : makeWhy ?? null }
    slots = {
      crumbMenus, tasks: tasksMenu,
      task: motions.length ? '새 동작 만들기' : '첫 동작 만들기',
      state: job?.running ? `${place.name} 만드는 중` : left ? stopWords(left) : !poseConfirmed ? '자세 확정 전' : `자세 확정 · 동작 ${motions.length}`,
      next: sendOpen ? sendNext : next,
      onDraft: onPoseDraft,
      tools: ['part', 'pencil'],
      bar: <>
        <div className="wa-seg" role="group" aria-label="만들 동작">
          {FIRST.filter((name) => template(name)).map((name) => (
            <button key={name} type="button" aria-pressed={place.name === name} disabled={motions.some((m) => m.name === name)}
              title={motions.some((m) => m.name === name) ? '이미 만든 동작' : undefined} onClick={() => setPlace({ kind: 'new', name })}>
              {place.name === name ? '✓' : ''}{name}
            </button>
          ))}
        </div>
        <div className="wa-seg" role="group" aria-label="방향">
          {directions.map((d) => (
            <button key={d.dir ?? 'base'} type="button" aria-pressed={d.dir === dir} onClick={() => setDir(d.dir)}>{d.dir === dir ? '✓' : ''}{d.label}</button>
          ))}
        </div>
        <span className="wa-bar-text">{cuts}컷{t?.loop ? ' · 반복' : ''}</span>
        <select className="ws-input" aria-label="컷을 그릴 AI" value={runChoice.choice.tool} onChange={(e) => {
          const tool = runChoice.tools.find((x) => x === e.target.value)
          if (tool) runChoice.setTool(tool)
        }}>{runChoice.tools.map((tool) => <option key={tool} value={tool}>{tool === 'codex' ? 'Codex' : tool === 'claude' ? 'Claude' : tool}로 그림</option>)}</select>
        {motions.length === 0 ? <button type="button" className="ws-btn" aria-pressed={sendOpen} onClick={() => setSendOpen(true)}>자세만 보내기</button> : null}
      </>,
      timeline: <WorkspaceRows label="시간표" selectedId="motions" head={null}
        columns={<span className="wa-bar-text wa-motion-row">동작</span>}
        rows={[
          { id: 'motions', name: <span className="wa-motion-row">{motions.length ? `동작 ${motions.length}` : '동작 없음'}</span>,
            cells: <span className="wa-motion-row">{newNames.map((name) => (
              <button key={name} type="button" className="ws-btn" aria-pressed={place.name === name} onClick={() => setPlace({ kind: 'new', name })}>+ {name}</button>
            ))}</span> },
          { id: 'body', name: <span className="wa-motion-row">몸 틀 <span className="wa-bar-text">참고</span></span> }
        ]} />
    }
  } else if (place.kind === 'pose') {
    const canConfirm = !!poseTask?.confirmHash && !poseTask.confirmWhy
    slots = {
      crumbMenus, tasks: tasksMenu, task: '자세 확인',
      state: busy ?? (canConfirm ? `${poseTask?.versions.length ?? 0}판 확정 · 작업본 바뀜` : poseConfirmed ? `자세 확정 · 동작 ${motions.length}` : poseTask?.confirmWhy ?? '자세 확인 중'),
      onDraft: onPoseDraft,
      next: sendOpen ? sendNext : poseReading ? { id: 'confirm', label: '자세 확정', run: () => undefined, disabledWhy: '자세 읽는 중' }
        : canConfirm ? { id: 'confirm', label: '자세 확정', run: () => void confirmPose(), disabledWhy: busy }
        // The pose needs its 관절 and 부위 worked out again (or another choice) first: the pose task screen does that.
        : !poseConfirmed && poseTask?.confirmWhy && !poseTask.lockedWhy ? { id: 'pose-task', label: '자세 확인 화면에서 확정', run: () => onOld(PARTS) }
          : !poseConfirmed ? { id: 'confirm', label: '자세 확정', run: () => undefined, disabledWhy: poseTask?.confirmWhy ?? '확정할 것 없음' }
          : motions.length === 0 ? { id: 'first', label: '첫 동작 만들기', run: () => setPlace({ kind: 'new', name: '걷기' }) }
            : { id: 'motion', label: `${motions[0].name} 열기`, run: () => openMotion(motions[0].stageId) },
      side: sendBox
    }
  } else {
    slots = {
      crumbMenus, tasks: tasksMenu, task: `동작 · ${currentBase?.name ?? ''}`,
      commitLabel: `${currentBase?.name ?? '동작'} 확정`,
      afterCommit: sendNext,
      side: sendBox,
      onDraft
    }
    // The motion's own checks before 「○○ 확정」 (as on the motion screen): a picture review of this draft first.
    const why = motion && motion.draftHash === draft ? motionConfirmWhy(motion, null) : null
    if (sendOpen) slots.next = sendNext
    else if (motionRun) {
      const words = motionRun.state === 'queued' ? 'AI 대기 중' : motionRun.task.kind === 'check' ? '그림 검토 중' : 'AI 실행 중'
      slots.next = { id: 'review', label: `${RUN_TOOL_LABELS[checkTool]}에게 검토 요청`, run: () => undefined, disabledWhy: words }
      slots.state = words
    } else if (why && /검토/.test(why)) {
      slots.next = { id: 'review', label: `${RUN_TOOL_LABELS[checkTool]}에게 검토 요청`, run: () => void review(), disabledWhy: busy }
      slots.state = lastFailure ? `그림 검토 실패 · ${lastFailure}` : why
    } else if (why && motion?.draftHash && !motion.confirmedSame) {
      slots.next = { id: 'checks', label: '동작 화면에서 확인', run: () => onOldMotion(motion.stageId) }
      slots.state = why
    } else if (motion?.confirmedSame && motion.version !== null && motion.draftHash === draft) {
      slots.state = `${motion.name} ${motion.version}판 확정`
    }
  }
  if (place.kind === 'new') slots.side = sendBox
  if (note && note.at === placeKey(place)) slots.state = note.text

  if (!posePrepared && place.kind !== 'motion') {
    return <main className="page"><p className="hint">자세 준비 전 · 모형 맞추기 먼저</p>
      <button type="button" className="btn" onClick={() => onOld(POSE_STAGES[0])}>자세 확인 열기</button></main>
  }
  return (
    <Editor
      key={`${stageId}/${opened}`}
      target={target}
      onBack={onLibrary}
      onStage={null}
      workspace
      character={{ ...slots, onRecutGuides: onRecut, onLost }}
      onRedoCuts={place.kind === 'motion' ? (frameIds) => onRedoCuts(place.stageId, frameIds) : undefined}
      onOpenStage={onOld}
    />
  )
}
