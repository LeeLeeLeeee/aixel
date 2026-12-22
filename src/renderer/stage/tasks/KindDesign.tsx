import { useEffect, useState } from 'react'
import type { RunView } from '../../../shared/runs'
import type { KindDesignPreview, StageResult, StageView } from '../../../shared/stages'
import type { PixelizationTargetSize } from '../../../shared/styles'
import { fitShares } from './DesignRedraw'
import { targetWords } from './DesignPixelize'
import { useDesignImprove } from './DesignImprove'
import './tasks.css'

/**
 * W80 아이템 · 소품 · 그림 이펙트의 디자인 단계: the character's 남길 특징 → 이미지 개선 → 픽셀화 → 받기 under the 시안.
 * The target is the kind's own (its settings), shown in words; 받기 takes the 픽셀화 결과 and confirms the 시안 with it,
 * and the 픽셀 단계 goes on from it. Without a 픽셀화 결과 the 시안 is confirmed as before.
 */

const KINDS = new Set(['item', 'prop', 'effect'])
const DESIGN = '01-design'
const PIXEL = '02-pixel'
/** core state.ts: confirming the 판 already confirmed. */
export const ALREADY_CONFIRMED = '이미 확정한 판입니다.'

/** The 디자인 stage of a drawn item, prop or effect (a layered effect has no 디자인 stage). */
export function isKindDesign(kind: string, method: string, stageId: string): boolean {
  return KINDS.has(kind) && method === 'pixel' && stageId === DESIGN
}

/** 「캔버스 32×32px · 긴 변 24px」, 「48×64px · 바닥선 맨 아래 줄」, 「프레임 64×64px · 첫 컷」; a character's keeps its 키. */
export function kindTargetWords(target: PixelizationTargetSize | null, longSide: number | null = null): string {
  if (!target) return '크기 읽을 수 없음'
  switch (target.kind) {
    case 'item': {
      const long = target.longSide ?? longSide
      return `캔버스 ${target.width}×${target.height}px · 긴 변 ${long ? `${long}px` : '계산 중'}`
    }
    case 'character': return `캔버스 ${target.width}×${target.height}px`
    case 'prop': return `${target.width}×${target.height}px · 바닥선 맨 아래 줄`
    case 'effect': return `프레임 ${target.width}×${target.height}px · 첫 컷`
    default: return targetWords(target)
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

type PreviewState = { candidateId: string } & ({ state: 'busy' } | { state: 'done'; view: KindDesignPreview } | { state: 'failed'; error: string })

export function useKindDesign({ enabled, root, assetId, stage, runs, busy, going, setBusy, apply, onStage, nextLabel }: {
  enabled: boolean
  root: string
  assetId: string
  stage: StageView
  runs: RunView[]
  busy: boolean
  /** A 시안 request is going. */
  going: boolean
  setBusy: (busy: boolean) => void
  apply: (result: StageResult) => void
  onStage: (stageId: string, message?: string) => void
  /** The 픽셀 단계's name, for 「받기 · 픽셀 단계로」. */
  nextLabel: string
}) {
  const target = { root, assetId, stageId: DESIGN }
  const candidates = enabled ? stage.design?.candidates ?? [] : []
  const picked = enabled ? stage.design?.pickedId ?? null : null
  const pickedCandidate = candidates.find(({ id }) => id === picked) ?? null

  // The picked 시안 at game size, worked out by the kind's own conversion (the 픽셀 단계 starts from the same).
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    setPreview(null)
    if (!picked) return
    let live = true
    const candidateId = picked
    setPreview({ candidateId, state: 'busy' })
    void window.aixelDesignRedraw.preview(target, { candidateId, source: 'design' }).then(
      (r) => live && setPreview(r.ok ? { candidateId, state: 'done', view: r.view } : { candidateId, state: 'failed', error: r.error }),
      (e: unknown) => live && setPreview({ candidateId, state: 'failed', error: errorText(e) }))
    return () => {
      live = false
    }
  }, [root, assetId, picked, pickedCandidate?.blob, tries])
  const shown = preview?.candidateId === picked ? preview : null
  const view = shown?.state === 'done' ? shown.view : null
  // 리뷰 3: an item's 긴 변 is the draft's of the 픽셀화 원본 picked now, so the 개선한 시안 is worked out too.
  const [improvedPreview, setImprovedPreview] = useState<KindDesignPreview | null>(null)
  const longSideOf = (v: KindDesignPreview | null | undefined): number | null => v?.targetSize.kind === 'item' ? v.targetSize.longSide ?? null : null
  const longSide = longSideOf(view)

  // A 시안 already confirmed is confirmed again as a new 판 with another 픽셀화 결과 (the main process checks the run).
  const confirmWhy = stage.confirmWhy === ALREADY_CONFIRMED ? null : stage.confirmWhy
  const takeBlock = confirmWhy ?? (stage.confirmReason ? '확정 까닭 필요' : !stage.draft ? '고른 시안 없음' : null)
  // 받기: take the 픽셀화 결과, confirm the 시안 with it, and run the 픽셀 단계 from that 판 (the run takes the result as it is).
  const take = async (runId: string): Promise<void> => {
    if (!picked || !stage.draft) return
    const documentHash = stage.draft.documentHash
    setBusy(true)
    try {
      const taken = await window.aixelDesignRedraw.act(target, { kind: 'decide-pixelization', candidateId: picked, runId, take: true })
      if (!taken.ok) return apply({ ok: false, error: taken.error, stage: null })
      const result = await window.aixelStages.confirmStage(target, documentHash, null, { candidateId: picked, runId })
      apply(result)
      if (!result.ok) return
      const pixel = { root, assetId, stageId: PIXEL }
      const next = await window.aixelStages.readStage(pixel)
      const started = await window.aixelRuns.startRun({
        target: pixel, task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: nextLabel },
        seenDraftHash: next.ok ? next.stage.draft?.documentHash ?? null : null,
        ...(result.stage.versions.at(-1) ? { inputVersion: result.stage.versions.at(-1)!.version } : {})
      })
      onStage(PIXEL, (started.ok ? started.message : started.error) ?? undefined)
    } catch (e) {
      apply({ ok: false, error: errorText(e), stage: null })
    } finally {
      setBusy(false)
    }
  }
  const improve = useDesignImprove({
    enabled, root, assetId, stageId: DESIGN, candidates, picked, busy, refreshing: false, going, runs,
    preview: pickedCandidate ? {
      src: view?.preview ?? null,
      line: view ? kindTargetWords(view.targetSize, longSide) : shown?.state === 'failed' ? '계산 실패' : '계산 중',
      failed: shown?.state === 'failed' ? shown.error : null,
      fit: view ? fitShares({ fit: view.fit, sourceSize: pickedCandidate, gameSize: view.targetSize }) : null,
      retry: () => setTries((n) => n + 1)
    } : null,
    targetText: (t, source) => kindTargetWords(t, source === 'improved' ? longSideOf(improvedPreview) : longSide),
    itemLongSide: (source) => source === 'improved' ? longSideOf(improvedPreview) : longSide,
    editTarget: false, takeLabel: `받기 · ${nextLabel} 단계로`,
    takeBlock, take: (runId) => take(runId),
    handedVersion: stage.state === 'confirmed' ? stage.design?.confirmed.at(-1)?.version ?? null : null
  })
  const improvedHash = improve.record?.improved?.hash ?? null
  useEffect(() => {
    setImprovedPreview(null)
    if (!picked || !improvedHash) return
    let live = true
    void window.aixelDesignRedraw.preview(target, { candidateId: picked, source: 'improved' }).then(
      (r) => live && r.ok && setImprovedPreview(r.view), () => undefined)
    return () => {
      live = false
    }
  }, [root, assetId, picked, improvedHash])
  // What holds the 시안 list, 확정 and a new 시안 request while this flow works.
  const why = improve.redrawing ? '이미지 개선 중' : improve.pixelizing ? '픽셀화 중' : improve.edit ? '남길 특징 고치는 중' : null
  // 확정 hands the 픽셀화 결과 taken when it is the 쓸 그림.
  const confirmTake = picked && improve.useRedraw && improve.usedRunId ? { candidateId: picked, runId: improve.usedRunId } : undefined
  // 리뷰 1·2: the confirmed 시안 whose 쓸 그림 is not what its 판 handed over (a 받기 whose 확정 failed, or 게임 크기
  // 미리보기 again after a 픽셀화 결과) is confirmed again as a new 판.
  const kept = stage.design?.confirmed.at(-1) ?? null
  const keptRun = kept ? improve.redraw.view?.confirmed[String(kept.version)]?.runId ?? null : null
  const again = enabled && stage.state === 'confirmed' && picked !== null && picked === kept?.candidateId && improve.redraw.view !== null &&
    (confirmTake?.runId ?? null) !== keptRun
  const useCard = pickedCandidate && improve.usedRunId ? (
    <section className="card px-card" aria-label="쓸 그림">
      <div className="task-line"><span className="hint">쓸 그림</span>{improve.useSeg}</div>
    </section>
  ) : null
  return { improve, why, confirmTake, again, useCard }
}
