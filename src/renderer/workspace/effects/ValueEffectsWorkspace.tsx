import { DesignReferenceButton, useDesignReference } from '../../common/DesignReference'
import { useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { materialLife } from '../../../shared/effects/draw'
import type { EditorTarget } from '../../../shared/editor'
import { effectDuration, type StageCompare, type StageCompareMode, type StageEffect } from '../../../shared/effectStage'
import type { EffectEditorView, ValueEffectCheck, ValueTouchAction } from '../../../shared/effects/editor'
import { START_SHAPES, STYLE_LABEL, type StartShape } from '../../../shared/effects/params'
import type { ValueTouchKey } from '../../../shared/effects/touches'
import type { EffectFile, EffectLayer } from '../../../shared/effects/types'
import { IconButton } from '../../common/IconButton'
import { EffectStageHost } from '../../effects/EffectStage'
import { ValueCandidates } from '../../effects/ValueCandidates'
import { ValueFields, type ValueFieldsPart } from '../../effects/ValueFields'
import { valueStageEffect, type ValueTouchPicture } from '../../effects/valueStageEffect'
import { useCastMs, usePreview } from '../../layers/EffectLayerStage'
import { WorkspaceFrame } from '../WorkspaceFrame'
import type { WorkspaceCheck } from '../contract'
import { useTimelinePlayback } from '../timeline/playback'
import type { TimelineCommand, TimelineRow } from '../timeline/types'
import { WorkspaceTimeline } from '../timeline/WorkspaceTimeline'
import { useDraft, useShown, type Draft } from './draft'
import { EffectSwatches } from './EffectSwatches'
import { RowOrder } from './RowOrder'
import { ValueTimeMarks } from './TrackMarks'
import { ValueCurves } from './ValueCurves'
import { ValueHandleNumbers, ValueHandles } from './ValueHandles'
import { CHARACTER_ROW, lifeLabel, reorderValueLayers, setLife, timeScale, valueInterval, valueRowOrder } from './valueTime'
import { sameCut, ValueTouchCanvas } from './ValueTouchCanvas'
import './d4.css'

const ADD_LABELS: Partial<Record<StartShape, string>> = { ring: '고리', sparks: '불티', dust: '연기', orb: '빛 번짐' }
const PARTS: { id: ValueFieldsPart; label: string }[] = [
  { id: 'numbers', label: '수치' }, { id: 'color', label: '색' }, { id: 'curves', label: '곡선' }, { id: 'place', label: '위치' }
]
const touchName = (id: string): string => `touch/${id}`

/** The stage with the picked layer's handles. A drag draws this again, not the whole screen. */
function ValueStage({ draft, layer, saved, effectOf, handles, disabled, workspace, ...host }: Omit<ComponentProps<typeof EffectStageHost>, 'effect'> & {
  draft: Draft<EffectLayer>; layer?: EffectLayer; saved: StageEffect | null; effectOf: (layer: EffectLayer) => StageEffect | null
  handles: boolean; disabled: boolean; workspace: NonNullable<ComponentProps<typeof EffectStageHost>['workspace']>
  /** Nobody chose a time yet: a drag shows the layer part-way, where its shape can be seen. */
  still: boolean
}): React.JSX.Element {
  const { still, ...stage } = host
  const shown = useShown<EffectLayer | undefined>(draft as Draft<EffectLayer | undefined>, undefined)
  const effect = useMemo(() => shown ? effectOf(shown) : saved, [shown, effectOf, saved])
  const time = shown && still ? shown.delayMs + materialLife(shown) * (shown.style === 'slash' ? 0.35 : 0.45) : workspace.time
  return <EffectStageHost {...stage} effect={effect} workspace={{ ...workspace, time, effectTime: time,
    overlay: layer && handles ? (place) => <ValueHandles key={layer.id} place={place} draft={draft} layer={layer} disabled={disabled} /> : undefined }} />
}

export function ValueEffectsWorkspace(p: {
  target: EditorTarget; view: EffectEditorView; gameId: string | null; layers: EffectLayer[]; selected?: EffectLayer; busy: boolean; note: string | null
  profileRevision: number | null
  compare: StageCompare | null; onCompare: (compare: StageCompare | null) => void
  onBack: () => void; onPick: (id: string) => void; onAdd: (kind: StartShape | 'stroke') => void
  onLayer: (layer: EffectLayer, reason: string) => void; onLayers: (layers: EffectLayer[], reason: string) => void
  onMove: (index: number, by: -1 | 1) => void; onCopy: (index: number) => void; onDrawPath: () => void
  onUse: (file: EffectFile) => void; onSeed: () => void; onExtra: (extra: 'shape' | 'variant') => void
  onSave: () => void; onUndo: () => void; onRedo: () => void; onSend: () => void
  onTouch: (action: ValueTouchAction, hash: string) => Promise<boolean>
  extras: ReactNode; dialog: ReactNode
}): React.JSX.Element {
  const reference = useDesignReference(p.target)
  const { view, selected, layers, busy } = p
  const { document, palettes, hash, touchStatuses } = view
  const [panel, setPanel] = useState<'add' | 'values' | 'candidates' | 'scene' | null>(null)
  const [part, setPart] = useState<ValueFieldsPart>('numbers')
  const draft = useDraft<EffectLayer>(busy, p.onLayer)
  const [pickedMs, setPickedMs] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [compareMode, setCompareMode] = useState<StageCompareMode>('slide')
  const [divider, setDivider] = useState(50)
  const [compareOpacity, setCompareOpacity] = useState(50)
  const compare = p.compare
  const compared = compare?.choices.findIndex(({ key }) => key === compare.picked) ?? -1
  const [repeat, setRepeat] = useState(true)
  const [cutId, setCutId] = useState<string | null>(null)
  const [mode, setMode] = useState<'handles' | 'brush' | 'erase'>('handles')
  const [from, setFrom] = useState<ValueTouchKey | null>(null)
  const [ink, setInk] = useState<string | null>(null)
  const [colorCheck, setColorCheck] = useState<{ key: ValueTouchKey; count: number } | null>(null)
  const detached = touchStatuses.filter(({ state }) => state === 'detached')
  const comparingTouch = document.touches?.find((touch) => sameCut(touch, from) && detached.some((key) => sameCut(key, touch)))
  const timeline = view.timelines.find(({ layerId }) => layerId === selected?.id)
  const cuts = timeline?.cuts ?? []
  const cut = cuts.find(({ id }) => id === cutId) ?? cuts[0]
  const key = selected && cut ? { layerId: selected.id, cutId: cut.id } : null
  const touchStatus = touchStatuses.find((status) => sameCut(status, key))
  const touch = document.touches?.find((entry) => sameCut(entry, key))
  const touchView = mode !== 'handles' || !!comparingTouch
  const showingCompare = compare?.picked && !touchView ? compareMode : 'off'
  const selection = pickedMs ?? (selected?.delayMs ?? 0) + (cut?.timeMs ?? 0)
  const { root, assetId, stageId } = p.target
  const { gameId, profileRevision } = p
  const checkKey = JSON.stringify([root, assetId, stageId, hash, gameId, profileRevision])
  const [checked, setChecked] = useState<{ key: string; issues: ValueEffectCheck[]; error?: string } | null>(null)
  const sendChecks = checked?.key === checkKey ? checked : null
  useEffect(() => {
    if (profileRevision === null) return
    let live = true
    void window.aixelEffectEditor.checks({ root, assetId, stageId }, { hash, gameId }).then((result) => {
      if (live) setChecked(result.ok ? { key: checkKey, issues: result.value } : { key: checkKey, issues: [], error: result.error })
    })
    return () => { live = false }
  }, [root, assetId, stageId, hash, gameId, profileRevision, checkKey])
  const [gamePreview, savePreview] = usePreview(root, assetId)
  const castMs = useCastMs(root, gamePreview)
  const hasTouches = touchStatuses.some(({ state }) => state === 'attached')
  const pictureKey = JSON.stringify([root, assetId, stageId, hash])
  const [baked, setBaked] = useState<{ key: string; pictures: ValueTouchPicture[] } | null>(null)
  useEffect(() => {
    if (!hasTouches) return
    let live = true
    void window.aixelEffectEditor.touchPreview({ root, assetId, stageId }, hash).then(async (result) => {
      if (!live || !result.ok) return
      const pictures = await Promise.all(result.value.map(async ({ picture, ...row }) => {
        const image = new Image()
        image.src = picture
        await image.decode()
        return { ...row, image }
      }))
      if (live) setBaked({ key: pictureKey, pictures })
    }).catch(() => { if (live) setBaked(null) })
    return () => { live = false }
  }, [root, assetId, stageId, hash, pictureKey, hasTouches])
  const effectOf = useMemo(() => (changed: EffectLayer | null) => {
    if (!document.layers.some(({ hidden }) => !hidden)) return null
    const shown = changed ? { ...document, layers: document.layers.map((layer) => layer.id === changed.id ? changed : layer) } : document
    const pictures = baked?.key === pictureKey ? baked.pictures.filter(({ layerId }) => layerId !== changed?.id) : []
    return valueStageEffect(shown, palettes, false, pictures, castMs)
  }, [document, palettes, baked, pictureKey, castMs])
  const workingEffect = useMemo(() => effectOf(null), [effectOf])
  const playEnd = workingEffect ? Math.ceil(effectDuration(workingEffect)) : 0
  const playback = useTimelinePlayback({ startMs: 0, endMs: playEnd,
    selectedMs: selection, playing, setPlaying, repeat, setRepeat })
  const latest = view.versions.at(-1)
  const color = ink ?? palettes.game?.[0] ?? '#ffffff'
  const layerIndex = layers.findIndex(({ id }) => id === selected?.id)

  function pickRow(id: string, nextCut: string | null = null): void {
    const isTouch = id.startsWith('touch/')
    const layerId = isTouch ? id.slice('touch/'.length) : id
    const next = nextCut && view.timelines.find((timeline) => timeline.layerId === layerId)?.cuts.some(({ id }) => id === nextCut) ? nextCut : null
    p.onPick(layerId)
    setCutId(next)
    setPickedMs(null)
    setPlaying(false)
    setColorCheck(null)
    if (isTouch && !comparingTouch) setMode('brush')
    if (!isTouch && layerId !== selected?.id && !comparingTouch) setMode('handles')
    const status = detached.find((status) => status.layerId === layerId && status.cutId === next)
    if (isTouch && status && !comparingTouch) setFrom(status)
  }

  function command(next: TimelineCommand): void {
    if (next.type === 'selectRow' && next.rowId !== CHARACTER_ROW) pickRow(next.rowId)
    if (next.type === 'setInterval') {
      const layer = layers.find(({ id }) => id === next.rowId)
      if (layer) p.onLayer(next.startMs !== layer.delayMs ? { ...layer, delayMs: next.startMs } : setLife(layer, next.durationMs),
        `${next.startMs !== layer.delayMs ? '지연' : lifeLabel(layer)} 바꾸기`)
    }
    if (next.type === 'setRowVisible') {
      const layer = layers.find(({ id }) => id === next.rowId)
      if (layer) p.onLayer({ ...layer, hidden: !next.visible || undefined }, '층 보임 바꾸기')
    }
  }

  function seek(ms: number): void {
    setPlaying(false)
    setPickedMs(ms)
    const elapsed = ms - (selected?.delayMs ?? 0)
    setCutId(cuts.find(({ timeMs, durationMs }) => timeMs <= elapsed && elapsed < timeMs + durationMs)?.id ?? cutId)
  }

  function openPanel(next: typeof panel): void {
    setPanel(panel === next ? null : next)
    if (next === 'values' || next === 'candidates') {
      setFrom(null)
      setMode('handles')
    }
  }

  function openDetached(status: ValueTouchKey): void {
    setPlaying(false)
    setPanel(null)
    if (layers.some(({ id }) => id === status.layerId)) pickRow(status.layerId, status.cutId)
    setFrom(status)
    setMode('brush')
  }

  const lifeMs = Math.max(0, ...layers.map((layer) => layer.delayMs + materialLife(layer)))
  const { pxPerMs, tickMs } = timeScale(lifeMs, Math.min(...cuts.map(({ durationMs }) => durationMs)))
  const rowOrder = valueRowOrder(layers)
  const rows: TimelineRow[] = rowOrder.flatMap((id): TimelineRow[] => {
    const layer = layers.find((item) => item.id === id)
    if (!layer) return [{ id, name: '캐릭터', note: '위는 앞 · 아래는 뒤' }]
    const current = layer.id === selected?.id
    const row: TimelineRow = { id: layer.id, name: STYLE_LABEL[layer.style], visible: !layer.hidden,
      note: `${layer.order < 0 ? '뒤' : '앞'} · ${layer.delayMs}ms`, intervals: [valueInterval(layer, layers, pxPerMs)],
      track: current ? <ValueTimeMarks key={layer.id} draft={draft} layer={layer} pxPerMs={pxPerMs} disabled={false} /> : undefined }
    if (!current && !touchStatuses.some(({ layerId }) => layerId === layer.id)) return [row]
    const layerCuts = view.timelines.find(({ layerId }) => layerId === layer.id)?.cuts ?? []
    return [row, { id: touchName(layer.id), name: '손질', note: detached.some(({ layerId }) => layerId === layer.id) ? '끊김' : undefined,
      track: layerCuts.map((item, i) => {
        const status = touchStatuses.find(({ layerId, cutId }) => layerId === layer.id && cutId === item.id)
        const label = `컷 ${i + 1}`
        return <button type="button" key={item.id} className="d4-touch-cut" aria-label={`손질 · ${label}`} title={`${label} · 레이어 경과 ${item.timeMs}ms`}
          aria-pressed={current && item.id === cut?.id} style={{ left: (layer.delayMs + item.timeMs) * pxPerMs, width: item.durationMs * pxPerMs }}
          onClick={() => pickRow(touchName(layer.id), item.id)}>
          {status?.state === 'detached' ? <span className="d4-detached">끊김</span> : status?.state === 'attached' ? '칠함' : i + 1}</button>
      }) }]
  })
  const next = view.dirty ? { id: 'save', label: '판으로 저장', disabledWhy: busy ? '저장 중입니다.' : view.blockers[0], run: p.onSave }
    : latest !== undefined ? { id: 'send', label: '게임에 보내기', disabledWhy: detached.length ? '끊긴 손질부터 다시 붙이거나 버려 주세요.' : busy ? '작업 중입니다.' : undefined, run: p.onSend } : null
  const commands = (direction: 'undo' | 'redo') => ({
    id: direction, label: direction === 'undo' ? '되돌리기' : '다시 하기',
    disabledWhy: view[direction === 'undo' ? 'undoId' : 'redoId'] && !busy ? null : '적용할 변경이 없습니다.',
    run: direction === 'undo' ? p.onUndo : p.onRedo
  })
  const issues = sendChecks?.issues ?? []
  const paletteIssue = issues.find(({ touch }) => touch?.kind === 'palette' && sameCut(touch, key))
    ?? issues.find(({ touch }) => touch?.kind === 'palette')
  const checks: WorkspaceCheck[] = [
    ...view.blockers.filter((label) => !issues.some(({ text }) => label === text))
      .map((label, i) => ({ id: `save/${i}`, label, where: '', level: 'block' as const })),
    ...detached.map((status) => ({ id: JSON.stringify([status.layerId, status.cutId]), label: '끊긴 손질',
      where: layers.find(({ id }) => id === status.layerId)?.style ? STYLE_LABEL[layers.find(({ id }) => id === status.layerId)!.style] : '지운 레이어',
      level: 'block' as const, spot: { layerId: status.layerId, frameId: status.cutId } })),
    ...issues.filter(({ touch }) => touch?.kind !== 'detached').map(({ level, text, touch }, index) => ({
      id: `send/${index}`, level, label: text, where: '',
      spot: touch && { layerId: touch.layerId, frameId: touch.cutId }
    }))
  ]
  if (sendChecks?.error) checks.push({ id: 'send-error', level: 'warn', label: sendChecks.error, where: '' })
  function openCheck(spot: WorkspaceCheck['spot']) {
    if (!spot?.layerId || !spot.frameId) return
    const key = { layerId: spot.layerId, cutId: spot.frameId }
    if (detached.some((status) => sameCut(status, key))) return openDetached(key)
    setPanel(null)
    setFrom(null)
    pickRow(touchName(key.layerId), key.cutId)
    setMode('brush')
    setColorCheck({ key, count: (colorCheck?.count ?? 0) + 1 })
  }

  function showComparison(mode: StageCompareMode) {
    setFrom(null)
    setMode('handles')
    setCompareMode(mode)
  }

  function pickComparison(key: string | null) {
    compare?.onPick(key)
    if (key) showComparison(compareMode === 'overlay' ? 'overlay' : 'slide')
  }

  return <WorkspaceFrame showCanvasBackground root={p.target.root} crumbs={[{ label: '라이브러리', onClick: p.onBack }, { label: document.name }]}
    task="값 편집" tasks={[{ tasks: [
      { id: 'values', label: '값 편집', status: '지금', current: true }
    ] }]}
    state={comparingTouch ? '끊긴 손질 비교' : touchView ? '표본 컷 손질' : view.dirty ? '고친 것 있음' : latest ? `${latest}판` : '확정 판 없음'}
    next={next}
    bar={<>
      <button type="button" className="ws-btn" disabled={!selected} aria-expanded={panel === 'values'} onClick={() => openPanel('values')}>값 메뉴</button>
      <button type="button" className="ws-btn" aria-expanded={panel === 'candidates'} onClick={() => openPanel('candidates')}>값 후보</button>
      <div className="d4-compare-tools" role="group" aria-label="비교 방식">
        <IconButton icon="rect" label="비교 끄기" pressed={showingCompare === 'off'} onClick={() => setCompareMode('off')} />
        <IconButton icon="slide" label="밀어 보기" pressed={showingCompare === 'slide'}
          disabledWhy={compare?.picked ? null : '견줄 판을 먼저 골라 주세요.'} onClick={() => showComparison('slide')} />
        <div className="d4-opacity-anchor">
          <IconButton icon="overlay" label="겹쳐 보기" pressed={showingCompare === 'overlay'}
            disabledWhy={compare?.picked ? null : '견줄 판을 먼저 골라 주세요.'} onClick={() => showComparison('overlay')} />
          {showingCompare === 'overlay' ? <label className="d4-compare-opacity">
            <span>투명도 · {compareOpacity}%</span>
            <input type="range" aria-label="투명도" min={0} max={100} value={compareOpacity}
              onChange={(event) => setCompareOpacity(event.currentTarget.valueAsNumber)} />
          </label> : null}
        </div>
        <select className="input input-sm" aria-label="견줄 판" value={compare?.picked ?? ''} disabled={!compare?.choices.length}
          onChange={(event) => pickComparison(event.currentTarget.value || null)}>
          <option value="">견줄 판 고르기</option>
          {compare?.choices.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {detached.length ? <select className="input input-sm d4-detached" aria-label="끊긴 손질"
        value={comparingTouch ? JSON.stringify([comparingTouch.layerId, comparingTouch.cutId]) : ''}
        onChange={(event) => {
          const status = detached.find((entry) => JSON.stringify([entry.layerId, entry.cutId]) === event.target.value)
          if (status) openDetached(status)
          else setFrom(null)
        }}>
        <option value="">끊긴 손질 {detached.length}개</option>
        {detached.map((status) => {
          const id = JSON.stringify([status.layerId, status.cutId])
          const layer = layers.find(({ id }) => id === status.layerId)
          const index = view.timelines.find(({ layerId }) => layerId === status.layerId)?.cuts.findIndex(({ id }) => id === status.cutId) ?? -1
          return <option key={id} value={id}>{layer ? STYLE_LABEL[layer.style] : '지운 레이어'} · {index < 0 ? '이전 컷' : `컷 ${index + 1}`}</option>
        })}
      </select> : null}
    </>}
    tools={<>
      <IconButton icon="cursor" label="값 손잡이" tip="right" pressed={!touchView && showingCompare === 'off'}
        onClick={() => { setFrom(null); setMode('handles'); setColorCheck(null); setCompareMode('off') }} />
      <IconButton icon="brush" label="손질" tip="right" pressed={mode === 'brush'} disabledWhy={cut ? null : '컷 고르기 먼저'} onClick={() => {
        setPanel(null); setPlaying(false); setMode('brush')
        if (touchStatus?.state === 'detached') setFrom(touchStatus)
      }} />
      <IconButton icon="eraser" label="지우개" tip="right" pressed={mode === 'erase'}
        disabledWhy={!cut ? '컷 고르기 먼저' : comparingTouch ? '비교 중' : null} onClick={() => {
        setPanel(null); setPlaying(false); setMode('erase')
        if (touchStatus?.state === 'detached') setFrom(touchStatus)
      }} />
      {touchView ? <DesignReferenceButton control={reference} /> : null}
    </>}
    canvas={<>
      {touchView && !playing ? <ValueTouchCanvas reference={reference} target={p.target} hash={hash} gameId={gameId} profileRevision={profileRevision} cut={key} attached={touchStatus?.state === 'attached' ? touch : undefined}
        detached={comparingTouch} occupied={comparingTouch ? !!touch && !sameCut(comparingTouch, key) : touchStatus?.state === 'detached'}
        colorCheck={colorCheck && sameCut(colorCheck.key, key) ? colorCheck.count : 0}
        color={mode === 'erase' ? null : color} busy={busy} act={p.onTouch} onCancel={() => setFrom(null)} />
      : <ValueStage root={p.target.root} assetId={p.target.assetId} draft={draft} layer={selected} saved={workingEffect} effectOf={effectOf}
        still={pickedMs === null && !cutId && !playing} disabled={false} handles={!!selected && !selected.hidden && !playing && showingCompare === 'off'}
        compare={p.compare} preview={gamePreview ?? undefined} onPreview={savePreview}
        workspace={{ time: playback.sceneMs, settings: { open: panel === 'scene', toggle: () => openPanel('scene') },
          comparison: { mode: showingCompare, position: divider, opacity: compareOpacity, onPosition: setDivider } }} />}
      {(!layers.length || panel === 'add') && !comparingTouch ? <div className={`d4-menu ${layers.length ? 'd4-menu-bottom' : 'd4-empty-actions'}`} role="group" aria-label="값 레이어 추가">
        {(layers.length ? START_SHAPES : ['ring', 'sparks', 'dust', 'orb'] as const).map((style) =>
          <button key={style} type="button" className="ws-btn" disabled={busy} onClick={() => {
            setMode('handles'); setCutId(null); p.onAdd(style); setPanel(null)
          }}>+ {ADD_LABELS[style] ?? STYLE_LABEL[style]}</button>)}
        <button type="button" className="ws-btn" disabled={busy} onClick={() => { p.onAdd('stroke'); setPanel(null) }}>+ 경로 선</button>
      </div> : null}
      {panel === 'values' && selected ? <div className="d4-menu d4-value-menu" role="group" aria-label="값 메뉴">
        <div className="d4-actions">
          {PARTS.map(({ id, label }) => <button type="button" key={id} className="ws-btn" aria-pressed={part === id} onClick={() => setPart(id)}>{label}</button>)}
          <button type="button" className="ws-btn" onClick={() => setPanel(null)}>닫기</button>
        </div>
        <fieldset disabled={busy}>
          <ValueFields key={selected.id} layer={selected} palettes={palettes} seed={document.seed} onChange={p.onLayer} part={part} />
          <div className="d4-actions">
            <button type="button" className="ws-btn" onClick={() => p.onMove(layerIndex, 1)} disabled={layers[layerIndex + 1]?.order === undefined || (layers[layerIndex + 1].order < 0) !== (selected.order < 0)}>위로</button>
            <button type="button" className="ws-btn" onClick={() => p.onMove(layerIndex, -1)} disabled={layers[layerIndex - 1]?.order === undefined || (layers[layerIndex - 1].order < 0) !== (selected.order < 0)}>아래로</button>
            <button type="button" className="ws-btn" onClick={() => p.onCopy(layerIndex)}>복제</button>
            <button type="button" className="ws-btn" onClick={() => p.onLayers(layers.filter(({ id }) => id !== selected.id), '레이어 지우기')}>지우기</button>
            {selected.style === 'stroke' ? <button type="button" className="ws-btn" onClick={p.onDrawPath}>경로 고르기</button> : null}
          </div>
          <div className="d4-actions">
            <button type="button" className="ws-btn" onClick={p.onSeed}>다른 모양</button>
            <button type="button" className="ws-btn" disabled={!workingEffect} onClick={() => { p.onExtra('shape'); setPanel(null) }}>시작 모양으로 저장</button>
            <button type="button" className="ws-btn" disabled={latest === undefined} onClick={() => { p.onExtra('variant'); setPanel(null) }}>색 변형 만들기</button>
            <button type="button" className="ws-btn" onClick={() => openPanel('candidates')}>값 후보 요청</button>
          </div>
        </fieldset>
      </div> : null}
      <div className="d4-menu d4-candidates" hidden={panel !== 'candidates'}>
        <button type="button" className="ws-btn" onClick={() => setPanel(null)}>닫기</button>
        <ValueCandidates root={p.target.root} assetId={p.target.assetId} working={document} palettes={palettes}
          onUse={p.onUse} onCompare={(next) => {
            p.onCompare(next)
            if (next) {
              setPanel(null)
              setFrom(null)
              setMode('handles')
              setCompareMode((mode) => mode === 'off' ? 'slide' : mode)
            }
          }} workspace />
      </div>
      {p.extras ? <div className="d4-menu d4-menu-bottom">{p.extras}</div> : null}
    </>}
    right="wide"
    palette={<div className="d4-details">
      {touchView && !comparingTouch ? <EffectSwatches colors={palettes.game ?? []} color={color}
        onColor={(next) => { setInk(next); setMode('brush') }} custom /> : null}
      {selected ? <section className="d4-details-group" aria-label="고른 값 레이어">
        <h3>{STYLE_LABEL[selected.style]}</h3>
        {panel === 'values' ? null : <ValueHandleNumbers key={selected.id} draft={draft} layer={selected} disabled={busy} onChange={p.onLayer} />}
        <button type="button" className="ws-btn" disabled={selected.hidden}
          onClick={() => { setPlaying(false); setPanel(null); showComparison('off') }}>위치 확인</button>
        <LayerChoices layer={selected} disabled={busy} onChange={p.onLayer} />
      </section> : null}
      {selected && !touchView ? <ValueCurves key={`curves/${selected.id}`} draft={draft} layer={selected} palettes={palettes} disabled={busy} onChange={p.onLayer} /> : null}
      {compare && compare.choices.length ? <section className="d4-details-group" aria-label="판 이동">
        <div className="d4-actions">
          <IconButton icon="chev_l" label="이전 비교" disabledWhy={compared <= 0 ? '이전 비교 없음' : null}
            onClick={() => pickComparison(compare.choices[compared - 1].key)} />
          <IconButton icon="chev_r" label="다음 비교" disabledWhy={compared >= compare.choices.length - 1 ? '다음 비교 없음' : null}
            onClick={() => pickComparison(compare.choices[compared + 1].key)} />
          <span>{compared >= 0 ? `${compare.choices[compared].label} · ${compared + 1} / ${compare.choices.length}` : '비교할 판'}</span>
        </div>
      </section> : null}
      {paletteIssue?.touch ? <section className="d4-details-group d4-palette-warning">
        <p>{paletteIssue.text}</p>
        <button type="button" className="ws-btn"
          onClick={() => openCheck({ layerId: paletteIssue.touch?.layerId, frameId: paletteIssue.touch?.cutId })}>색 제안 보기</button>
      </section> : null}
    </div>}
    timeline={<RowOrder order={rowOrder} fixed={CHARACTER_ROW} disabled={busy} onOrder={(order, id) => {
      setCutId(null)
      p.onPick(id)
      p.onLayers(reorderValueLayers(layers, order), '층 순서 바꾸기')
    }}><WorkspaceTimeline axis={{ kind: 'time', durationMs: Math.max(100, lifeMs), playMs: playEnd, pxPerMs, tickMs }} rows={rows} draftHash={hash} selection={{
      rowId: selected ? touchView ? touchName(selected.id) : selected.id : null, cutId: cut?.id ?? null
    }} headAction={<IconButton icon="layer_add" label="+ 레이어" tip="above" aria-expanded={panel === 'add'} onClick={() => openPanel('add')} />}
      playback={playback} onSeek={seek} onCommand={command} /></RowOrder>}
    // W82: 「검사 전」 until the game's check answers for this draft (with no game there is only the save check, always known).
    checked={profileRevision === null || !!sendChecks} checks={checks} onCheck={({ spot }) => openCheck(spot)}
    undo={commands('undo')} redo={commands('redo')} history={view.versions.length ? <ul>{view.versions.map((version) => <li key={version}>{version}판</li>)}</ul> : undefined}
    note={p.note ?? (touchView ? timeline?.problem : null)}
    info={selected ? `장면 ${Math.floor(playback.sceneMs)}ms · 레이어 경과 ${Math.max(0, Math.floor(playback.sceneMs - selected.delayMs))}ms` : ''}>
    {p.dialog}
  </WorkspaceFrame>
}

/** 끌 자리가 없는 값: 한 번 눌러 고릅니다. */
function LayerChoices({ layer, disabled, onChange }: {
  layer: EffectLayer; disabled: boolean; onChange: (next: EffectLayer, reason: string) => void
}): React.JSX.Element {
  const choice = (label: string, pressed: boolean, next: EffectLayer, reason: string) =>
    <button type="button" className="ws-btn" aria-pressed={pressed} disabled={disabled} onClick={() => { if (!pressed) onChange(next, reason) }}>{label}</button>
  return <>
    {layer.style === 'sparks' ? <div className="d4-actions" role="group" aria-label="파편 모양"><span>모양</span>
      {choice('별', layer.params.shape === 'star', { ...layer, params: { ...layer.params, shape: 'star' } }, '파편 모양 바꾸기')}
      {choice('네모', layer.params.shape === 'square', { ...layer, params: { ...layer.params, shape: 'square' } }, '파편 모양 바꾸기')}</div> : null}
    <div className="d4-actions" role="group" aria-label="따라가기"><span>따라가기</span>
      {choice('제자리', layer.follow === 'world', { ...layer, follow: 'world' }, '따라가기 바꾸기')}
      {choice('붙은 곳', layer.follow === 'anchor', { ...layer, follow: 'anchor' }, '따라가기 바꾸기')}</div>
  </>
}
