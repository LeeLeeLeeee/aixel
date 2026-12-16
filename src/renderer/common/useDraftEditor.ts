import { useCallback, useEffect, useRef, useState } from 'react'
import type { EditorTarget } from '../../shared/editor'
import type { StageView } from '../../shared/stages'
import { useFocusCount } from '../useFocus'
import { draftConfirmWhy } from './draftConfirmWhy'
import { useAssetRuns } from './TopBar'

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type DraftView = { hash: string; version: number | null }
type DraftReply<View> = { ok: true; value: View } | { ok: false; error: string }
type DraftEditorOptions<Target, View> = {
  target: Target
  stageId: string
  view: View | null | undefined
  open: (target: Target) => Promise<DraftReply<View>>
  // If showing the view needs more I/O, check isCurrent again before applying it.
  show: (snapshot: View, isCurrent: () => boolean) => void | Promise<void>
  inGesture?: () => boolean
  pending?: boolean
}

export function useDraftEditor<Target extends EditorTarget, View extends DraftView>({
  target, stageId, view, open, show, inGesture, pending
}: DraftEditorOptions<Target, View>) {
  const [stage, setStage] = useState<StageView | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [error, setError] = useState('')
  const reading = useRef(0)
  const focus = useFocusCount()
  const seenHash = view?.hash ?? null
  const runs = useAssetRuns(target.root, target.assetId).filter((run) => run.target.stageId === stageId)
  const run = runs.find((item) => item.state === 'queued' || item.state === 'running' || item.decision === 'waiting') ?? runs[0]
  const runWords = !run ? '' : run.state === 'queued' ? 'AI 대기 중' : run.state === 'running' ? 'AI 실행 중' :
    run.state === 'done' && run.decision === 'waiting' ? 'AI 결과 대기 중' : run.state === 'failed' ? 'AI 실행 실패' : ''
  const versionWords = view?.version ? `확정한 ${view.version}판` : '확정한 판 없음'
  const confirmWhy = draftConfirmWhy(busy, seenHash, stage, pending)

  const publish = useCallback(async (snapshot?: View): Promise<void> => {
    const read = ++reading.current
    const isCurrent = () => read === reading.current
    const answer = snapshot ? { ok: true as const, value: snapshot } : await open(target)
    if (!isCurrent()) return
    if (!answer.ok) throw new Error(answer.error)
    return show(answer.value, isCurrent)
  }, [target, open, show])
  const refresh = useCallback(() => {
    if (busyRef.current || inGesture?.()) return
    void publish().catch((e: unknown) => setError(errorMessage(e)))
  }, [inGesture, publish])

  useEffect(() => {
    refresh()
    return () => { reading.current++ }
  }, [focus, refresh])
  useEffect(() => window.aixelStages.onStageChanged((changed) => {
    if (changed.assetId !== target.assetId || changed.def.id !== stageId) return
    setStage(changed)
    refresh()
  }), [target, stageId, refresh])

  // The stage view says whether this draft can be confirmed (the same confirmWhy as the stage screen).
  useEffect(() => {
    if (!seenHash) return
    let live = true
    void window.aixelStages.openStage({ ...target, stageId }).then((result) => {
      if (live && result.stage) setStage(result.stage)
    })
    return () => { live = false }
  }, [target, stageId, seenHash])

  async function perform(operation: () => Promise<void>): Promise<void> {
    if (busyRef.current || inGesture?.()) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (e) {
      setError(errorMessage(e))
      try { await publish() } catch { /* Keep the action's error visible. */ }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function confirm(after?: () => void): Promise<void> {
    if (confirmWhy || seenHash === null) return
    await perform(async () => {
      const result = await window.aixelStages.confirmStage({ ...target, stageId }, seenHash)
      if (result.stage) setStage(result.stage)
      if (!result.ok) throw new Error(result.error)
      if (after) after()
      else await publish()
    })
  }

  return { stage, busy, busyRef, error, setError, perform, publish, refresh, run, runWords, versionWords, confirmWhy, confirm }
}
