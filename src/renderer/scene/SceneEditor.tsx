import { shortcutKey } from '../common/shortcutKey'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { SCENE_STAGES, type SceneCheck, type SceneDirectionId, type SceneDocument, type SceneEditField, type SceneTake, type SceneVec3, type SceneProjection } from '../../shared/scene'
import { SCENE_EDITOR_STAGES, type SceneEditorEdit, type SceneEditorView } from '../../shared/sceneEditor'
import type { EditorTarget } from '../../shared/editor'
import { createSceneViewer } from '../sceneRender/viewer'
import { pixelPoint, radial, sceneCamera, vec } from '../sceneRender/camera'
import { EditorHeader } from '../editor/Editor'
import type { MethodEditorProps } from '../editor/methodEditors'
import { StepChips } from '../common/StepChips'
import { errorMessage, useDraftEditor } from '../common/useDraftEditor'
import { OnOff, SizeChoices } from './SceneFields'
import { clamp, DragHandle } from './DragHandle'
import { DIRECTION_WORDS, evenTimes, FIELD_WORDS, hexFromLinear, linearFromHex, materialOf, newTakeId, sceneCheckWords, takeWords, withDirectionCount, withMaterial } from './sceneValues'
import '../editor/editor.css'
import './sceneEditor.css'

type Item = 'model' | 'materials' | 'lighting' | 'camera' | 'canvas' | 'takes'
const ITEMS: Record<string, [Item, string][]> = {
  [SCENE_STAGES.model]: [['model', '모델']],
  [SCENE_STAGES.materials]: [['materials', '재질']],
  [SCENE_STAGES.camera]: [['lighting', '조명'], ['camera', '카메라'], ['canvas', '캔버스'], ['takes', '컷 계획']]
}
const ITEM_ICONS: Record<Item, string> = {
  model: 'M10 3 L16.5 6.5 V13.5 L10 17 L3.5 13.5 V6.5 Z M3.5 6.5 L10 10 L16.5 6.5 M10 10 V17',
  materials: 'M10 3.5 C14 3.5 16.5 6 16.5 9.5 C16.5 12 14.5 12.5 13 12.5 C11.5 12.5 11 13.5 11.5 14.5 C12 16 11 16.5 10 16.5 C6 16.5 3.5 13.5 3.5 10 C3.5 6.5 6.5 3.5 10 3.5 Z',
  lighting: 'M10 3 V5 M10 15 V17 M3 10 H5 M15 10 H17 M5 5 L6.4 6.4 M13.6 13.6 L15 15 M5 15 L6.4 13.6 M13.6 6.4 L15 5 M10 7 A3 3 0 1 1 9.99 7 Z',
  camera: 'M3.5 6.5 H7 L8.5 4.5 H11.5 L13 6.5 H16.5 V15.5 H3.5 Z M10 8.5 A2.8 2.8 0 1 1 9.99 8.5 Z',
  canvas: 'M4 4 H16 V16 H4 Z M4 13 H16 M10 13 V16',
  takes: 'M3.5 5 H16.5 V15 H3.5 Z M7 5 V15 M13 5 V15 M3.5 8 H7 M3.5 12 H7 M13 8 H16.5 M13 12 H16.5'
}
const STAGE_WORDS: Record<string, string> = { [SCENE_STAGES.model]: '모델', [SCENE_STAGES.materials]: '재질', [SCENE_STAGES.camera]: '조명과 카메라' }
const PNG_BOX = 288
const HANDLE_SIZE = { width: 36, height: 36 }
const Selected = ({ on }: { on: boolean }) =>
  <span aria-hidden="true" style={{ display: 'inline-block', width: '1em', flex: '0 0 1em' }}>{on ? '✓' : ''}</span>
const AXES = ['x', 'y', 'z'] as const
const EDGES = ['top', 'right', 'bottom', 'left'] as const
const EDGE_WORDS = { top: '위', right: '오른쪽', bottom: '아래', left: '왼쪽' }
const SIZES = [32, 48, 64, 96, 128, 192, 256]
const ALPHA = [
  { value: 0, text: '투명' }, { value: 0.25, text: '옅게' }, { value: 0.5, text: '반투명' },
  { value: 0.75, text: '진하게' }, { value: 1, text: '불투명' }
]
const LIGHT = [
  { value: 0, text: '끄기' }, { value: 0.5, text: '은은하게' }, { value: 1, text: '보통' },
  { value: 2, text: '밝게' }, { value: 4, text: '아주 밝게' }
]
const percent = (n: number) => `${Math.round(n * 100)}%`
const rounded = (n: number) => Number(n.toPrecision(6))
const xyz = (p: SceneVec3) => AXES.map((axis) => `${axis.toUpperCase()} ${Number(p[axis].toFixed(2))}`).join(' · ')

type Pending = { field: SceneEditField; after: SceneDocument[SceneEditField] } | null
type PreviewState = { hash: string; state: 'reading' | 'drawing' | 'stored' | 'failed'; error?: string }
type Viewer = ReturnType<typeof createSceneViewer>

function editOf<K extends SceneEditField>(hash: string, reason: string, field: K, after: SceneDocument[K]): SceneEditorEdit {
  return { type: 'edit', hash, reason, field, after } as SceneEditorEdit
}

export function SceneEditor(props: MethodEditorProps): React.JSX.Element {
  const { root, assetId, stageId } = props.target
  const target = useMemo((): EditorTarget => ({ root, assetId, stageId }), [root, assetId, stageId])
  if (!stageId || !SCENE_EDITOR_STAGES.includes(stageId)) {
    return <div className="app ed-app">
      <button type="button" className="ed-btn-sm" onClick={props.onStage ?? props.onBack}>{props.onStage ? '단계 화면으로' : '라이브러리'}</button>
    </div>
  }
  return <DraftSceneEditor key={`${assetId}:${stageId}`} {...props} target={target} stageId={stageId} />
}

function DraftSceneEditor({ target, stageId, onBack, onStage }: MethodEditorProps & { target: EditorTarget; stageId: string }): React.JSX.Element {
  const [view, setView] = useState<SceneEditorView | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const items = ITEMS[stageId]
  const [item, setItem] = useState<Item>(items[0][0])
  const [mode, setMode] = useState<'free' | 'render'>('free')
  const [direction, setDirection] = useState<SceneDirectionId | null>(null)
  const [takeId, setTakeId] = useState<string | null>(null)
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [ground, setGround] = useState(true)
  const [anchor, setAnchor] = useState(true)
  const [actual, setActual] = useState(false)
  const [pending, setPending] = useState<Pending>(null)
  const [materialIndex, setMaterialIndex] = useState(0)
  const [orbit, setOrbit] = useState<{ azimuth: number; elevation: number; zoom: number } | null>(null)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  // The stored preview's margin, depth and anchor checks (as 04 would report them), shown as notices before 04.
  const [previewChecks, setPreviewChecks] = useState<{ hash: string; checks: SceneCheck[] } | null>(null)
  const [modelState, setModelState] = useState<{ hash: string; error: string | null } | null>(null)
  const [liveSize, setLiveSize] = useState({ width: 1, height: 1 })
  const [replaced, setReplaced] = useState<{ hash: string; words: string } | null>(null)
  const [previewRetry, setPreviewRetry] = useState(0)
  const [modelRetry, setModelRetry] = useState(0)
  const [captureRetry, setCaptureRetry] = useState(0)
  const [capture, setCapture] = useState<{ width: number; height: number; bounds: SceneProjection['bounds']; anchor: SceneProjection['anchor'] } | null>(null)
  // Why the PNG pane could not draw the chosen direction and cut; the picture left there is the previous one.
  const [captureError, setCaptureError] = useState<string | null>(null)
  const live = useRef<HTMLCanvasElement>(null)
  const liveBox = useRef<HTMLDivElement>(null)
  const png = useRef<HTMLCanvasElement>(null)
  const viewers = useRef<{ live: Viewer; png: Viewer } | null>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const requested = useRef(new Map<string, string | null>())
  const { busy, busyRef, error, perform, publish, runWords, versionWords, confirmWhy, confirm } = useDraftEditor({
    target, stageId, view, open: window.aixelScene.open, show: setView, pending: pending !== null
  })

  const doc = view?.document ?? null
  const shown = useMemo(() => doc && pending ? { ...doc, [pending.field]: pending.after } as SceneDocument : doc, [doc, pending])
  const take: SceneTake | null = shown ? shown.takes.find(({ id }) => id === takeId) ?? shown.takes[0] ?? null : null
  const cut = take ? Math.min(frame, take.frames.length - 1) : 0
  const dirId = shown ? (direction && shown.camera.directions.some(({ id }) => id === direction) ? direction : shown.camera.baseDirection) : null
  const dir = shown?.camera.directions.find(({ id }) => id === dirId) ?? null

  // The stored preview (library rows, stage screen) is drawn off-screen per settings hash; the editor asks once per hash.
  const settingsHash = view?.settingsHash ?? null
  const checks = useMemo((): SceneCheck[] => [
    ...(view?.checks ?? []).map((check) => ({ ...check, text: sceneCheckWords(check.text) })),
    ...(previewChecks && previewChecks.hash === settingsHash
      ? previewChecks.checks.map((check) => ({
        ...check, id: `preview-${check.id}`, level: 'warn' as const, text: `저장 미리보기 · ${sceneCheckWords(check.text)}`
      })) : [])
  ], [view?.checks, previewChecks, settingsHash])
  useEffect(() => {
    if (!settingsHash) return
    let active = true
    setPreview({ hash: settingsHash, state: 'reading' })
    void (async () => {
      const state = await window.aixelScene.previewState(target)
      if (!active) return
      if (!state.ok) return setPreview({ hash: settingsHash, state: 'failed', error: state.error })
      if (state.value?.stored) {
        setPreview({ hash: settingsHash, state: 'stored' })
        // A stored preview answers at once with its checks.
        const known = await window.aixelScene.preview(target, settingsHash)
        if (!active) return
        if (!known.ok) return setPreview({ hash: settingsHash, state: 'failed', error: known.error })
        setPreviewChecks({ hash: settingsHash, checks: known.checks })
        return
      }
      if (requested.current.has(settingsHash)) {
        const failed = requested.current.get(settingsHash)
        return setPreview(failed ? { hash: settingsHash, state: 'failed', error: failed } : { hash: settingsHash, state: 'drawing' })
      }
      requested.current.set(settingsHash, null)
      setPreview({ hash: settingsHash, state: 'drawing' })
      const drawn = await window.aixelScene.preview(target, settingsHash)
      requested.current.set(settingsHash, drawn.ok ? null : drawn.error)
      if (!active) return
      setPreview(drawn.ok ? { hash: settingsHash, state: 'stored' } : { hash: settingsHash, state: 'failed', error: drawn.error })
      if (drawn.ok) setPreviewChecks({ hash: settingsHash, checks: drawn.checks })
    })()
    return () => { active = false }
  }, [target, settingsHash, previewRetry])

  // One viewer draws the live view, another the PNG pane (its own render target, as the off-screen renderer does).
  const modelHash = doc ? `${doc.model.blob.hash}:${doc.model.sceneIndex}` : null
  useEffect(() => {
    if (!modelHash || !view || !live.current) return
    let active = true
    setModelState(null)
    void (async () => {
      try {
        const bytes = await window.aixelScene.model(target, view.hash)
        if (!active) return
        if (!bytes.ok) throw new Error(bytes.error)
        viewers.current ??= { live: createSceneViewer(live.current!), png: createSceneViewer() }
        const buffer = bytes.value.slice().buffer
        await viewers.current.live.load(view.document, buffer)
        await viewers.current.png.load(view.document, buffer.slice(0))
        if (active) setModelState({ hash: modelHash, error: null })
      } catch (e) {
        if (active) setModelState({ hash: modelHash, error: errorMessage(e) })
      }
    })()
    return () => { active = false }
    // Reload only when the model itself changes; other values go through update().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelHash, modelRetry])
  useEffect(() => () => {
    viewers.current?.live.dispose()
    viewers.current?.png.dispose()
    viewers.current = null
  }, [])

  useLayoutEffect(() => {
    const box = liveBox.current
    if (!box) return
    const observer = new ResizeObserver(([entry]) => setLiveSize({ width: Math.max(1, Math.floor(entry.contentRect.width)), height: Math.max(1, Math.floor(entry.contentRect.height)) }))
    observer.observe(box)
    return () => observer.disconnect()
  }, [])

  // Free view starts at the render camera of the base direction; turning it is never saved.
  useEffect(() => {
    if (orbit || !doc) return
    const base = doc.camera.directions.find(({ id }) => id === doc.camera.baseDirection) ?? doc.camera.directions[0]
    // Half the render camera's zoom, so the whole model and some ground around it are in view.
    setOrbit({ azimuth: base?.azimuthDeg ?? 0, elevation: base?.elevationDeg ?? 30, zoom: 0.5 })
  }, [doc, orbit])

  const ready = modelState?.hash === modelHash && modelState?.error === null
  const camera = useMemo(() => {
    if (!shown || !dir || !orbit) return null
    const zoom = mode === 'render' ? 0.5 : orbit.zoom
    const projection = shown.camera.projection.kind === 'orthographic'
      ? { kind: 'orthographic' as const, span: shown.camera.projection.span / zoom }
      : { ...shown.camera.projection, distance: shown.camera.projection.distance / zoom }
    return sceneCamera({ ...shown.camera, projection },
      mode === 'render' ? dir : { id: dir.id, azimuthDeg: orbit.azimuth, elevationDeg: orbit.elevation },
      liveSize.width / liveSize.height)
  }, [shown?.camera, dir, orbit, mode, liveSize])
  useEffect(() => {
    const pair = viewers.current
    if (!ready || !pair || !shown || !take || !dir || !camera) return
    try {
      pair.live.update(shown)
      pair.png.update(shown)
      pair.live.drawLive(take, cut, camera, liveSize.width, liveSize.height)
      const shot = pair.png.capture(take, { direction: dir.id, frame: cut })
      const canvas = png.current
      if (!canvas) return
      canvas.width = shot.width
      canvas.height = shot.height
      const ctx = canvas.getContext('2d')!
      ctx.putImageData(new ImageData(new Uint8ClampedArray(shot.rgba), shot.width, shot.height), 0, 0)
      const { anchor: point, bounds } = shot.projection
      if (ground) {
        ctx.fillStyle = '#30bfff'
        ctx.fillRect(0, Math.round(point.y), shot.width, 1)
      }
      if (anchor) {
        ctx.fillStyle = '#ff693d'
        ctx.fillRect(Math.round(point.x) - 3, Math.round(point.y), 7, 1)
        ctx.fillRect(Math.round(point.x), Math.round(point.y) - 3, 1, 7)
      }
      ctx.strokeStyle = '#ff693d'
      for (const check of checks) {
        if (check.cut && (check.cut.direction !== dir.id || check.cut.frame !== cut)) continue
        for (const mark of check.marks) ctx.strokeRect(mark.x + 0.5, mark.y + 0.5, mark.width - 1, mark.height - 1)
      }
      setCapture({ width: shot.width, height: shot.height, bounds, anchor: point })
      setCaptureError(null)
    } catch (e) {
      setCaptureError(errorMessage(e))
    }
  }, [ready, shown, take, cut, dir, camera, liveSize, ground, anchor, checks, captureRetry])

  // 재생: steps through the plan's cuts at each cut's own time.
  useEffect(() => {
    if (!playing || !take || take.frames.length < 2) return
    // A plan that plays once stops on its last cut, as the 04/05 player does.
    const timer = setTimeout(() => {
      if (cut + 1 < take.frames.length) return setFrame(cut + 1)
      if (take.loop) return setFrame(0)
      setPlaying(false)
    }, take.frames[cut].durationMs)
    return () => clearTimeout(timer)
  }, [playing, take, cut])

  function save<K extends SceneEditField>(field: K, after: SceneDocument[K], reason: string): void {
    if (!view) return
    setPending(null)
    void perform(async () => {
      const result = await window.aixelScene.act(target, editOf(view.hash, reason, field, after))
      if (!result.ok) throw new Error(result.error)
      await publish(result.value)
    })
  }
  function previewValue<K extends SceneEditField>(field: K, after: SceneDocument[K] | null): void {
    setPending(after === null ? null : { field, after })
  }
  const replaceModel = async (): Promise<void> => {
    const file = await window.aixelScene.chooseGlb()
    if (!file || !view) return
    await perform(async () => {
      const result = await window.aixelScene.replaceModel(target, file, view.hash)
      if (!result.ok) throw new Error(result.error)
      const { removedMaterials: m, removedTakes: t } = result.value
      const materials = m.map((i) => view.model?.materials[i]?.name || `재질 ${i + 1}`)
      const takes = view.document.takes.filter(({ id }) => t.includes(id)).map((row) => takeWords(row, view.model?.clips ?? []))
      const removed = [
        materials.length ? `재질 덮어쓰기 ${materials.length}개 (${materials.join(', ')})` : '',
        takes.length ? `클립 계획 ${takes.length}개 (${takes.join(', ')})` : ''
      ].filter(Boolean).join(' · ')
      setReplaced({ hash: result.value.view.hash, words: removed ? `GLB 바꿈 · ${removed} 지움` : 'GLB 바꿈' })
      setTakeId(null)
      await publish(result.value.view)
    })
  }
  const history = (type: 'undo' | 'redo'): void => {
    const id = type === 'undo' ? view?.undoId : view?.redoId
    if (!view || !id) return
    void perform(async () => {
      const result = await window.aixelScene.act(target, { type, hash: view.hash, id })
      if (!result.ok) throw new Error(result.error)
      await publish(result.value)
    })
  }
  function key(event: React.KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || shortcutKey(event) !== 'z' || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName)) return
    event.preventDefault()
    history(event.shiftKey ? 'redo' : 'undo')
  }

  function turn(event: PointerEvent<HTMLCanvasElement>): void {
    if (mode !== 'free' || !drag.current || !orbit) return
    const dx = event.clientX - drag.current.x
    const dy = event.clientY - drag.current.y
    drag.current = { x: event.clientX, y: event.clientY }
    setOrbit({ ...orbit, azimuth: (orbit.azimuth - dx * 0.5 + 360) % 360, elevation: Math.max(-89, Math.min(89, orbit.elevation + dy * 0.5)) })
  }

  const undoWhy = busy ? '저장 중' : !view?.undoId ? '되돌릴 편집 없음' : null
  const redoWhy = busy ? '저장 중' : !view?.redoId ? '다시 할 편집 없음' : null
  const playWhy = !take ? '컷 계획 없음' : take.frames.length < 2 ? '정지 · 1컷' : null
  const editWhy = busy ? '작업본 저장 중' : !doc ? '작업본 읽는 중' : doc.render ? '렌더 결과가 든 작업본 · 편집 잠김' : null
  const viewWords = mode === 'free' ? '자유 보기 · 보기만 바뀜' : `렌더 카메라 ${dirId ? DIRECTION_WORDS[dirId] : ''}`
  const previewWords = !preview || preview.state === 'reading' ? '저장 미리보기 확인 중'
    : preview.state === 'drawing' ? '저장 미리보기 그리는 중'
    : preview.state === 'stored' ? '저장 미리보기 완료' : `저장 미리보기 실패 · ${preview.error ?? ''}`
  const historyReason = view?.lastEdit?.reason
    .replace(/^(still|motion-\d+)(?= )/, (id) => {
      const row = doc?.takes.find((entry) => entry.id === id)
      return row ? takeWords(row, view.model?.clips ?? []) : '컷 계획'
    }).replace(/^동작 계획 motion-\d+ 더하기$/, '동작 계획 더하기')
  const fit = capture ? Math.max(1, Math.floor(PNG_BOX / Math.max(capture.width, capture.height))) || PNG_BOX / Math.max(capture.width, capture.height) : 1
  const scale = actual ? 1 : capture && Math.max(capture.width, capture.height) > PNG_BOX ? PNG_BOX / Math.max(capture.width, capture.height) : fit
  const fieldProps = { onProblem: setProblem }

  const cancelDrag = () => { setPending(null); setProblem(null) }
  function bounded(value: number, min: number, max: number, label: string) {
    const result = clamp(value, min, max)
    if (value <= min || value >= max) setProblem(`${label} · 범위 ${min}–${max}`)
    return result
  }
  function sceneDrag<K extends SceneEditField>(
    field: K, reason: string, adjust: (dx: number, dy: number, keyboard: boolean) => SceneDocument[K]
  ) {
    return () => {
      if (!doc || editWhy || busyRef.current) return null
      setPlaying(false)
      return (dx: number, dy: number, commit: boolean, keyboard: boolean) => {
        setProblem(null)
        if (dx === 0 && dy === 0) { setPending(null); return }
        const value = adjust(dx, dy, keyboard)
        if (JSON.stringify(doc[field]) === JSON.stringify(value)) { setPending(null); return }
        if (commit) save(field, value, reason)
        else previewValue(field, value)
      }
    }
  }
  function zoomCamera(factor: number) {
    if (!doc || editWhy || busyRef.current) return
    setProblem(null)
    const p = doc.camera.projection
    const projection = p.kind === 'orthographic'
      ? { ...p, span: bounded(rounded(p.span * factor), 0.01, 1000, '세로 범위') }
      : { ...p, distance: bounded(rounded(p.distance * factor), 0.01, 10000, '카메라 거리') }
    if (JSON.stringify(p) !== JSON.stringify(projection)) save('camera', { ...doc.camera, projection }, '카메라 거리 조절')
  }
  const project = (point: SceneVec3) => camera ? pixelPoint(vec(point).project(camera), liveSize) : { x: 0, y: 0 }
  const cameraDrag = doc && dir ? sceneDrag('camera', `${DIRECTION_WORDS[dir.id]} 카메라 구도`, (dx, dy) => ({
    ...doc.camera,
    directions: doc.camera.directions.map((d) => d.id !== dir.id ? d : { ...d,
      azimuthDeg: bounded(d.azimuthDeg - Math.round(dx / 2), -360, 360, '카메라 방위각'),
      elevationDeg: bounded(d.elevationDeg + Math.round(dy / 2), -90, 90, '카메라 높이각')
    })
  })) : null
  const worldControls = (() => {
    if (!doc || !shown || !ready || !camera || (item !== 'model' && (item !== 'camera' || mode !== 'render'))) return null
    const model = item === 'model'
    const label = model ? '바닥 기준점' : '바라보는 점'
    const original = model ? doc.model.ground : doc.camera.target
    const point = project(model ? shown.model.ground : shown.camera.target)
    const editPoint = (axis: typeof AXES[number], dx: number, dy: number, keyboard: boolean) => {
      const center = project(original)
      const unit = project({ ...original, [axis]: original[axis] + 1 })
      const x = unit.x - center.x
      const y = unit.y - center.y
      const squared = x * x + y * y
      const movement = keyboard ? (dx || -dy) * 0.01
        : squared > 0.01 ? (dx * x + dy * y) / squared : (dx - dy) / Math.max(1, liveSize.height) * 10
      return { ...original, [axis]: bounded(Math.round((original[axis] + movement) * 100) / 100, -1000, 1000, label) }
    }
    const gripPosition = [{ left: 18, top: -12 }, { left: -18, top: -46 }, { left: -54, top: -12 }]
    return <div className="sc-world-point" style={{ left: clamp(point.x, 54, liveSize.width - 54), top: clamp(point.y, 46, liveSize.height - 36) }}>
      <span className="sc-world-cross" aria-hidden="true">✛</span>
      {AXES.map((axis, i) => <DragHandle key={axis} className={`sc-handle sc-world-${axis}`} style={{ ...HANDLE_SIZE, ...gripPosition[i] }}
        aria-label={`${label} ${axis.toUpperCase()}`} title={`${label} ${axis.toUpperCase()}`} disabled={!!editWhy} cancel={cancelDrag}
        start={model ? sceneDrag('model', label, (dx, dy, keyboard) => ({ ...doc.model, ground: editPoint(axis, dx, dy, keyboard) }))
          : sceneDrag('camera', label, (dx, dy, keyboard) => ({ ...doc.camera, target: editPoint(axis, dx, dy, keyboard) }))}>{axis.toUpperCase()}</DragHandle>)}
    </div>
  })()
  const pngControls = (() => {
    if (!doc || !shown || !capture || (captureError && !pending) || (item !== 'model' && item !== 'canvas')) return null
    const w = capture.width * scale
    const h = capture.height * scale
    const inset = (value: number, size: number) => clamp(value, Math.max(0, (size - PNG_BOX) / 2), Math.min(size, (size + PNG_BOX) / 2))
    const position = (x: number, y: number) => ({ ...HANDLE_SIZE, left: inset(x, w), top: inset(y, h) })
    if (item === 'model') {
      const b = capture.bounds
      if (!Number.isFinite(b.left) || !Number.isFinite(b.right)) return null
      const left = clamp(b.left * scale, 0, w)
      const right = clamp(b.right * scale, left, w)
      const top = clamp(b.top * scale, 0, h)
      const bottom = clamp(b.bottom * scale, top, h)
      const diagonal = Math.max(24, Math.hypot(right - left, bottom - top))
      return <>
        <div className="sc-model-bounds" style={{ left, top, width: right - left, height: bottom - top }} />
        <DragHandle className="sc-handle sc-overlay-handle" aria-label="모델 배율 모서리" title="모델 배율 모서리"
          style={position(right, bottom)} disabled={!!editWhy} cancel={cancelDrag}
          start={sceneDrag('model', '모델 배율', (dx, dy, keyboard) => ({ ...doc.model,
            scale: bounded(rounded(doc.model.scale * Math.exp((dx + dy) * (keyboard ? 0.01 : 1 / diagonal))), 0.0001, 10000, '모델 배율')
          }))}>↘</DragHandle>
        {AXES.map((axis, i) => <DragHandle key={axis} className="sc-handle sc-overlay-handle"
          aria-label={`모델 ${axis.toUpperCase()}축 회전`} title={`모델 ${axis.toUpperCase()}축 회전`}
          style={position(clamp((left + right) / 2, 36, w - 36) + (i - 1) * 36, top - 12)} disabled={!!editWhy} cancel={cancelDrag}
          start={sceneDrag('model', `모델 ${axis.toUpperCase()}축 회전`, (dx, dy) => ({ ...doc.model, rotation: { ...doc.model.rotation,
            [axis]: bounded(Math.round(doc.model.rotation[axis] + (Math.abs(dx) >= Math.abs(dy) ? dx : -dy)), -360, 360, '회전')
          } }))}>{axis.toUpperCase()}↻</DragHandle>)}
      </>
    }
    const saved = doc.renderSettings
    const settings = shown.renderSettings
    const gripEdges = (size: number) => {
      const half = HANDLE_SIZE.width / 2
      const boxStart = (size - PNG_BOX) / 2
      return {
        near: Math.max(-HANDLE_SIZE.width, boxStart + half),
        far: Math.min(size + HANDLE_SIZE.width, boxStart + PNG_BOX - half)
      }
    }
    const xGrips = gripEdges(w)
    const yGrips = gripEdges(h)
    const anchorAt = { left: Math.round(capture.anchor.x) * scale, top: Math.round(capture.anchor.y) * scale }
    return <>
      {EDGES.map((side) => {
        const horizontal = side === 'top' || side === 'bottom'
        const far = side === 'right' || side === 'bottom'
        const size = horizontal ? h : w
        const offset = clamp(far ? size - settings.margin[side] * scale : settings.margin[side] * scale, 0, size)
        const edge = far ? 'far' : 'near'
        const at = { ...HANDLE_SIZE, left: horizontal ? w / 2 : xGrips[edge], top: horizontal ? yGrips[edge] : h / 2 }
        // Slide a margin grip along its edge if it would cover the anchor.
        if (anchor && Math.abs(at.left - anchorAt.left) < HANDLE_SIZE.width && Math.abs(at.top - anchorAt.top) < HANDLE_SIZE.height) {
          if (horizontal) at.left += at.left > anchorAt.left ? HANDLE_SIZE.width : -HANDLE_SIZE.width
          else at.top += at.top > anchorAt.top ? HANDLE_SIZE.height : -HANDLE_SIZE.height
        }
        const label = `${EDGE_WORDS[side]} 여백`
        return <div key={side}>
          <div className={`sc-margin-line ${horizontal ? 'horizontal' : 'vertical'}`} style={horizontal ? { top: offset } : { left: offset }} />
          <DragHandle className="sc-handle sc-overlay-handle" aria-label={label} title={label} style={at} disabled={!!editWhy} cancel={cancelDrag}
            start={sceneDrag('renderSettings', label, (dx, dy, keyboard) => {
              const delta = (horizontal ? dy : dx) * (far ? -1 : 1) / (keyboard ? 1 : scale)
              return { ...saved, margin: { ...saved.margin, [side]: bounded(saved.margin[side] + Math.round(delta), 0, 512, label) } }
            })}>{horizontal ? '↕' : '↔'}</DragHandle>
        </div>
      })}
      {anchor && <DragHandle className="sc-handle sc-overlay-handle sc-anchor-grip" aria-label="PNG 바닥 기준점" title="PNG 바닥 기준점"
        style={{ ...HANDLE_SIZE, ...anchorAt }} disabled={!!editWhy} cancel={cancelDrag}
        start={sceneDrag('renderSettings', 'PNG 바닥 기준점', (dx, dy, keyboard) => {
          const unit = keyboard ? 1 : scale
          return { ...saved, anchor: {
            x: bounded(Math.round(saved.anchor.x + dx / unit), 0, Math.max(saved.anchor.x, saved.canvas.width), '기준점 가로'),
            y: bounded(Math.round(saved.anchor.y + dy / unit), 0, Math.max(saved.anchor.y, saved.canvas.height), '기준점 세로')
          } }
        })}>✛</DragHandle>}
    </>
  })()

  const panel = ((): React.JSX.Element | null => {
    if (!doc || !shown) return <p className="dim-text">작업본 읽는 중</p>
    const lock = editWhy
    if (item === 'model') {
      const m = shown.model
      return <>
        <p className="dim-text">배율 {rounded(m.scale)} · 회전 {xyz(m.rotation)}°</p>
        <p className="dim-text">바닥 기준점 · {xyz(m.ground)}</p>
        {(view?.model?.scenes.length ?? 0) > 1 ? <label className="sc-field"><span>장면</span>
          <select value={m.sceneIndex} disabled={!!lock} onChange={(e) => save('model', { ...doc.model, sceneIndex: Number(e.target.value) }, `장면 ${Number(e.target.value) + 1}`)}>
            {view!.model!.scenes.map((s, i) => <option key={i} value={i}>{s.name || `장면 ${i + 1}`} · 삼각형 {s.triangles.toLocaleString()}</option>)}
          </select></label> : null}
        <p className="dim-text">{view?.model ? `삼각형 ${(view.model.scenes[m.sceneIndex]?.triangles ?? 0).toLocaleString()} · 재질 ${view.model.materials.length} · 동작 클립 ${view.model.clips.length}` : view?.modelProblem}</p>
        <p className="dim-text">위 +Y · 앞은 기준 방향 · 발밑은 바닥 기준점</p>
        <div className="sc-actions">
          <button type="button" className="ed-btn-sm" disabled={!!lock} onClick={() => void replaceModel()}>GLB 바꾸기</button>
          <span className="dim-text">{lock ?? (view?.modelProblem ? 'GLB 읽기 실패' : '가져온 GLB')}</span>
        </div>
      </>
    }
    if (item === 'materials') {
      const list = view?.model?.materials ?? []
      const index = Math.min(materialIndex, Math.max(0, list.length - 1))
      const info = list[index]
      if (!info) return <p className="dim-text">{view?.modelProblem ?? '재질 없음'}</p>
      const saved = materialOf(doc, index)
      const unlitWhy = info.unlit ? '무조명 · 거칠기·금속성 영향 없음' : null
      const change = (next: { color?: [number, number, number, number]; roughness?: number; metalness?: number }, reason: string, commit: boolean) => {
        const merged = { ...(saved ?? {}), ...next }
        const after = withMaterial(doc, index, { ...(merged.color ? { color: merged.color } : {}), ...(merged.roughness !== undefined ? { roughness: merged.roughness } : {}), ...(merged.metalness !== undefined ? { metalness: merged.metalness } : {}) })
        if (commit) save('materials', after, reason)
        else previewValue('materials', after)
      }
      const color = saved?.color ?? null
      // What the colour field shows before any override: the GLB's own colour and alpha. Leaving the field without
      // picking another colour saves nothing.
      const shownColor = color ?? info.baseColor
      const shownHex = hexFromLinear(shownColor)
      return <>
        <div className="sc-list">
          {list.map((row, i) => <button key={i} type="button" className="sc-row" aria-pressed={i === index} onClick={() => { setPending(null); setMaterialIndex(i) }}
            style={{ height: 36, background: i === index ? '#262626' : 'transparent', color: i === index ? '#ffffff' : '#a3a3a3' }}>
            <Selected on={i === index} />{row.name || `재질 ${i + 1}`}{materialOf(doc, i) ? ' · 덮어씀' : ''}{row.unlit ? ' · 무조명' : ''}
          </button>)}
        </div>
        <p className="dim-text">고른 재질 · {info.name || `재질 ${index + 1}`} · {saved ? '덮어쓴 값' : '가져온 값 그대로'}</p>
        <label className="sc-field"><span>기본색</span>
          <input type="color" aria-label="기본색" disabled={!!lock} key={`${index}/${shownHex}`} defaultValue={shownHex}
            onChange={(e) => e.target.value === shownHex ? setPending(null) : change({ color: [...linearFromHex(e.target.value), shownColor[3]] }, '기본색', false)}
            onBlur={(e) => e.target.value === shownHex ? setPending(null) : change({ color: [...linearFromHex(e.target.value), shownColor[3]] }, `기본색 ${e.target.value}`, true)} />
          <span className="dim-text">{color ? hexFromLinear(color) : '원본 색'}</span>
        </label>
        <StepChips stacked label="불투명도" value={shownColor[3]} steps={ALPHA} format={percent} disabledWhy={lock}
          onPick={(n) => change({ color: [shownColor[0], shownColor[1], shownColor[2], n] }, `불투명도 ${percent(n)}`, true)} />
        <StepChips stacked label="거칠기" value={saved?.roughness ?? info.roughness}
          steps={[{ value: 0, text: '매끈하게' }, { value: 0.5, text: '보통' }, { value: 1, text: '거칠게' }]}
          original={saved?.roughness === undefined} format={percent} disabledWhy={lock ?? unlitWhy}
          onPick={(n) => change({ roughness: n }, `거칠기 ${percent(n)}`, true)} />
        <StepChips stacked label="금속성" value={saved?.metalness ?? info.metalness}
          steps={[{ value: 0, text: '없음' }, { value: 0.5, text: '중간' }, { value: 1, text: '금속' }]}
          original={saved?.metalness === undefined} format={percent} disabledWhy={lock ?? unlitWhy}
          onPick={(n) => change({ metalness: n }, `금속성 ${percent(n)}`, true)} />
        <div className="sc-actions">
          <button type="button" className="ed-btn-sm" disabled={!!lock || !saved} onClick={() => save('materials', withMaterial(doc, index, null), '가져온 재질 값으로')}>가져온 값으로</button>
          <span className="dim-text">{lock ?? (saved ? '' : '덮어쓴 값 없음')}</span>
        </div>
        <p className="dim-text sc-line">{unlitWhy ?? ''}</p>
      </>
    }
    if (item === 'lighting') {
      const l = doc.lighting
      const key = (patch: Partial<SceneDocument['lighting']['key']>) => ({ ...doc.lighting, key: { ...doc.lighting.key, ...patch } })
      return <>
        <div className="sc-sun-control">
          <div className="sc-sun-sphere">
            <DragHandle className="sc-handle sc-sun" aria-label="주 조명 방향" title="주 조명 방향" disabled={!!lock} cancel={cancelDrag}
              style={{ ...HANDLE_SIZE, left: `${50 + radial(shown.lighting.key.azimuthDeg, shown.lighting.key.elevationDeg).x * 38}%`,
                top: `${50 - radial(shown.lighting.key.azimuthDeg, shown.lighting.key.elevationDeg).y * 38}%` }}
              start={sceneDrag('lighting', '주 조명 방향', (dx, dy) => {
                const a = l.key.azimuthDeg + Math.round(dx * 2)
                return key({ azimuthDeg: a > 360 || a < -360 ? a % 360 : a,
                  elevationDeg: bounded(l.key.elevationDeg - Math.round(dy * 2), -90, 90, '조명 높이각') })
              })}>☀</DragHandle>
          </div>
          <p className="dim-text">방위각 {shown.lighting.key.azimuthDeg}° · 높이각 {shown.lighting.key.elevationDeg}°</p>
        </div>
        <label className="sc-field"><span>주 조명 색</span>
          <input type="color" disabled={!!lock} key={l.key.color} defaultValue={l.key.color} onChange={(e) => previewValue('lighting', key({ color: e.target.value }))}
            onBlur={(e) => { if (e.target.value !== doc.lighting.key.color) save('lighting', key({ color: e.target.value }), `조명 색 ${e.target.value}`); else setPending(null) }} />
          <span className="dim-text">{l.key.color}</span>
        </label>
        <StepChips stacked label="주 조명 세기" value={l.key.intensity} steps={LIGHT} disabledWhy={lock}
          onPick={(n) => save('lighting', key({ intensity: n }), `조명 세기 ${n}`)} />
        <StepChips stacked label="전체 밝기" value={l.ambientIntensity} steps={LIGHT} disabledWhy={lock}
          onPick={(n) => save('lighting', { ...doc.lighting, ambientIntensity: n }, `전체 밝기 ${n}`)} />
        <p className="dim-text">모든 방향에 같은 조명</p>
      </>
    }
    if (item === 'camera') {
      const c = doc.camera
      const at = c.directions.findIndex(({ id }) => id === dirId)
      const p = c.projection
      return <>
        <p className="dim-text">시점 · {c.view === 'top-down' ? '탑다운' : c.view === 'quarter' ? '쿼터뷰' : '옆모습'} · {c.directions.length}방향 · {p.kind === 'orthographic' ? '정사영' : '원근'}</p>
        <div className="sc-actions">
          <OnOff label="8방향" on={c.directions.length === 8} disabledWhy={lock ?? (c.view === 'side' ? '옆모습 · 1방향' : null)}
            set={(on) => save('camera', withDirectionCount(doc.camera, on), on ? '8방향으로 늘림' : '4방향으로 줄임')} />
          <span className="dim-text">{c.view === 'side' ? '옆모습 · 1방향' : at < 0 && !lock ? '방향 선택 먼저' : ''}</span>
        </div>
        <label className="sc-field"><span>기준 방향</span>
          <select value={c.baseDirection} disabled={!!lock} onChange={(e) => save('camera', { ...doc.camera, baseDirection: e.target.value as SceneDirectionId }, `기준 방향 ${DIRECTION_WORDS[e.target.value as SceneDirectionId]}`)}>
            {c.directions.map(({ id }) => <option key={id} value={id}>{DIRECTION_WORDS[id]}</option>)}
          </select></label>
        <p className="dim-text">{dir ? `${DIRECTION_WORDS[dir.id]} · 방위각 ${dir.azimuthDeg}° · 높이각 ${dir.elevationDeg}°` : '방향 없음'}</p>
        <p className="dim-text">바라보는 점 · {xyz(shown.camera.target)}</p>
        <div className="sc-actions">
          <button type="button" className="ed-btn-sm" disabled={!!lock} onClick={() => zoomCamera(1 / 1.1)}>카메라 확대</button>
          <button type="button" className="ed-btn-sm" disabled={!!lock} onClick={() => zoomCamera(1.1)}>카메라 축소</button>
          <span className="dim-text">{shown.camera.projection.kind === 'orthographic' ? `세로 범위 ${rounded(shown.camera.projection.span)}` : `거리 ${rounded(shown.camera.projection.distance)}`}</span>
        </div>
        {p.kind === 'perspective' && <StepChips stacked label="렌즈" value={p.fovDeg}
          steps={[{ value: 25, text: '좁게' }, { value: 45, text: '표준' }, { value: 75, text: '넓게' }]}
          format={(n) => `${n}°`} disabledWhy={lock}
          onPick={(n) => save('camera', { ...c, projection: { ...p, fovDeg: n } }, `시야각 ${n}°`)} />}
      </>
    }
    if (item === 'canvas') {
      const r = doc.renderSettings
      const set = (patch: Partial<SceneDocument['renderSettings']>) => ({ ...doc.renderSettings, ...patch })
      return <>
        {(['width', 'height'] as const).map((side) => <SizeChoices key={side} label={side === 'width' ? '가로' : '세로'}
          value={r.canvas[side]} presets={SIZES} min={16} max={1024} integer unit="px" disabledWhy={lock} {...fieldProps}
          onPreview={(n) => previewValue('renderSettings', n === null ? null : set({ canvas: { ...r.canvas, [side]: n } }))}
          onCommit={(n) => save('renderSettings', set({ canvas: { ...r.canvas, [side]: n } }), `캔버스 ${side === 'width' ? '가로' : '세로'} ${n}px`)} />)}
        <p className="dim-text">최소 여백 · {EDGES.map((side) => `${EDGE_WORDS[side]} ${shown.renderSettings.margin[side]}`).join(' · ')}px</p>
        <p className="dim-text">바닥 기준점 · {shown.renderSettings.anchor.x}, {shown.renderSettings.anchor.y}px</p>
        <div className="sc-actions">
          <OnOff label="외곽선" on={r.outline} disabledWhy={lock} set={(on) => save('renderSettings', set({ outline: on }), `외곽선 ${on ? '켬' : '끔'}`)} />
          <OnOff label="툰 셰이딩" on={r.toon} disabledWhy={lock} set={(on) => save('renderSettings', set({ toon: on }), `툰 셰이딩 ${on ? '켬' : '끔'}`)} />
        </div>
      </>
    }
    const clips = view?.model?.clips ?? []
    const t = take ? doc.takes.find(({ id }) => id === take.id) ?? null : null
    if (!t) return <p className="dim-text">컷 계획 없음</p>
    const replaceTake = (next: SceneTake) => doc.takes.map((row) => row.id === next.id ? next : row)
    const stills = doc.takes.filter(({ kind }) => kind === 'still').length
    const removeWhy = lock ?? (t.kind === 'still' && stills < 2 ? '렌더에 정지 계획 1개 필요' : null)
    const addWhy = lock ?? (clips.length ? null : '동작 클립 없음')
    const timeChanges = t.frames.filter((f) => f.durationMs !== t.frames[cut].durationMs).length
    const clipValue = t.clip ? String(t.clip.clipIndex) : ''
    const clipLimit = t.clip ? Math.max(0, (clips[t.clip.clipIndex]?.durationMs ?? 1) - 1) : 0
    const time = take?.frames[cut]?.takenAtMs ?? 0
    const duration = take?.frames[cut]?.durationMs ?? 100
    const setDuration = (value: number) => replaceTake(t.kind === 'motion' ? { ...t, frames: t.frames.map((f, i) => i === cut ? { ...f, durationMs: value } : f) } : t)
    const changeTime = (value: number) => replaceTake({ ...t, frames: [{ ...t.frames[0], takenAtMs: value }] })
    const maxStripMs = Math.max(400, ...t.frames.map((f) => f.durationMs * 1.35))
    const stripFraction = clamp(duration / maxStripMs, 0, 1)
    return <>
      <div className="sc-list">
        {doc.takes.map((row, i) => <button key={row.id} type="button" className="sc-row" aria-pressed={row.id === t.id}
          style={{ height: 36, background: row.id === t.id ? '#262626' : 'transparent', color: row.id === t.id ? '#ffffff' : '#a3a3a3' }}
          onClick={() => { setTakeId(row.id); setFrame(0); setPlaying(false) }}><Selected on={row.id === t.id} />{i + 1}. {takeWords(row, clips)}</button>)}
      </div>
      <label className="sc-field"><span>클립</span>
        <select aria-label="클립" aria-describedby={t.kind === 'motion' ? 'sc-clip-warning' : undefined} value={clipValue} disabled={!!lock} onChange={(e) => {
          const index = e.target.value === '' ? null : Number(e.target.value)
          if (t.kind === 'motion' && index === null) return
          const clip = index === null ? null : { modelHash: doc.model.blob.hash, clipIndex: index }
          save('takes', replaceTake(t.kind === 'still' ? { ...t, clip, frames: [{ ...t.frames[0], takenAtMs: clip ? 0 : null }] }
            : { ...t, clip: clip!, frames: evenTimes(clips[index!].durationMs, t.frames.length).map((ms) => ({ takenAtMs: ms, durationMs: t.frames[0].durationMs })) }), `${t.id} 클립 ${index === null ? '기본 자세' : clips[index].name}`)
        }}>
          {t.kind === 'still' ? <option value="">기본 자세</option> : null}
          {clips.map((clip, i) => <option key={i} value={i}>{clip.name || `클립 ${i + 1}`} · {clip.durationMs}ms</option>)}
        </select></label>
      {t.kind === 'motion' && <p className="hint sc-clip-warning" id="sc-clip-warning">
        클립을 바꾸면 컷 {t.frames.length}개의 찍는 시각을 다시 계산하고 재생 시간을 첫 컷의 {t.frames[0].durationMs}ms로 맞춥니다.
      </p>}
      {t.kind === 'still' ? (t.clip ? <div className="sc-time">
        <span>찍을 시각 · {time}ms</span>
        <div className="sc-time-track">
          <DragHandle className="sc-handle sc-time-grip" aria-label="클립 재생 위치" title="클립 재생 위치"
            style={{ ...HANDLE_SIZE, left: `${100 * time / Math.max(1, clipLimit)}%` }} disabled={!!lock || !clipLimit} cancel={cancelDrag}
            start={(element) => {
              const width = element.parentElement?.clientWidth ?? 1
              return sceneDrag('takes', `${t.id} 찍을 시각`, (dx, _dy, keyboard) =>
                changeTime(bounded((t.frames[0].takenAtMs ?? 0) + Math.round(dx * (keyboard ? 1 : clipLimit / Math.max(1, width))), 0, clipLimit, '찍을 시각')))()
            }}>◆</DragHandle>
        </div>
      </div> : <p className="dim-text">기본 자세 · 찍을 시각 없음</p>) : <>
        <StepChips stacked label="컷 수" value={t.frames.length} steps={[4, 6, 8].map((n) => ({ value: n, text: String(n) }))}
          format={(n) => `${n}개`} disabledWhy={lock}
          onPick={(n) => save('takes', replaceTake({ ...t, frames: evenTimes(clips[t.clip.clipIndex]?.durationMs ?? 1, n).map((ms, i) =>
            ({ takenAtMs: ms, durationMs: t.frames[i]?.durationMs ?? t.frames[0].durationMs })) }), `${t.id} 컷 ${n}개`)} />
        <div className="sc-time">
          <div className="sc-cut-list" role="group" aria-label="컷 고르기">
            {t.frames.map((_, i) => <button key={i} type="button" className="ed-btn-sm" aria-pressed={cut === i} onClick={() => { setPlaying(false); setFrame(i) }}><Selected on={cut === i} />{i + 1}</button>)}
          </div>
          <span>{cut + 1}번 컷 · {time}ms에 찍음 · {duration}ms 동안 재생</span>
          <div className="sc-time-track">
            <span className="sc-time-fill" style={{ width: `${100 * stripFraction}%` }} aria-hidden="true" />
            <DragHandle className="sc-handle sc-time-grip" aria-label="컷 시간 끝" title="컷 시간 끝"
              style={{ ...HANDLE_SIZE, left: `${100 * stripFraction}%` }} disabled={!!lock} cancel={cancelDrag}
              start={(element) => {
                const width = element.parentElement?.clientWidth ?? 1
                return sceneDrag('takes', `${t.id} ${cut + 1}번 컷 시간`, (dx, _dy, keyboard) =>
                  setDuration(bounded(t.frames[cut].durationMs + Math.round(dx * (keyboard ? 1 : maxStripMs / Math.max(1, width))), 20, 60000, '컷 시간')))()
              }}>↔</DragHandle>
          </div>
        </div>
        <SizeChoices key={cut} label="컷 시간" value={t.frames[cut].durationMs} presets={[50, 80, 100, 150, 200, 300]} min={20} max={60000} integer unit="ms" disabledWhy={lock} {...fieldProps}
          onPreview={(n) => previewValue('takes', n === null ? null : setDuration(n))}
          onCommit={(n) => save('takes', setDuration(n), `${t.id} ${cut + 1}번 컷 시간 ${n}ms`)} />
        <button type="button" className="ed-btn-sm" disabled={!!lock || timeChanges === 0}
          onClick={() => save('takes', replaceTake({ ...t, frames: t.frames.map((f) => ({ ...f, durationMs: t.frames[cut].durationMs })) }), `${t.id} 모든 컷 시간 맞춤`)}>고른 시간으로 모든 컷 맞추기</button>
        <p className="dim-text">{timeChanges ? `컷 ${timeChanges}개의 재생 시간 바꿈` : '모든 컷의 재생 시간이 같음'}</p>
        <OnOff label="반복" on={t.loop} disabledWhy={lock} set={(on) => save('takes', replaceTake({ ...t, loop: on }), `${t.id} 반복 ${on ? '켬' : '끔'}`)} />
      </>}
      <div className="sc-actions">
        <button type="button" className="ed-btn-sm" disabled={!!addWhy} title={addWhy ?? undefined} onClick={() => {
          const id = newTakeId(doc.takes)
          save('takes', [...doc.takes, { id, kind: 'motion', clip: { modelHash: doc.model.blob.hash, clipIndex: 0 }, loop: true,
            frames: evenTimes(clips[0].durationMs, 4).map((ms) => ({ takenAtMs: ms, durationMs: 100 })) }], `동작 계획 ${id} 더하기`)
          setTakeId(id)
        }}>동작 계획 더하기</button>
        <button type="button" className="ed-btn-sm" disabled={!!removeWhy} onClick={() => { save('takes', doc.takes.filter(({ id }) => id !== t.id), `${t.id} 지우기`); setTakeId(null) }}>이 계획 지우기</button>
      </div>
      <p className="dim-text sc-line">{[addWhy, removeWhy ?? `계획 지우기 · 컷 ${t.frames.length}개 지움`].filter((word, i, all) => word && all.indexOf(word) === i).join(' · ')}</p>
    </>
  })()

  return (
    <div className="app ed-app sc-app" onKeyDown={key}>
      <EditorHeader name={view?.name ?? '3D'} stage={STAGE_WORDS[stageId]} onBack={onBack}>
        <span className="ed-run-text">{runWords}</span>
        {onStage && <button type="button" className="ed-toggle sc-head-btn" onClick={onStage}>단계 화면으로</button>}
        <span className="ed-state">{confirmWhy ?? `${versionWords} · 확정 가능`}</span>
        <button type="button" className="ed-commit" disabled={confirmWhy !== null} onClick={() => void confirm()}>판 확정</button>
      </EditorHeader>
      <div className="ed-body">
        <nav className="ed-tools" aria-label="고칠 항목">
          <span className="ed-tools-label">항목</span>
          {items.map(([id, label]) => (
            <button key={id} type="button" className="ed-tool" aria-pressed={item === id} onClick={() => { setPending(null); setProblem(null); setItem(id); if (id === 'camera') setMode('render') }}
              style={{ background: item === id ? '#262626' : 'transparent', color: item === id ? '#ffffff' : '#a3a3a3' }}>
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20"><path d={ITEM_ICONS[id]} /></svg>
              <span><Selected on={item === id} />{label}</span>
            </button>
          ))}
        </nav>
        <section className="sc-center">
          <div className="sc-views">
            <div className="sc-live" ref={liveBox} onWheel={(e) => {
              const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
              if (mode === 'free' && orbit) {
                setProblem(null)
                setOrbit({ ...orbit, zoom: bounded(orbit.zoom * factor, 0.1, 20, '자유 보기 확대') })
              } else if (item === 'camera' && !pending) zoomCamera(1 / factor)
            }}>
              <canvas ref={live} className="sc-live-canvas" aria-label="3D 보기"
                style={{ cursor: mode === 'free' ? 'grab' : 'default' }}
                onPointerDown={(e) => { if (mode !== 'free') return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY } }}
                onPointerMove={turn} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }} />
              {mode === 'render' && item === 'camera' && cameraDrag && ready &&
                <DragHandle className="sc-orbit-handle" aria-label="렌더 카메라 구도" disabled={!!editWhy} start={cameraDrag} cancel={cancelDrag} keyboardStep={2} />}
              {worldControls}
              <span className="sc-view-label">{viewWords}</span>
              {!ready && <div style={{ position: 'absolute', bottom: 10, left: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="dim-text">{modelState?.error ? `3D 모델 열기 실패 · ${modelState.error}` : '3D 모델 여는 중'}</span>
                {modelState?.error && <button type="button" className="ed-btn-sm" onClick={() => setModelRetry((n) => n + 1)}>모델 다시 열기</button>}
              </div>}
            </div>
            <div className="sc-png">
              <div className="sc-png-box" style={{ width: PNG_BOX, height: PNG_BOX }}>
                <div className="sc-png-image" style={capture ? { width: capture.width * scale, height: capture.height * scale } : undefined}>
                  <canvas ref={png} className="sc-png-canvas" aria-label="렌더 PNG 미리보기"
                    style={capture ? { width: capture.width * scale, height: capture.height * scale } : undefined} />
                  {pngControls}
                </div>
              </div>
              <p className="sc-png-label">렌더 PNG 미리보기</p>
              <p className="dim-text sc-png-facts">{captureError ? `${DIRECTION_WORDS[dirId ?? 'single']} · 컷 ${cut + 1} 렌더 실패`
                : capture && dirId ? `${DIRECTION_WORDS[dirId]} · 컷 ${cut + 1}/${take?.frames.length ?? 1} · ${capture.width}×${capture.height}px · ${actual ? '1배' : `${Math.round(scale * 100)}%`}` : '그리는 중…'}</p>
              <p className="dim-text sc-png-facts">{captureError ? (capture ? '이전 설정 그림' : '') : capture ? `모델 범위 ${[capture.bounds.left, capture.bounds.top].map(Math.round).join(',')}–${[capture.bounds.right, capture.bounds.bottom].map(Math.round).join(',')}` : ''}</p>
              <p className="dim-text sc-png-facts">파란 선 바닥선 · 주황 십자 기준점</p>
              <p className="dim-text sc-png-facts">{item === 'canvas' ? '점선 최소 여백' : item === 'model' ? '파란 상자 모델 범위' : '주황 상자 검사 위치'}
                {item === 'canvas' || item === 'model' ? ' · 주황 상자 검사 위치' : ''}
              </p>
              <button type="button" className="ed-btn-sm" style={{ visibility: captureError ? 'visible' : 'hidden' }}
                onClick={() => setCaptureRetry((n) => n + 1)}>PNG 다시 그리기</button>
              {captureError && <p className="dim-text sc-png-problem" role="status">{captureError}</p>}
            </div>
          </div>
          <footer className="sc-footer">
            <span className="sc-footer-label">방향</span>
            {shown?.camera.directions.map(({ id }) => (
              <button key={id} type="button" className="ed-btn-sm sc-dir" aria-pressed={id === dirId} onClick={() => setDirection(id)}
                style={{ background: id === dirId ? '#404040' : 'transparent', color: id === dirId ? '#ffffff' : '#a3a3a3' }}>
                <Selected on={id === dirId} />{DIRECTION_WORDS[id]}{id === shown.camera.baseDirection ? ' 기준' : ''}
              </button>
            ))}
            <span className="sc-footer-label">보기</span>
            {(['free', 'render'] as const).map((value) => (
              <button key={value} type="button" className="ed-btn-sm" aria-pressed={mode === value} onClick={() => setMode(value)}
                style={{ background: mode === value ? '#404040' : 'transparent', color: mode === value ? '#ffffff' : '#a3a3a3' }}>
                <Selected on={mode === value} />{value === 'free' ? '자유 보기' : '렌더 카메라'}
              </button>
            ))}
          </footer>
          <footer className="sc-footer">
            <span className="sc-footer-label">계획</span>
            <select className="sc-take" value={take?.id ?? ''} onChange={(e) => { setTakeId(e.target.value); setFrame(0); setPlaying(false) }}>
              {shown?.takes.map((row, i) => <option key={row.id} value={row.id}>{i + 1}. {takeWords(row, view?.model?.clips ?? [])}</option>)}
            </select>
            <button type="button" className="ed-btn-sm" disabled={!!playWhy} onClick={() => setFrame(Math.max(0, cut - 1))}>이전 컷</button>
            <button type="button" className="ed-btn-sm" disabled={!!playWhy} onClick={() => take && setFrame((cut + 1) % take.frames.length)}>다음 컷</button>
            <OnOff label="재생" on={playing} disabledWhy={playWhy} set={setPlaying} />
            <OnOff label="바닥선" on={ground} set={setGround} />
            <OnOff label="기준점" on={anchor} set={setAnchor} />
            <OnOff label="1배 보기" on={actual} set={setActual} />
            <span className="sc-footer-why">{playWhy ?? ''}</span>
          </footer>
          <footer className="sc-footer">
            <button className="ed-btn-sm" type="button" disabled={!!undoWhy} onClick={() => history('undo')}>되돌리기</button>
            <button className="ed-btn-sm" type="button" disabled={!!redoWhy} onClick={() => history('redo')}>다시 하기</button>
            <span className="sc-history-why" title={replaced?.hash === view?.hash ? replaced?.words : undefined}>
              {replaced?.hash === view?.hash && replaced ? replaced.words : [undoWhy, redoWhy].filter((v, i, all) => v && all.indexOf(v) === i).join(' · ') || `마지막 편집 · ${historyReason ?? '없음'}`}
            </span>
            <span className="sc-preview-words" title={previewWords}>{previewWords}</span>
            <button type="button" className="ed-btn-sm" style={{ visibility: preview?.state === 'failed' ? 'visible' : 'hidden' }}
              onClick={() => {
                if (settingsHash) requested.current.delete(settingsHash)
                setPreviewRetry((n) => n + 1)
              }}>저장 미리보기 다시 그리기</button>
          </footer>
          <div className="sc-status" aria-live="polite">
            <span>{error || (busy ? '작업본 저장 중…' : pending ? `${FIELD_WORDS[pending.field]} 미리 보는 중 · Esc로 되돌리기` : '작업본')}</span>
          </div>
        </section>
        <aside className="ed-side">
          <section className="ed-side-sec sc-props">
            <h2>{STAGE_WORDS[stageId]} · {items.find(([id]) => id === item)?.[1]}</h2>
            {panel}
            <p className="dim-text sc-line sc-problem">{problem ?? editWhy ?? ''}</p>
            {item === 'model' && replaced && replaced.hash === view?.hash && <p className="dim-text">{replaced.words} · 되돌리기 가능</p>}
          </section>
          <section className="ed-side-sec ed-side-grow">
            <div className="ed-side-head"><h2>검사</h2><span className="dim-text">{view ? `막음 ${checks.filter((c) => c.level === 'block').length} · 알림 ${checks.filter((c) => c.level === 'warn').length}` : '읽는 중'}</span></div>
            <div className="sc-checks">
              {checks.length ? checks.map((check) => (
                <button key={check.id} type="button" className="sc-check" style={{ height: 36 }} disabled={!check.cut} onClick={() => {
                  if (!check.cut) return
                  setDirection(check.cut.direction)
                  setFrame(check.cut.frame)
                  setPlaying(false)
                }}>
                  <span className="sc-check-level">{check.level === 'block' ? '막음' : '알림'}</span> {check.text}{check.cut ? ` · ${DIRECTION_WORDS[check.cut.direction]} 컷 ${check.cut.frame + 1} 열기` : ''}
                </button>
              )) : <p className="dim-text">{view ? '검사 통과' : '검사 읽는 중'}</p>}
            </div>
          </section>
        </aside>
      </div>
    </div>
  )
}
