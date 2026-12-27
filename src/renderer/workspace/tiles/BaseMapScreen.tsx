import { useEffect, useMemo, useRef, useState } from 'react'
import { MATERIAL_FINISH_STAGE } from '../../../shared/tileKinds'
import type { AnyRunView } from '../../../shared/runs'
import type { StageTarget } from '../../../shared/stages'
import {
  BASE_VARIANT_LIMIT, DECO_COLLISION_LABELS, DECO_PASSAGE_LABELS, DECO_REACTION_LABELS, baseChanged, baseCounts, basePinCount, baseRedo, baseResize, baseUndo,
  decoFixed, type BaseDeco, type BaseMapFile, type BaseMapView, type DecoCollision, type DecoPassage, type DecoReaction
} from '../../../shared/tileBaseMap'
import type { TestMapGrow } from '../../../shared/tileTestMap'
import { TERRAIN_DETAIL_PLACES, terrainDrawLimit, type TerrainPictureRule } from '../../../shared/terrainDetail'
import { Icon, IconButton } from '../../common/IconButton'
import type { WorkspaceCommand, WorkspaceTaskGroup } from '../contract'
import { WorkspaceFrame } from '../WorkspaceFrame'
import { ToolGroup, ToolSep } from '../WorkspaceTools'
import { BaseMapCanvas, type BaseLayer, type BaseMapTool, type BaseStroke, type DecoClip } from './BaseMapCanvas'
import { HandleTags } from '../effects/HandleTags'
import { MAP_SIDES, useMapEdges } from './MapEdges'
import { RatioBar } from './RatioBar'
import { SizeWindow } from './TestMapScreen'
import { mapSavesOf, resolveInLine, retryInLine, saveInLine } from './mapSaves'
import { reapplyBaseMap } from './mapReapply'
import { SaveRecovery } from './SaveRecovery'
import { RoomDots, RoomTools } from './RoomTools'
import './testMap.css'

type Props = {
  target: StageTarget
  name: string
  tasks: WorkspaceTaskGroup[]
  onLibrary(): void
  lockedWhy: string | null
  gameZoom?: number
  packOnly?: boolean
  tilePack?: { worker: React.ReactNode; start(part: string | string[] | null): Promise<string | null> }
  /** 「고른 무늬 원본 고치기」 (with the picked variant's frame) and 「변형 늘리기」: the material's 마무리. */
  onMaterialStage(frameId: string | null): void
}

type Mode = 'base' | 'deco' | 'send' | 'pack'
const MODE_LABELS: Record<Mode, string> = { base: '바탕', deco: '장식', send: '보내기', pack: 'AI 타일' }
type Zoom = 'fit' | 1 | 2 | 4
const ZOOM_LABELS: Record<Zoom, string> = { fit: '맞춰 보기', 1: '1배', 2: '2배', 4: '4배' }
const GRID_MIN_PX = 20

const variantName = (i: number) => `변형 ${i + 1}`
const shortTime = (iso: string) => {
  const at = new Date(iso)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(at.getMonth() + 1)}/${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('그림을 열 수 없습니다.'))
    image.src = url
  })
}

function Segment<T extends string>(p: { label: string; value: T; options: Record<T, string>; disabled?: Partial<Record<T, string>>; onPick(value: T): void }): React.JSX.Element {
  return <span className="tm-mode tm-seg" role="group" aria-label={p.label}>
    {(Object.keys(p.options) as T[]).map((value) => {
      const why = p.disabled?.[value]
      return <button key={value} type="button" aria-pressed={p.value === value} aria-disabled={!!why || undefined}
        title={why ? `${p.options[value]} · ${why}` : `${p.label} · ${p.options[value]}`} onClick={() => { if (!why) p.onPick(value) }}>{p.options[value]}</button>
    })}
  </span>
}

export function BaseMapScreen(p: Props): React.JSX.Element {
  const { root, assetId } = p.target
  const [view, setView] = useState<BaseMapView | null>(null)
  const [error, setError] = useState('')
  const [zoomChoice, setRoomZoom] = useState<number>()
  const roomZoom = zoomChoice ?? p.gameZoom ?? 1
  const [markRepeats, setMarkRepeats] = useState(true)
  const [packParts, setPackParts] = useState<string[]>([])
  const [packStarting, setPackStarting] = useState(false)
  const [packRun, setPackRun] = useState<{ id: string; active: boolean; message: string } | null>(null)
  const [packError, setPackError] = useState('')
  const packBusy = packStarting || !!packRun?.active
  const [saving, setSaving] = useState(false)
  // W82 Tfix2: why the map's last save failed; the painted map stays and 다시 시도 saves it again.
  const [saveFailed, setSaveFailed] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>(p.packOnly ? 'pack' : 'base')
  const [tool, setTool] = useState<BaseMapTool>('stamp')
  const [layer, setLayer] = useState<BaseLayer>('base')
  const [variant, setVariant] = useState(0)
  const [decoId, setDecoId] = useState<string | null>(null)
  const [clip, setClip] = useState<DecoClip | null>(null)
  const [dim, setDim] = useState(true)
  const [showDeco, setShowDeco] = useState(true)
  const [grid, setGrid] = useState(true)
  const [zoom, setZoom] = useState<Zoom>('fit')
  const [space, setSpace] = useState({ width: 1056, height: 592 })
  const [sizing, setSizing] = useState(false)
  const sizeButton = useRef<HTMLButtonElement>(null)
  const [sizeAt, setSizeAt] = useState({ left: 0, top: 0 })
  const [ratio, setRatio] = useState<number[] | null>(null)
  const [variants, setVariants] = useState<HTMLImageElement[]>([])
  const [decoPictures, setDecoPictures] = useState<ReadonlyMap<string, HTMLImageElement>>(new Map())
  const line = mapSavesOf<BaseMapFile>('base', root, assetId)

  const hasPackTools = !!p.tilePack
  useEffect(() => {
    let live = true, received = false
    const update = (run: AnyRunView) => {
      if (!('stageId' in run.target) || run.target.root !== root || run.target.assetId !== assetId ||
          run.target.stageId !== MATERIAL_FINISH_STAGE || run.task.kind !== 'stage' || !run.task.tilePack) return
      received = true
      const active = run.state === 'queued' || run.state === 'running'
      setPackRun({ id: run.runId, active, message: active ? run.progress.lastLine : run.state === 'done' ? '타일을 작업본에 넣었습니다.' : '' })
      if (run.state === 'failed') setPackError(run.failure?.detail ?? run.failure?.reason ?? '타일 제작이 멈췄습니다. 실행 기록을 확인해 주세요.')
    }
    const unsubscribe = window.aixelRuns.onRunChanged(update)
    if (hasPackTools) void window.aixelRuns.assetRuns(root, assetId).then((runs) => {
      if (!live || received) return
      const run = runs.find((item) => item.task.kind === 'stage' && item.task.tilePack)
      if (run) update(run)
    }).catch(() => undefined)
    return () => { live = false; unsubscribe() }
  }, [root, assetId, hasPackTools])

  async function drawPack(part: string | string[] | null) {
    if (!p.tilePack || packBusy) return
    setPackError('')
    setPackStarting(true)
    try {
      const problem = await p.tilePack.start(part)
      if (problem) setPackError(problem)
    } catch (cause) {
      setPackError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPackStarting(false)
    }
  }

  useEffect(() => {
    let live = true
    // Saves still on their way (from this screen opened before) land first, then the map is read.
    line.queue.then(() => window.aixelStages.readBaseMap(p.target)).then((data) => {
      if (!live) return
      if (!data) return setError('이 에셋에는 바탕 시험 맵이 없습니다.')
      // A save that failed after the screen was left keeps the painted map: it is shown, not the one on disk.
      if (line.failed && line.latest) {
        setSaveFailed(line.failed)
        return setView({ ...data, map: line.latest })
      }
      line.base = data.map
      line.latest = data.map
      setView(data)
    }, (cause: unknown) => { if (live) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { live = false }
  }, [root, assetId, packRun?.active])
  useEffect(() => {
    if (!view) return
    let live = true
    void Promise.all(view.variants.map(loadImage)).then((loaded) => { if (live) setVariants(loaded) }, (cause: Error) => setError(cause.message))
    return () => { live = false }
  }, [view?.variants.join('\n')])
  const decoUrls = view?.decoPictures ?? {}
  useEffect(() => {
    let live = true
    void Promise.all(Object.entries(decoUrls).map(async ([id, url]) => [id, await loadImage(url)] as const))
      .then((pairs) => { if (live) setDecoPictures(new Map(pairs)) }, (cause: Error) => setError(cause.message))
    return () => { live = false }
  }, [view?.decoPictures])

  const saved = view?.map
  // While a border of the 무늬 비율 bar is dragged, the map shows that ratio.
  const map = useMemo(() => saved && ratio ? { ...saved, weights: ratio } : saved, [saved, ratio])
  const T = view?.tileSize ?? 32
  const save = (next: (file: BaseMapFile) => BaseMapFile | null): void => {
    const current = line.latest
    if (!current) return
    const changed = next(current)
    if (!changed) return
    line.latest = changed
    setView((shown) => shown && { ...shown, map: changed })
    saveInLine(line, changed, send, saveState)
  }
  const saveState = (busy: boolean, failed: string | null): void => {
    setSaving(busy)
    setSaveFailed(failed)
  }
  const send = (file: BaseMapFile) => window.aixelStages.saveBaseMap(p.target, file, line.base!)
  const retrySave = (): void => retryInLine(line, send, saveState)
  const resolveSave = (reapply: boolean): void => resolveInLine(line, async () => {
    const data = await window.aixelStages.readBaseMap(p.target)
    if (!data) throw new Error('이 에셋에는 바탕 시험 맵이 없습니다.')
    return data
  }, reapply ? reapplyBaseMap : null, (next, fresh) => {
    setRatio(null)
    setView({ ...fresh, map: next })
  }, send, saveState)
  const noVariants = view && !view.variants.length ? '재질 마무리에 변형이 아직 없음' : null
  const lockedWhy = p.lockedWhy ?? noVariants ?? (!map ? '바탕 시험 맵을 읽는 중' : null)
  const fitScale = map ? Math.max(0.1, Math.min((space.width - MAP_SIDES) / (map.cols * T), (space.height - 32) / (map.rows * T))) : 1
  const scale = zoom === 'fit' ? fitScale : zoom
  const gridShown = grid && T * scale >= GRID_MIN_PX
  const decos = map?.decos ?? []
  const terrainWarnings = decos.flatMap(({ id, name, picture, terrain }) => {
    const problem = terrain && view?.decoPaletteProblems[picture.hash]
    return problem ? [{ id, name, problem }] : []
  })
  const deco = decos.find(({ id }) => id === decoId) ?? decos[0] ?? null
  const counts = map ? baseCounts(map) : []
  const pins = map ? basePinCount(map) : 0
  const decoCells = map ? Object.keys(map.deco).length : 0
  const blockedIds = decos.filter(({ passage }) => passage === 'blocked').map(({ id }) => id)
  const blockedCells = map ? Object.values(map.deco).filter((id) => blockedIds.includes(id)).length : 0

  const goMode = (next: Mode): void => {
    setMode(next)
    setSizing(false)
    setClip(null)
    setLayer(next === 'base' ? 'base' : 'deco')
    setTool('stamp')
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (mode === 'pack' || sizing || (event.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName))) return
      const meta = event.metaKey || event.ctrlKey
      if (meta && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (!lockedWhy && mode !== 'send') save(event.shiftKey ? baseRedo : baseUndo)
        return
      }
      if (meta || event.altKey || mode === 'send') return
      const keys: Record<string, BaseMapTool> = mode === 'base' ? { b: 'stamp', p: 'pin', e: 'erase', h: 'hand' } : { b: 'stamp', m: 'copy', e: 'erase', h: 'hand' }
      const picked = keys[event.key.toLowerCase()]
      if (picked) setTool(picked)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const onStroke = (stroke: BaseStroke): void => save((file) => {
    const pinsNext = { ...file.pins }, decoNext = { ...file.deco }
    for (const [k, v] of Object.entries(stroke.pins)) if (v === null) delete pinsNext[k]; else pinsNext[k] = v
    for (const [k, v] of Object.entries(stroke.deco)) if (v === null) delete decoNext[k]; else decoNext[k] = v
    return baseChanged(file, { pins: pinsNext, deco: decoNext })
  })
  const saveRatio = (weights: number[]): void => { if (weights.join() !== saved?.weights.join()) save((file) => baseChanged(file, { weights })) }
  const editDeco = (patch: Partial<BaseDeco>): void => {
    if (!deco) return
    save((file) => baseChanged(file, { decos: file.decos.map((d) => d.id === deco.id ? decoFixed({ ...d, ...patch }) : d) }))
  }
  const addDeco = async (): Promise<void> => {
    const reply = await window.aixelStages.importBaseDeco(p.target)
    if (!reply) return
    if (!reply.ok) return setError(reply.error)
    const id = `d${Date.now().toString(36)}`
    const added: BaseDeco = { id, name: reply.name, picture: reply.picture, passage: 'open', collision: 'none', reaction: 'none', actionKey: '' }
    setView((shown) => shown && { ...shown, decoPictures: { ...shown.decoPictures, [id]: reply.url },
      decoPaletteProblems: { ...shown.decoPaletteProblems, ...(reply.paletteProblem && { [reply.picture.hash]: reply.paletteProblem }) } })
    save((file) => baseChanged(file, { decos: [...file.decos, added] }))
    setDecoId(id)
    setClip(null)
    setTool('stamp')
    setLayer('deco')
  }

  const pickTool = (id: BaseMapTool, icon: Parameters<typeof IconButton>[0]['icon'], label: string, keyHint: string, edits: boolean) => ({
    id, icon, label, keyHint, pressed: tool === id, disabledWhy: edits ? lockedWhy : null, run: () => setTool(id)
  })
  const zoomSelect = <select className="ws-btn" aria-label="배율" value={String(zoom)} onChange={(event) => setZoom(event.target.value === 'fit' ? 'fit' : Number(event.target.value) as 1 | 2 | 4)}>
    {(['fit', 1, 2, 4] as const).map((value) => <option key={value} value={String(value)}>{ZOOM_LABELS[value]}</option>)}
  </select>
  const gridButton = <IconButton icon="grid" label="게임 칸 선" toggle={gridShown} pressed={gridShown} tip="below"
    disabledWhy={grid && !gridShown ? '이 배율에서는 칸이 촘촘해 숨김 · 1배 이상에서 보임' : null} onClick={() => setGrid(!grid)} />
  const modeBar = <Segment label="바탕과 장식" value={mode} options={MODE_LABELS} onPick={goMode} />

  const baseRight = <div className="tm-right">
    <h2>무늬 비율</h2>
    {saved ? <RatioBar weights={saved.weights} shown={map!.weights} pictures={view!.variants} counts={counts} picked={variant} disabled={!!lockedWhy}
      onPick={(i) => { setVariant(i); setTool('stamp') }} onPreview={setRatio} onSave={saveRatio} /> : null}
    <button type="button" className="ws-btn" title={`${variantName(variant)} 원본 고치기 · 재질 마무리로`} onClick={() => p.onMaterialStage(view?.variantIds[variant] ?? null)}>고른 무늬 원본 고치기</button>
    {map && map.weights.length < BASE_VARIANT_LIMIT ? <button type="button" className="ws-btn" title={`변형 늘리기 · 재질 마무리에서 최대 ${BASE_VARIANT_LIMIT}장`} onClick={() => p.onMaterialStage(null)}>
      <Icon name="wand" size={16} />변형 늘리기</button> : null}
  </div>
  const layerRow = (id: BaseLayer, name: string, count: string, on: boolean, setOn: ((on: boolean) => void) | null) => <div className="tm-layer">
    <button type="button" className="tm-layer-name" aria-pressed={layer === id} title={`${name} 층 고르기${layer === id ? ' · 고름' : ''}`} onClick={() => setLayer(id)}>
      <b>{name}</b><span>{count}</span><span className="tm-layer-pick">{layer === id ? '고름' : ''}</span></button>
    <span className="tm-layer-toggles">
      <button type="button" className="ws-btn" aria-pressed={on} aria-disabled={!setOn || undefined} title={setOn ? `${name} 보이기 · ${on ? '보임' : '숨김'}` : `${name} 보이기 · 보임 · 늘 보임`}
        onClick={() => setOn?.(!on)}><Icon name={on ? 'eye' : 'eye_off'} size={16} />{on ? '보임' : '숨김'}</button>
    </span>
  </div>
  const terrainRule = deco?.terrain
  const numberRule = (name: string, value: number, min: number, max: number, change: (value: number) => void) =>
    <label className="tm-row"><span>{name}</span><input type="number" aria-label={name} value={value} min={min} max={max}
      disabled={!!lockedWhy} onChange={(event) => {
        const value = event.target.valueAsNumber
        if (Number.isInteger(value) && value >= min && value <= max) change(value)
      }} /></label>
  const decoRight = <div className="tm-right">
    <h2>층</h2>
    {layerRow('deco', '장식', `${decoCells}칸`, showDeco, setShowDeco)}
    {layerRow('base', '바탕', `${map ? map.cols * map.rows : 0}칸`, true, null)}
    {deco ? <>
      <h2>{deco.name}</h2>
      <div className="tm-deco-head">{view?.decoPictures[deco.id] ? <img src={view.decoPictures[deco.id]} alt="" /> : null}
        <input aria-label="장식 이름" value={deco.name} maxLength={40} onChange={(event) => { if (event.target.value.trim()) editDeco({ name: event.target.value }) }} /></div>
      <label className="tm-row"><span>지형 배치</span>
        <select className="ws-btn" value={terrainRule?.place ?? ''} disabled={!!lockedWhy} onChange={(event) => {
          const place = event.target.value as TerrainPictureRule['place'] | ''
          if (!place) editDeco({ terrain: undefined })
          else if (place === 'near' || place === 'deep') editDeco({ terrain: { place, weight: 1 } })
          else editDeco({ terrain: { place, cells: place === 'inside' ? [2, 2] : [1, 1], offset: [0, 0], chance: 10 } })
        }}>
          <option value="">시험 맵에서만</option>
          {Object.entries(TERRAIN_DETAIL_PLACES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
      {terrainRule && view?.decoPaletteProblems[deco.picture.hash] ? <p className="tm-size-warn" role="alert">
        {view.decoPaletteProblems[deco.picture.hash]}</p> : null}
      {terrainRule && ('cells' in terrainRule ? <>
        {numberRule('가로 칸', terrainRule.cells[0], 1, 128, (n) => editDeco({ terrain: { ...terrainRule, cells: [n, terrainRule.cells[1]] } }))}
        {numberRule('세로 칸', terrainRule.cells[1], 1, 128, (n) => editDeco({ terrain: { ...terrainRule, cells: [terrainRule.cells[0], n] } }))}
        {numberRule('가로 위치 (px)', terrainRule.offset[0], -8192, 8192, (n) => editDeco({ terrain: { ...terrainRule, offset: [n, terrainRule.offset[1]] } }))}
        {numberRule('세로 위치 (px)', terrainRule.offset[1], -8192, 8192, (n) => editDeco({ terrain: { ...terrainRule, offset: [terrainRule.offset[0], n] } }))}
        {numberRule('배치 확률 (%)', terrainRule.chance, 0, 100, (chance) => editDeco({ terrain: { ...terrainRule, chance } }))}
        <p className="tm-dim">그릴 영역 {terrainDrawLimit(terrainRule.cells[0], T)}×{terrainDrawLimit(terrainRule.cells[1], T)} px</p>
      </> : <>
        {numberRule('깊이 변형 비율', terrainRule.weight, 1, 10000, (weight) => editDeco({ terrain: { ...terrainRule, weight } }))}
        <p className="tm-dim">깊이 변형은 {T}×{T} 격자에 그립니다.</p>
      </>)}
      <span className="tm-dim">통행</span>
      <Segment<DecoPassage> label="통행" value={deco.passage} options={DECO_PASSAGE_LABELS} onPick={(passage) => editDeco({ passage })} />
      <span className="tm-dim">충돌</span>
      <Segment<DecoCollision> label="충돌" value={deco.collision} options={DECO_COLLISION_LABELS}
        disabled={deco.passage === 'blocked' ? { none: '막힘이면 한 칸 충돌' } : {}} onPick={(collision) => editDeco({ collision })} />
      <span className="tm-dim">반응</span>
      <Segment<DecoReaction> label="반응" value={deco.reaction} options={DECO_REACTION_LABELS}
        disabled={deco.passage === 'blocked' ? { step: '막힌 칸은 밟지 못함' } : {}} onPick={(reaction) => editDeco({ reaction })} />
      {deco.reaction !== 'none' ? <label className="tm-row"><span>동작 키</span>
        <input aria-label="동작 키" value={deco.actionKey} maxLength={40} onChange={(event) => editDeco({ actionKey: event.target.value.replace(/[^\w-]/g, '') })} /></label> : null}
    </> : <p className="tm-dim">장식 더하기로 그림을 가져옴</p>}
  </div>

  const lostAt = (cols: number, rows: number, grow: TestMapGrow): string | null => {
    if (!map) return null
    const kept = baseResize(map, cols, rows, grow)
    const gonePins = pins - basePinCount({ ...map, ...kept }), goneDeco = decoCells - Object.keys(kept.deco).length
    return gonePins + goneDeco ? `밖으로 나가는 고정 칸 ${gonePins} · 장식 ${goneDeco}칸` : null
  }
  const resize = (cols: number, rows: number, grow: TestMapGrow): void => {
    setSizing(false)
    save((file) => baseChanged(file, baseResize(file, cols, rows, grow)))
    setZoom('fit')
  }
  const edges = useMapEdges({ cols: map?.cols ?? 1, rows: map?.rows ?? 1, tileSize: T, scale, quarter: false, disabled: !!lockedWhy, lost: lostAt, onResize: resize })
  const sendBody = map && view ? <div className="tm-send">
    <section>
      <h2>확인 · 바탕 {map.weights.length}장과 비율</h2>
      {map.weights.map((weight, i) => <div key={i} className="tm-send-row tm-send-base">{view.variants[i] ? <img src={view.variants[i]} alt="" /> : null}
        <b>{variantName(i)}</b><span>{weight}%</span><span className="tm-dim">시험 맵 {counts[i]}칸</span></div>)}
      <h2>확인 · 장식 {decos.length}</h2>
      <div className="tm-send-row tm-dim"><span /><span>이름</span><span>통행</span><span>충돌</span><span>반응</span></div>
      {decos.map((d) => <div key={d.id} className="tm-send-row">{view.decoPictures[d.id] ? <img src={view.decoPictures[d.id]} alt="" /> : <span />}
        <b>{d.name}</b><span>{DECO_PASSAGE_LABELS[d.passage]}</span><span>{DECO_COLLISION_LABELS[d.collision]}</span>
        <span>{DECO_REACTION_LABELS[d.reaction]}{d.reaction !== 'none' && d.actionKey ? ` · ${d.actionKey}` : ''}</span></div>)}
    </section>
    <section>
      <h2>타일셋과 함께 보내기</h2>
      <p>바탕 비율과 지형 배치를 확정한 뒤, 이 재질을 쓰는 타일셋에서 마무리를 실행하고 게임에 보내세요.</p>
      {terrainWarnings.length ? <ul className="tm-size-warn" role="alert">
        {terrainWarnings.map(({ id, name, problem }) => <li key={id}>{name} · {problem}</li>)}
      </ul> : null}
      <p className="tm-dim">시험 맵의 위치와 장식의 통행·충돌·반응은 재질에 남습니다.</p>
    </section>
  </div> : null

  const pack = view?.tilePack
  const canvas = mode === 'pack' ? pack ? <div className="tw-pack-room">
    <div className="tw-bar">
      <strong>견본 방</strong>
      <RoomTools gameZoom={p.gameZoom} zoom={roomZoom} onZoom={setRoomZoom} repeats={pack.repeats}
        marked={markRepeats} onMark={setMarkRepeats} disabled={packBusy || !!p.lockedWhy}
        onPick={() => setPackParts([...new Set(pack.repeats.map(cell => cell.id))])} />
    </div>
    <div className="tw-pack-scroll" data-zoom={roomZoom}>
      <div style={{ width: pack.width * roomZoom, height: pack.height * roomZoom }}>
        <img alt="타일을 칠한 방 조각" src={pack.room} />
        {markRepeats && <RoomDots cells={pack.repeats} width={pack.cellWidth} height={pack.cellHeight} zoom={roomZoom} />}
      </div>
    </div>
    <span className="hint">{pack.repeats.length ? '주황색 점은 무늬가 세 칸 이상 이어진 줄의 예입니다.' : '긴 길 · ㄱ자 모서리 · 한 칸 발판 · 넓은 바닥'}
      {packParts.length ? ' 고른 조각만 다시 그릴 수 있습니다.' : ''}</span>
  </div>
    : <div className="tw-empty">{packBusy ? '타일을 최종 격자에 그리고 있습니다.' : '재질 요청과 게임 팔레트로 타일 한 벌을 그려 방 조각에 놓습니다.'}</div>
    : mode === 'send' ? sendBody : map && view && variants.length ? <div className="tm-stage"><BaseMapCanvas map={map} tileSize={T} variants={variants} decoPictures={decoPictures}
    scale={scale} tool={tool} over={mode === 'base' ? edges.handles : undefined} layer={layer} variant={variant} deco={deco?.id ?? null} clip={clip} dim={mode === 'deco' && dim} showDeco={showDeco || mode === 'base'}
    showPins={mode === 'base'} grid={gridShown} editable={!lockedWhy} blockedIds={blockedIds} onStroke={onStroke}
    onCopy={(next) => { setClip(next); if (next) setTool('stamp') }}
    onArea={(width, height) => setSpace((now) => now.width === width && now.height === height ? now : { width, height })} />
      {mode === 'base' ? <HandleTags of={assetId} tags={edges.tags} held={edges.held} disabled={!!lockedWhy} /> : null}</div>
    : <div className="tw-empty" role={error ? 'alert' : undefined}>{error || noVariants || '바탕 시험 맵을 읽는 중'}</div>

  const confirmed = map?.confirmed
  const state = mode === 'pack' ? (packBusy ? '그리는 중' : pack ? '그림 있음' : '제작 전')
    : saveFailed ? '저장 못 함 · 다시 시도' : error ? '저장 실패' : saving ? '저장하는 중' : mode === 'base' ? `고정 칸 ${pins}` : mode === 'deco' ? `장식 ${decoCells}칸 · 막힘 ${blockedCells}`
    : confirmed ? '확정함' : '확정 전'
  const next: WorkspaceCommand = saveFailed ? { id: 'retry', label: '다시 시도', run: retrySave, disabledWhy: saving ? '저장하는 중' : null }
    : mode === 'pack' ? packBusy ? { id: 'cancel-pack', label: '그리기 멈추기', disabledWhy: packRun?.id ? null : '시작하는 중',
      run: () => { if (packRun?.id) void window.aixelRuns.cancelRun(packRun.id) } }
      : { id: 'draw-pack', label: packParts.length > 1 ? `고른 조각 ${packParts.length}개 다시 그리기` : packParts.length ? '고른 조각 다시 그리기' : pack ? '한 벌 다시 그리기' : '타일 한 벌 그리기',
        disabledWhy: p.lockedWhy, run: () => void drawPack(packParts.length ? packParts : null) }
    : mode === 'base' ? { id: 'to-deco', label: '장식으로', run: () => goMode('deco') }
    : mode === 'deco' ? { id: 'to-send', label: '보내기로', run: () => goMode('send') }
    : { id: 'confirm', label: '바탕 · 장식 확정', disabledWhy: lockedWhy ?? (terrainWarnings.length ? '지형 그림의 게임 팔레트 경고를 확인해 주세요.' : confirmed ? '이미 확정함 · 바꾸면 다시 확정' : null),
      run: () => save((file) => ({ ...file, confirmed: { at: new Date().toISOString(), revision: line.base?.revision ?? 0 } })) }
  const tools = mode === 'send' || mode === 'pack' ? null : <>
    <ToolGroup tools={mode === 'base'
      ? [pickTool('stamp', 'brush', '무늬 찍기', 'B', true), pickTool('pin', 'anchor', '고정 칸', 'P', true), pickTool('erase', 'eraser', '지우개 · 메인 무늬로', 'E', true)]
      : [{ ...pickTool('stamp', 'brush', clip ? `찍기 · 복사한 ${clip.cells.length}칸` : '찍기', 'B', true), disabledWhy: lockedWhy ?? (deco || clip ? null : '찍을 장식 없음') },
        pickTool('copy', 'select', '여러 칸 복사', 'M', true), pickTool('erase', 'eraser', `지우개 · 고른 층만(${layer === 'deco' ? '장식' : '바탕'})`, 'E', true)]} />
    <ToolSep />
    <ToolGroup tools={[pickTool('hand', 'hand', '손 · 끌어 옮기기', 'H', false), { id: 'fit', icon: 'fit', label: '맞춰 보기', pressed: zoom === 'fit', run: () => setZoom('fit') }]} />
  </>

  return <WorkspaceFrame root={root} crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.name }]}
    task={p.packOnly ? 'AI 타일' : '바탕과 장식'} tasks={p.tasks} state={state} next={next} editMenu={[]}
    viewMenu={[...(['fit', 1, 2, 4] as const).map((value) => ({ id: `zoom-${value}`, label: ZOOM_LABELS[value], on: zoom === value, run: () => setZoom(value) })),
      { id: 'grid', label: '게임 칸 선', on: grid, run: () => setGrid(!grid) }]}
    bar={<div className={mode === 'pack' ? 'tm-bar tw-pack-bar' : 'tm-bar'}>
      {p.packOnly ? null : modeBar}
      {mode === 'pack' ? p.tilePack?.worker : mode === 'base' ? <>
        <span className="tm-size-anchor">
          <button ref={sizeButton} type="button" className="ws-btn" aria-expanded={sizing} aria-label={`시험 맵 크기 · ${map?.cols ?? 0} × ${map?.rows ?? 0}칸`} disabled={!!lockedWhy}
            title={lockedWhy ?? undefined} onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); setSizeAt({ left: box.left, top: box.bottom + 6 }); setSizing(!sizing) }}>
            <Icon name="size" size={16} />{map ? `${map.cols} × ${map.rows}칸` : '…'}</button>
          {sizing && map ? <SizeWindow map={map} tileSize={T} at={sizeAt} opener={sizeButton} unit="재질" grown="비율대로 섞임" onCancel={() => setSizing(false)}
            lost={lostAt} onApply={resize} /> : null}
        </span>
        <button type="button" className="ws-btn" title="다시 섞기 · 고정 칸과 장식은 그대로" disabled={!!lockedWhy}
          onClick={() => save((file) => baseChanged(file, { seed: file.seed + 1 }))}><Icon name="swap" size={16} />다시 섞기</button>
        <span className="tm-dim" aria-label="시드">시드 {map?.seed ?? ''}</span>
      </> : mode === 'deco' ? <>
        <select className="ws-btn" aria-label="찍을 장식" value={deco?.id ?? ''} disabled={!decos.length} onChange={(event) => { setDecoId(event.target.value); setClip(null); setTool('stamp') }}>
          {decos.length ? decos.map((d) => <option key={d.id} value={d.id}>{d.name}</option>) : <option value="">장식 없음</option>}
        </select>
        <IconButton icon="plus" label="장식 더하기 · 그림 가져오기" tip="below" disabledWhy={lockedWhy} onClick={() => void addDeco()} />
        <IconButton icon="overlay" label="다른 층 흐리게" toggle={dim} pressed={dim} tip="below" onClick={() => setDim(!dim)} />
      </> : <span className="tm-dim">바탕 {map?.weights.length ?? 0} · 장식 {decos.length}</span>}
      {mode !== 'send' && mode !== 'pack' ? <><span className="tm-sep" />{gridButton}<span className="tm-sep" />{zoomSelect}</> : null}
    </div>}
    tools={tools}
    right={mode === 'send' ? undefined : 'wide'}
    palette={mode === 'send' && !saveFailed ? null : <>
      {saveFailed && <SaveRecovery reason={saveFailed} busy={saving || !!p.lockedWhy} resolve={resolveSave} />}
      {mode === 'pack' ? pack && <><section className="tw-pack-parts" aria-label="타일 조각">
        <button type="button" className="ws-btn" aria-pressed={!packParts.length} onClick={() => setPackParts([])}><img src={pack.room} alt="" />한 벌</button>
        {pack.pictures.map(({ id, name, url }) => <button key={id} type="button" aria-pressed={packParts.includes(id)}
          className="ws-btn" onClick={() => setPackParts(parts => parts.includes(id) ? parts.filter(part => part !== id) : [...parts, id])}><img src={url} alt="" />{name}</button>)}
        {pack.notices.length ? <details className="tw-pack-notices"><summary>이음새와 반복 확인 {pack.notices.length}건</summary>
          <ul>{pack.notices.map((notice) => <li key={notice}>{notice}</li>)}</ul></details> : null}
      </section>
        <button type="button" className="ws-btn tw-pack-next" onClick={() => p.onMaterialStage(null)}>마무리에서 확인</button>
      </> : mode === 'base' ? baseRight : mode === 'deco' ? decoRight : null}
    </>}
    canvas={canvas}
    checks={null}
    undo={{ id: 'undo', label: '되돌리기', key: '⌘Z', disabledWhy: mode === 'send' || mode === 'pack' ? '이 화면에서는 되돌리지 않음' : lockedWhy ?? (map?.undo.length ? null : '되돌릴 것 없음'), run: () => save(baseUndo) }}
    redo={{ id: 'redo', label: '다시 하기', key: '⇧⌘Z', disabledWhy: mode === 'send' || mode === 'pack' ? '이 화면에서는 다시 하지 않음' : lockedWhy ?? (map?.redo.length ? null : '다시 할 것 없음'), run: () => save(baseRedo) }}
    note={mode === 'pack' ? packError || packRun?.message || '' : saveFailed || error || (mode === 'base' ? (tool === 'pin' ? '누른 칸의 지금 무늬를 고정 · 다시 누르면 풂' : `${variantName(variant)} 찍기 · 찍은 칸은 고정`)
      : mode === 'deco' ? (clip ? `복사한 장식 ${clip.cells.length}칸을 찍음` : '지우개는 고른 층에만') : confirmed ? `확정 ${shortTime(confirmed.at)}` : '')}
    info={mode === 'pack' && pack ? `${pack.width} × ${pack.height} px · ${roomZoom}배` : map ? `${map.cols} × ${map.rows}칸 · ${map.cols * T} × ${map.rows * T} px · ${Number(scale.toFixed(2))}배` : ''} />
}
