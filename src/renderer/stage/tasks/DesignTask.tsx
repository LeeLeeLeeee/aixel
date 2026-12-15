import { useEffect, useRef, useState } from 'react'
import type { CharacterTaskView, DesignPreview } from '../../../shared/characterTasks'
import type { PixelLogicalSize, RunView } from '../../../shared/runs'
import type { StageTarget, StageView } from '../../../shared/stages'
import { RunChoiceFields, saveTool, useRunChoice } from '../../common/RunChoice'
import { DesignBatchCard, RedoCard, StartCard } from '../Cards'
import { usePixelGridPick } from '../PixelGridPick'
import { StateChip } from '../StateChip'
import { wordRo } from '../../../shared/korean'
import { timesText } from '../../../shared/bodySize'
import { taskCompareLine, TaskCompareBar, TaskPicture, useTaskCompare, useTaskDiff } from './TaskCompare'
import { designBatch, firstTask, isEnded, josa, redoBlock, redoTask, scopeText, stageRun, workerFor, workerLabel, type RedoForm } from '../words'
import {
  boxToShare, ErrorDetail, FEATURE_COLORS, FeatureCard, FeaturePicture, fitShares, mapBox, RedrawCompare, RedrawResultCard, runRedraw, SideBySideToggle,
  StyleImagesColumn, styleWord, UNREADABLE_STYLE, useDesignRedrawView, type FeatureEdit
} from './DesignRedraw'
import type { DesignFeature } from '../../../shared/stages'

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
  // 리뷰 4: a version confirmed with a 다시 그린 안 is compared as that picture.
  const keptView = keptRedraw ? { preview: keptRedraw.src, gameSize: { width: keptRedraw.width, height: keptRedraw.height } }
    : baseline?.state === 'done' ? baseline.view : null
  const before = { name: `확정 ${confirmed.version}판 · 시안 ${kept}${keptRedraw ? ' · 다시 그린 안' : ''}`, src: keptView?.preview ?? null }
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
    : `확정 판은 ${a.width}×${a.height}칸, 고른 시안은 ${b.width}×${b.height}칸이라 다른 칸은 세지 않습니다.`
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
 * 몸길이 and the person height it is reckoned from; the others keep 「캐릭터 키 48칸 · 몸 틀 X에 맞춤」.
 */
export function designSizeWords(view: Pick<DesignPreview, 'characterHeight' | 'bodySize' | 'bodyPlan'>): { name: string; line: string; short: string } {
  const plan = view.bodyPlan ? ` · 몸 틀 ${view.bodyPlan.label}` : ''
  const length = view.bodySize?.measure === 'length' ? view.bodySize : null
  if (length) {
    return {
      name: '몸길이', short: `몸길이 ${length.cells}칸`,
      line: `${length.cells}칸 · 사람 키 ${length.personHeight}칸의 ${timesText(length.times)}${plan} 기준`
    }
  }
  return { name: '캐릭터 키', short: `키 ${view.characterHeight}칸`, line: `${view.characterHeight}칸${plan ? `${plan}에 맞춤` : ''}` }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * 디자인 고르기 (시안 Design): the 시안 with what each becomes at game size, worked out one at a time by the same
 * conversion 픽셀 손질 starts from; picking one, 다시 요청, and the summary of the picked one. 확정 goes through
 * confirmTask with the preview the person saw, so 픽셀 손질 continues from that very result.
 */
export function useDesignTask({ root, assetId, stage, task, runs, setMessage, setFailed, reload, busy, refreshing, setBusy }: {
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
}) {
  const target: StageTarget = { root, assetId, stageId: stage.def.id }
  const candidates = stage.design?.candidates ?? []
  const picked = stage.design?.pickedId ?? null
  const pickedCandidate = candidates.find(({ id }) => id === picked) ?? null
  // ── W79 다시 그리기 ──
  const redraw = useDesignRedrawView(root, assetId)
  const record = picked ? redraw.view?.candidates[picked] ?? null : null
  const redrawing = Object.values(redraw.view?.candidates ?? {}).some(({ running }) => running !== null)
  const [edit, setEdit] = useState<FeatureEdit | null>(null)
  const [redrawError, setRedrawError] = useState<string | null>(null)
  const locked = !!busy || refreshing || redrawing || edit !== null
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
  const kept = stage.design?.confirmed.at(-1) ?? null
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

  const pickedEntry = picked ? entries[picked] : undefined
  const resume = task.confirmHash !== null && stage.state === 'confirmed'
  const useRedraw = record?.use === 'redraw' && record.received !== null
  // 리뷰 1: the confirmed 시안 with another 쓸 그림 than its 판 handed over is confirmed again as a new 판.
  const keptRedraw = kept ? redraw.view?.confirmed[String(kept.version)] ?? null : null
  const again = !resume && stage.state === 'confirmed' && picked !== null && picked === kept?.candidateId && redraw.view !== null &&
    (useRedraw ? record!.received!.runId : null) !== (keptRedraw?.runId ?? null)
  const confirmHash = again ? task.draftHash : task.confirmHash
  const confirmWhy = resume ? null : redrawing ? '다시 그리는 중' : edit ? '남길 특징 고치는 중'
    : useRedraw ? (picked ? null : '고른 시안 없음') : designConfirmWhy(picked, pickedEntry, confirmHash, sizeKey)
  const confirm = async (): Promise<void> => {
    if (!confirmHash || confirmWhy) return
    setBusy(true)
    try {
      const previewKey = pickedEntry?.state === 'done' && pickedEntry.size === sizeKey ? pickedEntry.view.previewKey : undefined
      const how = resume ? {} : useRedraw ? { redrawRunId: record!.received!.runId } : { previewKey }
      const r = await window.aixelStages.confirmTask({ root, assetId, taskId: 'design' }, { confirmHash, ...how })
      if (!r.ok) return setFailed(r.error)
      setFailed(null)
      setMessage(r.message ?? '디자인 확정 · 픽셀 손질로 이어짐')
      reload()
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
  const run = stageRun(stage, runs)
  const going = run !== null && !isEnded(run)
  const firstRun = candidates.length === 0 && stage.versions.length === 0
  const runTask = firstRun ? firstTask(stage, form.count) : redoTask(stage, form)
  const worker = workerFor(stage.def, pickedWorker.choice)
  const scope = scopeText(stage, runTask, null, workerLabel(worker))
  const sendWhy = busy === 'sending' ? '보내는 중입니다…' : refreshing ? '작업본을 읽는 중입니다…'
    : busy ? '작업 중입니다…' : going ? '시안 요청 중' : redrawing ? '다시 그리는 중'
    : (firstRun ? stage.redoWhy : redoBlock(stage, form, run)) ?? (worker.type === 'cli' ? pickedWorker.why : null)
  const redoCard = useRef<HTMLElement>(null)
  const send = async (): Promise<void> => {
    if (sendWhy) return
    setBusy('sending')
    try {
      if (worker.type === 'cli') saveTool(worker.choice.tool, pickedWorker.offerBoth ? pickedWorker.both : undefined)
      const started = await window.aixelRuns.startRun({
        target, task: runTask, worker, seenDraftHash: stage.draft?.documentHash ?? null, ...(pickedWorker.both ? { withAgy: true } : {})
      })
      setMessage(started.ok ? started.message : started.error)
      if (started.ok) setForm({ ...EMPTY_FORM, kind: form.kind, count: form.count })
    } catch (e) {
      setMessage(errorText(e))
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

  const pickedView = pickedEntry?.state === 'done' && pickedEntry.size === sizeKey ? pickedEntry.view : null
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
                ? `${entry.view.gameSize.width}×${entry.view.gameSize.height}칸 · ${designSizeWords(entry.view).short} · 팔레트 색 ${entry.view.usedColors}개 사용`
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
          <div className="task-line"><span className="hint">크기</span><span>{pickedView.sourceSize.width}px 그림 → {pickedView.gameSize.width}×{pickedView.gameSize.height}칸</span></div>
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

  // ── W79 남길 특징, 다시 그리기, 비교, 쓸 그림 ──
  const act = async (action: Parameters<typeof redraw.act>[0]): Promise<boolean> => {
    const error = await redraw.act(action)
    setRedrawError(error)
    return error === null
  }
  const [suggest, setSuggest] = useState<{ candidateId: string; busy: boolean; error: string | null; empty: boolean } | null>(null)
  const suggestHere = suggest?.candidateId === picked ? suggest : null
  const askSuggest = async (): Promise<void> => {
    if (!picked) return
    const candidateId = picked
    setSuggest({ candidateId, busy: true, error: null, empty: false })
    try {
      const r = await window.aixelStyles.suggestFeatures({ root, assetId, stageId: stage.def.id, candidateId })
      if (!r.ok) return setSuggest({ candidateId, busy: false, error: r.error, empty: false })
      const size = candidates.find(({ id }) => id === candidateId) ?? { width: 1, height: 1 }
      const shared = r.value.map((f) => ({ ...f, box: boxToShare(f.box, size) }))
      const saved = await redraw.act({ kind: 'features', candidateId, features: shared, removed: [] })
      setSuggest({ candidateId, busy: false, error: saved, empty: saved === null && r.value.length === 0 })
    } catch (e) {
      setSuggest({ candidateId, busy: false, error: errorText(e), empty: false })
    }
  }
  const [showFeatures, setShowFeatures] = useState(true)
  const [sideBySide, setSideBySide] = useState(false)
  const candidateStyle = record?.style ?? null
  const styleUnreadable = record?.styleUnreadable ?? false
  const styleOff = styleUnreadable ? UNREADABLE_STYLE : candidateStyle?.missing ? '화풍 찾을 수 없음' : null
  const running = record?.running ?? null
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running?.runId])
  const startRedraw = async (): Promise<void> => {
    if (!picked || !record) return
    setRedrawError(null)
    if (!pickedCandidate) return
    const error = await runRedraw(root, assetId, pickedCandidate, record.features ?? [], redraw.act)
    if (error) setRedrawError(error)
  }
  const stopRedraw = async (): Promise<void> => {
    if (!picked || !running) return
    await window.aixelStyles.cancelRedraw({ root, assetId, stageId: stage.def.id, candidateId: picked, runId: running.runId }).catch(() => undefined)
    await act({ kind: 'stop', candidateId: picked, runId: running.runId })
  }
  const redrawWhy = !pickedCandidate ? '고른 시안 없음' : styleOff ?? (going ? '시안 요청 중' : !!busy || refreshing ? '작업 중' : edit ? '남길 특징 고치는 중' : null)
  const redrawButton = running
    ? <button type="button" className="btn redraw-main" onClick={() => void stopRedraw()}>그만두기</button>
    : <button type="button" className="btn redraw-main" disabled={redrawWhy !== null || redrawing} title={redrawWhy ?? undefined} onClick={() => void startRedraw()}>다시 그리기</button>
  const sizeWords = pickedView ? `${pickedView.gameSize.width}×${pickedView.gameSize.height}` : null
  const attach = ['다시 그리기에 붙임', `특징 ${record?.features?.length ?? 0}`,
    candidateStyle ? `${styleWord(candidateStyle)} 그림과 픽셀화 값` : null, '팔레트', sizeWords, candidateStyle ? null : '화풍 없음'].filter(Boolean).join(' · ')
  const features = (
    <FeatureCard record={record} edit={edit} setEdit={setEdit} locked={!!busy || refreshing || running !== null || redrawing || !!suggestHere?.busy}
      suggest={{ busy: !!suggestHere?.busy, error: suggestHere?.error ?? null, empty: !!suggestHere?.empty, run: () => void askSuggest() }}
      onSave={(f: DesignFeature[], removed: DesignFeature[]) => { if (picked) void act({ kind: 'features', candidateId: picked, features: f, removed }) }}
      attach={attach} redraw={redrawButton} />
  )

  // Feature boxes on the 시안 and, the way the conversion moved the 시안's body, on the 게임 크기 미리보기.
  const previewDone = pickedEntry?.state === 'done' ? pickedEntry.view : null
  const previewSrc = previewDone?.preview ?? null
  const fit = fitShares(previewDone)
  const shownFeatures = (record?.features ?? []).map((feature, i) => ({ feature, color: FEATURE_COLORS[i % FEATURE_COLORS.length], box: feature.box }))
  const movingBox = edit?.kind === 'move' ? edit.box : null
  const onSource = shownFeatures.map((f) => edit?.kind === 'move' && edit.id === f.feature.id && movingBox ? { ...f, box: movingBox } : f)
  const onPreview = fit ? onSource.map((f) => ({ ...f, box: mapBox(f.box, fit.from, fit.to) })) : []
  const last = record?.last ?? null
  const received = record?.received ?? null
  const [compareFor, setCompareFor] = useState<string | null>(null)
  // A new 다시 그린 안 opens the comparison by itself; 비교 닫기 keeps it waiting for 받기 or 버리기.
  useEffect(() => {
    if (last?.state === 'ready') setCompareFor(`${picked}|${last.runId}`)
  }, [last?.state === 'ready' ? last.runId : null])
  const lastReady = last?.state === 'ready' ? last : null
  const compareResult = lastReady ?? received
  const compareOpen = compareResult !== null && (compareFor === `${picked}|${lastReady?.runId ?? 'received'}`)
  const redrawColumn = (() => {
    if (running) {
      return (
        <div className="redraw-picture redraw-progress">
          {received ? <img className="redraw-pixel redraw-dim" src={received.fitted} alt="받은 다시 그린 안" /> : null}
          <div className="redraw-steps" role="status">
            <div className="task-line"><span>새로 그리기</span><span>그리는 중 · {Math.max(0, Math.round((now - Date.parse(running.startedAt)) / 1000))}초</span></div>
            <div className="task-line"><span>격자·팔레트·크기 맞춤</span><span>대기</span></div>
          </div>
        </div>
      )
    }
    if (last && last.state !== 'canceled' && last.state !== 'ready') {
      const fit = last.state === 'fit-failed'
      return (
        <div className="redraw-picture redraw-failed">
          {fit ? <img className="redraw-dim" src={last.original} alt="새로 그린 그림" /> : null}
          <div className="redraw-steps" role="status">
            <span className="strong">{fit ? '격자 맞추지 못함' : '새로 그리지 못함'}</span>
            <ErrorDetail text={last.error} />
          </div>
        </div>
      )
    }
    const shown = lastReady ?? received
    return <FeaturePicture src={shown?.fitted ?? null} alt="다시 그린 안" features={[]} shown={false} draw={false} pixel />
  })()
  const redrawTag = running ? '그리는 중' : lastReady ? '받기 전' : last?.state === 'draw-failed' || last?.state === 'fit-failed' ? '실패' : received ? '받음' : '없음'
  const work = pickedCandidate && !compareOpen ? (
    <section className="redraw-work" aria-label="고른 시안 다시 그리기">
      <div className="redraw-row">
        <div className="redraw-col">
          <div className="redraw-col-head"><span className="strong">시안 {pickedCandidate.number}</span><span className="chip chip-wait">{styleWord(candidateStyle)}</span></div>
          <FeaturePicture src={pickedCandidate.preview} alt={`시안 ${pickedCandidate.number}과 남길 특징`} features={onSource} shown={showFeatures || edit !== null}
            draw={edit !== null} pending={edit?.box ?? null}
            onDrawn={(box) => edit && setEdit({ ...edit, box })} />
        </div>
        <div className="redraw-col">
          <div className="redraw-col-head"><span className="strong">게임 크기 미리보기</span>
            <span className="hint">{pickedView ? `${pickedView.gameSize.width}×${pickedView.gameSize.height} · ${pickedView.usedColors}색` : pickedEntry?.state === 'failed' ? '계산 실패' : '계산 중'}</span></div>
          {pickedEntry?.state === 'failed' ? (
            <div className="redraw-picture redraw-failed">
              <div className="redraw-steps" role="status">
                <span className="strong">계산 실패</span>
                <button type="button" className="btn" onClick={() => ask(pickedCandidate.id, grid.logicalSize)}>다시 계산</button>
                <ErrorDetail text={pickedEntry.error} />
              </div>
            </div>
          ) : <FeaturePicture src={previewSrc} alt="게임 크기 미리보기와 남길 특징" features={onPreview} shown={showFeatures} draw={false} pixel />}
        </div>
        <div className="redraw-col">
          <div className="redraw-col-head"><span className="strong">다시 그린 안</span><span className="hint">{redrawTag}</span></div>
          {redrawColumn}
        </div>
        <StyleImagesColumn style={candidateStyle} on={sideBySide && !!candidateStyle && !candidateStyle.missing} />
      </div>
      <div className="redraw-toggles">
        <button type="button" className="btn" aria-pressed={showFeatures} onClick={() => setShowFeatures(!showFeatures)}>특징 표시 · {showFeatures ? '켬' : '끔'}</button>
        <SideBySideToggle style={candidateStyle} on={sideBySide} setOn={setSideBySide} unreadable={styleUnreadable} />
        {compareResult ? <button type="button" className="btn" disabled={running !== null} onClick={() => setCompareFor(`${picked}|${lastReady?.runId ?? 'received'}`)}>비교 열기</button> : null}
      </div>
    </section>
  ) : null
  const redrawCompare = compareOpen && compareResult ? (
    <RedrawCompare key={`${picked}|${compareResult.runId}`} size={{ width: compareResult.width, height: compareResult.height }}
      pictures={{ 시안: pickedCandidate?.preview ?? null, '게임 크기 미리보기': previewSrc, '다시 그린 안': compareResult.fitted }}
      onClose={() => setCompareFor(null)} />
  ) : null
  const resultCard = compareOpen && compareResult ? (
    <RedrawResultCard result={compareResult} previewSrc={previewSrc}
      shrink={pickedCandidate?.preview && previewDone?.fit ? { src: pickedCandidate.preview, fit: previewDone.fit, size: previewDone.gameSize } : null} features={record?.features ?? []} palette={redraw.view?.palette !== null} busy={!!busy}
      onDecide={lastReady && picked ? (take) => {
        void act({ kind: 'decide', candidateId: picked, runId: lastReady.runId, take }).then((ok) => { if (ok) setCompareFor(null) })
      } : null} />
  ) : null
  const useSeg = pickedCandidate ? (
    <div className="seg redraw-use" role="group" aria-label="쓸 그림">
      <button type="button" aria-pressed={!useRedraw} disabled={running !== null || !!busy} onClick={() => { if (picked) void act({ kind: 'use', candidateId: picked, use: 'preview' }) }}>
        <span className="redraw-mark">{useRedraw ? '' : '✓'}</span>게임 크기 미리보기
      </button>
      <button type="button" aria-pressed={useRedraw} disabled={running !== null || !!busy || !received} onClick={() => { if (picked) void act({ kind: 'use', candidateId: picked, use: 'redraw' }) }}>
        <span className="redraw-mark">{useRedraw ? '✓' : ''}</span>다시 그린 안
      </button>
    </div>
  ) : null
  const editing = edit ? (edit.kind === 'move' ? `${record?.features?.find(({ id }) => id === edit.id)?.name ?? '특징'} 옮기는 중` : '특징 더하는 중') : null
  const status = editing ?? (running ? `다시 그리는 중 · ${Math.max(0, Math.round((now - Date.parse(running.startedAt)) / 1000))}초`
    : lastReady ? '다시 그림 · 받기 전'
      : last?.state === 'draw-failed' || last?.state === 'fit-failed' ? '다시 그리지 못함'
        : last?.state === 'canceled' ? (received ? '다시 그리기 그만둠 · 받은 안 그대로' : '다시 그리기 그만둠')
          : received && useRedraw ? '다시 그린 안 받음'
            : pickedCandidate ? `시안 ${pickedCandidate.number} 고름` : null)
  const referenceNotice = runs.filter((r) => r.target.stageId === stage.def.id && (r.task.kind === 'stage' || r.task.kind === 'redo'))
    .sort((a, b) => b.number - a.number)[0]?.progress.referenceNotice
  const statusLine = <p className="hint redraw-status" role="status">{[status, referenceNotice].filter(Boolean).join(' · ')}{redrawError ? <span className="hint-warn"> · {redrawError}</span> : null}{redraw.error ? <span className="hint-warn"> · {redraw.error}</span> : null}</p>

  const buttons = (
    <>
      {useSeg}
      <button type="button" className="btn btn-primary" disabled={locked || confirmWhy !== null || !confirmHash} title={confirmWhy ?? undefined} onClick={() => void confirm()}>
        {resume ? '픽셀 작업본 인계 다시 시도' : !pickedCandidate ? '시안을 고른 뒤 확정'
          : stage.state === 'confirmed' && !again ? `시안 ${pickedCandidate.number} 확정함`
            : `시안 ${pickedCandidate.number}${wordRo(String(pickedCandidate.number))} 확정 · ${useRedraw ? '다시 그린 안'
              : pickedEntry?.state === 'failed' ? '게임 크기 미리보기 없음' : '게임 크기 미리보기'}`}
      </button>
      <button type="button" className="btn" disabled={firstRun || redrawing} onClick={() => {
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
    grid: grid_, compare, summary, request, batch: batch.length ? <DesignBatchCard runs={batch} /> : null, buttons, text,
    work, features, redrawCompare, resultCard, status: statusLine, comparing: compareOpen
  }
}

/** The design task's columns; the frame gives 「지금 할 일」 (with these buttons), the records and the todo list. */
export function DesignTask(p: Parameters<typeof useDesignTask>[0] & {
  head: React.ReactNode
  action: (buttons: React.ReactNode, text: string | null) => React.ReactNode
  records: React.ReactNode
  side: React.ReactNode
}): React.JSX.Element {
  const d = useDesignTask(p)
  return (
    <div className="task-body">
      <main className="task-main">
        {p.head}
        {d.status}
        {d.comparing ? d.redrawCompare : (
          <>
            {d.grid}
            {d.work}
          </>
        )}
        {d.compare}
        {p.records}
      </main>
      <aside className="task-side">
        {/* 확정 and 게임에서 보이는 값 keep their places (W74 자리 고정): 남길 특징 and the 다시 그린 안 card come under them. */}
        {p.action(d.buttons, d.text)}
        {d.summary}
        {d.comparing ? d.resultCard : d.features}
        {d.batch}
        {d.request}
        {p.side}
      </aside>
    </div>
  )
}
