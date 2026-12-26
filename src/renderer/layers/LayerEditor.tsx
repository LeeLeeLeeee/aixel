import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { STYLE_LABEL } from '../../shared/effects/params'
import { bakeCuts, drawLayerAt } from '../../shared/layered/sample'
import type { LayeredDoc, LayeredStageView } from '../../shared/layered/types'
import type { LayerPictureResize } from '../../shared/layered/pictureRequests'
import type { LayerPaintPart } from '../../shared/layered/paint'
import { EffectLayerStage, NO_CHARACTER_CAST_MS } from './EffectLayerStage'
import { LayerList } from './LayerList'
import { LayerSide } from './LayerSide'
import { useDraft, useShown, type Draft } from '../workspace/effects/draft'
import { InnerDetails, useInnerValue, type InnerValue } from '../workspace/effects/InnerValue'
import { LayerHandles } from '../workspace/effects/LayerHandles'
import { resizedPreview, type LayerSize } from '../workspace/effects/layerHandleModel'
import { LoopLane } from '../workspace/effects/LoopLane'
import { ValueHandles } from '../workspace/effects/ValueHandles'
import '../workspace/effects/d4.css'
import { LayerStage, type LayerFloor, type StagePlace } from './LayerStage'
import { RepeatBar } from './RepeatBar'
import { SeamCompare } from './SeamCompare'
import { barSpan, farOutside, setLayerBody, type Edit } from './layerModel'
import { useLayerPictures } from './useLayerPictures'
import { useLayerMove } from './useLayerMove'
import './layers.css'

const SPEEDS = [0.25, 0.5, 1] as const

type LayerHandlesProps = React.ComponentProps<typeof LayerHandles>
/** 재생하는 동안 시각만 바뀔 때는 손잡이를 다시 그리지 않습니다. */
const PropHandles = memo(function PropHandles({ width, height, x, y, scale, inner, disabled, ...rest }: StagePlace & Omit<LayerHandlesProps, 'place' | 'stage' | 'prop'> & { inner: InnerValue | null }): React.JSX.Element {
  const stage = { width, height }
  const layer = useShown(rest.draft, rest.doc).layers.find(({ id }) => id === rest.layerId)
  if (!inner || !layer) return <LayerHandles {...rest} prop stage={stage} disabled={disabled} place={{ x, y, scale, facing: 'right' }} />
  return <ValueHandles key={inner.layer.id} draft={inner.draft} layer={inner.layer} disabled={disabled} stage={stage}
    place={{ x: x + layer.x * scale, y: y + layer.y * scale, scale, facing: 'right' }} />
})
const PropLoop = memo(LoopLane)
/** The layer picked last, by `pickKey`: back from 직접 그리기 the same layer is still picked. */
const lastPicked = new Map<string, string>()

export interface LayerEditorProps {
  view: LayeredStageView
  /** The asset the effect stage reads its characters, floor and `preview.json` from (effects only). */
  host?: { root: string; assetId: string }
  /** Saving or no draft: every edit is off, playing and looking still work. */
  busy: boolean
  /** Why edits are off, shown in words, or null. */
  why?: string | null
  /** Saves one edit: the whole next document and its reason (one `['layered']` value edit). */
  onChange: (next: LayeredDoc, reason: string) => void
  /** The picture request of a layer (A4, a dialog over the editor) until `close`. Absent: [그림 요청] is off. */
  renderRequest?: (layerId: string, close: () => void) => React.ReactNode
  /** Opens the pixel editor on the base picture. Absent: [바탕 직접 그리기] is off. */
  onEditBase?: () => void
  /** 직접 그리기: opens the pixel editor on a layer's picture. Absent: the buttons are off. */
  onPaint?: (layerId: string, part: LayerPaintPart) => void
  onResize?: (layerId: string, change: LayerPictureResize) => void
  /** Remembers the picked layer under this key while the app runs (the asset id). */
  pickKey?: string
  /** W232, props: places, sizes, flow and times are dragged on the stage and the repeat bar. */
  direct?: boolean
  /** `direct`: there is no draft to drag on. A save of the handles does not lock them: what is moved meanwhile is saved after it. */
  locked?: boolean
  /** Buttons for the top row (템플릿으로 저장). */
  actions?: React.ReactNode
}

/**
 * M37 레이어 편집 화면 (설계 노트 9절, 시안 2·5판): layer list on the left, the layers on a map floor in the middle, the
 * picked layer's values on the right, the repeat bar under them. 「이음새·판 비교」 swaps the middle and right for the
 * seam view and version compare. Sizes never depend on playing, picking or solo.
 */
export function LayerEditor({ view, host, busy, why = null, onChange, renderRequest, onEditBase, onPaint, onResize, pickKey, direct = false, locked = false, actions }: LayerEditorProps): React.JSX.Element {
  const { doc } = view
  const sources = useLayerPictures(view.images, view.kind === 'prop' ? view.base : '', view.palette)
  const effect = view.kind === 'effect'
  // 이펙트: 시전 길이 = 무대의 공격자 동작 한 번(결정 4). The stage reports it; the list, side and bar use the same number.
  const [castMs, setCastMs] = useState(NO_CHARACTER_CAST_MS)
  const [picked, pick] = useState(() => {
    const kept = pickKey ? lastPicked.get(pickKey) : undefined
    return kept && doc.layers.some((layer) => layer.id === kept) ? kept : doc.layers[0]?.id ?? ''
  })
  const setPicked = (id: string): void => {
    if (pickKey) lastPicked.set(pickKey, id)
    pick(id)
  }
  const [solo, setSolo] = useState<string | null>(null)
  const [mode, setMode] = useState<'compose' | 'seam'>('compose')
  const [hideBase, setHideBase] = useState(false)
  const [floor, setFloor] = useState<LayerFloor>('tile')
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1)
  const [t, setT] = useState(0)
  const [requesting, setRequesting] = useState<string | null>(null)
  const last = useRef<number | null>(null)

  useEffect(() => {
    if (!doc.layers.some((layer) => layer.id === picked)) setPicked(doc.layers[0]?.id ?? '')
    if (solo && !doc.layers.some((layer) => layer.id === solo)) setSolo(null)
  }, [doc, picked, solo])

  useEffect(() => {
    if (!playing) { last.current = null; return }
    let frame = 0
    const tick = (now: number) => {
      if (last.current !== null) {
        const step = (now - last.current) * speed
        setT((value) => (value + step) % 600000)
      }
      last.current = now
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, speed])

  const saved = doc.layers.find((item) => item.id === picked) ?? doc.layers[0]
  const span = barSpan(doc)
  const edit = (change: Edit) => { if (!busy && change.reason) onChange(change.doc, change.reason) }
  // M49: while a drag or held arrow key moves the picked layer, the stage and the side draw the moved place.
  const move = useLayerMove({ doc, layer: saved, solo, busy, edit })
  const draft = useDraft<LayeredDoc>(busy, onChange)
  // While a change of the handles is saved they go on from it; during any other save (되돌리기, a picture) they wait.
  const going = useSyncExternalStore(draft.subscribe, () => draft.read() !== null)
  const still = locked || busy && !going
  const sizes = useDraft<LayerSize>(busy, ({ id, width, height }) => onResize?.(id, { mode: 'scale', width, height }))
  const size = useShown<LayerSize | null>(sizes as Draft<LayerSize | null>, null)
  const { inner, innerId, setInnerId } = useInnerValue(draft, doc, direct ? saved : undefined)
  const flush = useRef(move.flush)
  flush.current = move.flush
  const pickOnStage = useCallback((id: string) => { flush.current(); if (pickKey) lastPicked.set(pickKey, id); pick(id) }, [pickKey])
  const seekCut = useCallback((index: number) => {
    const cuts = saved?.body.kind === 'frames' ? saved.body.cuts : []
    const phase = saved?.phaseMs ?? 0
    const loop = cuts.reduce((ms, cut) => ms + cut.durationMs, 0)
    const start = cuts.slice(0, index).reduce((ms, cut) => ms + cut.durationMs, 0)
    setPlaying(false)
    if (loop) setT((((start - phase) % loop + loop) % loop) / (saved?.speed ?? 1))
  }, [saved])
  const shownDoc = useShown(draft, move.shown)
  const base = shownDoc.layers.find((layer) => layer.base)
  const hidePreviewBase = !!(base && !base.hidden && hideBase)
  const previewDoc = hidePreviewBase
    ? { ...shownDoc, layers: shownDoc.layers.map((layer) => layer === base ? { ...layer, hidden: true as const } : layer) }
    : shownDoc
  const preview = size ? resizedPreview(previewDoc, sources, size) : { doc: previewDoc, sources }
  const previewSolo = hidePreviewBase && base?.id === solo ? null : solo
  const layer = shownDoc.layers.find((item) => item.id === saved?.id) ?? saved
  const moveKeys = { onKeyDown: move.keyDown, onKeyUp: move.keyUp, onBlur: move.flush }
  const shown = doc.layers.filter((item) => !item.hidden).length
  const outside = useMemo(() => doc.layers.map((item) => farOutside(item, drawLayerAt(item, 0, sources), doc.canvas)).find(Boolean) ?? null, [doc, sources])
  // 컷 ▶: one cut of the picked layer (its baked cut time), or 100 ms.
  const stepMs = (() => {
    const cuts = layer ? bakeCuts(layer).durations : []
    return cuts.length > 1 ? Math.round(cuts.reduce((a, b) => a + b, 0) / cuts.length) : 100
  })()

  if (!layer && !effect) return <p className="hint">레이어 없음</p>
  const pickedId = layer?.id ?? ''
  return (
    <div className="layer-editor" data-testid="layer-editor">
      <div className="layer-top">
        <span className="hint">{why ?? `레이어 ${doc.layers.length} · 보임 ${shown}`}</span>
        <span className="side-push" />
        {actions}
        {effect ? null : <>
          <span>보기</span>
          <button type="button" className={mode === 'compose' ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={mode === 'compose'} onClick={() => setMode('compose')}>합친 모습<span aria-hidden="true" style={{ visibility: mode === 'compose' ? 'visible' : 'hidden' }}> ✓</span></button>
          <button type="button" className={mode === 'seam' ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={mode === 'seam'} onClick={() => setMode('seam')}>이음새·판 비교<span aria-hidden="true" style={{ visibility: mode === 'seam' ? 'visible' : 'hidden' }}> ✓</span></button>
        </>}
      </div>
      <div className={effect ? 'layer-main layer-main-effect' : mode === 'compose' ? 'layer-main' : 'layer-main layer-main-seam'}>
        <LayerList doc={doc} palette={view.palette} picked={pickedId} solo={solo} busy={busy} onPick={(id) => { move.flush(); setPicked(id) }} onSolo={setSolo} onEdit={edit}
          effect={effect ? { castMs } : null} keys={moveKeys} />
        {mode === 'compose' || effect ? <>
          {view.kind === 'effect' && host ? <EffectLayerStage root={host.root} assetId={host.assetId} view={{ ...view, doc: shownDoc }} sources={sources} solo={solo} busy={busy}
            onEdit={edit} onCast={setCastMs} move={move} /> : view.kind === 'prop' ? <section className="layer-center card" aria-label="합친 미리 보기">
            <div className="layer-head">
              <h3>합친 미리 보기</h3>
              {base && !base.hidden && <button type="button" className="btn btn-sm" aria-pressed={hidePreviewBase}
                onClick={() => { if (solo === base.id) setSolo(null); setHideBase((hidden) => !hidden) }}>
                {hidePreviewBase ? '바탕 보이기' : '바탕 숨기기'}
              </button>}
              <span className="hint" data-testid="layer-solo-state">{previewSolo ? `혼자 보기: ${doc.layers.find((item) => item.id === solo)?.name ?? ''}` : `보이는 레이어 ${shown - Number(hidePreviewBase)}개`}</span>
            </div>
            <LayerStage side={preview} view={view} t={t} solo={previewSolo} floor={floor} maxHeight={direct ? 380 : 300} label="합친 미리 보기 무대" move={direct ? null : move}
              handles={direct ? (place) => <PropHandles {...place} draft={draft} sizes={sizes} doc={move.shown} layerId={pickedId || null} disabled={still} solo={previewSolo} inner={inner} onPick={pickOnStage} /> : undefined} />
            {direct ? null : <p className="hint layer-move" data-testid="layer-move-state" title="화살표 1픽셀 · Shift와 화살표 8픽셀">{move.state}</p>}
            <div className={direct ? 'layer-controls' : undefined}>
            <div className="side-row">
              <button className="btn btn-sm" type="button" onClick={() => setPlaying(!playing)}>{playing ? '멈춤' : '재생'}</button>
              <button className="btn btn-sm" type="button" onClick={() => { setPlaying(false); setT((value) => Math.max(0, value - stepMs)) }}>◀ 컷</button>
              <button className="btn btn-sm" type="button" onClick={() => { setPlaying(false); setT((value) => value + stepMs) }}>컷 ▶</button>
              <input type="range" className="layer-time" min={0} max={span} value={Math.round(t % span)} aria-label="시각"
                onChange={(event) => { setPlaying(false); setT(event.currentTarget.valueAsNumber) }} />
              <span className="layer-time-text">{Math.round(t % span)}ms</span>
            </div>
            <div className="side-row">
              <span>속도</span>
              {SPEEDS.map((value) => <button key={value} type="button" className={speed === value ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={speed === value} onClick={() => setSpeed(value)}>{value}×</button>)}
              <span>바닥</span>
              <button type="button" className={floor === 'tile' ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={floor === 'tile'} onClick={() => setFloor('tile')}>맵 타일</button>
              <button type="button" className={floor === 'black' ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={floor === 'black'} onClick={() => setFloor('black')}>검정</button>
            </div>
            </div>
            <p className="layer-alert" data-testid="layer-alert">{outside ? <><span className="chip chip-wait">알림</span> {outside}</> : ' '}</p>
          </section> : <p className="hint">무대 없음</p>}
          {layer ? <LayerSide doc={shownDoc} layer={layer} sources={sources} t={t} busy={busy} palette={view.palette} onEdit={edit}
            onRequest={renderRequest ? () => setRequesting(layer.id) : null} onEditBase={onEditBase ?? null}
            onResize={onResize ? (change) => onResize(layer.id, change) : null}
            onPaint={onPaint ? (part) => onPaint(layer.id, part) : null} onSeam={effect ? null : () => setMode('seam')}
            effect={effect ? { castMs } : null} inner={!direct ? undefined : layer.body.kind !== 'values' ? null : <>
              <div className="d4-actions" role="group" aria-label="끌 것">
                <button type="button" className="ws-btn" aria-pressed={!inner} onClick={() => setInnerId(null)}>레이어</button>
                {layer.body.layers.map((value) => <button key={value.id} type="button" className="ws-btn" aria-pressed={value.id === innerId} onClick={() => setInnerId(value.id)}>{STYLE_LABEL[value.style]}</button>)}
              </div>
              {inner ? <InnerDetails key={`${layer.id}/${inner.layer.id}`} {...inner} palettes={{ game: view.palette }} disabled={busy}
                onChange={(next, reason) => layer.body.kind === 'values' && edit(setLayerBody(doc, layer.id, { ...layer.body, layers: layer.body.layers.map((item) => item.id === next.id ? next : item) }, reason))} /> : null}
            </>} /> : null}
        </> : view.kind === 'prop' && layer && <SeamCompare doc={doc} sources={sources} view={view} layerId={layer.id} t={t} floor={floor} busy={busy}
          onPickLayer={setPicked} onRestore={(version, next) => edit({ doc: next, reason: `${version}판으로 되돌리기` })} />}
      </div>
      <RepeatBar doc={doc} t={t} picked={pickedId} onPick={setPicked} onSeek={(at) => { setPlaying(false); setT(at) }} effect={effect ? { castMs } : null}
        lane={direct ? (pxPerMs) => <PropLoop key={pickedId} draft={draft} doc={doc} layerId={pickedId} cut={-1} pxPerMs={pxPerMs} disabled={still} onCut={seekCut} /> : undefined} />
      {requesting && renderRequest ? renderRequest(requesting, () => setRequesting(null)) : null}
    </div>
  )
}
