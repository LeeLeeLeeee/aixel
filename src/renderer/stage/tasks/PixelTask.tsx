import { skipCleanResult } from '../skipClean'
import { CharacterStageContext } from '../../workspace/assets/CharacterStage'
import type { CanvasBarProps } from '../../workspace/CanvasBar'
import { useCanvasStillPreview } from '../../workspace/CanvasPreview'
import { useContext, useEffect, useRef, useState } from 'react'
import type { CharacterTasksResult, CharacterTasksView, CharacterTaskTarget, CharacterTaskView, PixelConfirmNext, PixelTaskAction, PixelTaskView } from '../../../shared/characterTasks'
import { cleanCellSpans, type CleanupOverrides, type RunResult, type RunView } from '../../../shared/runs'
import type { StageView } from '../../../shared/stages'
import type { Mark } from '../Picture'
import { cleanupGaps, cleanupGroups, touchOnlyPicture } from '../stageModel'
import { checkKey, CleanupReviewCard, ZoomCard } from '../Cards'
import { canvasWords, isEnded, mapWords, paintWaitsFor, runFailureWords } from '../words'
import { useRunReview } from '../useRunReview'
import { onCut, runMergePaints } from '../runMerge'
import { useFinishedPictures } from '../../common/finish'
import { useImageSize, usePaintedPreview } from '../../common/images'
import { overlapCellKey } from '../../../shared/pixelMerge'
import { PixelChoices, usePixelCleanupMarks, type PixelCleanupFocus } from './PixelChoices'
import { PixelClash, PixelClashActions, pixelClashAction, usePixelClash, type PixelClashAction, type PixelClashView } from './PixelClash'
import { TaskPicture, useTaskDiff, type useTaskChecks, type useTaskCompare } from './TaskCompare'
import { UPSTREAM_AFTER, UPSTREAM_BEFORE, usePixelUpstream, type PixelUpstreamPick } from './PixelUpstream'
import { sideBySideWhy, StyleImagesColumn, useDesignRedrawView } from './DesignRedraw'

import { characterTaskGroups, designTabs } from '../../workspace/characterTabs'
import { pictureShortcutBlocked, WorkspaceFrame } from '../../workspace/WorkspaceFrame'
import type { CharacterNavigation, WorkspaceCheck, WorkspaceCommand, WorkspaceTask } from '../../workspace/contract'
import { BasisRefit } from './BasisRefit'
import './designWorkspace.css'
import { useDesignReference } from '../../common/DesignReference'
import { IconButton } from '../../common/IconButton'

const TOUCH = '04-touch'
const PIXEL = '02-pixel'
const CLEAN = '03-clean'

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

interface HeldPixel {
  pixel: PixelTaskView | null
  upstream: PixelUpstreamPick | null
}

/** The task's pixel view: the newest answer to one of its own actions, until the next read of the tasks arrives. */
function useHeldPixel(view: CharacterTasksView): [HeldPixel, (r: CharacterTasksResult) => void] {
  const [held, setHeld] = useState<{ base: CharacterTasksView; pixel: HeldPixel } | null>(null)
  const pixel = held && held.base === view ? held.pixel : { pixel: view.pixel, upstream: view.pixelUpstream }
  return [pixel, (r) => { if (r.ok) setHeld({ base: view, pixel: { pixel: r.view.pixel, upstream: r.view.pixelUpstream } }) }]
}

/**
 * Whether the pixel task can be prepared now (its local 정리 후보 worked out from the pixel draft), or why not.
 * The read never saves, so the screen asks for it once per pixel draft.
 */
export function pixelPrepareKey(task: Pick<CharacterTaskView, 'lockedWhy'>, pixel: PixelTaskView | null, pixelStage: StageView | undefined, upstream: PixelUpstreamPick | null = null): string | null {
  if (pixel || upstream || task.lockedWhy || !pixelStage) return null
  const hash = pixelStage.draft?.documentHash ?? pixelStage.versions.at(-1)?.documentHash
  return hash ?? null
}

export const FROM_DESIGN_WAITING = '받을지 정하지 않은 픽셀 실행 결과가 있습니다. 결과를 받거나 버린 뒤에 만들 수 있습니다.'

/**
 * fix5 (W2-01): 「디자인 N판으로 픽셀 원본 만들기」 for a confirmed design with no pixel draft yet, or null. A waiting
 * result of an earlier pixel run comes first (리뷰 1): the button stays and says why it is off.
 */
export function fromDesignButton(task: Pick<CharacterTaskView, 'fromDesign'>, pixel: PixelTaskView | null, upstream: PixelUpstreamPick | null,
  waiting: boolean): { version: number; lockedWhy: string | null } | null {
  if (!task.fromDesign || pixel || upstream) return null
  return { version: task.fromDesign, lockedWhy: waiting ? FROM_DESIGN_WAITING : null }
}

/**
 * 리뷰 5: the 시안 the pixel work comes from: the design version its pixel draft started from, or else the one its latest
 * pixel version was made from (a pixel work kept after a newer design 확정 stays with its own 시안). Falls back to the
 * latest design version.
 */
export function pixelWorkCandidate(stages: readonly Pick<StageView, 'def' | 'draft' | 'versions' | 'design'>[]): string | null {
  const design = stages.find(({ def }) => def.id === '01-design')?.design
  const pixel = stages.find(({ def }) => def.id === PIXEL)
  const started = pixel?.draft?.startedFrom
  const version = started?.stageId === '01-design' ? started.version
    : pixel?.versions.at(-1)?.inputs.find(({ stageId }) => stageId === '01-design')?.version
  const confirmed = design?.confirmed ?? []
  return (version === undefined ? null : confirmed.find((v) => v.version === version)?.candidateId) ?? confirmed.at(-1)?.candidateId ?? null
}

/** An AI run of 칠한 곳만 다시 요청 on 손질: its result as the same 겹친 칸 view the task's own changes use. */
export function runClash(result: ReturnType<typeof useRunReview>['result'], finalPreview: string | null): PixelClashView | null {
  if (!result) return null
  return {
    proposalHash: result.aiHash, draftHash: result.draftHash, beforePreview: finalPreview, afterPreview: result.afterPreview,
    overlaps: result.overlaps, blockedWhy: result.pixelClashBlockedWhy ?? null
  }
}

/**
 * 픽셀 손질 (시안 Pixel, PixelClash): 원본 ↔ 최종 작업본, 바꿀 칸 고르기와 AI 추천, 직접 칠하기, 겹친 칸 받기, 확정.
 * Every change goes through pixelTaskAction and comes back as a new pixel view; 확정 sends the task's confirmHash.
 */
export function PixelTask(p: {
  root: string
  assetId: string
  method: string
  task: CharacterTaskView
  view: CharacterTasksView
  run: RunView | null
  runs: readonly RunView[]
  stopped: RunView | null
  compare: ReturnType<typeof useTaskCompare>
  taskChecks: ReturnType<typeof useTaskChecks>
  busy: boolean
  setBusy: (busy: boolean) => void
  setMessage: (text: string | null) => void
  setPixelStartedAt: (startedAt: string | null) => void
  setFailed: (text: string | null) => void
  reload: () => void
  onEditor: (stageId: string, method: string) => void
  onClassic?: (stageId: string) => void
  onConfirmed?: (next: PixelConfirmNext) => void
  checks: React.ReactNode
  records: React.ReactNode
  versions?: CanvasBarProps['versions']
  workspace: {
    assetName: string
    onLibrary: () => void
    tasks: WorkspaceTask[]
    next: WorkspaceCommand | null
    cancel: WorkspaceCommand | null
    state: string
    note: string | null
    sendWhy?: string | null
  }
}): React.JSX.Element {
  const { root, assetId, task, view, run, compare, busy, setBusy, setMessage } = p
  const navigation = useContext(CharacterStageContext)
  const mapped = !!navigation?.map
  const target: CharacterTaskTarget = { root, assetId, taskId: 'pixel' }
  const [{ pixel, upstream }, hold] = useHeldPixel(view)
  const [actionError, setActionError] = useState<string | null>(null)
  const [adviceBusy, setAdviceBusy] = useState(false)
  const [adviceError, setAdviceError] = useState<string | null>(null)
  const [focus, setFocus] = useState<PixelCleanupFocus | null>(null)
  const [base, setBase] = useState<'current' | 'request'>('current')
  const [all, setAll] = useState(false)
  const [showCleanup, setShowCleanup] = useState(false)
  const [cleanRunId, setCleanRunId] = useState<string | null>(null)
  const [cleanPreview, setCleanPreview] = useState<RunResult | null>(null)
  const [adviceOpen, setAdviceOpen] = useState(0)
  const [checkSettings, setCheckSettings] = useState(0)
  const [checksOpen, setChecksOpen] = useState(false)
  const selectedCheck = p.taskChecks.selected
  // A saved check belongs to one drawing. The combined list may reuse its key for a different cell.
  const asset = navigation?.asset
  const inspectStage = checksOpen && asset?.checkFocus ? view.stages.find(s => s.def.id === asset.stageId) : null
  const [showFeatures, setShowFeatures] = useState(false)
  const [refit, setRefit] = useState<string | null>(null)

  // ── 준비: the read leaves view.pixel empty until the candidates are worked out for this pixel draft ──
  const pixelStage = view.stages.find(({ def }) => def.id === PIXEL)
  const prepareKey = pixelPrepareKey(task, pixel, pixelStage, upstream)
  const [prepare, setPrepare] = useState<{ key: string; error: string | null } | null>(null)
  const asked = useRef<string | null>(null)
  const runPrepare = (key: string): void => {
    asked.current = key
    setPrepare({ key, error: null })
    void window.aixelStages.pixelTaskAction(target, { kind: 'prepare' }).then((r) => {
      setPrepare({ key, error: r.ok ? null : r.error })
      if (r.ok) {
        hold(r)
        p.reload()
      }
    }, (e: unknown) => setPrepare({ key, error: errorText(e) }))
  }
  // Prepared views drop back to empty when the cleanup settings change while the pixel draft stays the same: forget the
  // asked draft once the view has candidates, so the same draft is prepared again.
  useEffect(() => {
    if (!prepareKey) {
      asked.current = null
      return
    }
    if (asked.current !== prepareKey) runPrepare(prepareKey)
  }, [prepareKey])

  const touchStage = view.stages.find(({ def }) => def.id === TOUCH)
  const touchDraft = touchStage?.draft ?? null
  const act = async (action: PixelTaskAction): Promise<boolean> => {
    const making = action.kind === 'fromDesign'
    if (making) p.setPixelStartedAt(new Date().toISOString())
    setBusy(true)
    try {
      const r = await window.aixelStages.pixelTaskAction(target, action)
      if (!r.ok) {
        setActionError(r.error)
        return false
      }
      setActionError(null)
      hold(r)
      if (r.message) setMessage(r.message)
      p.reload()
      return true
    } catch (e) {
      setActionError(errorText(e))
      return false
    } finally {
      if (making) p.setPixelStartedAt(null)
      setBusy(false)
    }
  }

  // ── 겹친 칸: a local change (후보, AI 추천) from the view, or a waiting AI run on 손질 from its result ──
  const touchRun = run && run.target.stageId === TOUCH && run.state === 'done' && run.decision === 'waiting' ? run : null
  const waitingRun = run && run.state === 'done' && run.decision === 'waiting' && !touchRun ? run : null
  const review = useRunReview(touchRun?.runId ?? null, pixel?.finalHash ?? '')
  const aiClash = touchRun ? runClash(review.result, pixel?.finalPreview ?? null) : null
  // 앞 판 선택 comes first: the 겹친 칸 were worked out on the old pixel picture.
  const clash = upstream || (mapped && waitingRun?.target.stageId === PIXEL) ? null : pixel?.clash ?? aiClash
  const clashPick = usePixelClash(clash, touchRun?.runId)
  // fix11 리뷰 2: a 손질 run's result picture is the 작업본 as accepting would leave it, the 겹친 칸 as picked (내 칠 유지
  // until one is changed).
  const runMerge = aiClash ? review.result?.merge : undefined
  const runPicture = usePaintedPreview(runMerge?.picture ?? null, review.result && runMerge
    ? runMergePaints(review.result, (cell) => all ? 'ai' : clashPick.choices.get(overlapCellKey(cell)) ?? 'mine', onCut(runMerge.frameId)) : [])
  const onClash = async (action: PixelClashAction, underlay = false): Promise<void> => {
    if (!aiClash || clash !== aiClash || !touchRun) {
      await act(action)
      return
    }
    setBusy(true)
    try {
      if (action.kind === 'discard') {
        const r = await window.aixelRuns.discardRun(touchRun.runId)
        setMessage(r.ok ? `실행 ${touchRun.number} 결과를 버렸습니다. 작업본은 그대로입니다.` : r.error)
      } else {
        const request = review.pixelAccept(action)
        if (!request) {
          review.reload()
          setMessage('결과나 작업본이 바뀌어 다시 읽었습니다. 겹친 칸을 다시 확인해 주세요.')
          return
        }
        const r = await window.aixelRuns.acceptRun(underlay ? { ...request, destination: 'underlay', picks: [] } : request)
        if (r.ok && underlay) {
          p.onEditor(TOUCH, p.method)
          return
        }
        setMessage(r.ok ? r.message ?? `실행 ${touchRun.number} 결과를 작업본에 넣었습니다.` : r.error)
      }
      p.reload()
    } catch (e) {
      setMessage(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const pick = usePixelUpstream(upstream, busy, (choice, sourceHash) => void act({ kind: 'upstream', choice, sourceHash }))
  const cleanRun = mapped && waitingRun?.target.stageId === CLEAN ? waitingRun : null
  const pastClean = mapped ? p.runs.filter((entry) => entry.target.stageId === CLEAN &&
    entry.worker.type === 'app' && entry.state === 'done' && entry.decision === 'accepted') : []
  const shownClean = cleanRun?.runId === cleanRunId ? cleanRun : pastClean.find(({ runId }) => runId === cleanRunId)
  const viewingClean = !!shownClean && !upstream && !clash
  const cleanDraftHash = view.stages.find(({ def }) => def.id === CLEAN)?.draft?.documentHash ?? ''
  const cleanReadOnly = shownClean?.decision === 'accepted'
  const cleanRead = useRunReview(viewingClean ? cleanRunId : null, cleanDraftHash, cleanReadOnly)
  const readClean = cleanRead.result?.runId === cleanRunId ? cleanRead.result : null
  const cleanResult = !viewingClean ? null
    : cleanPreview?.runId === cleanRunId && (cleanPreview.cleanupReview?.previewRevision ?? 0) > (readClean?.cleanupReview?.previewRevision ?? 0)
      ? cleanPreview : readClean
  const cleanReview = cleanResult?.cleanupReview
  const closeClean = (): void => {
    setCleanRunId(null)
    setCleanPreview(null)
    setActionError(null)
    setFocus(null)
  }
  const openClean = (entry: RunView): void => {
    setShowCleanup(false)
    setCleanRunId(entry.runId)
    setFocus(null)
    setActionError(null)
  }
  const pixelVersion = pixelStage?.versions.at(-1)?.version
  const requested = (cleanReview?.plan.source.inputs ?? cleanRun?.inputs)?.find(({ stageId }) => stageId === PIXEL)?.version
  const cleaning = p.runs.some((entry) => entry.target.stageId === CLEAN && (entry.state === 'running' || entry.state === 'queued'))
  const skipClean = async (): Promise<void> => {
    if (busy || cleaning || cleanReadOnly) return
    setBusy(true)
    try {
      const result = await skipCleanResult({ root, assetId, stageId: CLEAN }, cleanRun?.runId)
      if (!result.ok) return setActionError(result.error)
      closeClean()
      setShowCleanup(false)
      setMessage(`정리 ${result.stage.versions.at(-1)?.version}판 확정`)
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      p.reload()
      setBusy(false)
    }
  }
  const skipButton = mapped && pixelVersion && !cleanReadOnly ? <>
    <button type="button" className="ws-btn" disabled={busy || cleaning} onClick={() => void skipClean()}>정리 없이 넘기기</button>
    <span className="hint">
      {requested && requested < pixelVersion ? `요청 때 ${requested}판 → ` : ''}최신 픽셀 {pixelVersion}판을 정리 판으로 확정합니다.
      {cleanRun && ' 기다리는 정리 결과는 버립니다.'}
      {cleaning && ' 정리 실행 중'}
    </span>
  </> : null
  const updateClean = async (operation: 'accept' | 'discard' | CleanupOverrides): Promise<void> => {
    if (!cleanRun || cleanRun.runId !== cleanRunId || busy) return
    if (operation !== 'discard' && (!cleanResult || !cleanReview || cleanRead.reading)) return
    setBusy(true)
    setActionError(null)
    try {
      if (operation === 'discard') {
        const r = await window.aixelRuns.discardRun(cleanRun.runId)
        if (!r.ok) return setActionError(r.error)
        setMessage(`실행 ${cleanRun.number} 결과를 버렸습니다. 작업본은 그대로입니다.`)
      } else if (cleanResult && cleanReview) {
        const { runId, aiHash, draftHash } = cleanResult
        const { previewRevision } = cleanReview
        if (operation !== 'accept') {
          const r = await window.aixelRuns.previewCleanup({ runId, previewRevision, overrides: operation })
          if (r.ok) setCleanPreview(r.result)
          else setActionError(r.error)
          return
        }
        const r = await window.aixelRuns.acceptRun({ runId, aiHash, draftHash, picks: [], previewRevision, cleanupToTouch: true })
        if (!r.ok) return setActionError(r.error)
        setMessage(r.message ?? '정리 결과를 작업본에 받았습니다.')
      }
      closeClean()
      p.reload()
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  const cleanupMarks = usePixelCleanupMarks(cleanReview ?? pixel?.review ?? null,
    cleanResult?.beforePreview ?? pixel?.sourcePreview ?? null, clash || upstream ? null : focus)
  const sourceName = '원본 · 게임 크기로 바꾼 그대로'
  const touchOnly = upstream || clash ? null : touchOnlyPicture(task, view.stages)
  const requestPicture = aiClash ? review.result?.beforePreview : null
  const currentPicture = runMerge?.picture ?? clash?.beforePreview ?? null
  const touchVersions = touchStage?.versions
  const confirmed = mapped && pixelStage?.state !== 'upstream-changed' && !clash && !upstream && !viewingClean && !cleanRun && !showCleanup &&
    (task.confirmWhy === '이미 확정한 판입니다.' || (!touchDraft && !task.hasDraft)) &&
    (!run || (isEnded(run) && !(run.state === 'done' && run.decision === 'waiting')))
    ? touchVersions?.at(-1) : undefined
  const basis = confirmed ? navigation?.basis : undefined
  const basisChange = basis && confirmed ? view.basisChange : undefined
  const former = basisChange && touchVersions?.find(({ version }) => version === basisChange.previous)
  const [comparisonTarget, setComparisonTarget] = useState<string | null>(null)
  const original = !pixel && touchDraft && pixelStage?.draft
    ? { name: '픽셀 작업본', src: pixelStage.draft.preview }
    : { name: sourceName, src: touchOnly ? null : pixel?.sourcePreview ?? null }
  const automatic = former ? { name: `기준 그림 · ${former.version}판`, src: former.preview }
    : cleanResult ? { name: '정리 전', src: cleanResult.beforePreview }
    : base === 'request' && requestPicture ? { name: '요청 당시', src: requestPicture }
    : aiClash ? { name: '지금 작업본', src: currentPicture }
    : upstream ? { name: UPSTREAM_BEFORE, src: upstream.beforePreview }
    : clash ? { name: '내 작업본', src: clash.beforePreview } : original
  const current = inspectStage ? { name: inspectStage.def.label, src: inspectStage.draft?.preview ?? inspectStage.versions.at(-1)?.preview ?? null }
    : confirmed ? { name: `기준 그림 · ${confirmed.version}판`, src: confirmed.preview }
    : cleanResult ? { name: '정리 결과', src: cleanResult.afterPreview }
    : upstream ? { name: UPSTREAM_AFTER, src: upstream.afterPreview }
    : clash ? { name: aiClash ? (runMerge ? (all ? '모두 덮어쓴 뒤' : '고른 대로 받은 뒤') : `다시 요청한 결과 · 실행 ${touchRun?.number ?? ''}`) : '고친 후보를 넣은 그림', src: runMerge ? runPicture : clash.afterPreview }
      : touchOnly ?? (pixel || touchDraft ? { name: mapWords.base(), src: pixel?.finalPreview ?? touchDraft?.preview ?? null }
        : { name: '픽셀 작업본', src: pixelStage?.draft?.preview ?? null })

  // A result, a new upstream picture and a changed basis each have their own comparison pair.
  const targets = mapped && current.src && automatic === original && !inspectStage && !basisChange && !viewingClean
    ? [
      original,
      ...(pixelStage?.versions ?? []).map(v => ({ name: `픽셀 ${v.version}판`, src: v.preview })),
      ...(touchVersions ?? []).map(v => ({ name: `손질 ${v.version}판`, src: v.preview }))
    ].filter(picture => picture.src) : []
  const chosen = targets.find(picture => picture.name === comparisonTarget)
  const comparisonPicture = chosen ?? automatic
  const [left, right] = useFinishedPictures([comparisonPicture.src, current.src], compare.mode && chosen ? touchStage?.finish : null)
  const before = { name: comparisonPicture.name, src: left }
  const after = { name: current.name, src: right }
  const taskDiff = useTaskDiff(basisChange ? null : before.src, after.src)
  const diff = basisChange?.cells ?? taskDiff
  const afterName = compare.mode && chosen && diff ? `${after.name} · 다른 칸 ${diff.length.toLocaleString()}개` : after.name
  const compareVersion = former ? confirmed?.version : undefined
  useEffect(() => {
    if (compareVersion !== undefined) compare.setMode?.('wipe')
  }, [compareVersion])
  useEffect(() => {
    setBase('current')
    setAll(false)
    if (touchRun && compare.mode === null) compare.pick('wipe')
  }, [touchRun?.runId])
  const [reviewMarks, setReviewMarks] = useState(true)
  const still = useCanvasStillPreview(after.src,
    view.stages.find(({ def }) => def.id === '01-design')?.versions.at(-1)?.preview ?? null,
    view.stages.find(({ def }) => def.id === TOUCH)?.versions.at(-1)?.preview ?? null)
  const reference = useDesignReference({ root, assetId, stageId: TOUCH }, 'touch-workspace', true)
  const size = useImageSize(after.src)
  const featureBoxes: Mark[] = !upstream && !clash && size && reference.picture?.features
    ? reference.picture.features.map(({ id, box }, index) => ({
      key: `feature-${id}`, cell: { x: box.x * size.width, y: box.y * size.height },
      width: box.width * size.width, height: box.height * size.height, label: String(index + 1), strong: true
    })) : []

  const confirm = async (): Promise<void> => {
    if (!task.confirmHash || clash || upstream) return
    setBusy(true)
    try {
      const r = await window.aixelStages.confirmTask(target, { confirmHash: task.confirmHash })
      if (!r.ok) return p.setFailed(r.error)
      if (!mapped && r.pixelNext && p.onConfirmed) return p.onConfirmed(r.pixelNext)
      setShowCleanup(false)
      setFocus(null)
      p.setFailed(null)
      hold(r)
      setMessage(r.message ?? '픽셀 손질을 확정했습니다.')
      p.reload()
    } catch (e) {
      p.setFailed(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  // The 손질 작업본 is made by 준비: until then the editor would have nothing to open.
  const edit = async (): Promise<void> => {
    if (upstream || clash) return
    // fix9 리뷰 3: before the candidates are worked out (a run holds them back) the 손질 작업본 there opens as it is, as
    // the 손질 단계 화면's 「직접 고치기」 opens it.
    if (!pixel) {
      if (touchDraft) p.onEditor(TOUCH, p.method)
      return
    }
    if (await act({ kind: 'edit', finalHash: pixel.finalHash })) p.onEditor(TOUCH, p.method)
  }

  // fix5 (W2-01): a confirmed design with no pixel draft yet; the design task cannot hand it over again (같은 시안).
  const fromDesign = fromDesignButton(task, pixel, upstream, waitingRun !== null)
  const seeResult = !mapped && waitingRun && p.onClassic
    ? <button type="button" className={fromDesign ? 'btn btn-primary' : 'btn'} onClick={() => p.onClassic?.(waitingRun.target.stageId)}>결과 보기 · 단계 화면</button>
    : null
  const make = fromDesign ? (
    <>
      {fromDesign.lockedWhy ? seeResult : null}
      <button type="button" className={fromDesign.lockedWhy ? 'btn' : 'btn btn-primary'} disabled={busy || fromDesign.lockedWhy !== null}
        title={fromDesign.lockedWhy ?? undefined} onClick={() => void act({ kind: 'fromDesign' })}>디자인 {fromDesign.version}판으로 픽셀 원본 만들기</button>
    </>
  ) : null
  const toTouch = !mapped && touchOnly && p.onClassic
    ? <button type="button" className={make ? 'btn' : 'btn btn-primary'} onClick={() => p.onClassic?.(TOUCH)}>손질 단계 화면에서 이어 하기</button>
    : null
  // W74 t-dp 흠 3: while a run works, or its result waits (fix9 리뷰 5), the editor opens the 손질 작업본 that is there;
  // making one waits for the run. 처음부터 다시 keeps painting off until its result is handled (리뷰 2).
  const runOpen = run !== null && (!isEnded(run) || (run.state === 'done' && run.decision === 'waiting'))
  const editWaits = paintWaitsFor(run) ?? (pixel && runOpen && !touchDraft ? '직접 칠하기 · 실행 결과 처리 대기' : null)
  const buttons = upstream ? pick.buttons : make ? <>{make}{toTouch}</> : toTouch ?? (clash
    ? <PixelClashActions clash={clash} choices={clashPick.choices} busy={busy || review.reading} onAction={(a) => void onClash(a)} />
    : (
      <>
        <button type="button" className="btn btn-primary" disabled={busy || !task.confirmHash || !pixel} title={task.confirmWhy ?? undefined} onClick={() => void confirm()}>픽셀 손질 확정</button>
        <button type="button" className="btn" disabled={busy || !!task.lockedWhy || (!pixel && !touchDraft) || editWaits !== null}
          title={task.lockedWhy ?? editWaits ?? (pixel || touchDraft ? undefined : '손질 작업본 없음')}
          onClick={() => void edit()}>직접 칠하기 · 편집기 열기</button>
        {seeResult}
      </>
    ))
  const text = upstream ? pick.text : !clash ? null : clash.blockedWhy ?? (clash.overlaps.length
    ? `모두 받으면 겹친 픽셀 ${clash.overlaps.length.toLocaleString()}개를 덮습니다. 버리면 내 작업본을 유지합니다.`
    : clash === aiClash ? '받으면 바뀐 칸을 작업본에 넣습니다. 버리면 내 작업본을 유지합니다.'
    : '밑바탕으로 받으면 내 칠이 남습니다. 버리면 내 작업본을 유지합니다.')
  const preparing = prepareKey !== null && prepare?.key === prepareKey && prepare.error === null
  const prepareNote = touchOnly ? (
    <section className="card" aria-label="후보 준비">
      <p className="hint" role="status">
        픽셀 원본 없음 · 손질 단계에서 직접 칠하기 가능
      </p>
    </section>
  ) : !pixel && !upstream ? (
    <section className="card" aria-label="후보 준비">
      <p className="hint" role="status">{fromDesign?.lockedWhy
        ? fromDesign.lockedWhy
        : task.lockedWhy ?? (prepare?.error ? `바꿀 만한 칸을 찾지 못했습니다. ${prepare.error}` : preparing ? '정리 후보 찾는 중' : '픽셀 원본 대기')}</p>
      {prepare?.error && prepareKey ? <button type="button" className="btn" onClick={() => runPrepare(prepareKey)}>다시 찾기</button> : null}
    </section>
  ) : null

  // W79 (SideBySide): the 대표 그림 of the 화풍 판 the 시안 of this pixel work was asked with, beside the work picture. The
  // picture keeps its place whether the column is shown or not.
  const styles = useDesignRedrawView(root, assetId)
  const workCandidate = pixelWorkCandidate(view.stages)
  const workRecord = workCandidate ? styles.view?.candidates[workCandidate] ?? null : null
  const workStyle = workRecord?.style ?? null
  const [sideBySide, setSideBySide] = useState(false)
  const showStyle = sideBySide && !!workStyle && !workStyle.missing
  const cleanup = pixel && !clash && !upstream ? (
          <PixelChoices pixel={pixel} focus={focus} onFocus={setFocus} busy={busy}
            onAction={(a) => void act(a)} adviceBusy={adviceBusy} adviceOpen={adviceOpen} adviceError={adviceError}
            onAdvice={(request) => {
              setAdviceBusy(true)
              void window.aixelStages.requestCleanupAdvice(target, request).then((r) => {
                setAdviceError(r.ok ? null : r.error)
                if (r.ok) {
                  hold(r)
                  p.reload()
                }
              }, (e: unknown) => setAdviceError(errorText(e))).finally(() => setAdviceBusy(false))
            }} />
        ) : null

  const command = (label: string, run: () => void, disabledWhy?: string | null): WorkspaceCommand => ({ id: label, label, run, disabledWhy, pending: busy })
  const idle = () => undefined
  const runPanel = mapped && clash && clash === aiClash
  const remaining = runPanel ? clash.overlaps.length - clashPick.choices.size : 0
  const canTrace = runPanel && review.result?.canTakeUnderlay && !review.error &&
    !review.result.rig?.blocked && (review.result.finish?.takeable ?? true)
  const clashCommand = (label: string, selection: typeof clashPick.choices | 'ai' | 'discard'): WorkspaceCommand => {
    const missing = remaining > 0 && typeof selection !== 'string'
    const disabledWhy = busy || review.reading ? '결과를 읽는 중' : selection === 'discard' ? null
      : clash?.blockedWhy ?? (missing ? `겹친 칸 ${remaining}개 선택 필요` : null)
    return { id: label, label, pending: busy || review.reading || missing, disabledWhy, run: () => {
      if (!clash || disabledWhy) return
      const action = pixelClashAction(clash, selection)
      if (action) void onClash(action)
    } }
  }
  const editCommand = command('직접 칠하기', () => void edit(),
    busy ? '작업 중' : upstream ? '앞 판을 먼저 골라 주세요' : clash ? '겹친 칸을 먼저 골라 주세요'
      : task.lockedWhy ?? editWaits ?? (pixel || touchDraft ? null : '손질 작업본 없음'))
  const confirmCommand = command('픽셀 손질 확정', () => void confirm(),
    busy ? '작업 중' : task.confirmWhy ?? (!task.confirmHash || !pixel ? '확정할 손질 그림 없음' : null))
  const sendWhy = basis?.next.id === 'stand' ? '서 있기 그림을 먼저 확정해 주세요.' : p.workspace.sendWhy
  const send = basis ? { ...basis.send, disabledWhy: sendWhy, pending: !!sendWhy } : null
  const sourceHash = view.pose?.upstream?.sourceHash
  const basisNext = basis?.next.id === 'send' ? send : basis?.next
  const refitCommand = sourceHash ? command('몸 다시 맞추기', () => setRefit(sourceHash)) : null
  const basisSecondary: NonNullable<CharacterNavigation['todo']>['secondary'] = !basis || !send ? []
    : basis.next.id === 'blocks' ? [basis.plan, refitCommand ?? send]
      : basis.next.id === 'send' ? refitCommand ? [refitCommand] : []
        : refitCommand ? [refitCommand, send] : [send]
  const recommendation = basis?.next.id === 'blocks' ? { label: '모형', reason: '동작 그림이 몸 비율과 바닥선을 지킵니다.' } : undefined
  // Preparation adds final checks and already carries the blocking source rows.
  const source = pixelStage?.checks?.checks ?? []
  const finalReport = pixel?.checks
  const report = inspectStage ? inspectStage.checks : upstream || clash ? null : !finalReport ? p.taskChecks.report : {
    ...finalReport, checks: [
      ...source.filter(check => !finalReport.checks.some(row => row.id === 'pixel-' + check.id || checkKey(row) === checkKey(check))),
      ...finalReport.checks
    ]
  }
  const checks: WorkspaceCheck[] = report?.checks.filter((check) => !check.ok).map((check) => ({
    id: checkKey(check), level: check.level === 'block' ? 'block' : 'warn', label: check.label,
    text: check.text, where: check.amount,
    spot: check.cells.length ? { cells: check.cells, frameId: check.frameId ?? undefined } : undefined
  })) ?? []
  const selectCheck = (check: WorkspaceCheck): void => {
    setReviewMarks(true)
    p.taskChecks.select(check.id)
    setFocus(null)
  }
  const located = checks.filter((check) => check.spot)
  useEffect(() => {
    if (!mapped || !located.length) return
    const key = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'n' || event.metaKey || event.ctrlKey || event.altKey || pictureShortcutBlocked(event)) return
      event.preventDefault()
      selectCheck(located[(located.findIndex(({ id }) => id === selectedCheck) + 1) % located.length])
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [mapped, located, selectedCheck])
  const selected = checks.find(({ id }) => id === selectedCheck)
  const cells = selected?.spot?.cells
  const checkMarks: Mark[] = cells?.length
    ? [{ key: 'selected-check', cell: cells[0], label: null, spans: cleanCellSpans(cells), strong: true, location: true }]
    : p.taskChecks.marks
  const marks = inspectStage ? (reviewMarks ? checkMarks : []) : upstream ? [] : clash ? (reviewMarks || !mapped ? clashPick.marks : [])
    : [...cleanupMarks, ...(!viewingClean && (!mapped || reviewMarks) ? checkMarks : [])]
  const block = mapped && checks.find(({ level }) => level === 'block')
  const inspect = mapped ? navigation.asset?.inspect : undefined
  const changedInput = !upstream && !runOpen && !clash && inspect && view.stages.find(({ def, state, upstream }) =>
    (def.id === PIXEL || def.id === CLEAN || def.id === TOUCH) && state === 'upstream-changed' && upstream.some(item => !item.asset))
  const retry = inspect && !upstream && !clash && !changedInput && !viewingClean && !runOpen ? p.stopped : null
  const resultStage = waitingRun?.target.stageId ?? (touchRun && review.error ? TOUCH : null)
  const takeLabel = all ? '모두 받기' : clash?.overlaps.length ? '고른 대로 받기'
    : clash === aiClash ? '받기' : '밑바탕으로 받기'
  const next = mapped && p.workspace.cancel ? { ...p.workspace.cancel, id: 'stop', label: mapWords.stop }
    : changedInput && inspect ? command('앞 판 바뀜', () => inspect(changedInput.def.id, TOUCH))
    : basisNext ?? (clash ? clashCommand(takeLabel, all ? 'ai' : clashPick.choices)
    : upstream ? mapped ? pick.primary : null
      : viewingClean
        ? cleanReadOnly ? command('손질로 돌아가기', closeClean)
          : command('받기 · 손질로', () => void updateClean('accept'), cleanReview && !cleanRead.reading ? null : '정리 결과 대기')
        : cleanRun ? command('정리 결과 보기', () => openClean(cleanRun))
          : resultStage && inspect ? command('결과 보기', () => inspect(resultStage, TOUCH))
        : fromDesign && (mapped || !waitingRun) ? command(`디자인 ${fromDesign.version}판으로 픽셀 원본 만들기`, () => void act({ kind: 'fromDesign' }),
          busy ? '원본 만드는 중' : fromDesign.lockedWhy)
          : touchOnly || waitingRun ? inspect && touchOnly ? command('손질 이어 하기', () => inspect(TOUCH, TOUCH)) : null
            : block ? { ...confirmCommand, disabledWhy: block.text ?? block.label }
              : p.workspace.next ?? (task.confirmHash ? confirmCommand : editCommand))
  const openCleanup = (settings: boolean): void => {
    setShowCleanup(true)
    if (settings) setAdviceOpen((n) => n + 1)
  }
  const cleanupCommand: WorkspaceCommand = {
    ...command('정리 후보', () => openCleanup(false)),
    aiOptions: <>
      <button type="button" className="ws-btn" onClick={(event) => { event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover(); openCleanup(false) }}>후보 열기</button>
      <button type="button" className="ws-btn" onClick={(event) => { event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover(); openCleanup(true) }}>AI 추천 설정</button>
    </>
  }
  const secondary: NonNullable<CharacterNavigation['todo']>['secondary'] = basis ? basisSecondary : upstream ? pick.secondary
    : cleanRun || viewingClean ? []
      : cleanup ? [cleanupCommand]
      : prepare?.error && prepareKey ? [command('다시 찾기', () => runPrepare(prepareKey))] : navigation?.todo?.secondary
  const panel = clash ? <><PixelClash clash={clash} explicit={!!runPanel} busy={busy || all} {...clashPick} />
    {!runMerge && !runPanel ? <PixelClashActions clash={clash} choices={clashPick.choices} busy={busy || review.reading} onAction={(a) => void onClash(a)} /> : null}</>
    : !mapped && (upstream || toTouch || waitingRun) ? <div className="dw-side">{buttons}{prepareNote}</div>
      : !mapped && showCleanup ? <>{prepareNote}{cleanup}</> : null
  const pickBase = (value: 'current' | 'request'): void => {
    setBase(value)
    if (compare.mode === null) compare.setMode?.('wipe')
  }
  return (
    <div className="dw" data-workspace-touch="">
      <WorkspaceFrame root={root} primaryShortcut
        {...mapped && navigation && { map: navigation.map, goal: navigation.goal, todo: navigation.todo && { ...navigation.todo, secondary, recommendation } }} crumbs={[{ label: '라이브러리', onClick: p.workspace.onLibrary }, { label: p.workspace.assetName }]}
        task="그림 만들기" tasks={pixelTabs(p.workspace.tasks, root, assetId)} next={next} state={basis && confirmed ? `확정 ${confirmed.version}판${basisChange ? ` · ${basisChange.previous}판보다 ${basisChange.cells.length.toLocaleString()}픽셀 바뀜` : ''}`
          : clash ? '결과 받기 대기' : p.workspace.state}
        showCanvasBackground
        viewMenu={!mapped && p.onClassic ? [command('단계 화면', () => p.onClassic?.(TOUCH))] : undefined}
        canvasBar={{ controls: retry && inspect
          ? <button className="ws-btn" type="button" disabled={busy} onClick={() => inspect(retry.target.stageId, TOUCH)}>다시 요청</button>
          : inspect && !upstream && !clash && !changedInput && !viewingClean && !runOpen
          ? <>
            {mapped && pixelStage?.versions.length ? <button className="ws-btn" type="button" disabled={busy} onClick={() => inspect(PIXEL, TOUCH)}>픽셀 다시 계산</button> : null}
            {touchDraft || touchVersions?.length ? <button className="ws-btn" type="button" disabled={busy} onClick={() => inspect(TOUCH, TOUCH)}>손질 다시 요청</button> : null}
          </> : undefined,
          versions: p.versions && { ...p.versions, items: [
          ...p.versions.items,
          ...(cleanRun ? [cleanRun, ...pastClean] : pastClean).map((entry) =>
            command(`실행 ${entry.number} 정리 결과 보기`, () => openClean(entry)))
        ] }, comparison: {
          mode: compare.mode, setMode: (mode) => compare.setMode?.(mode), shortcut: true, available: !!before.src && !!after.src,
          diff: diff && !basisChange && !cleanResult && !upstream && !clash
            ? { count: diff.length, on: compare.diff, toggle: compare.toggleDiff } : undefined,
          target: requestPicture && base === 'request' ? '요청 당시' : aiClash && before.src ? canvasWords.beforeReview : before.src ? before.name : canvasWords.noTarget,
          targets: requestPicture ? [command(canvasWords.beforeReview, () => pickBase('current')), command('요청 당시', () => pickBase('request'))]
            : targets.map(({ name }) => ({
              ...command(name, () => {
                setComparisonTarget(name === original.name ? null : name)
                if (compare.mode === null) compare.setMode?.('wipe')
              }), on: name === before.name
            })),
          options: before.src && after.src ? <select className="ws-btn" aria-label="다른 비교 방식" value={compare.mode ?? ''}
            onChange={(event) => {
              if (event.target.value === 'split' || event.target.value === '1x') compare.setMode?.(event.target.value)
            }}>
            <option value="">다른 비교 방식</option><option value="split">나란히</option><option value="1x">1배 나란히</option>
          </select> : undefined
        }, displays: [...((clash ? clashPick.marks : checkMarks).length && !viewingClean ? [{ id: 'marks', label: canvasWords.review, on: reviewMarks,
          run: () => setReviewMarks(!reviewMarks) }] : []),
          ...(mapped ? [{ id: 'features', label: canvasWords.features, on: showFeatures && !!featureBoxes.length,
            disabledWhy: featureBoxes.length ? null : reference.picture?.featuresUnavailable ?? reference.status ?? '특징 기록 없음',
            run: () => setShowFeatures(!showFeatures) }] : [])], preview: still.choice }}
        bar={(clash || !mapped) ? <>
          {!mapped && <select className="ws-btn" aria-label="비교 방식" value={compare.mode ?? ''} disabled={!before.src || !after.src}
            onChange={(event) => {
              const mode = event.currentTarget.value
              if (mode === 'wipe' || mode === 'overlay' || mode === 'split' || mode === '1x') compare.pick(mode)
              else if (compare.mode) compare.pick(compare.mode)
            }}>
            <option value="">비교 끔</option><option value="wipe">밀어 보기</option><option value="overlay">겹쳐 보기</option>
            <option value="split">나란히</option><option value="1x">1배 나란히</option>
          </select>}
          {!mapped && requestPicture ? <select className="ws-btn" aria-label="비교 기준" value={base}
            onChange={(event) => pickBase(event.currentTarget.value === 'request' ? 'request' : 'current')}>
            <option value="current">지금 작업본</option><option value="request">요청 당시</option>
          </select> : null}
          {runMerge && clash?.overlaps.length ? <select className="ws-btn" aria-label="받은 뒤 그림" value={all ? 'all' : 'picks'}
            onChange={(event) => setAll(event.currentTarget.value === 'all')}>
            <option value="picks">고른 대로 받은 뒤</option><option value="all">모두 덮어쓴 뒤</option>
          </select> : null}
          {canTrace && <button type="button" className="ws-btn" disabled={busy || review.reading}
            onClick={() => void onClash({ kind: 'accept', proposalHash: clash.proposalHash, draftHash: clash.draftHash, picks: [] }, true)}>밑바탕으로 받기</button>}
          {clash && (runMerge || runPanel) ? <button type="button" className="ws-btn" disabled={busy} onClick={clashCommand('버리기', 'discard').run}>결과 버리기</button> : null}
          {!mapped && p.workspace.cancel ? <button type="button" className="ws-btn" disabled={!!p.workspace.cancel.disabledWhy}
            onClick={p.workspace.cancel.run}>{p.workspace.cancel.label}</button> : null}
        </> : undefined}
        tools={<>
          <IconButton icon="brush" label="직접 칠하기" tip="right" disabledWhy={editCommand.disabledWhy} onClick={editCommand.run} />
          {cleanup && (basis || !mapped) ? <IconButton icon="wand" label="정리 후보" tip="right" toggle={showCleanup} onClick={() => setShowCleanup(!showCleanup)} /> : null}
          <IconButton icon="side" label="대표 그림과 나란히" tip="right" toggle={sideBySide && !sideBySideWhy(workStyle, workRecord?.styleUnreadable ?? false)}
            disabledWhy={sideBySideWhy(workStyle, workRecord?.styleUnreadable ?? false)} onClick={() => setSideBySide(!sideBySide)} />
        </>}
        canvas={<div className="ws-canvas-area dw-touch-canvas"><TaskPicture compare={basisChange ? { ...compare, diff: true } : compare} before={before.src} after={after.src}
          beforeName={before.name} afterName={afterName} diff={diff} marks={[...marks, ...(showFeatures && !viewingClean ? featureBoxes : [])]} />
          {mapped && still.picture}
          {mapped && prepareNote}
          {runPanel && <section className="dw-cleanup-review" aria-label="손질 결과 검토">{panel}</section>}
          {viewingClean && shownClean ? <section className="dw-cleanup-review" aria-label="정리 결과 검토">
            <div className="run-actions">
              <button type="button" className="ws-btn" data-ws-menu onClick={() => setCheckSettings((n) => n + 1)}>검사 설정</button>
              {!cleanReadOnly && <>
                <button type="button" className="ws-btn" onClick={closeClean}>손질로 돌아가기</button>
                <button type="button" className="ws-btn" disabled={busy} onClick={() => void updateClean('discard')}>결과 버리기</button>
              </>}
              {skipButton}
              {inspect && !cleanReadOnly && <button type="button" className="ws-btn" disabled={busy}
                onClick={() => inspect(CLEAN, TOUCH)}>정리 다시 계산</button>}
            </div>
            {cleanReview ? <CleanupReviewCard key={shownClean.runId} review={cleanReview} groups={cleanupGroups(cleanReview.plan)}
              gaps={cleanupGaps(cleanReview.plan)} focus={focus?.kind === 'changed' ? null : focus}
              busy={busy || cleanRead.reading || cleanReadOnly} error={actionError} onFocus={setFocus}
              onPreview={(overrides) => void updateClean(overrides)} />
              : cleanRead.error ? <button type="button" className="ws-btn" onClick={cleanRead.reload}>결과 다시 읽기</button>
                : <p className="hint" role="status">{cleanRead.reading ? '정리 결과 읽는 중' : cleanReadOnly ? '이 실행의 정리 후보 기록이 없습니다.' : '정리 다시 계산에서 이 결과를 확인할 수 있습니다.'}</p>}
          </section> : null}
          {mapped && !viewingClean && showCleanup && cleanup ? <section className="dw-cleanup-review" aria-label="정리 후보 검토">
            <div className="run-actions">
              <button type="button" className="ws-btn" data-ws-menu onClick={() => setCheckSettings((n) => n + 1)}>검사 설정</button>
              {skipButton}
              {inspect && !runOpen && !changedInput && <button type="button" className="ws-btn" disabled={busy}
                onClick={() => inspect(CLEAN, TOUCH)}>정리 다시 계산</button>}
              <button type="button" className="ws-btn" onClick={() => { setShowCleanup(false); setFocus(null) }}>손질로 돌아가기</button>
            </div>
            {cleanup}
          </section> : null}</div>}
        side={runPanel ? null : panel || (showStyle ? <StyleImagesColumn style={workStyle} on /> : null)} palette={null}
        checkStageId={inspectStage?.def.id ?? (finalReport ? TOUCH : undefined)} onChecksOpen={setChecksOpen}
        checks={checks} selectedCheck={selectedCheck} onCheck={selectCheck} openCheckSettings={checkSettings} checked={!!report}
        report={report} recheck={p.taskChecks.recheck} checkZoom={selected && cells?.length
          ? <ZoomCard title={`${selected.label} (${cells[0].x}, ${cells[0].y})`} text={selected.where} src={after.src} cell={cells[0]} emptyWithoutCell />
          : p.taskChecks.zoom} checkDetail={p.checks} history={p.records}
        undo={command('되돌리기', idle, '편집기에서 되돌리기')} redo={command('다시 하기', idle, '편집기에서 다시 하기')}
        note={actionError ?? cleanRead.error ?? review.error ?? (retry ? runFailureWords(retry).reason : text ?? p.workspace.note)}
        info={workStyle?.name ?? ''}>
        {refit && basis && <BasisRefit root={root} assetId={assetId} sourceHash={refit} close={() => setRefit(null)} onAccepted={() => {
          setRefit(null)
          p.reload()
          basis.refit()
        }} />}
      </WorkspaceFrame>
    </div>
  )
}

/** 픽셀 손질 screen's tabs: the design steps are behind it (open the design screen), 손질 is here, 자세 is ahead. */
function pixelTabs(tasks: WorkspaceTask[], root: string, assetId: string) {
  const of = (id: string) => {
    const task = tasks.find((t) => t.id === id)
    if (!task) return undefined
    const { id: _id, label: _label, ...rest } = task
    return rest
  }
  const design = of('design')
  return characterTaskGroups({
    ...designTabs(design, root, assetId, design?.status || '끝'),
    touch: of('pixel'), pose: of('pose'), motion: of('motion'), send: of('send')
  })
}
