import { useCallback, useEffect, useState } from 'react'
import type { RunTool, RunView } from '../../../shared/runs'
import type { DesignCandidate, DesignFeature } from '../../../shared/stages'
import { DEFAULT_PIXELIZATION_TOOL, PIXELIZATION_AIS, type PixelizationDisplay, type PixelizationDraftMethod, type PixelizationSize, type PixelizationTargetSize } from '../../../shared/styles'
import { useStageSettings } from '../../common/StageSettings'
import {
  boxToShare, ErrorDetail, featureForAi, FEATURE_COLORS, FeatureCard, FeaturePicture, mapBox, runRedraw, SideBySideToggle,
  StyleImagesColumn, styleWord, UNREADABLE_STYLE, useDesignRedrawView, type FeatureEdit
} from './DesignRedraw'
import {
  ImproveCard, improveStateWord, PixelizeCard, pixelizeStateWord, StepCompare, StepFlow, type FlowView, type ImproveState, type PixelizeState,
  type PixelizeTarget
} from './DesignPixelize'

/**
 * W79 · W80 한 시안의 남길 특징 → 이미지 개선 → 픽셀화 → 받기, shared by the character's 디자인 고르기 and the 디자인
 * stage of an item, a prop and a drawn effect. The caller gives what differs: the 게임 크기 미리보기 beside the 시안, the
 * target's words, whether the target can be changed here, and what 받기 does after the result is taken.
 */

// The character map opens after the design workspace unmounts. Keep an explicit skip distinct
// from picking the original as the pixelization source after receiving an improvement.
export const designSourceKey = (root: string, assetId: string, picked: string): string =>
  `aixel.designWorkspace.source:${root}:${assetId}:${picked}`

type DesignSource = 'improved' | 'design' | 'skipped' | null

type Box = { x: number; y: number; width: number; height: number }

/** The 게임 크기 미리보기 of the picked 시안, shown beside it under 남길 특징. */
export type ImprovePreview = {
  src: string | null
  /** e.g. 「32×32 · 12색」, or 「계산 중」. */
  line: string
  failed: string | null
  fit: { from: Box; to: Box } | null
  retry: () => void
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Two targets ask for the same picture (an item's 긴 변 is the draft's own, so it is not compared). */
function sameTarget(a: PixelizeTarget, b: PixelizeTarget): boolean {
  return a.width === b.width && a.height === b.height && (a.kind ?? null) === (b.kind ?? null) && (a.characterHeight ?? null) === (b.characterHeight ?? null)
}

export function useDesignImprove({ root, assetId, stageId, candidates, picked, busy, refreshing, going, runs, preview, targetText, itemLongSide, editTarget,
  takeLabel, takeBlock, take, handedVersion, enabled = true }: {
  /** Off: the asset is not read (a stage screen that does not show this flow). */
  enabled?: boolean
  root: string
  assetId: string
  stageId: string
  candidates: readonly DesignCandidate[]
  picked: string | null
  busy: boolean | 'sending'
  refreshing: boolean
  /** A 시안 request is going. */
  going: boolean
  runs: RunView[]
  preview: ImprovePreview | null
  /** The target's words for the 픽셀화 원본 picked now (an item's 긴 변 is the draft's own). */
  targetText: (target: PixelizeTarget | null, source: 'improved' | 'design') => string
  itemLongSide?: (source: 'improved' | 'design') => number | null
  /** The character's target is changed in the size dialog. A kind's comes from its settings. */
  editTarget: boolean
  takeLabel: string
  /** Why the 픽셀화 결과 cannot be taken now (확정할 수 없음), apart from this flow's own reasons. */
  takeBlock: string | null
  /** Takes the 픽셀화 결과 `runId` and goes on (확정, the next stage). */
  take: (runId: string, how: { targetSize: PixelizationTargetSize; source: 'improved' | 'design'; draftMethod: PixelizationDraftMethod }) => Promise<void>
  /** The 디자인 판 confirmed now (the stage is confirmed), or null: a 픽셀화 결과 it handed on is 확정함. */
  handedVersion: number | null
}) {
  const pickedCandidate = candidates.find(({ id }) => id === picked) ?? null
  const redraw = useDesignRedrawView(root, assetId, enabled)
  const record = picked ? redraw.view?.candidates[picked] ?? null : null
  const redrawing = Object.values(redraw.view?.candidates ?? {}).some(({ running }) => running !== null)
  // A 픽셀화 asked here and not yet seen running in the asset still holds the screen.
  const [pxAsked, setPxAsked] = useState<{ candidateId: string; runId: string; startedAt: number; display?: PixelizationDisplay } | null>(null)
  const pixelizing = pxAsked !== null || Object.values(redraw.view?.candidates ?? {}).some(({ pixelization }) => pixelization?.running)
  const [edit, setEdit] = useState<FeatureEdit | null>(null)
  const [redrawError, setRedrawError] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())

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
      const r = await window.aixelStyles.suggestFeatures({ root, assetId, stageId, candidateId })
      if (!r.ok) return setSuggest({ candidateId, busy: false, error: r.error, empty: false })
      const size = candidates.find(({ id }) => id === candidateId) ?? { width: 1, height: 1 }
      const shared = r.value.features.map((f) => ({ ...f, box: boxToShare(f.box, size), ...(f.sample && { sample: {
        ...boxToShare(f.sample, size), ...(f.sample.erase && { erase: f.sample.erase.map((area) => boxToShare(area, size)) })
      } }) }))
      const saved = await redraw.act({ kind: 'features', candidateId, features: shared, removed: [] })
      setSuggest({ candidateId, busy: false, error: saved ?? (r.value.warnings.join(' ') || null), empty: saved === null && r.value.features.length === 0 })
    } catch (e) {
      setSuggest({ candidateId, busy: false, error: errorText(e), empty: false })
    }
  }
  const [showFeatures, setShowFeatures] = useState(true)
  const [selectedFeature, setSelectedFeature] = useState<string | null>(null)
  const [sideBySide, setSideBySide] = useState(false)
  const candidateStyle = record?.style ?? null
  const styleUnreadable = record?.styleUnreadable ?? false
  const styleOff = styleUnreadable ? UNREADABLE_STYLE : candidateStyle?.missing ? '화풍 찾을 수 없음' : null
  const running = record?.running ?? null
  const seconds = (iso: string): number => Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  useEffect(() => {
    if (!running && !pixelizing) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running?.runId, pixelizing])
  // Reopening a running request picks up its progress from the asset.
  useEffect(() => {
    if (!pixelizing) return
    const timer = setInterval(() => redraw.refresh(), 1000)
    return () => clearInterval(timer)
  }, [pixelizing])

  // What this 시안 is at: the view shown under the flow line, 건너뛰기, 픽셀화 원본과 목표 (per 시안, reset on another pick).
  const [shown, setShown] = useState<{ candidate: typeof picked; view: FlowView } | null>(null)
  const shownView = shown?.candidate === picked ? shown.view : null
  const setShownView = useCallback((view: FlowView) => setShown({ candidate: picked, view }), [picked])
  const [sourceChoice, setSourceChoice] = useState<{ key: string | null; value: DesignSource } | null>(null)
  const { settings, error: settingsError } = useStageSettings()
  const sourceKey = picked ? designSourceKey(root, assetId, picked) : null
  const sourcePick = sourceChoice?.key === sourceKey ? sourceChoice.value : sourceKey ? sessionStorage.getItem(sourceKey) : null
  const skipped = sourcePick === 'skipped'
  const setSourcePick = (value: DesignSource): void => {
    setSourceChoice({ key: sourceKey, value })
    if (!sourceKey) return
    if (!value) return sessionStorage.removeItem(sourceKey)
    sessionStorage.setItem(sourceKey, !editTarget && value === 'skipped' ? 'design' : value)
  }
  const pxToolKey = `aixel.pixelizationTool:${root}:${assetId}`
  const [pxTool, setPxTool] = useState(() => {
    const saved = localStorage.getItem(pxToolKey)
    return PIXELIZATION_AIS.find((tool) => tool === saved) ?? DEFAULT_PIXELIZATION_TOOL
  })
  const pickPxTool = (tool: RunTool): void => {
    localStorage.setItem(pxToolKey, tool)
    setPxTool(tool)
  }
  const draftKey = editTarget && picked ? `aixel.designWorkspace.draft:${root}:${assetId}:${picked}` : null
  const draftMethod: PixelizationDraftMethod = draftKey && localStorage.getItem(draftKey) === 'dominant' ? 'dominant' : 'area'
  const sizeKey = picked ? `aixel.designWorkspace.size:${root}:${assetId}:${picked}` : null
  const [temporaryTarget, setTemporaryTarget] = useState<PixelizationSize | null>(null)
  const [rememberedTarget, setRememberedTarget] = useState<{ key: string; value: PixelizationSize } | null>(null)
  const storedSize = sizeKey ? sessionStorage.getItem(sizeKey)?.split('×').map(Number) : undefined
  const targetPick = sizeKey ? rememberedTarget?.key === sizeKey ? rememberedTarget.value
    : storedSize?.length === 3 && storedSize.every((n) => Number.isInteger(n) && n >= 8 && n <= 512) && storedSize[2] <= storedSize[1] - 2
      ? { width: storedSize[0], height: storedSize[1], characterHeight: storedSize[2] } : null : temporaryTarget
  const [pxError, setPxError] = useState<string | null>(null)
  useEffect(() => {
    setSourceChoice(null)
    setTemporaryTarget(null)
    setPxError(null)
  }, [picked])
  const last = record?.last ?? null
  const improved = record?.improved ?? null
  const improvedReady = last?.state === 'improved' || last?.state === 'ready' ? last : null
  const improveState: ImproveState = running ? { kind: 'running', seconds: seconds(running.startedAt) }
    : improvedReady ? { kind: 'ready' }
      : last?.state === 'draw-failed' || last?.state === 'fit-failed' ? { kind: 'failed', error: last.error }
        : last?.state === 'canceled' ? { kind: 'canceled' } : { kind: 'none' }
  const px = record?.pixelization ?? null
  const pxRunning = px?.running ?? null
  const pxLast = px?.last ?? null
  const pxReceived = px?.received ?? null
  const pxAskedHere = pxAsked?.candidateId === picked && picked !== null
  const pxState: PixelizeState = pxRunning ? (pxRunning.phase === 'draft' ? { kind: 'draft', seconds: seconds(pxRunning.startedAt) }
    : { kind: 'ai', tool: pxRunning.tool ?? DEFAULT_PIXELIZATION_TOOL, seconds: seconds(pxRunning.startedAt) })
    : pxAskedHere ? { kind: 'draft', seconds: Math.max(0, Math.round((now - pxAsked.startedAt) / 1000)) }
      : pxError ? { kind: 'failed', error: pxError }
        : pxLast?.state === 'ready' ? { kind: 'ready' }
          : pxLast?.state === 'failed' ? { kind: 'failed', error: pxLast.error }
            : pxLast?.state === 'canceled' ? { kind: 'canceled' } : { kind: 'none' }
  // 픽셀화 원본: the 개선한 시안 taken, unless the person picked the 시안 (or skipped 이미지 개선).
  const source: 'improved' | 'design' = sourcePick === 'design' || skipped || !improved ? 'design' : 'improved'
  const pxTarget: PixelizeTarget | null = (editTarget ? targetPick : null) ?? redraw.view?.pixelizationDefaults ?? null
  const longSide = pxTarget?.kind === 'item' ? itemLongSide?.(source) : null
  const dialogTarget = pxTarget?.kind === 'item' && longSide ? { ...pxTarget, longSide } : pxTarget
  const sourcePicture = source === 'improved' ? improved?.src ?? null : pickedCandidate?.preview ?? null
  const pixelSizeGame = redraw.view?.pixelSizeGame ?? null
  const paletteName = redraw.view?.palette?.name ?? '시안에서 뽑기'

  const featurePixels = (): DesignFeature[] => pickedCandidate ? (record?.features ?? []).map((f) => featureForAi(f, pickedCandidate)) : []

  const busyWhy = going ? '시안 요청 중' : !!busy || refreshing ? '작업 중' : edit ? '남길 특징 고치는 중' : redrawing ? '이미지 개선 중' : pixelizing ? '픽셀화 중' : null
  const improveWhy = !pickedCandidate ? '고른 시안 없음' : styleOff ?? busyWhy
  const startImprove = async (): Promise<void> => {
    if (!picked || !record || !pickedCandidate) return
    setRedrawError(null)
    if (skipped) setSourcePick('design')
    setShownView('이미지 개선')
    const error = await runRedraw(root, assetId, pickedCandidate, record.features ?? [], redraw.act)
    if (error) setRedrawError(error)
  }
  const stopImprove = async (): Promise<void> => {
    if (!picked || !running) return
    await window.aixelStyles.cancelRedraw({ root, assetId, stageId, candidateId: picked, runId: running.runId }).catch(() => undefined)
    await act({ kind: 'stop', candidateId: picked, runId: running.runId })
  }
  const heightWhy = pxTarget?.characterHeight !== undefined && pxTarget.characterHeight > pxTarget.height - 2 ? '키는 캔버스 세로보다 2px 이상 작아야 합니다.' : null
  const pxWhy = !pickedCandidate ? '고른 시안 없음' : styleOff ?? busyWhy ?? heightWhy
    ?? (improvedReady ? '개선한 시안 받기 전' : !pxTarget ? '크기 읽을 수 없음' : !settings ? settingsError ?? '실행 설정 읽는 중' : null)
  const sourceHash = source === 'improved' ? improved?.hash : pickedCandidate?.blob
  const resultStaleWhy = (result: { targetSize: PixelizeTarget; sourceHash: string; draftMethod?: PixelizationDraftMethod } | null): string | null => !result ? null
    : !pxTarget || !sameTarget(result.targetSize, pxTarget) ? '목표 크기가 바뀌었습니다. 다시 픽셀화해 주세요.'
      : result.sourceHash !== sourceHash ? '원본이 바뀌었습니다. 다시 픽셀화해 주세요.'
        : (result.draftMethod ?? 'area') !== draftMethod ? '초안 방식이 바뀌었습니다. 다시 픽셀화해 주세요.' : null
  const staleWhy = resultStaleWhy(pxLast?.state === 'ready' ? pxLast : null)
  const takeWhy = busyWhy ?? staleWhy ?? heightWhy ?? takeBlock
  const startPixelize = async (): Promise<void> => {
    if (!picked || pxWhy) return
    const runId = crypto.randomUUID()
    setPxError(null)
    setShownView('픽셀화')
    const startedAt = Date.now()
    setNow(startedAt)
    setPxAsked({ candidateId: picked, runId, startedAt })
    try {
      const r = await window.aixelStyles.pixelize({ root, assetId, stageId, candidateId: picked, runId, source, tool: pxTool,
        features: featurePixels(), ...(editTarget ? { draftMethod, ...(targetPick && { targetSize: targetPick }) } : {}) },
      (display) => setPxAsked((current) => current?.runId === runId ? { ...current, display } : current))
      if (!r.ok) setPxError(r.error)
    } catch (e) {
      setPxError(errorText(e))
    } finally {
      setPxAsked(null)
      redraw.refresh()
    }
  }
  const stopPixelize = async (): Promise<void> => {
    const runId = pxRunning?.runId ?? (pxAskedHere ? pxAsked!.runId : null)
    if (!picked || !runId) return
    await window.aixelStyles.cancelPixelize({ root, assetId, stageId, candidateId: picked, runId }).catch((e: unknown) => setPxError(errorText(e)))
    redraw.refresh()
  }

  const featureCount = record?.features?.length ?? 0
  const attach = ['이미지 개선·픽셀화 참고', `특징 ${featureCount}`, candidateStyle ? styleWord(candidateStyle) : '화풍 없음'].join(' · ')
  const featureCard = (numbers = false): React.JSX.Element => (
    <FeatureCard record={record} edit={edit} setEdit={(e) => { setEdit(e); if (e) setShownView('남길 특징') }}
      locked={!!busy || refreshing || redrawing || pixelizing || !!suggestHere?.busy}
      suggest={{ busy: !!suggestHere?.busy, error: suggestHere?.error ?? null, empty: !!suggestHere?.empty, run: () => void askSuggest() }}
      onSave={(f: DesignFeature[], removed: DesignFeature[]) => { if (picked) void act({ kind: 'features', candidateId: picked, features: f, removed }) }}
      attach={attach} figure={numbers ? { selectedId: selectedFeature, select: (id) => { setSelectedFeature(id); setShowFeatures(true) } } : undefined} />
  )
  const recordFeatures = async (): Promise<boolean> => !!picked && !!record && (record.features !== null ||
    await act({ kind: 'features', candidateId: picked, features: [], removed: record.removed }))
  const decideImprove = async (receive: boolean): Promise<boolean> => {
    if (!picked || !improvedReady) return false
    const ok = await act({ kind: 'decide', candidateId: picked, runId: improvedReady.runId, take: receive })
    if (ok && receive) setSourcePick(null)
    return ok
  }
  const skipImprove = (): void => {
    setSourcePick('skipped')
    setShownView('픽셀화')
  }
  const selectSource = (value: 'design' | 'improved'): void => {
    setSourcePick(value)
  }
  const selectTarget = editTarget ? (value: PixelizationSize, method: PixelizationDraftMethod): void => {
    if (draftKey) localStorage.setItem(draftKey, method)
    if (!sizeKey) return setTemporaryTarget(value)
    sessionStorage.setItem(sizeKey, `${value.width}×${value.height}×${value.characterHeight}`)
    setRememberedTarget({ key: sizeKey, value })
  } : null
  const decidePixelize = (receive: boolean): void => {
    if (!picked || pxLast?.state !== 'ready') return
    if (!receive) {
      void act({ kind: 'decide-pixelization', candidateId: picked, runId: pxLast.runId, take: false })
      return
    }
    if (!pxTarget || takeWhy) return
    setRedrawError(null)
    void take(pxLast.runId, { targetSize: pxLast.targetSize, source, draftMethod }).finally(() => redraw.refresh())
  }
  const improveCard = pickedCandidate ? (
    <ImproveCard state={improveState} received={improved !== null} skipped={skipped} why={improveWhy} busy={!!busy}
      attach={`붙임 · 특징 ${featureCount} · ${candidateStyle ? `${styleWord(candidateStyle)} 대표 그림` : '화풍 없음'}`}
      onStart={() => void startImprove()} onStop={() => void stopImprove()}
      onDecide={decideImprove} onSkip={skipImprove} />
  ) : null
  const pixelizeCard = pickedCandidate ? (
    <PixelizeCard key={pickedCandidate.id} state={pxState} received={pxReceived !== null} target={dialogTarget} words={targetText(pxTarget, source)}
      game={pixelSizeGame} picture={sourcePicture} paletteName={paletteName}
      setTarget={selectTarget} draftMethod={draftMethod} tool={pxRunning?.tool ?? pxTool} setTool={pickPxTool} source={source}
      setSource={selectSource} improved={improved !== null}
      why={pxWhy} takeWhy={takeWhy} heightWhy={heightWhy} busy={!!busy} takeLabel={takeLabel} onStart={() => void startPixelize()} onStop={() => void stopPixelize()}
      onDecide={decidePixelize} />
  ) : null

  const autoView: FlowView = pxRunning || pxLast || pxReceived || skipped ? '픽셀화' : running || last || improved ? '이미지 개선' : '남길 특징'
  const view: FlowView = edit ? '남길 특징' : shownView ?? autoView

  // Feature boxes on the 시안 and, the way the conversion moved the 시안's body, on the 게임 크기 미리보기.
  const shownFeatures = (record?.features ?? []).map((feature, i) => ({ feature, color: FEATURE_COLORS[i % FEATURE_COLORS.length], box: feature.box }))
  const movingBox = edit?.kind === 'move' ? edit.box : null
  const onSource = shownFeatures.map((f) => edit?.kind === 'move' && edit.id === f.feature.id && movingBox ? { ...f, box: movingBox } : f)
  const fit = preview?.fit ?? null
  const onPreview = fit ? onSource.map((f) => ({ ...f, box: mapBox(f.box, fit.from, fit.to) })) : []
  const improveWord = improveStateWord(improveState, improved !== null, skipped)
  const pxWord = pixelizeStateWord(pxState, pxReceived !== null)
  const pxShown = pxLast?.state === 'ready' ? pxLast : pxReceived
  const isHanded = pxReceived !== null && handedVersion !== null && redraw.view?.confirmed[String(handedVersion)]?.runId === pxReceived.runId
  const sampleEdit = edit?.kind === 'sample' ? edit : null
  const currentSample = record?.features?.find((feature) => feature.id === sampleEdit?.id)?.sample
  const saveSample = (box?: DesignFeature['box']): void => {
    if (!picked || !sampleEdit || !record?.features) return
    let sample: DesignFeature['sample'] = box
    if (sampleEdit.erase && box && currentSample) {
      const x = Math.max(box.x, currentSample.x)
      const y = Math.max(box.y, currentSample.y)
      const width = Math.min(box.x + box.width, currentSample.x + currentSample.width) - x
      const height = Math.min(box.y + box.height, currentSample.y + currentSample.height) - y
      if (width <= 0 || height <= 0) return
      sample = { ...currentSample, erase: [...currentSample.erase ?? [], { x, y, width, height }] }
    }
    const features = record.features.map((f) => f.id === sampleEdit.id ? { ...f, sample } : f)
    void act({ kind: 'features', candidateId: picked, features, removed: record.removed })
    setEdit(null)
  }
  const featurePicture = (numbers = false, showPreview = true): React.JSX.Element | null => pickedCandidate ? (
        <div className="redraw-row px-row">
          <div className="redraw-col">
            <div className="redraw-col-head">
              <span className="strong">시안 {pickedCandidate.number}</span>
              {editTarget && featureCount ? <>
                <select aria-label="색 표본" value={sampleEdit?.id ?? ''} disabled={!!busyWhy && !sampleEdit}
                  onChange={(e) => {
                    setShowFeatures(true)
                    setEdit({ kind: 'sample', id: e.currentTarget.value, box: null })
                  }}>
                  <option value="" disabled>색 표본</option>
                  {record?.features?.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
                {sampleEdit ? <>
                  {currentSample ? <button type="button" className="btn" aria-pressed={!!sampleEdit.erase}
                    onClick={() => setEdit({ ...sampleEdit, erase: !sampleEdit.erase })}>일부 지우기</button>
                    : <span className="hint">끌어서 지정</span>}
                  <button type="button" className="btn" onClick={() => saveSample()}>표본 지우기</button>
                  <button type="button" className="btn" onClick={() => setEdit(null)}>취소</button>
                </> : null}
              </> : null}
              {!sampleEdit && <span className="chip chip-wait">{styleWord(candidateStyle)}</span>}
            </div>
            <FeaturePicture src={pickedCandidate.preview} alt={`시안 ${pickedCandidate.number}과 남길 특징`} features={sampleEdit ? onSource.filter(({ feature }) => feature.id === sampleEdit.id) : onSource}
              sampleId={sampleEdit?.id} shown={showFeatures || edit !== null} numbers={numbers} selectedId={numbers ? selectedFeature : null}
              draw={edit !== null} pending={edit?.box ?? null}
              onDrawn={(box) => sampleEdit ? saveSample(box) : edit && setEdit({ ...edit, box })} />
          </div>
          {showPreview && <div className="redraw-col">
            <div className="redraw-col-head"><span className="strong">게임 크기 미리보기</span>
              <span className="hint">{preview?.line ?? '계산 중'}</span></div>
            {preview?.failed ? (
              <div className="redraw-picture redraw-failed">
                <div className="redraw-steps" role="status">
                  <span className="strong">계산 실패</span>
                  <button type="button" className="btn" onClick={preview.retry}>다시 계산</button>
                  <ErrorDetail text={preview.failed} />
                </div>
              </div>
            ) : <FeaturePicture src={preview?.src ?? null} alt="게임 크기 미리보기와 남길 특징" features={onPreview} shown={showFeatures} draw={false} pixel numbers={numbers} selectedId={numbers ? selectedFeature : null} />}
          </div>}
          <StyleImagesColumn style={candidateStyle} on={sideBySide && !!candidateStyle && !candidateStyle.missing} />
        </div>
  ) : null
  const panel = (() => {
    if (!pickedCandidate) return null
    if (view === '남길 특징') return featurePicture()
    if (view === '이미지 개선') {
      return (
        <StepCompare key={`${picked}|improve|${improvedReady?.runId ?? improved?.runId ?? ''}`} label="이미지 개선 비교"
          before={{ name: `시안 ${pickedCandidate.number}`, src: pickedCandidate.preview }}
          after={{ name: improvedReady ? '개선한 시안 · 받기 전' : '개선한 시안', src: improvedReady?.original ?? improved?.src ?? null }}
          size={pickedCandidate} zooms={false} note={improveState.kind === 'none' ? '개선한 시안 없음' : `개선한 시안 · ${improveWord}`} />
      )
    }
    const size = pxShown?.targetSize ?? pxTarget ?? { width: 64, height: 64 }
    const fallback = source === 'improved' && improved ? improved.src : pickedCandidate.preview
    return (
      <>
        <StepCompare key={`${picked}|px|${pxShown?.runId ?? ''}|${size.width}×${size.height}`} label="픽셀화 비교"
          before={{ name: pxShown?.picture ? '큰 그림' : pxShown ? '픽셀화 원본' : source === 'improved' ? '개선한 시안' : `시안 ${pickedCandidate.number}`, src: pxShown?.picture ?? pxShown?.source ?? fallback }}
          after={{ name: `픽셀화 결과 · ${size.width}×${size.height}px${pxLast?.state === 'ready' ? ' · 받기 전' : ''}`, src: pxShown?.result ?? null, pixel: true }}
          size={size} zooms note={pxState.kind === 'none' ? '픽셀화 결과 없음' : `픽셀화 결과 · ${pxWord}`} />
        {(!pxShown || pxShown.draft) && <details className="px-draft">
          <summary className="btn">앱 초안 보기</summary>
          {pxShown ? (
            <figure>
              <img className="redraw-pixel" src={pxShown.draft} alt="앱 초안" style={{ width: size.width * 4, height: size.height * 4 }} />
              <figcaption className="hint">앱 초안 · {size.width}×{size.height}</figcaption>
            </figure>
          ) : <p className="hint">앱 초안 없음</p>}
        </details>}
      </>
    )
  })()
  const work = pickedCandidate ? (
    <section className="redraw-work" aria-label="고른 시안 작업">
      <StepFlow candidate={pickedCandidate} shown={view} onShow={setShownView} steps={[
        { name: '시안 고르기', state: `시안 ${pickedCandidate.number}` },
        { name: '남길 특징', state: edit ? '고치는 중' : record?.features === null ? '제안 없음' : `${featureCount}개` },
        { name: '이미지 개선', state: improveWord },
        { name: '픽셀화', state: pxWord },
        { name: '받기', state: isHanded ? '확정함' : pxReceived ? '받음' : '대기' }
      ]} />
      <div className="px-panel">{panel}</div>
      <div className="redraw-toggles">
        <button type="button" className="btn" aria-pressed={showFeatures} disabled={view !== '남길 특징'} onClick={() => setShowFeatures(!showFeatures)}>특징 표시 · {showFeatures ? '켬' : '끔'}</button>
        <SideBySideToggle style={candidateStyle} on={sideBySide} setOn={setSideBySide} unreadable={styleUnreadable} />
      </div>
    </section>
  ) : null

  // 픽셀화 결과 taken (or, in an older record, the 다시 그린 안 taken): what 확정 hands over when it is the 쓸 그림.
  const usedRunId = record?.pixelization?.received?.runId ?? record?.received?.runId ?? null
  const useRedraw = record?.use === 'redraw' && usedRunId !== null
  const useSeg = pickedCandidate ? (
    <div className="seg redraw-use" role="group" aria-label="쓸 그림">
      <button type="button" aria-pressed={!useRedraw} disabled={redrawing || pixelizing || !!busy} onClick={() => { if (picked) void act({ kind: 'use', candidateId: picked, use: 'preview' }) }}>
        <span className="redraw-mark">{useRedraw ? '' : '✓'}</span>게임 크기 미리보기
      </button>
      <button type="button" aria-pressed={useRedraw} disabled={redrawing || pixelizing || !!busy || !usedRunId} onClick={() => { if (picked) void act({ kind: 'use', candidateId: picked, use: 'redraw' }) }}>
        <span className="redraw-mark">{useRedraw ? '✓' : ''}</span>픽셀화 결과
      </button>
    </div>
  ) : null

  const editing = sampleEdit?.erase ? '표본에서 지울 부분을 끌어 주세요' : sampleEdit ? '색 표본을 시안에 그려 주세요' : edit ? (edit.kind === 'move' ? `${record?.features?.find(({ id }) => id === edit.id)?.name ?? '특징'} 옮기는 중` : '특징 더하는 중') : null
  // Of an ended 이미지 개선 and 픽셀화, the newer one speaks first (건너뛰기 comes after the 이미지 개선 it skips).
  const pxEnded = pxState.kind === 'failed' ? '픽셀화하지 못함'
    : pxState.kind === 'canceled' ? (pxReceived ? '픽셀화 그만둠 · 받은 결과 그대로' : '픽셀화 그만둠') : null
  const improveEnded = skipped ? '이미지 개선 건너뜀'
    : improveState.kind === 'failed' ? '이미지 개선하지 못함'
      : improveState.kind === 'canceled' ? (improved ? '이미지 개선 그만둠 · 받은 시안 그대로' : '이미지 개선 그만둠') : null
  const pxNewer = pxError !== null || (pxLast !== null && (skipped || !last || Date.parse(pxLast.at) >= Date.parse(last.at)))
  const active = pxAskedHere ? pxAsked.display ?? pxRunning : pxRunning
  const progress = active?.progress ?? (pxRunning?.phase === 'ai' ? '손질 1/1' : editTarget ? '큰 그림 확인 중' : '초안 만드는 중')
  const statusWords = editing ?? (running ? `이미지 개선 중 · ${seconds(running.startedAt)}초`
    : pxState.kind === 'draft' || pxState.kind === 'ai' ? `${progress} · ${pxState.seconds}초`
    : pxState.kind === 'ready' ? `픽셀화 · ${pxWord}`
      : improvedReady ? '이미지 개선 · 받기 전'
        : (pxNewer ? pxEnded ?? improveEnded : improveEnded ?? pxEnded)
          ?? (useRedraw ? '픽셀화 결과 받음'
            : improved ? '개선한 시안 받음'
              : pickedCandidate ? `시안 ${pickedCandidate.number} 고름` : null))
  const referenceNotice = runs.filter((r) => r.target.stageId === stageId && (r.task.kind === 'stage' || r.task.kind === 'redo'))
    .sort((a, b) => b.number - a.number)[0]?.progress.referenceNotice
  const status = <p className="hint redraw-status" role="status">{[statusWords, referenceNotice].filter(Boolean).join(' · ')}{redrawError ? <span className="hint-warn"> · {redrawError}</span> : null}{redraw.error ? <span className="hint-warn"> · {redraw.error}</span> : null}</p>

  return {
    redraw, record, redrawing, pixelizing, edit, useRedraw, usedRunId, setRedrawError,
    work, features: featureCard(), improveCard, pixelizeCard, useSeg, status,
    workspace: {
      view, setView: setShownView, featurePicture: featurePicture(), numberedPicture: featurePicture(true, false),
      numberedFeatures: featureCard(true), recordFeatures, preview, status: statusWords, referenceNotice, error: redrawError ?? redraw.error,
      candidateStyle, styleUnreadable, featureCount, showFeatures, setShowFeatures, sideBySide, setSideBySide,
      improve: { state: improveState, before: pickedCandidate?.preview ?? null, after: improvedReady?.original ?? improved?.src ?? null,
        received: improved !== null, skipped, why: improveWhy, start: startImprove, stop: stopImprove, decide: decideImprove, skip: skipImprove },
      pixel: { state: pxState, shown: pxShown, previous: px?.previous, received: pxReceived, handed: isHanded, source, selectSource,
        sourcePicture, pixelSizeGame, paletteName,
        target: dialogTarget, words: targetText(pxTarget, source), selectTarget,
        defaults: settings?.runDefaults, runningEngine: active?.engine, tool: pxRunning?.tool ?? pxTool, selectTool: pickPxTool, draftMethod,
        why: pxWhy, takeWhy, staleWhy: resultStaleWhy(pxShown), heightWhy, takeLabel, start: startPixelize, stop: stopPixelize, decide: decidePixelize }
    }
  }
}
