import { useEffect, useRef, useState } from 'react'
import type { CharacterTaskView, DesignPreview } from '../../../shared/characterTasks'
import type { PixelLogicalSize, RunTask, RunView } from '../../../shared/runs'
import type { StageTarget, StageView } from '../../../shared/stages'
import type { PixelizationDraftMethod, PixelizationTargetSize } from '../../../shared/styles'
import { RunChoiceFields, saveTool, useRunChoice } from '../../common/RunChoice'
import { DesignBatchCard, RedoCard, StartCard } from '../Cards'
import { usePixelGridPick } from '../PixelGridPick'
import { StateChip } from '../StateChip'
import { wordRo } from '../../../shared/korean'
import { timesText } from '../../../shared/bodySize'
import { taskCompareLine, TaskCompareBar, TaskPicture, useTaskCompare, useTaskDiff } from './TaskCompare'
import { designBatch, firstTask, isEnded, josa, redoBlock, redoTask, scopeText, stageRun, workerFor, workerLabel, type RedoForm } from '../words'
import { fitShares, styleWord, UNREADABLE_STYLE } from './DesignRedraw'
import { targetWords } from './DesignPixelize'
import { useDesignImprove } from './DesignImprove'
import { DesignWorkspace, type DesignWorkspaceProps } from './DesignWorkspace'

/** W79 「새 판으로 다시」 · 「다른 화풍 고르기」: the 시안 request to send once 디자인 고르기 opens (per asset). */
export const RESTART_DESIGN_KEY = (assetId: string): string => `aixel.restartDesign.${assetId}`

/**
 * One 시안's 게임 크기 미리보기: asked, answered, or failed. `token` drops an answer to an older ask; `size` is the 그림 칸
 * 크기 it was asked with ('' for the automatic one).
 */
export type PreviewEntry = { token: number; size: string } & (
  | { state: 'busy'; since: number }
  | { state: 'done'; view: DesignPreview }
  | { state: 'failed'; error: string })

export const sizeKeyOf = (size: PixelLogicalSize | undefined): string => size ? `${size.width}×${size.height}` : ''

/** The order 시안 are previewed in: the picked one first, then the rest as listed. */
export function previewOrder(ids: readonly string[], picked: string | null): string[] {
  return picked && ids.includes(picked) ? [picked, ...ids.filter((id) => id !== picked)] : [...ids]
}

/** Whether the picked 시안 can be confirmed now, or why not: its preview must be for the 그림 칸 크기 picked now (리뷰 6). */
export function designConfirmWhy(picked: string | null, entry: PreviewEntry | undefined, confirmHash: string | null, sizeKey = ''): string | null {
  if (!picked) return '고른 시안 없음'
  if (!confirmHash) return null
  if (!entry || entry.state === 'busy' || entry.size !== sizeKey) return '고른 시안 · 게임 크기 계산 중'
  if (entry.state === 'failed') return '고른 시안 · 게임 크기 계산 실패'
  return null
}

type ComparePicture = { name: string; src: string | null }

/**
 * W74 wfix 14 (W2-06): the confirmed 디자인 판 against the 시안 picked now, both at game size. 리뷰 1: the confirmed one
 * is `baseline`, worked out at the 그림 칸 크기 it was confirmed with (what 픽셀 손질 got), not the 시안 list's own.
 * The confirmed one is below, the picked one on top. Null with nothing confirmed; `after` null and `missing` saying
 * why while there is no pair yet; `sizeNote` when the two game sizes differ (no cell count then).
 */
export function designComparePair(design: StageView['design'], entries: Record<string, PreviewEntry>, picked: string | null, baseline: PreviewEntry | undefined,
  keptRedraw: { src: string; width: number; height: number } | null = null):
  { before: ComparePicture; after: ComparePicture | null; missing: string | null; sizeNote: string | null } | null {
  const confirmed = design?.confirmed.at(-1)
  if (!design || !confirmed) return null
  const number = (id: string): number => design.candidates.find((c) => c.id === id)?.number ?? 0
  const kept = number(confirmed.candidateId)
  // 리뷰 4: a version confirmed with a 픽셀화 결과 (or an older 다시 그린 안) is compared as that picture.
  const keptView = keptRedraw ? { preview: keptRedraw.src, gameSize: { width: keptRedraw.width, height: keptRedraw.height } }
    : baseline?.state === 'done' ? baseline.view : null
  const before = { name: `확정 ${confirmed.version}판 · 시안 ${kept}${keptRedraw ? ' · 픽셀화 결과' : ''}`, src: keptView?.preview ?? null }
  if (!picked || picked === confirmed.candidateId) {
    return { before, after: null, missing: '비교할 다른 시안 없음', sizeNote: null }
  }
  const entry = entries[picked]
  const pickedView = entry?.state === 'done' ? entry.view : null
  const after = { name: `고른 시안 ${number(picked)}`, src: pickedView?.preview ?? null }
  if (!keptView) {
    const missing = baseline?.state === 'failed' ? `확정 판의 게임 크기 미리보기를 만들지 못했습니다 · ${baseline.error}` : '확정 판 · 게임 크기 계산 중'
    return { before, after, missing, sizeNote: null }
  }
  if (!pickedView) return { before, after, missing: '고른 시안 · 게임 크기 계산 중', sizeNote: null }
  const [a, b] = [keptView.gameSize, pickedView.gameSize]
  const sizeNote = a.width === b.width && a.height === b.height ? null
    : `확정 판은 ${a.width}×${a.height}px, 고른 시안은 ${b.width}×${b.height}px라 다른 픽셀은 세지 않습니다.`
  return { before, after, missing: null, sizeNote }
}

/** The comparison card under the 시안: always the same place and height once a version is confirmed. */
export function DesignCompare({ pair }: { pair: NonNullable<ReturnType<typeof designComparePair>> }): React.JSX.Element {
  const compare = useTaskCompare('wipe')
  const ready = pair.missing === null && pair.after !== null
  const diff = useTaskDiff(ready ? pair.before.src : null, ready ? pair.after?.src ?? null : null)
  const shown = ready ? pair.after! : pair.before
  return (
    <section className="card design-compare" aria-label="확정 판과 견주기">
      <h3>확정 판과 견주기 <span className="hint">· 게임 크기 미리보기</span></h3>
      <div className="task-picture">
        <TaskPicture compare={compare} before={ready ? pair.before.src : null} after={shown.src} beforeName={pair.before.name} afterName={shown.name} diff={diff} />
      </div>
      <TaskCompareBar compare={compare} missing={pair.missing}
        line={ready ? [taskCompareLine(compare.mode, pair.before.name, shown.name, diff?.length ?? null), pair.sizeNote].filter(Boolean).join(' · ') : pair.missing} />
    </section>
  )
}

const EMPTY_FORM: RedoForm = { kind: 'reason', reason: '', painted: [], count: 3, inputVersion: null, cuts: [] }

/**
 * 「게임에서 보이는 값」's size row and the card's short words. W75 size: a body measured by its length says its
 * 몸길이 and the person height it is reckoned from; the others keep 「캐릭터 키 48px · 몸 틀 X에 맞춤」.
 */
export function designSizeWords(view: Pick<DesignPreview, 'characterHeight' | 'bodySize' | 'bodyPlan'>): { name: string; line: string; short: string } {
  const plan = view.bodyPlan ? ` · 몸 틀 ${view.bodyPlan.label}` : ''
  const length = view.bodySize?.measure === 'length' ? view.bodySize : null
  if (length) {
    return {
      name: '몸길이', short: `몸길이 ${length.cells}px`,
      line: `${length.cells}px · 사람 키 ${length.personHeight}px의 ${timesText(length.times)}${plan} 기준`
    }
  }
  return { name: '캐릭터 키', short: `키 ${view.characterHeight}px`, line: `${view.characterHeight}px${plan ? `${plan}에 맞춤` : ''}` }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * 디자인 고르기 (시안 Design): the 시안 with what each becomes at game size, worked out one at a time by the same
 * conversion 픽셀 손질 starts from; picking one, 다시 요청, and the summary of the picked one. 확정 goes through
 * confirmTask with the preview the person saw, so 픽셀 손질 continues from that very result.
 */
export function useDesignTask({ root, assetId, stage, task, runs, setMessage, setFailed, reload, busy, refreshing, setBusy, onPixel }: {
  root: string
  assetId: string
  stage: StageView
  task: CharacterTaskView
  runs: RunView[]
  setMessage: (text: string | null) => void
  setFailed: (text: string | null) => void
  reload: () => void
  busy: boolean | 'sending'
  refreshing: boolean
  setBusy: (busy: boolean | 'sending') => void
  /** Opens 픽셀 손질 (a 픽셀화 결과 taken is confirmed and handed there). */
  onPixel?: () => void
}) {
  const target: StageTarget = { root, assetId, stageId: stage.def.id }
  const candidates = stage.design?.candidates ?? []
  const picked = stage.design?.pickedId ?? null
  const pickedCandidate = candidates.find(({ id }) => id === picked) ?? null
  const [entries, setEntries] = useState<Record<string, PreviewEntry>>({})
  const tokens = useRef(0)
  const [now, setNow] = useState(Date.now())
  const grid = usePixelGridPick({ root, assetId, stageId: '02-pixel' }, pickedCandidate !== null,
    pickedCandidate ? { candidateId: pickedCandidate.id, name: `시안 ${pickedCandidate.number}` } : undefined)
  const sizeKey = sizeKeyOf(grid.logicalSize)

  const ask = (candidateId: string, logicalSize?: PixelLogicalSize): void => {
    const token = ++tokens.current
    const size = sizeKeyOf(logicalSize)
    setEntries((all) => ({ ...all, [candidateId]: { state: 'busy', token, size, since: Date.now() } }))
    void window.aixelStages.previewDesign(target, { candidateId, ...(logicalSize ? { logicalSize } : {}) }).then(
      (r) => setEntries((all) => all[candidateId]?.token !== token ? all
        : { ...all, [candidateId]: r.ok ? { state: 'done', token, size, view: r.view } : { state: 'failed', token, size, error: r.error } }),
      (e: unknown) => setEntries((all) => all[candidateId]?.token !== token ? all : { ...all, [candidateId]: { state: 'failed', token, size, error: errorText(e) } }))
  }
  // ── W79 남길 특징, 이미지 개선, 픽셀화 (shared with an item's, a prop's and an effect's 디자인) ──
  const kept = stage.design?.confirmed.at(-1) ?? null
  const pickedEntry = picked ? entries[picked] : undefined
  const pickedView = pickedEntry?.state === 'done' && pickedEntry.size === sizeKey ? pickedEntry.view : null
  const previewDone = pickedEntry?.state === 'done' ? pickedEntry.view : null
  const takeHash = stage.state === 'confirmed' && picked === kept?.candidateId ? task.draftHash : task.confirmHash
  const run = stageRun(stage, runs)
  const going = run !== null && !isEnded(run)
  // 받기 on a 픽셀화 결과: take it, confirm the 시안 with it, and go on to 픽셀 손질 (the details are fixed there by hand).
  const takePixelization = async (runId: string, { targetSize, source, draftMethod }: { targetSize: PixelizationTargetSize; source: 'improved' | 'design'; draftMethod?: PixelizationDraftMethod }): Promise<void> => {
    // A character's 픽셀화 결과 is made for its 키 (an item's, a prop's or an effect's size is never asked here).
    if (!takeHash || targetSize.kind !== undefined) return
    setBusy(true)
    try {
      const r = await window.aixelStages.confirmTask({ root, assetId, taskId: 'design' }, { confirmHash: takeHash, redrawRunId: runId, pixelization: { targetSize, source, draftMethod } })
      if (!r.ok) return setFailed(r.error)
      if (r.handedOff === false) {
        reload()
        return setFailed(r.message ?? '픽셀 작업본 인계를 다시 시도해 주세요.')
      }
      setFailed(null)
      setMessage(r.message ?? '디자인 확정 · 픽셀 손질로 이어짐')
      reload()
      onPixel?.()
    } catch (e) {
      setFailed(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const improve = useDesignImprove({
    root, assetId, stageId: stage.def.id, candidates, picked, busy, refreshing, going, runs,
    preview: pickedCandidate ? {
      src: previewDone?.preview ?? null,
      line: pickedView ? `${pickedView.gameSize.width}×${pickedView.gameSize.height}px · ${pickedView.usedColors}색` : pickedEntry?.state === 'failed' ? '계산 실패' : '계산 중',
      failed: pickedEntry?.state === 'failed' ? pickedEntry.error : null,
      fit: fitShares(previewDone),
      retry: () => ask(pickedCandidate.id, grid.logicalSize)
    } : null,
    targetText: targetWords, editTarget: true, takeLabel: '받기 · 픽셀 손질로',
    takeBlock: task.lockedWhy ?? (!takeHash ? '시안을 확정할 수 있을 때 받을 수 있습니다.' : null),
    take: takePixelization, handedVersion: stage.state === 'confirmed' ? kept?.version ?? null : null
  })
  const { redraw, redrawing, pixelizing, edit, useRedraw, usedRunId } = improve
  const locked = !!busy || refreshing || redrawing || pixelizing || edit !== null
  // One at a time, the picked 시안 first: the next one is asked when nothing is being worked out.
  const ids = candidates.map(({ id }) => id).join(',')
  const working = Object.values(entries).some(({ state }) => state === 'busy')
  useEffect(() => {
    if (working) return
    const next = previewOrder(ids ? ids.split(',') : [], picked).find((id) => !entries[id])
    if (next) ask(next, next === picked ? grid.logicalSize : undefined)
  }, [ids, picked, working, entries])
  // The picked 시안 is shown and confirmed at the 그림 칸 크기 picked now: one worked out at another size is asked again.
  const pickedSize = picked ? entries[picked]?.size : undefined
  useEffect(() => {
    if (!picked || pickedSize === undefined || pickedSize === sizeKey) return
    ask(picked, grid.logicalSize)
  }, [sizeKey, picked, pickedSize])
  // 리뷰 1: the confirmed 시안 at the 그림 칸 크기 it was confirmed with, apart from the list (which uses the automatic one).
  const keptKey = kept ? `${kept.version}|${kept.candidateId}|${sizeKeyOf(kept.logicalSize)}` : ''
  const [baseline, setBaseline] = useState<PreviewEntry | undefined>(undefined)
  useEffect(() => {
    setBaseline(undefined)
    if (!kept) return
    let live = true
    const size = sizeKeyOf(kept.logicalSize)
    void window.aixelStages.previewDesign(target, { candidateId: kept.candidateId, ...(kept.logicalSize ? { logicalSize: kept.logicalSize } : {}) }).then(
      (r) => live && setBaseline(r.ok ? { state: 'done', token: 0, size, view: r.view } : { state: 'failed', token: 0, size, error: r.error }),
      (e: unknown) => live && setBaseline({ state: 'failed', token: 0, size, error: errorText(e) }))
    return () => {
      live = false
    }
  }, [keptKey])
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [working])

  const choose = async (candidateId: string): Promise<void> => {
    setBusy(true)
    try {
      const r = candidateId === picked ? await window.aixelStages.unpickCandidate(target, candidateId) : await window.aixelStages.pickCandidate(target, candidateId)
      if (!r.ok) setMessage(r.error)
      reload()
    } catch (e) {
      setMessage(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const resume = task.confirmHash !== null && stage.state === 'confirmed'
  // 리뷰 1: the confirmed 시안 with another 쓸 그림 than its 판 handed over is confirmed again as a new 판.
  const keptRedraw = kept ? redraw.view?.confirmed[String(kept.version)] ?? null : null
  const again = !resume && stage.state === 'confirmed' && picked !== null && picked === kept?.candidateId && redraw.view !== null &&
    (useRedraw ? usedRunId : null) !== (keptRedraw?.runId ?? null)
  const confirmHash = again ? task.draftHash : task.confirmHash
  const confirmWhy = resume ? null : redrawing ? '이미지 개선 중' : pixelizing ? '픽셀화 중' : edit ? '남길 특징 고치는 중'
    : useRedraw ? (picked ? null : '고른 시안 없음') : designConfirmWhy(picked, pickedEntry, confirmHash, sizeKey)
  const { target: pixelTarget, source: pixelSource } = improve.workspace.pixel
  const sameSize = pickedView && pixelTarget && pickedView.gameSize.width === pixelTarget.width &&
    pickedView.gameSize.height === pixelTarget.height && pickedView.characterHeight === pixelTarget.characterHeight
  const sizeWhy = !pixelTarget ? '목표 크기 읽는 중' : pickedView && !sameSize
    ? `게임 크기 미리보기(${pickedView.gameSize.width}×${pickedView.gameSize.height}px · 키 ${pickedView.characterHeight}px)와 목표 크기를 맞춰 주세요.` : null
  const localWhy = task.lockedWhy ?? (going ? '시안 요청 중'
    : pixelSource === 'improved' ? 'AI 없이 픽셀화하려면 시안 원본을 골라 주세요.'
      : designConfirmWhy(picked, pickedEntry, takeHash, sizeKey) ?? (!takeHash ? '확정할 수 없음' : sizeWhy))
  const confirm = async (local = false): Promise<void> => {
    const hash = local ? takeHash : confirmHash
    if (!hash || (local ? locked || localWhy : confirmWhy)) return
    setBusy(true)
    try {
      const previewKey = pickedEntry?.state === 'done' && pickedEntry.size === sizeKey ? pickedEntry.view.previewKey : undefined
      const how = local ? { previewKey } : resume ? {} : useRedraw && usedRunId ? { redrawRunId: usedRunId } : { previewKey }
      const r = await window.aixelStages.confirmTask({ root, assetId, taskId: 'design' }, { confirmHash: hash, ...how })
      if (!r.ok) return setFailed(r.error)
      if (r.handedOff === false) {
        reload()
        return setFailed(r.message ?? '픽셀 작업본 인계를 다시 시도해 주세요.')
      }
      setFailed(null)
      setMessage(r.message ?? '디자인 확정 · 픽셀 손질로 이어짐')
      reload()
      if (local) onPixel?.()
    } catch (e) {
      setFailed(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  // ── 시안 받기와 다시 요청 ──
  const [form, setForm] = useState<RedoForm>(EMPTY_FORM)
  const lastChoice = [...runs].filter((r) => r.worker.type === 'cli' && r.task.kind !== 'check' && !r.companionOf)
    .sort((a, b) => Number(b.target.stageId === stage.def.id) - Number(a.target.stageId === stage.def.id) || b.number - a.number)
    .map((r) => r.worker.type === 'cli' ? r.worker.choice : null)[0] ?? null
  const pickedWorker = useRunChoice('pair', lastChoice)
  const firstRun = candidates.length === 0 && stage.versions.length === 0
  const requestForm: RedoForm = !firstRun && !picked ? { ...form, kind: 'restart' } : form
  const runTask = firstRun ? firstTask(stage, form.count, form.designRequest) : redoTask(stage, requestForm)
  const worker = workerFor(stage.def, pickedWorker.choice)
  const scope = scopeText(stage, runTask, null, workerLabel(worker))
  const sendWhy = busy === 'sending' ? '보내는 중입니다…' : refreshing ? '작업본을 읽는 중입니다…'
    : busy ? '작업 중입니다…' : going ? '시안 요청 중' : redrawing ? '이미지 개선 중' : pixelizing ? '픽셀화 중'
    : (firstRun ? stage.redoWhy : redoBlock(stage, requestForm, run)) ?? (worker.type === 'cli' ? pickedWorker.why : null)
  const redoCard = useRef<HTMLElement>(null)
  const send = async (task: RunTask = runTask): Promise<boolean> => {
    if (task === runTask ? sendWhy : locked || (worker.type === 'cli' ? pickedWorker.why : 'CLI 필요')) return false
    setBusy('sending')
    try {
      if (worker.type === 'cli') saveTool(worker.choice.tool, pickedWorker.offerBoth ? pickedWorker.both : undefined)
      const started = await window.aixelRuns.startRun({
        target, task, worker, seenDraftHash: stage.draft?.documentHash ?? null, ...(task === runTask && pickedWorker.both ? { withAgy: true } : {})
      })
      setMessage(started.ok ? started.message : started.error)
      if (started.ok) setForm({ ...EMPTY_FORM, kind: form.kind, count: form.count })
      return started.ok
    } catch (e) {
      setMessage(errorText(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  // W79 「새 판으로 다시」: the 시안 request asked from the asset line goes out once the request card can send it.
  const [restart, setRestart] = useState(() => {
    const asked = sessionStorage.getItem(RESTART_DESIGN_KEY(assetId)) !== null
    sessionStorage.removeItem(RESTART_DESIGN_KEY(assetId))
    return asked
  })
  useEffect(() => {
    if (!restart) return
    if (!firstRun && form.kind !== 'restart') return setForm({ ...form, kind: 'restart' })
    if (sendWhy) return
    setRestart(false)
    void send()
  }, [restart, form.kind, sendWhy])
  const pick = <RunChoiceFields pick={pickedWorker} />
  const batch = designBatch(stage, runs)
  const request = firstRun
    ? <StartCard stage={stage} form={form} setForm={setForm} input={null} pickInput={false} scope={scope} pick={pick} why={sendWhy} onSend={() => void send()} />
    : <RedoCard stage={stage} worker={worker} withAgy={!!(pickedWorker.offerBoth && pickedWorker.both)} form={form} setForm={setForm} input={null}
      scope={scope} pick={pick} why={sendWhy} onSend={() => void send()} cardRef={redoCard} />

  const grid_ = (
    <div className="task-grid">
      {candidates.length === 0 ? <p className="hint">시안 없음</p> : null}
      {candidates.map((c) => {
        const entry = entries[c.id]
        const on = c.id === picked
        const fromAsset = c.tool === 'asset'
        return (
          <section key={c.id} className="card design-card">
            <div className="design-card-head">
              <span className="strong">시안 {c.number}{fromAsset ? ' · 시작할 그림' : ''}</span>
              <span style={{ visibility: on ? 'visible' : 'hidden' }}><StateChip chip={{ text: '선택됨', tone: 'mine' }} /></span>
            </div>
            <div className="design-card-big">{c.preview ? <img src={c.preview} alt={fromAsset ? '시작할 그림' : `AI가 그린 시안 ${c.number}`} /> : null}</div>
            <div className="design-card-tags">
              <span className="chip chip-wait">자세 · {redraw.view?.candidates[c.id]?.pose === 'mannequin' ? '마네킹' : '자유'}</span>
              <span className="hint">{redraw.view && !redraw.view.candidates[c.id]?.styleUnreadable ? styleWord(redraw.view.candidates[c.id]?.style ?? null) : ''}</span>
              {redraw.view?.candidates[c.id]?.style?.missing ? <span className="hint hint-warn">찾을 수 없음</span> : null}
              {redraw.view?.candidates[c.id]?.styleUnreadable ? <span className="hint hint-warn">{UNREADABLE_STYLE}</span> : null}
            </div>
            <div className="design-card-head">
              <span className="strong design-card-sub">게임 크기 미리보기</span>
              <StateChip chip={!entry || entry.state === 'busy' ? { text: '계산 중', tone: 'work' } : entry.state === 'failed' ? { text: '실패', tone: 'blocked' } : { text: '계산 끝', tone: 'wait' }} />
            </div>
            <div className="design-card-game">
              {entry?.state === 'done' ? (
                <>
                  <img className="design-card-fit" src={entry.view.preview} alt={`시안 ${c.number}${josa(c.number, '을', '를')} 게임 크기와 팔레트로 바꾼 모습`} />
                  <span className="design-card-real">
                    <img src={entry.view.preview} alt="" width={entry.view.gameSize.width} height={entry.view.gameSize.height} />
                    <span className="hint">실제 크기</span>
                  </span>
                </>
              ) : (
                <p className="hint design-card-wait">{entry?.state === 'failed' ? entry.error : `계산 중… ${entry?.state === 'busy' ? `${Math.max(0, Math.round((now - entry.since) / 1000))}초째` : '차례 기다림'}`}</p>
              )}
            </div>
            <div className="design-card-line">
              <span className="hint">{entry?.state === 'done'
                ? `${entry.view.gameSize.width}×${entry.view.gameSize.height}px · ${designSizeWords(entry.view).short} · 팔레트 색 ${entry.view.usedColors}개 사용`
                : null}</span>
              <button type="button" className="btn" disabled={!entry || entry.state === 'busy'} onClick={() => ask(c.id, on ? grid.logicalSize : undefined)}>다시 계산</button>
            </div>
            <button type="button" className={on ? 'btn btn-on-pick' : 'btn'} aria-pressed={on} disabled={locked || going} onClick={() => void choose(c.id)}>
              {on ? '선택됨 · 다시 누르면 취소' : '이 시안 고르기'}
            </button>
          </section>
        )
      })}
    </div>
  )

  const summary = (
    <section className="card">
      <h3>게임에서 보이는 값 <span className="hint">{pickedCandidate ? `시안 ${pickedCandidate.number}` : '고른 시안 없음'}</span></h3>
      {pickedView ? (
        <>
          <div className="task-line"><span className="hint">크기</span><span>{pickedView.sourceSize.width}px 그림 → {pickedView.gameSize.width}×{pickedView.gameSize.height}px</span></div>
          <div className="task-line"><span className="hint">{designSizeWords(pickedView).name}</span><span>{designSizeWords(pickedView).line}</span></div>
          <div className="task-line"><span className="hint">색</span><span>{pickedView.paletteName ? `${pickedView.paletteName} ` : ''}팔레트 {pickedView.paletteSize}색 가운데 {pickedView.usedColors}색</span></div>
        </>
      ) : null}
      <p className="hint">게임 크기·팔레트 · 게임 프로필 기준</p>
      {grid.node ? (
        <details>
          <summary>더 보기 <span className="hint">· 격자와 크기 다시 잡기</span></summary>
          {grid.node}
          {grid.why ? <p className="hint hint-warn">{grid.why}</p> : null}
        </details>
      ) : null}
    </section>
  )

  const buttons = (
    <>
      {improve.useSeg}
      <button type="button" className="btn btn-primary" disabled={locked || confirmWhy !== null || !confirmHash} title={confirmWhy ?? undefined} onClick={() => void confirm()}>
        {resume ? '픽셀 작업본 인계 다시 시도' : !pickedCandidate ? '시안을 고른 뒤 확정'
          : stage.state === 'confirmed' && !again ? `시안 ${pickedCandidate.number} 확정함`
            : `시안 ${pickedCandidate.number}${wordRo(String(pickedCandidate.number))} 확정 · ${useRedraw ? '픽셀화 결과'
              : pickedEntry?.state === 'failed' ? '게임 크기 미리보기 없음' : '게임 크기 미리보기'}`}
      </button>
      <button type="button" className="btn" disabled={firstRun || redrawing || pixelizing} onClick={() => {
        // 시안을 바탕으로 삼지 않는 요청: the card switches to 처음부터 다시; it is sent with the card's own button.
        setForm({ ...form, kind: 'restart' })
        redoCard.current?.scrollIntoView({ block: 'center' })
        redoCard.current?.focus()
      }}>고르지 않고 다시 요청</button>
    </>
  )
  const text = confirmWhy
  const pair = designComparePair(stage.design, entries, picked, baseline, keptRedraw)
  const compare = pair ? <DesignCompare pair={pair} /> : null
  return {
    improve, form, setForm, firstRun, pick, send, sendWhy, scope, choose, confirm, confirmHash, confirmWhy, localWhy, locked,
    grid: grid_, compare, summary, request, batch: batch.length ? <DesignBatchCard runs={batch} /> : null, buttons, text,
    work: improve.work, features: improve.features, improveCard: improve.improveCard, pixelizeCard: improve.pixelizeCard, status: improve.status
  }
}

export function DesignTask(p: Parameters<typeof useDesignTask>[0] & {
  side: React.ReactNode
  workspace: Pick<DesignWorkspaceProps, 'assetName' | 'onLibrary' | 'onClassic' | 'settings' | 'taskLinks' | 'dialogs' | 'note' | 'versions' | 'basePicture'>
}): React.JSX.Element {
  const d = useDesignTask(p)
  return <DesignWorkspace {...p.workspace} root={p.root} assetId={p.assetId} stage={p.stage} runs={p.runs}
    flow={d.improve} busy={d.locked} onPick={(id) => void d.choose(id)} handoff={p.onPixel}
    request={{ first: d.firstRun, count: d.form.count, setCount: (count) => d.setForm({ ...d.form, count }),
      text: d.firstRun ? d.form.designRequest ?? p.stage.designRequest ?? '' : d.form.reason,
      setText: (text) => d.setForm({ ...d.form, [d.firstRun ? 'designRequest' : 'reason']: text }),
      restart: d.form.kind === 'restart' || !p.stage.design?.pickedId,
      setRestart: (restart) => d.setForm({ ...d.form, kind: restart ? 'restart' : 'reason' }),
      worker: d.pick, scope: d.scope, send: () => void d.send(), why: d.sendWhy }} sendPainted={d.send}
    localPixel={{ id: 'local-pixel', label: 'AI 없이 픽셀화 · 손질로', disabledWhy: d.localWhy,
      title: '앱 변환에는 남길 특징이 반영되지 않습니다.', run: () => void d.confirm(true) }}
    confirm={{ id: 'confirm', label: '현재 그림으로 디자인 확정', disabledWhy: d.confirmWhy ?? (d.locked || !d.confirmHash ? '확정할 수 없음' : null),
      run: () => void d.confirm() }} settings={<>{p.workspace.settings}{d.summary}{p.side}</>} />
}
