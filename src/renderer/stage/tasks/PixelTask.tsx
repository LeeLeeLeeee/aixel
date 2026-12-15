import { useEffect, useRef, useState } from 'react'
import type { CharacterTasksResult, CharacterTasksView, CharacterTaskTarget, CharacterTaskView, PixelTaskAction, PixelTaskView } from '../../../shared/characterTasks'
import type { RunView } from '../../../shared/runs'
import type { StageView } from '../../../shared/stages'
import type { Mark } from '../Picture'
import { touchOnlyPicture } from '../stageModel'
import { isEnded, paintWaitsFor } from '../words'
import { useRunReview } from '../useRunReview'
import { onCut, runMergePaints } from '../runMerge'
import { usePaintedPreview } from '../../common/images'
import { overlapCellKey } from '../../../shared/pixelMerge'
import { PixelChoices, usePixelCleanupMarks, type PixelCleanupFocus } from './PixelChoices'
import { PixelClash, PixelClashActions, usePixelClash, type PixelClashAction, type PixelClashView } from './PixelClash'
import { taskCompareLine, TaskCompareBar, TaskPicture, useTaskDiff, type useTaskCompare } from './TaskCompare'
import { UPSTREAM_AFTER, UPSTREAM_BEFORE, usePixelUpstream, type PixelUpstreamPick } from './PixelUpstream'
import { SideBySideToggle, StyleImagesColumn, useDesignRedrawView } from './DesignRedraw'

const TOUCH = '04-touch'
const PIXEL = '02-pixel'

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
  compare: ReturnType<typeof useTaskCompare>
  checkMarks: Mark[]
  busy: boolean
  setBusy: (busy: boolean) => void
  setMessage: (text: string | null) => void
  setPixelStartedAt: (startedAt: string | null) => void
  setFailed: (text: string | null) => void
  reload: () => void
  onEditor: (stageId: string, method: string) => void
  onClassic?: (stageId: string) => void
  head: React.ReactNode
  checks: React.ReactNode
  records: React.ReactNode
  side: React.ReactNode
  action: (buttons: React.ReactNode, text: string | null) => React.ReactNode
}): React.JSX.Element {
  const { root, assetId, task, view, run, compare, busy, setBusy, setMessage } = p
  const target: CharacterTaskTarget = { root, assetId, taskId: 'pixel' }
  const [{ pixel, upstream }, hold] = useHeldPixel(view)
  const [actionError, setActionError] = useState<string | null>(null)
  const [adviceBusy, setAdviceBusy] = useState(false)
  const [adviceError, setAdviceError] = useState<string | null>(null)
  const [focus, setFocus] = useState<PixelCleanupFocus | null>(null)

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

  const touchDraft = view.stages.find(({ def }) => def.id === TOUCH)?.draft ?? null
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
  const review = useRunReview(touchRun?.runId ?? null, pixel?.finalHash ?? '')
  const aiClash = touchRun ? runClash(review.result, pixel?.finalPreview ?? null) : null
  // 앞 판 선택 comes first: the 겹친 칸 were worked out on the old pixel picture.
  const clash = upstream ? null : pixel?.clash ?? aiClash
  const clashPick = usePixelClash(clash, touchRun?.runId)
  // fix11 리뷰 2: a 손질 run's result picture is the 작업본 as accepting would leave it, the 겹친 칸 as picked (내 칠 유지
  // until one is changed).
  const runMerge = aiClash ? review.result?.merge : undefined
  const runPicture = usePaintedPreview(runMerge?.picture ?? null, review.result && runMerge
    ? runMergePaints(review.result, (cell) => clashPick.choices.get(overlapCellKey(cell)) ?? 'mine', onCut(runMerge.frameId)) : [])
  const onClash = async (action: PixelClashAction): Promise<void> => {
    if (!aiClash || !touchRun) {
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
        const r = await window.aixelRuns.acceptRun(request)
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
  const cleanupMarks = usePixelCleanupMarks(pixel, clash || upstream ? null : focus)
  const sourceName = '원본 · 게임 크기로 바꾼 그대로'
  const touchOnly = upstream || clash ? null : touchOnlyPicture(task, view.stages)
  const before = upstream ? { name: UPSTREAM_BEFORE, src: upstream.beforePreview }
    : clash ? { name: '내 작업본', src: clash.beforePreview } : { name: sourceName, src: touchOnly ? null : pixel?.sourcePreview ?? null }
  const after = upstream ? { name: UPSTREAM_AFTER, src: upstream.afterPreview }
    : clash ? { name: aiClash ? `다시 요청한 결과 · 실행 ${touchRun?.number ?? ''}` : '고친 후보를 넣은 그림', src: runMerge ? runPicture : clash.afterPreview }
      : touchOnly ?? { name: '최종 작업본', src: pixel?.finalPreview ?? null }
  const diff = useTaskDiff(before.src, after.src)
  const marks = upstream ? [] : clash ? clashPick.marks : [...cleanupMarks, ...p.checkMarks]

  const confirm = async (): Promise<void> => {
    if (!task.confirmHash || clash || upstream) return
    setBusy(true)
    try {
      const r = await window.aixelStages.confirmTask(target, { confirmHash: task.confirmHash })
      if (!r.ok) return p.setFailed(r.error)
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
    // fix9 리뷰 3: before the candidates are worked out (a run holds them back) the 손질 작업본 there opens as it is, as
    // the 손질 단계 화면's 「직접 고치기」 opens it.
    if (!pixel) {
      if (touchDraft) p.onEditor(TOUCH, p.method)
      return
    }
    if (await act({ kind: 'edit', finalHash: pixel.finalHash })) p.onEditor(TOUCH, p.method)
  }

  // fix5 (W2-01): a confirmed design with no pixel draft yet; the design task cannot hand it over again (같은 시안).
  const waitingRun = run && run.state === 'done' && run.decision === 'waiting' && !touchRun ? run : null
  const fromDesign = fromDesignButton(task, pixel, upstream, waitingRun !== null)
  const seeResult = waitingRun && p.onClassic
    ? <button type="button" className={fromDesign ? 'btn btn-primary' : 'btn'} onClick={() => p.onClassic?.(waitingRun.target.stageId)}>결과 보기 · 단계 화면</button>
    : null
  const make = fromDesign ? (
    <>
      {fromDesign.lockedWhy ? seeResult : null}
      <button type="button" className={fromDesign.lockedWhy ? 'btn' : 'btn btn-primary'} disabled={busy || fromDesign.lockedWhy !== null}
        title={fromDesign.lockedWhy ?? undefined} onClick={() => void act({ kind: 'fromDesign' })}>디자인 {fromDesign.version}판으로 픽셀 원본 만들기</button>
    </>
  ) : null
  const toTouch = touchOnly && p.onClassic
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
  return (
    <div className="task-body">
      <main className="task-main">
        <div className="redraw-head-row">
          <div className="redraw-head-main">{p.head}</div>
          <SideBySideToggle style={workStyle} on={sideBySide} setOn={setSideBySide} unreadable={workRecord?.styleUnreadable ?? false} />
        </div>
        <div className="redraw-pixel-row">
          <div className="task-picture">
            <TaskPicture compare={compare} before={before.src} after={after.src} beforeName={before.name} afterName={after.name} diff={diff} marks={marks} />
          </div>
          {/* Its place is kept even before the 판 is read or with no 화풍, so the picture never moves. */}
          <StyleImagesColumn style={workStyle} on={showStyle} />
        </div>
        <TaskCompareBar compare={compare} missing={before.src && after.src ? null : '비교할 그림 없음'}
          line={before.src && after.src ? taskCompareLine(compare.mode, before.name, after.name, diff?.length ?? null) : '비교할 그림 없음'} />
        {p.checks}
        {p.records}
      </main>
      <aside className="task-side">
        {p.action(buttons, text)}
        {editWaits && !upstream && !clash ? <p className="hint">{editWaits}</p> : null}
        {actionError ? <p className="hint hint-warn" role="alert">{actionError}</p> : null}
        {review.error ? <p className="hint hint-warn" role="alert">{review.error}</p> : null}
        {prepareNote}
        {clash ? <PixelClash clash={clash} busy={busy} {...clashPick} /> : null}
        {pixel && !clash && !upstream ? (
          <PixelChoices pixel={pixel} focus={focus} onFocus={setFocus} busy={busy}
            onAction={(a) => void act(a)} adviceBusy={adviceBusy} adviceError={adviceError}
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
        ) : null}
        {p.side}
      </aside>
    </div>
  )
}
