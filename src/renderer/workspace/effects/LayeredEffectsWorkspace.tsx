import { DesignReferenceButton, useDesignReference } from '../../common/DesignReference'
import { useEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties } from 'react'
import type { StageEffect } from '../../../shared/effectStage'
import { STYLE_LABEL } from '../../../shared/effects/params'
import type { EffectLayer } from '../../../shared/effects/types'
import { baseLoopMs, effectLayerLife, effectLength, effectLoopMs, frameIndexAt, isEmptyLayer, localTime, type SampleSources } from '../../../shared/layered/sample'
import type { LayerPicturePart, LayerPictureRun } from '../../../shared/layered/pictureRequests'
import type { EffectLayeredStageView, LayeredDoc, LoopLayer, LoopLayerKind } from '../../../shared/layered/types'
import { LAYERED_LIMITS as LIMITS } from '../../../shared/layered/validate'
import type { StageResult, StageView } from '../../../shared/stages'
import { IconButton } from '../../common/IconButton'
import { EffectSendDialog } from '../../effects/EffectSendDialog'
import { EffectStageHost } from '../../effects/EffectStage'
import { ValueFields, ValueNumber } from '../../effects/ValueFields'
import { stageEffectOf, useCastMs, usePreview } from '../../layers/EffectLayerStage'
import { addEffectLayer, duplicateEffectLayer, setPlay, stepLayer } from '../../layers/effectLayerModel'
import { KIND_LABELS, removeLayer, renameLayer, setLayerBody, setLayerFields, toggleHidden, type Edit } from '../../layers/layerModel'
import { useLayerPictures } from '../../layers/useLayerPictures'
import { WorkspaceFrame } from '../WorkspaceFrame'
import { useTimelinePlayback } from '../timeline/playback'
import type { TimelineCommand, TimelineRow } from '../timeline/types'
import { WorkspaceTimeline } from '../timeline/WorkspaceTimeline'
import { EffectPixelCanvas } from './EffectPixelCanvas'
import { EffectSwatches } from './EffectSwatches'
import { useDraft, useShown, type Draft } from './draft'
import { HandleTags } from './HandleTags'
import { InnerDetails, useInnerValue } from './InnerValue'
import { LayerHandles } from './LayerHandles'
import { CAST_ROW, hasLoopLane, lastsAt, layerRowOrder, projectLayerTime, reorderEffectLayers, resizedPreview, shownLife, type LayerSize } from './layerHandleModel'
import { LoopLane } from './LoopLane'
import { RowOrder } from './RowOrder'
import { ValueHandles } from './ValueHandles'
import { timeScale } from './valueTime'
import './d4.css'

type Run = LayerPictureRun & { current: boolean }
const kinds = Object.keys(KIND_LABELS) as LoopLayerKind[]

/** The stage with the handles of what is picked. A drag draws this again, not the whole screen. */
function LayerStage({ draft, sizes, doc, sources, saved, sceneOf, layer, castMs, inner, handles, disabled, workspace, onPick, ...host }: Omit<ComponentProps<typeof EffectStageHost>, 'effect'> & {
  draft: Draft<LayeredDoc>; sizes: Draft<LayerSize>; doc: LayeredDoc; sources: SampleSources; saved: StageEffect | null
  sceneOf: (doc: LayeredDoc, sources: SampleSources) => StageEffect; layer?: LoopLayer; castMs: number
  inner: { layer: EffectLayer; draft: Draft<EffectLayer> } | null
  handles: boolean; disabled: boolean; workspace: NonNullable<ComponentProps<typeof EffectStageHost>['workspace']>; onPick: (id: string) => void
}): React.JSX.Element {
  const changed = useShown<LayeredDoc | null>(draft as Draft<LayeredDoc | null>, null)
  const size = useShown<LayerSize | null>(sizes as Draft<LayerSize | null>, null)
  const effect = useMemo(() => {
    if (!changed && !size) return saved
    // 기준점을 끄는 동안 그림은 제자리에 있고, 놓으면 붙는 곳에 맞춰집니다.
    const shown = { ...changed ?? doc, anchor: doc.anchor }
    const next = size ? resizedPreview(shown, sources, size) : { doc: shown, sources }
    return sceneOf(next.doc, next.sources)
  }, [changed, size, saved, doc, sources, sceneOf])
  const play = layer?.play
  const elapsed = workspace.time - (play?.delayMs ?? 0)
  const life = layer ? effectLayerLife(layer, castMs) : 0
  const unseen = elapsed < 0 || elapsed >= life || layer?.body.kind === 'values' && !elapsed
  const time = (changed || size) && play && unseen ? play.delayMs + Math.min(life * 0.5, 220) : workspace.time
  return <EffectStageHost {...host} effect={effect} workspace={{ ...workspace, time, effectTime: time, overlay: !handles ? undefined : (place) => {
    if (!inner || !layer) return <LayerHandles place={place} draft={draft} sizes={sizes} doc={doc} layerId={layer?.id ?? null} disabled={disabled} onPick={onPick} />
    const anchor = doc.anchor ?? { x: 0, y: 0 }
    return <ValueHandles key={inner.layer.id} draft={inner.draft} layer={inner.layer} disabled={disabled} place={{ ...place, scale: place.scale * (layer.scale ?? 1),
      x: place.x + (place.facing === 'left' ? -1 : 1) * (layer.x - anchor.x) * place.scale, y: place.y + (layer.y - anchor.y) * place.scale }} />
  } }} />
}

export function LayeredEffectsWorkspace({ root, assetId, assetName, stage, view, onLibrary, onClassic, applyStage }: {
  root: string; assetId: string; assetName: string; stage: StageView; view: EffectLayeredStageView
  onLibrary: () => void; onClassic?: (stageId: string) => void; applyStage: (result: StageResult, stageId: string) => void
}): React.JSX.Element {
  const { doc, palette } = view
  const stageId = stage.def.id
  const target = useMemo(() => ({ root, assetId, stageId }), [root, assetId, stageId])
  const reference = useDesignReference(target)
  const paintHost = useRef<HTMLDivElement>(null)
  const hash = stage.draft?.documentHash
  const version = stage.versions.at(-1)?.version
  const [picked, setPicked] = useState<string | null>(null)
  const layer = doc.layers.find(({ id }) => id === picked) ?? doc.layers[0]
  const [cutAt, setCutAt] = useState(0)
  const body = layer?.body
  const cut = body?.kind === 'frames' ? Math.min(cutAt, Math.max(0, body.cuts.length - 1)) : 0
  const cutId = body?.kind === 'frames' && body.cuts.length ? `cut-${cut + 1}` : undefined
  const [panel, setPanel] = useState<'add' | 'settings' | 'request' | 'scene' | null>(null)
  const togglePanel = (next: NonNullable<typeof panel>) => setPanel(panel === next ? null : next)
  const [inPaint, setInPaint] = useState(false)
  const [mask, setMask] = useState(false)
  const [erase, setErase] = useState(false)
  const [ink, setInk] = useState('')
  const [prompt, setPrompt] = useState<string | null>(null)
  const [history, setHistory] = useState<Run[]>([])
  const [candidate, setCandidate] = useState<{ id: string; index: number } | null>(null)
  const [asking, setAsking] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [note, setNote] = useState<string | null>(null)
  const [sending, setSending] = useState<{ gameId: string | null } | null>(null)
  const [gamePreview, savePreview, previewProblem] = usePreview(root, assetId)
  const castMs = useCastMs(root, gamePreview)
  const sources = useLayerPictures(view.images, '', palette)
  const length = Math.ceil(effectLength(doc, castMs))
  const [selectedMs, setSelectedMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [repeat, setRepeat] = useState(true)
  const playback = useTimelinePlayback({ startMs: 0, endMs: length, selectedMs, playing, setPlaying, repeat, setRepeat })
  const part: LayerPicturePart = body?.kind === 'scroll' ? mask ? 'mask' : 'pattern' : 'picture'
  const historyHere = history.filter((run) => run.layerId === layer?.id && run.part === part && run.cutId === cutId)
  const review = historyHere.find(({ id }) => id === candidate?.id)
  const index = candidate?.index ?? 0
  const candidateImage = review?.candidates[index]?.cuts[0]
  const picture = body?.kind === 'still' ? body.image : body?.kind === 'frames' ? body.cuts[cut]?.image
    : body?.kind === 'scroll' ? body[part === 'mask' ? 'mask' : 'pattern'] : null
  const width = body?.kind === 'scroll' && part === 'pattern' ? body.patternWidth : body && 'width' in body ? body.width : 0
  const height = body?.kind === 'scroll' && part === 'pattern' ? body.patternHeight : body && 'height' in body ? body.height : 0
  const canPaint = !!width && !!height
  const writable = !hash || busy || !!stage.heldWhy ? stage.heldWhy ?? '작업 중입니다.' : null

  useEffect(() => {
    let active = true
    void window.aixelStages.layerPictureHistory(target).then((result) => {
      if (active && result.ok) setHistory(result.runs)
    })
    return () => { active = false }
  }, [target, hash])

  const overlaySources = useLayerPictures(candidateImage ? { [candidateImage]: candidateImage } : {}, '', palette)
  const layerId = layer?.id
  const sceneOf = useMemo(() => (doc: LayeredDoc, sources: SampleSources) => {
    const layer = doc.layers.find(({ id }) => id === layerId)
    if (!layer || !candidateImage) return stageEffectOf(doc, sources, castMs, null)
    const ref = { hash: candidateImage, ext: 'png' as const }
    const { body } = layer
    if (body.kind === 'values') return stageEffectOf(doc, sources, castMs, null)
    const candidateBody = body.kind === 'still' ? { ...body, image: ref }
      : body.kind === 'scroll' ? { ...body, [part === 'mask' ? 'mask' : 'pattern']: ref }
      : { ...body, cuts: body.cuts.length ? body.cuts.map((item, i) => i === cut ? { ...item, image: ref } : item)
        : [{ image: ref, durationMs: 100 }] }
    return stageEffectOf(doc, sources, castMs, null, {
      layer: { ...layer, body: candidateBody },
      sources: { ...sources, picture: (blob) => blob.hash === ref.hash ? overlaySources.picture(blob) : sources.picture(blob) }
    })
  }, [castMs, layerId, part, cut, candidateImage, overlaySources])
  const scene = useMemo(() => sceneOf(doc, sources), [sceneOf, doc, sources])

  async function change(action: () => Promise<StageResult>): Promise<boolean> {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setNote(null)
    try {
      const result = await action()
      applyStage(result, stageId)
      setNote(result.ok ? result.message : result.error)
      return result.ok
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function edit(next: Edit, basis = hash): void {
    if (basis && !writable) void change(() => window.aixelStages.setLayered(target, basis, next.doc, next.reason))
  }

  const draft = useDraft<LayeredDoc>(busy, (doc, reason) => edit({ doc, reason }))
  const sizes = useDraft<LayerSize>(busy, ({ id, width, height }) => {
    if (hash) void change(() => window.aixelStages.resizeLayerPicture(target, hash, id, { mode: 'scale', width, height }))
  })
  const { inner, innerId, setInnerId } = useInnerValue(draft, doc, layer)

  function seek(ms: number): void {
    setPlaying(false)
    setSelectedMs(ms)
    if (body?.kind === 'frames' && layer?.play) {
      const elapsed = Math.max(0, ms - layer.play.delayMs)
      setCutAt(frameIndexAt(body, layer.play.lasts === 'once' ? elapsed * layer.speed : localTime(layer, elapsed)))
    }
  }

  function pick(id: string): void {
    if (id === layer?.id) return
    setPicked(id)
    setInnerId(null)
    setCutAt(0)
    setMask(false)
    setPrompt(null)
    setPanel(null)
    setCandidate(null)
    setPlaying(false)
    setSelectedMs(doc.layers.find((item) => item.id === id)?.play?.delayMs ?? 0)
  }

  function pickCut(next: number): void {
    setPlaying(false)
    setCutAt(next)
    setCandidate(null)
    if (layer?.play && body?.kind === 'frames') {
      const local = body.cuts.slice(0, next).reduce((ms, item) => ms + item.durationMs, 0)
      const loop = body.cuts.reduce((ms, item) => ms + item.durationMs, 0)
      const phase = layer.play.lasts === 'once' ? 0 : layer.phaseMs
      setSelectedMs(layer.play.delayMs + (loop ? (local - phase + loop) % loop : 0) / layer.speed)
    }
  }

  const lane = !!layer && hasLoopLane(layer)
  const shortest = body?.kind === 'frames' ? Math.min(...body.cuts.map(({ durationMs }) => durationMs / layer.speed)) : Infinity
  const { pxPerMs, tickMs } = timeScale(Math.max(500, length, castMs), shortest)
  const locked = !!stage.heldWhy || !hash
  const rowOrder = layerRowOrder(doc)
  const rows: TimelineRow[] = rowOrder.flatMap((id): TimelineRow[] => {
    const item = doc.layers.find((entry) => entry.id === id)
    if (!item) return [{ id: CAST_ROW, name: '캐릭터 시전',
      note: gamePreview?.backdrop === 'character' && gamePreview.attacker ? '참고' : '기본 시전',
      intervals: [{ id: CAST_ROW, label: '시전', startMs: 0, durationMs: castMs }] }]
    const { play } = item
    const loopMs = effectLoopMs(item)
    const row: TimelineRow = { id, name: item.name, visible: !item.hidden, note: play?.behind ? '캐릭터 뒤' : '캐릭터 앞',
      intervals: [{ id, startMs: play?.delayMs ?? 0, durationMs: shownLife(item, castMs), edit: play ? {
        move: true, end: loopMs > 0, endKeyStepMs: loopMs || undefined,
        project: (handle, deltaMs) => projectLayerTime({ ...item, play }, castMs, pxPerMs, handle, deltaMs)
      } : undefined }],
      track: id === layer?.id && play ? <BarTags key={id} layer={{ ...item, play }} doc={doc} castMs={castMs} draft={draft} disabled={locked} /> : undefined }
    if (id !== layer?.id || !lane) return [row]
    return [row, { id: `lane/${id}`, name: '한 바퀴', note: `${Math.round(baseLoopMs(item.body) / item.speed)}ms`,
      track: <LoopLane key={id} draft={draft} doc={doc} layerId={id} cut={cut} pxPerMs={pxPerMs} disabled={locked} onCut={pickCut} /> }]
  })

  function timelineCommand(command: TimelineCommand): void {
    if (command.type === 'selectRow') return command.rowId === CAST_ROW ? seek(0) : pick(command.rowId.replace(/^lane\//, ''))
    if (command.type === 'setRowVisible') return edit(toggleHidden(doc, command.rowId))
    if (command.type !== 'setInterval') return
    const { startMs, requestedDurationMs } = command
    const item = doc.layers.find(({ id }) => id === command.rowId)
    const patch = !item || requestedDurationMs === undefined ? {} : { lasts: lastsAt(item, requestedDurationMs, castMs) }
    edit(setPlay(doc, command.rowId, { delayMs: startMs, ...patch }, '레이어 시간 바꾸기'), command.expectedHash)
  }

  async function ask(): Promise<void> {
    const text = (prompt ?? layer?.prompt ?? '').trim()
    if (!layer || !hash || !text || asking || writable) return
    setPlaying(false)
    setInPaint(false)
    setCandidate(null)
    const id = crypto.randomUUID()
    setAsking(id)
    setPanel(null)
    setNote(null)
    try {
      const result = await window.aixelStages.requestLayerPictures(target, hash, {
        runId: id, layerId: layer.id, part, cutId, prompt: text, count: 1, placement: { x: layer.x, y: layer.y },
        source: candidateImage ? [candidateImage] : undefined
      })
      const recorded = await window.aixelStages.layerPictureHistory(target)
      if (recorded.ok) setHistory(recorded.runs)
      if (result.ok && result.runId && result.candidates.length) setCandidate({ id: result.runId, index: 0 })
      setNote(result.ok ? result.problems.join(' · ') || null : result.error)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setAsking(null)
      setStopping(false)
    }
  }

  async function cancel(): Promise<void> {
    if (!asking) return
    setStopping(true)
    try {
      if (!await window.aixelStages.cancelLayerPictures(asking)) setStopping(false)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
      setStopping(false)
    }
  }

  async function accept(): Promise<void> {
    if (!review?.current || !layer || !hash || !candidateImage || writable) return
    const accepted = await change(() => window.aixelStages.putLayerImage(target, hash, layer.id, {
      part, cutId, cuts: review.candidates[index].cuts, x: layer.x, y: layer.y, prompt: review.prompt
    }))
    if (accepted) { setCandidate(null); setPrompt(null) }
  }

  async function send(): Promise<void> {
    const result = await window.aixelExport.gameInfo({ root, assetId })
    if (result.ok) setSending({ gameId: result.info.gameId ?? null })
    else setNote(result.error)
  }

  const label = layer?.name ?? '레이어 없음'
  const color = part === 'mask' ? '#ffffff' : palette.includes(ink) ? ink : palette.at(-1) ?? null
  const historyCommand = (type: 'undo' | 'redo', id: string | null, label: string) => ({
    id: type, label, disabledWhy: writable ?? (id ? null : '적용할 변경이 없습니다.'),
    run: () => { if (hash && id) void change(() => window.aixelStages.editLayerHistory(target, { type, id, hash })) }
  })
  return <WorkspaceFrame showCanvasBackground root={root} crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: assetName }]}
    task="레이어 편집" tasks={[{ tasks: [{ id: 'layers', label: '레이어 편집', status: '지금', current: true, open: () => {} }] }]}
    viewMenu={onClassic ? [{ id: 'classic', label: '단계 화면으로 열기', run: () => onClassic(stageId) }] : undefined}
    state={stopping ? '멈추는 중' : asking ? '그림 요청 중' : review?.candidates.length ? review.current ? '후보 확인' : '작업본이 바뀐 후보' : label}
    next={review?.candidates.length ? { id: 'accept', label: '후보 받기', disabledWhy: writable ?? (!review.current ? '요청 뒤에 작업본이 바뀌었습니다.' : null), run: accept }
      : version !== undefined && stage.draft?.matchesLatest ? { id: 'send', label: '게임에 보내기', disabledWhy: stage.sendWhy ?? null, run: () => void send() }
      : { id: 'save', label: '판으로 확정', disabledWhy: writable ?? stage.confirmWhy, run: () => hash && void change(() => window.aixelStages.confirmStage(target, hash)) }}
    bar={<>
      <IconButton icon="wand" label="고른 레이어 그림 요청" aria-expanded={panel === 'request'}
        disabledWhy={!canPaint ? '그림 크기 없음' : asking ? '그림 요청 중' : writable}
        onClick={() => { togglePanel('request') }} />
      <IconButton icon="gear" label="레이어 설정" aria-expanded={panel === 'settings'} disabledWhy={layer ? null : '고른 레이어 없음'}
        onClick={() => { togglePanel('settings') }} />
      {body?.kind === 'frames' ? <select className="input input-sm" aria-label="레이어 컷" value={cut}
        onChange={(event) => pickCut(Number(event.target.value))}>
        {body.cuts.length ? body.cuts.map((_, i) => <option value={i} key={i}>컷 {i + 1}</option>) : <option value={0}>첫 컷</option>}
      </select> : null}
      {body?.kind === 'scroll' ? <button type="button" className="ws-btn" aria-pressed={mask} onClick={() => { setMask(!mask); setCandidate(null) }}>모양</button> : null}
      {historyHere.length ? <select className="input input-sm" aria-label="그림 요청 기록" value={review?.id ?? ''}
        onChange={(event) => { setPlaying(false); setInPaint(false); setCandidate(event.target.value ? { id: event.target.value, index: 0 } : null) }}>
        <option value="">후보 기록</option>
        {historyHere.map((run) => <option value={run.id} key={run.id}>{run.prompt.slice(0, 28)} · {
          run.status === 'canceled' ? '취소' : run.candidates.length ? '성공' : '실패'}{run.current ? '' : ' · 이전'}</option>)}
      </select> : null}
      {asking ? <button type="button" className="ws-btn" disabled={stopping} onClick={() => void cancel()}>그림 요청 취소</button> : null}
      {review?.problems.length ? <span className="hint hint-warn">{review.problems.join(' · ')}</span> : null}
      {review && review.candidates.length > 1 ? <select className="input input-sm" aria-label="그림 후보" value={index}
        onChange={(event) => setCandidate({ id: review.id, index: Number(event.target.value) })}>
        {review.candidates.map((item, i) => <option key={item.number} value={i}>후보 {item.number}</option>)}
      </select> : null}
    </>}
    tools={<>
      <IconButton icon="eye" label="미리 보기" tip="right" pressed={!inPaint} onClick={() => setInPaint(false)} />
      <IconButton icon="pencil" label="연필" tip="right" pressed={inPaint && !erase} disabledWhy={canPaint ? null : '그림 크기 없음'}
        onClick={() => { setCandidate(null); setPlaying(false); setInPaint(true); setErase(false) }} />
      <IconButton icon="eraser" label="지우개" tip="right" pressed={inPaint && erase}
        disabledWhy={!canPaint ? '그림 크기 없음' : part === 'pattern' && !!picture ? '무늬 그림은 지울 수 없음' : null}
        onClick={() => { setCandidate(null); setPlaying(false); setInPaint(true); setErase(true) }} />
      {inPaint ? <DesignReferenceButton control={reference} /> : null}
    </>}
    canvas={<>
      {inPaint && !playing && canPaint ? <div className="d4-paint-plane" ref={paintHost}>
        <EffectPixelCanvas reference={reference} host={paintHost} key={`${hash}/${layer.id}/${part}/${cut}/${busy}`} label={`${label} · 컷 ${cut + 1} 칠하기`} width={width} height={height}
          picture={picture ? view.images[picture.hash] : undefined} fill={part === 'mask' && !picture ? '#ffffff' : part === 'pattern' && !picture ? palette[0] : undefined}
          color={erase && part !== 'pattern' ? null : color} disabled={!!writable} onPaint={(_, painted) => {
            if (hash) void change(() => window.aixelStages.putLayerImage(target, hash, layer.id, { part, cutId, painted, x: layer.x, y: layer.y, prompt: layer.prompt }))
          }} />
      </div> : <LayerStage root={root} assetId={assetId} preview={gamePreview ?? undefined} onPreview={savePreview}
        draft={draft} sizes={sizes} doc={doc} sources={sources} saved={doc.layers.length ? scene : null} sceneOf={sceneOf} layer={layer} castMs={castMs} inner={inner}
        handles={!playing && !!doc.layers.length} disabled={locked} onPick={pick} workspace={{ time: playback.sceneMs, effectTime: playback.sceneMs, settings: { open: panel === 'scene', toggle: () => togglePanel('scene') } }} />}
      {panel === 'add' ? <div className="d4-menu d4-menu-bottom" role="group" aria-label="레이어 추가">
        {kinds.map((kind) => <button type="button" key={kind} className="ws-btn" disabled={!!writable || doc.layers.length >= LIMITS.layers} onClick={() => {
          const next = addEffectLayer(doc, kind, palette, layer?.id ?? null)
          const added = next.doc.layers.find(({ id }) => !doc.layers.some((item) => item.id === id))
          if (added) pick(added.id)
          edit(next)
          setPanel(null)
        }}>{KIND_LABELS[kind]}</button>)}
      </div> : null}
      {panel === 'request' && canPaint ? <form className="d4-menu d4-picture-request" aria-label="레이어 그림 요청"
        onSubmit={(event) => { event.preventDefault(); void ask() }}>
        <input className="input input-sm" aria-label="레이어 그림 요청 글" placeholder="그릴 내용"
          maxLength={2000} value={prompt ?? layer?.prompt ?? ''} onChange={(event) => setPrompt(event.target.value)} />
        <button type="submit" className="ws-btn" disabled={!!writable || !!asking || !(prompt ?? layer?.prompt)?.trim()}>그림 요청</button>
      </form> : null}
      {panel === 'settings' && layer ? <LayerMenu key={layer.id} layer={layer} view={view} disabled={!!writable}
        edit={edit} onClose={() => setPanel(null)} /> : null}
    </>}
    right="wide"
    palette={<div className="d4-details">
      {body?.kind === 'values' ? <div className="d4-actions" role="group" aria-label="끌 것">
        <button type="button" className="ws-btn" aria-pressed={!inner} onClick={() => setInnerId(null)}>레이어</button>
        {body.layers.map((value) => <button key={value.id} type="button" className="ws-btn" aria-pressed={value.id === innerId}
          onClick={() => { setPlaying(false); setInPaint(false); setInnerId(value.id) }}>{STYLE_LABEL[value.style]}</button>)}
      </div> : null}
      {layer && inner ? <InnerDetails key={`${layer.id}/${inner.layer.id}`} {...inner} palettes={sources.palettes ?? {}} disabled={!!writable}
        onChange={(next, reason) => body?.kind === 'values' && edit(setLayerBody(doc, layer.id, { ...body, layers: body.layers.map((item) => item.id === next.id ? next : item) }, reason))} /> : null}
      {layer && !inner ? <LayerDetails key={layer.id} draft={draft} layer={layer} doc={doc} castMs={castMs} disabled={!!writable} edit={edit} /> : null}
      {inPaint && canPaint && part !== 'mask' ? <EffectSwatches colors={palette} color={color}
        onColor={(next) => { setInk(next); setErase(false) }} /> : null}
    </div>}
    timeline={<RowOrder order={rowOrder} fixed={CAST_ROW} disabled={!!writable} className="d4-layer-timeline"
      style={{ '--d4-cast-x': `${castMs * pxPerMs}px` } as CSSProperties} onOrder={(order, id) => {
        pick(id)
        edit({ doc: reorderEffectLayers(doc, order), reason: `${doc.layers.find((item) => item.id === id)?.name} 순서 바꾸기` })
      }}>
      <span className="sr-only">시전 끝 {castMs}ms</span>
      <WorkspaceTimeline axis={{ kind: 'time', durationMs: Math.max(500, length, castMs), playMs: length, pxPerMs, tickMs }}
        rows={rows} selection={{ rowId: layer?.id ?? null, cutId: cutId ?? null }} draftHash={stage.heldWhy ? undefined : hash}
        headAction={<IconButton icon="layer_add" label="+ 레이어" tip="above" aria-expanded={panel === 'add'}
          onClick={() => { togglePanel('add') }} />}
        playback={playback} onSeek={seek} onCommand={timelineCommand} />
    </RowOrder>}
    checks={doc.layers.filter(isEmptyLayer).map((item) => ({ id: item.id, label: '빈 레이어', level: 'warn', where: item.name }))}
    history={stage.versions.length ? <ul>{stage.versions.map((entry) => <li key={entry.version}>{entry.version}판</li>)}</ul> : undefined}
    undo={historyCommand('undo', view.undoId, '되돌리기')} redo={historyCommand('redo', view.redoId, '다시 하기')} note={note ?? previewProblem} info={layer ? `${label}${cutId ? ` · 컷 ${cut + 1}` : ''} · ${Math.floor(playback.sceneMs)}ms` : ''}>
    {sending && version !== undefined ? <EffectSendDialog root={root} title={assetName} entries={[{ assetId, version }]} defaultGameId={sending.gameId}
      onClose={() => setSending(null)} onEdit={() => setSending(null)} onSent={() => setNote('게임에 보냈습니다.')} /> : null}
  </WorkspaceFrame>
}

function Choices<T extends string>({ label, value, options, disabled, onPick }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; disabled: boolean; onPick: (value: T) => void
}): React.JSX.Element {
  return <div className="d4-actions" role="group" aria-label={label}><span>{label}</span>
    {options.map(([key, name]) => <button key={key} type="button" className="ws-btn" aria-pressed={key === value} disabled={disabled}
      onClick={() => { if (key !== value) onPick(key) }}>{name}</button>)}</div>
}

/** 그림이나 시간줄에 자리가 없는 값과 고르는 값. 나머지는 손잡이와 막대에서 바꿉니다. */
function LayerDetails({ draft, layer: saved, doc, castMs, disabled, edit }: {
  draft: Draft<LayeredDoc>; layer: LoopLayer; doc: LayeredDoc; castMs: number; disabled: boolean; edit: (edit: Edit) => void
}): React.JSX.Element {
  const layer = useShown(draft, doc).layers.find(({ id }) => id === saved.id) ?? saved
  const { body, id, play } = layer
  const number = (label: string, unit: string | undefined, value: number, limits: { min: number; max: number }, save: (value: number) => Edit) =>
    <ValueNumber key={label} label={label} unit={unit} value={value} min={limits.min} max={limits.max} step={1} slider={false} onValue={(next) => edit(save(Math.round(next)))} />
  const updatePlay = (patch: Partial<NonNullable<LoopLayer['play']>>, reason: string) => edit(setPlay(doc, id, patch, reason))
  const lane = hasLoopLane(layer)
  return <section className="d4-details-group" aria-label="고른 레이어 설정">
    <h3>{layer.name}</h3>
    <fieldset disabled={disabled} className="d4-detail-fields">
      {!lane && body.kind !== 'still' ? <ValueNumber label="재생 배속" unit="배" value={layer.speed} {...LIMITS.speed} step={0.1} slider={false}
        onValue={(speed) => edit(setLayerFields(doc, id, { speed }, '재생 속도 바꾸기'))} /> : null}
      {!lane && body.kind === 'frames' && play?.lasts !== 'once' ? number('시작 어긋남', 'ms', Math.round(layer.phaseMs), { min: 0, max: Math.max(Math.round(layer.phaseMs), Math.ceil(baseLoopMs(body)) - 1) },
        (phaseMs) => setLayerFields(doc, id, { phaseMs }, '시작 어긋남 바꾸기')) : null}
      {body.kind === 'values' ? <>
        {lane ? null : number('뿜는 간격', 'ms', body.everyMs, LIMITS.everyMs, (everyMs) => setLayerBody(doc, id, { ...body, everyMs }, '뿜는 간격 바꾸기'))}
        {number('변형 수', undefined, body.variants, LIMITS.variants, (variants) => setLayerBody(doc, id, { ...body, variants }, '변형 수 바꾸기'))}
        {number('시드', undefined, body.seed, { min: 0, max: Math.max(9999, body.seed) }, (seed) => setLayerBody(doc, id, { ...body, seed }, '시드 바꾸기'))}
      </> : null}
    </fieldset>
    {play ? <Choices label="반복" value={typeof play.lasts === 'object' ? 'fixed' : play.lasts} disabled={disabled} options={[['once', '한 번'], ['cast', '시전 동안'], ['fixed', '정한 시간']]}
      onPick={(value) => updatePlay({ lasts: value === 'fixed' ? { ms: Math.max(LIMITS.lastsMs.min, Math.min(LIMITS.lastsMs.max, Math.ceil(effectLayerLife(layer, castMs)))) } : value }, '재생 시간 바꾸기')} /> : null}
    <Choices label="혼합" value={layer.blend} disabled={disabled} options={[['normal', '보통'], ['add', '더하기']]}
      onPick={(blend) => edit(setLayerFields(doc, id, { blend }, '혼합 바꾸기'))} />
    {play ? <Choices label="따라가기" value={play.follow} disabled={disabled} options={[['world', '제자리'], ['anchor', '붙는 곳']]}
      onPick={(follow) => updatePlay({ follow }, '붙는 곳 따라가기')} /> : null}
  </section>
}

/** 고른 레이어의 막대: 시작 지연과 길이를 눌러 적습니다. */
function BarTags({ layer, doc, castMs, draft, disabled }: {
  layer: LoopLayer & { play: NonNullable<LoopLayer['play']> }; doc: LayeredDoc; castMs: number; draft: Draft<LayeredDoc>; disabled: boolean
}): React.JSX.Element {
  const save = (patch: Partial<typeof layer.play>, reason: string): void => {
    const from = draft.from(doc)
    if (!from) return
    draft.show(setPlay(from, layer.id, patch, reason).doc)
    draft.drop(reason)
  }
  const { delayMs, lasts } = layer.play
  return <HandleTags track of={layer.id} disabled={disabled} tags={[{ key: 'bar', label: '', numbers: [
    { name: '시작 지연', unit: 'ms', value: delayMs, ...LIMITS.delayMs, save: (value) => save({ delayMs: Math.round(value) }, '시작 지연 바꾸기') },
    { name: '길이', unit: 'ms', value: typeof lasts === 'object' ? lasts.ms : Math.ceil(effectLayerLife(layer, castMs)), ...LIMITS.lastsMs,
      save: (value) => save({ lasts: { ms: Math.round(value) } }, '재생 시간 바꾸기') }
  ] }]} />
}

function LayerMenu({ layer, view, disabled, edit, onClose }: {
  layer: LoopLayer; view: EffectLayeredStageView; disabled: boolean
  edit: (edit: Edit) => void; onClose: () => void
}): React.JSX.Element {
  const { doc, palette } = view
  const { body, id } = layer
  const [name, setName] = useState(layer.name)
  return <div className="d4-menu" role="group" aria-label="레이어 메뉴">
    <fieldset disabled={disabled}>
      <label>이름 <input className="input input-sm" value={name} maxLength={40} onChange={(event) => setName(event.target.value)}
        onBlur={() => { if (name.trim() && name.trim() !== layer.name) edit(renameLayer(doc, id, name.trim())); else setName(layer.name) }}
        onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
      <label>종류 <select className="input input-sm" value={body.kind} onChange={(event) => {
        const kind = event.target.value as LoopLayerKind
        const next = addEffectLayer({ ...doc, layers: [] }, kind, palette, null).doc.layers[0].body
        if (!isEmptyLayer(layer) && !window.confirm('레이어 종류를 바꾸면 이 레이어의 그림과 값이 지워집니다. 바꿀까요?')) return
        edit(setLayerBody({ ...doc, layers: doc.layers.map((item) => item.id === id ? { ...item, phaseMs: 0 } : item) }, id, next, '레이어 종류 바꾸기'))
      }}>{kinds.map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}</select></label>
      {body.kind === 'values' ? body.layers.map((value) => <details key={value.id}><summary>값 편집</summary>
        {(['color', 'curves', 'follow'] as const).map((part) => <ValueFields key={part} part={part} layer={value} palettes={{ game: palette }} onChange={(next, reason) => edit(setLayerBody(doc, id,
          { ...body, layers: body.layers.map((item) => item.id === next.id ? next : item) }, reason))} />)}
      </details>) : null}
      <div className="d4-inline">
        <button type="button" className="ws-btn" onClick={() => edit(stepLayer(doc, id, -1))}>위로</button>
        <button type="button" className="ws-btn" onClick={() => edit(stepLayer(doc, id, 1))}>아래로</button>
        <button type="button" className="ws-btn" disabled={doc.layers.length >= LIMITS.layers} onClick={() => edit(duplicateEffectLayer(doc, id))}>복제</button>
        <button type="button" className="ws-btn" onClick={() => {
          if (window.confirm(`「${layer.name}」 레이어를 지울까요?`)) { edit(removeLayer(doc, id)); onClose() }
        }}>지우기</button>
      </div>
    </fieldset>
    <button type="button" className="ws-btn" onClick={onClose}>닫기</button>
  </div>
}
