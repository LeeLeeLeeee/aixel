import { useEffect, useRef, useState } from 'react'
import type { CharacterTaskView } from '../../../shared/characterTasks'
import type { RunTask, RunView } from '../../../shared/runs'
import type { StageTarget, StageView } from '../../../shared/stages'
import type { PixelizationDraftMethod, PixelizationTargetSize } from '../../../shared/styles'
import { RunChoiceFields, saveTool, useRunChoice } from '../../common/RunChoice'
import { DesignBatchCard, RedoCard, StartCard } from '../Cards'
import { designBatch, firstTask, isEnded, redoBlock, redoTask, scopeText, stageRun, workerFor, workerLabel, type RedoForm } from '../words'
import { targetWords } from './DesignPixelize'
import { useDesignImprove } from './DesignImprove'
import { DesignWorkspace, type DesignWorkspaceProps } from './DesignWorkspace'

/** W79 「새 판으로 다시」 · 「다른 화풍 고르기」: the 시안 request to send once 디자인 고르기 opens (per asset). */
export const RESTART_DESIGN_KEY = (assetId: string): string => `aixel.restartDesign.${assetId}`

const EMPTY_FORM: RedoForm = { kind: 'reason', reason: '', painted: [], count: 3, inputVersion: null, cuts: [] }

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * 디자인 고르기 (시안 Design): picking a 시안, 다시 요청, and 확정 through confirmTask with a 픽셀화 결과, or with the 시안
 * as it is when it is already at the game's size.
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
  // ── W79 남길 특징, 이미지 개선, 픽셀화 (shared with an item's, a prop's and an effect's 디자인) ──
  const kept = stage.design?.confirmed.at(-1) ?? null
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
    targetText: targetWords, editTarget: true, takeLabel: '받기 · 픽셀 손질로',
    takeBlock: task.lockedWhy ?? (!takeHash ? '시안을 확정할 수 있을 때 받을 수 있습니다.' : null),
    take: takePixelization, handedVersion: stage.state === 'confirmed' ? kept?.version ?? null : null
  })
  const { redraw, record, redrawing, pixelizing, edit, useRedraw, usedRunId, asIsWhy } = improve
  const locked = !!busy || refreshing || redrawing || pixelizing || edit !== null

  const choose = async (candidateId: string, automatic?: boolean): Promise<void> => {
    setBusy(true)
    try {
      const r = candidateId === picked && !stage.design?.autoPicked && !automatic
        ? await window.aixelStages.unpickCandidate(target, candidateId)
        : await window.aixelStages.pickCandidate(target, candidateId, automatic)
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
    : !picked ? '고른 시안 없음' : useRedraw ? null : asIsWhy
  const asIsBlock = task.lockedWhy ?? asIsWhy ?? (going ? '시안 요청 중' : improve.workspace.pixel.source === 'improved' ? '픽셀화 원본을 시안으로 골라 주세요.'
    : !takeHash ? '확정할 수 없음' : null)
  const confirm = async (asIs = false): Promise<void> => {
    const hash = asIs ? takeHash : confirmHash
    if (!hash || (asIs ? locked || asIsBlock : confirmWhy)) return
    setBusy(true)
    try {
      const how = resume ? {} : !asIs && useRedraw && usedRunId ? { redrawRunId: usedRunId } : { asIs: true as const }
      const r = await window.aixelStages.confirmTask({ root, assetId, taskId: 'design' }, { confirmHash: hash, ...how })
      if (!r.ok) return setFailed(r.error)
      if (r.handedOff === false) {
        reload()
        return setFailed(r.message ?? '픽셀 작업본 인계를 다시 시도해 주세요.')
      }
      setFailed(null)
      setMessage(r.message ?? '디자인 확정 · 픽셀 손질로 이어짐')
      reload()
      if (asIs) onPixel?.()
    } catch (e) {
      setFailed(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  // ── 시안 받기와 다시 요청 ──
  const [form, setForm] = useState<RedoForm>(EMPTY_FORM)
  useEffect(() => {
    setForm(current => ({ ...current, kind: stage.design?.autoPicked ? 'restart' : 'reason' }))
  }, [stage.design?.autoPicked])
  const lastChoice = [...runs].filter((r) => r.worker.type === 'cli' && r.task.kind !== 'check' && !r.companionOf)
    .sort((a, b) => Number(b.target.stageId === stage.def.id) - Number(a.target.stageId === stage.def.id) || b.number - a.number)
    .map((r) => r.worker.type === 'cli' ? r.worker.choice : null)[0] ?? null
  const pickedWorker = useRunChoice('pair', lastChoice)
  const firstRun = candidates.length === 0 && stage.versions.length === 0
  const requestForm: RedoForm = !firstRun && !picked ? { ...form, kind: 'restart' } : form
  const runTask = firstRun ? firstTask(stage, form.count, form.designRequest) : redoTask(stage, requestForm)
  const worker = workerFor(stage.def, pickedWorker.choice)
  const scope = scopeText(stage, runTask, null, workerLabel(worker), pickedWorker.both)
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
    ? <StartCard withAgy={pickedWorker.both} stage={stage} form={form} setForm={setForm} input={null} pickInput={false} scope={scope} pick={pick} why={sendWhy} onSend={() => void send()} />
    : <RedoCard stage={stage} worker={worker} withAgy={!!(pickedWorker.offerBoth && pickedWorker.both)} form={form} setForm={setForm} input={null}
      scope={scope} pick={pick} why={sendWhy} onSend={() => void send()} cardRef={redoCard} />

  return {
    improve, form, setForm, firstRun, both: pickedWorker.both, pick, send, sendWhy, scope, choose, confirm, confirmHash, confirmWhy, asIs: record !== null && !record.bigDrawing, asIsBlock, locked, request, batch: batch.length ? <DesignBatchCard runs={batch} /> : null,
    work: improve.work, features: improve.features, improveCard: improve.improveCard, pixelizeCard: improve.pixelizeCard, status: improve.status
  }
}

export function DesignTask(p: Parameters<typeof useDesignTask>[0] & {
  side: React.ReactNode
  workspace: Pick<DesignWorkspaceProps, 'assetName' | 'onLibrary' | 'onClassic' | 'settings' | 'taskLinks' | 'dialogs' | 'note' | 'versions' | 'basePicture'>
}): React.JSX.Element {
  const d = useDesignTask(p)
  return <DesignWorkspace {...p.workspace} root={p.root} assetId={p.assetId} stage={p.stage} runs={p.runs}
    flow={d.improve} busy={d.locked} onPick={d.choose} handoff={p.onPixel}
    request={{ first: d.firstRun, both: d.both, count: d.form.count, setCount: (count) => d.setForm({ ...d.form, count }),
      text: d.firstRun ? d.form.designRequest ?? p.stage.designRequest ?? '' : d.form.reason,
      setText: (text) => d.setForm({ ...d.form, [d.firstRun ? 'designRequest' : 'reason']: text }),
      restart: d.form.kind === 'restart' || !p.stage.design?.pickedId,
      setRestart: (restart) => d.setForm({ ...d.form, kind: restart ? 'restart' : 'reason' }),
      worker: d.pick, scope: d.scope, send: () => void d.send(), why: d.sendWhy }} sendPainted={d.send}
    asIs={d.asIs ? { id: 'as-is', label: '이 그림 그대로 · 손질로', disabledWhy: d.asIsBlock,
      title: '게임 크기로 그린 그림을 줄이거나 바꾸지 않고 씁니다.', run: () => void d.confirm(true) } : undefined}
    confirm={{ id: 'confirm', label: '현재 그림으로 디자인 확정', disabledWhy: d.confirmWhy ?? (d.locked || !d.confirmHash ? '확정할 수 없음' : null),
      run: () => void d.confirm() }} settings={<>{p.workspace.settings}{p.side}</>} />
}
