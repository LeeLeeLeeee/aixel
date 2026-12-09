import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { SCENE_STAGES, type SceneCheck, type SceneDirectionId, type SceneDocument, type SceneEditField, type SceneTake, type SceneVec3 } from '../../shared/scene'
import { SCENE_EDITOR_STAGES, SCENE_GENERATOR_WHY, type SceneEditorEdit, type SceneEditorView } from '../../shared/sceneEditor'
import type { EditorTarget } from '../../shared/editor'
import type { StageView } from '../../shared/stages'
import { createSceneViewer } from '../sceneRender/viewer'
import { sceneCamera } from '../sceneRender/camera'
import { EditorHeader } from '../editor/Editor'
import type { MethodEditorProps } from '../editor/methodEditors'
import { useAssetRuns } from '../common/TopBar'
import { useFocusCount } from '../useFocus'
import { DragField, NumberField, OnOff } from './SceneFields'
import { DIRECTION_WORDS, evenTimes, FIELD_WORDS, hexFromLinear, linearFromHex, materialOf, newTakeId, takeWords, withDirectionCount, withMaterial } from './sceneValues'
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
const STAGE_WORDS: Record<string, string> = { [SCENE_STAGES.model]: '01 모델', [SCENE_STAGES.materials]: '02 재질', [SCENE_STAGES.camera]: '03 조명과 카메라' }
const PNG_BOX = 288

type Pending = { field: SceneEditField; after: SceneDocument[SceneEditField] } | null
type PreviewState = { hash: string; state: 'reading' | 'drawing' | 'stored' | 'failed'; error?: string }
type Viewer = ReturnType<typeof createSceneViewer>

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function editOf<K extends SceneEditField>(hash: string, reason: string, field: K, after: SceneDocument[K]): SceneEditorEdit {
  return { type: 'edit', hash, reason, field, after } as SceneEditorEdit
}

export function SceneEditor(props: MethodEditorProps): React.JSX.Element {
  const { root, assetId, stageId } = props.target
  const target = useMemo((): EditorTarget => ({ root, assetId, stageId }), [root, assetId, stageId])
  if (!stageId || !SCENE_EDITOR_STAGES.includes(stageId)) {
    return <div className="app ed-app"><p className="ed-open-note">3D 편집기는 01 모델, 02 재질, 03 조명과 카메라에서 엽니다. 04 렌더와 05 동작은 단계 화면에서 봅니다.</p>
      <button type="button" className="ed-btn-sm" onClick={props.onBack}>라이브러리</button></div>
  }
  return <DraftSceneEditor key={`${assetId}:${stageId}`} {...props} target={target} stageId={stageId} />
}

function DraftSceneEditor({ target, stageId, onBack, onStage }: MethodEditorProps & { target: EditorTarget; stageId: string }): React.JSX.Element {
  const [view, setView] = useState<SceneEditorView | null>(null)
  const [stage, setStage] = useState<StageView | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [error, setError] = useState('')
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
  const [replaced, setReplaced] = useState<string | null>(null)
  const [capture, setCapture] = useState<{ width: number; height: number; bounds: string } | null>(null)
  // Why the PNG pane could not draw the chosen direction and cut; the picture left there is the previous one.
  const [captureError, setCaptureError] = useState<string | null>(null)
  const live = useRef<HTMLCanvasElement>(null)
  const liveBox = useRef<HTMLDivElement>(null)
  const png = useRef<HTMLCanvasElement>(null)
  const viewers = useRef<{ live: Viewer; png: Viewer } | null>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const reading = useRef(0)
  const requested = useRef(new Map<string, string | null>())
  const focus = useFocusCount()
  const runs = useAssetRuns(target.root, target.assetId).filter((run) => run.target.stageId === stageId)
  const run = runs.find((r) => r.state === 'queued' || r.state === 'running' || r.decision === 'waiting') ?? runs[0]

  const doc = view?.document ?? null
  const shown = useMemo(() => doc && pending ? { ...doc, [pending.field]: pending.after } as SceneDocument : doc, [doc, pending])
  const take: SceneTake | null = shown ? shown.takes.find(({ id }) => id === takeId) ?? shown.takes[0] ?? null : null
  const cut = take ? Math.min(frame, take.frames.length - 1) : 0
  const dirId = shown ? (direction && shown.camera.directions.some(({ id }) => id === direction) ? direction : shown.camera.baseDirection) : null
  const dir = shown?.camera.directions.find(({ id }) => id === dirId) ?? null
  const fields = useMemo(() => new Set(items.map(([id]) => id)), [items])

  const publish = useCallback(async (snapshot?: SceneEditorView): Promise<void> => {
    const read = ++reading.current
    const answer = snapshot ? { ok: true as const, value: snapshot } : await window.aixelScene.open(target)
    if (read !== reading.current) return
    if (!answer.ok) throw new Error(answer.error)
    setView(answer.value)
  }, [target])
  const refresh = useCallback(() => {
    if (busyRef.current) return
    void publish().catch((e: unknown) => setError(message(e)))
  }, [publish])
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
  const seenHash = view?.hash ?? null
  useEffect(() => {
    if (!seenHash) return
    let active = true
    void window.aixelStages.openStage({ ...target, stageId }).then((result) => {
      if (active && result.stage) setStage(result.stage)
    })
    return () => { active = false }
  }, [target, stageId, seenHash])

  // The stored preview (library rows, stage screen) is drawn off-screen per settings hash; the editor asks once per hash.
  const settingsHash = view?.settingsHash ?? null
  const checks = useMemo((): SceneCheck[] => [
    ...(view?.checks ?? []),
    ...(previewChecks && previewChecks.hash === settingsHash
      ? previewChecks.checks.map((check) => ({ ...check, id: `preview-${check.id}`, level: 'warn' as const, text: `저장 미리보기 · ${check.text}` })) : [])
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
  }, [target, settingsHash])

  // One viewer draws the live view, another the PNG pane (its own render target, as the off-screen renderer does).
  const modelHash = doc ? `${doc.model.blob.hash}:${doc.model.sceneIndex}` : null
  useEffect(() => {
    if (!modelHash || !view || !live.current) return
    let active = true
    setModelState(null)
    void (async () => {
      try {
        const bytes = await window.aixelScene.model(target, view.hash)
        if (!bytes.ok) throw new Error(bytes.error)
        viewers.current ??= { live: createSceneViewer(live.current!), png: createSceneViewer() }
        const buffer = bytes.value.slice().buffer
        await viewers.current.live.load(view.document, buffer)
        await viewers.current.png.load(view.document, buffer.slice(0))
        if (active) setModelState({ hash: modelHash, error: null })
      } catch (e) {
        if (active) setModelState({ hash: modelHash, error: `3D 모델을 화면에 열지 못했습니다. ${message(e)}` })
      }
    })()
    return () => { active = false }
    // Reload only when the model itself changes; other values go through update().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelHash])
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
  useEffect(() => {
    const pair = viewers.current
    if (!ready || !pair || !shown || !take || !dir || !orbit) return
    try {
      pair.live.update(shown)
      pair.png.update(shown)
      const aspect = liveSize.width / liveSize.height
      // The live view is wider than the PNG canvas: both views show twice the render camera's range by default.
      const zoom = mode === 'render' ? 0.5 : orbit.zoom
      const projection = shown.camera.projection.kind === 'orthographic'
        ? { kind: 'orthographic' as const, span: shown.camera.projection.span / zoom }
        : { ...shown.camera.projection, distance: shown.camera.projection.distance / zoom }
      const camera = sceneCamera({ ...shown.camera, projection },
        mode === 'render' ? dir : { id: dir.id, azimuthDeg: orbit.azimuth, elevationDeg: orbit.elevation }, aspect)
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
      setCapture({ width: shot.width, height: shot.height, bounds: `${Math.round(bounds.left)},${Math.round(bounds.top)}–${Math.round(bounds.right)},${Math.round(bounds.bottom)}` })
      setCaptureError(null)
    } catch (e) {
      setCaptureError(message(e))
    }
  }, [ready, shown, take, cut, dir, mode, orbit, liveSize, ground, anchor, checks])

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

  async function perform(operation: () => Promise<void>): Promise<void> {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (e) {
      setError(message(e))
      try { await publish() } catch { /* Keep the action's error visible. */ }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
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
      setReplaced(m.length || t.length
        ? `GLB를 바꿨습니다. 이전 모델에 묶인 ${[m.length ? `재질 덮어쓰기 ${m.length}개` : '', t.length ? `클립 계획 ${t.length}개(${t.join(', ')})` : ''].filter(Boolean).join('와 ')}를 지웠습니다.`
        : 'GLB를 바꿨습니다. 지운 재질이나 클립 계획은 없습니다.')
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
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName)) return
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

  const versionWords = view?.version ? `확정한 판 v${view.version}` : '확정한 판 없음'
  const runWords = !run ? '' : run.state === 'queued' ? 'AI 대기 중' : run.state === 'running' ? 'AI 실행 중' :
    run.state === 'done' && run.decision === 'waiting' ? 'AI 결과 대기 중' : run.state === 'failed' ? 'AI 실행 실패' : ''
  const confirmWhy = busy ? '작업본 저장 중입니다.' : !view || !stage ? '단계 상태를 읽는 중입니다.' :
    pending ? '고치던 값을 저장하거나 Esc로 되돌려 주세요.' :
      stage.draft?.documentHash !== view.hash ? '단계 상태를 다시 읽는 중입니다.' :
        stage.confirmReason ? '단계 화면에서 까닭을 적고 확정해 주세요.' : stage.confirmWhy
  const confirm = (): void => {
    if (confirmWhy || !view) return
    void perform(async () => {
      const result = await window.aixelStages.confirmStage({ ...target, stageId }, view.hash)
      if (result.stage) setStage(result.stage)
      if (!result.ok) throw new Error(result.error)
      await publish()
    })
  }
  const undoWhy = busy ? '저장 중입니다.' : !view?.undoId ? '되돌릴 편집이 없습니다.' : null
  const redoWhy = busy ? '저장 중입니다.' : !view?.redoId ? '다시 할 편집이 없습니다.' : null
  const playWhy = !take ? '컷 계획을 읽는 중입니다.' : take.frames.length < 2 ? '정지 계획은 컷이 하나입니다.' : null
  const editWhy = busy ? '작업본 저장 중입니다.' : !doc ? '작업본을 읽는 중입니다.' : doc.render ? '렌더 결과가 든 작업본은 고칠 수 없습니다.' : null
  const viewWords = mode === 'free' ? '자유 보기 · 저장 안 함' : `렌더 카메라 ${dirId ? DIRECTION_WORDS[dirId] : ''}`
  const previewWords = !preview ? '저장 미리보기: 읽는 중' : preview.state === 'reading' ? '저장 미리보기: 확인 중' :
    preview.state === 'drawing' ? '저장 미리보기: 미리보기 그리는 중' : preview.state === 'stored' ? '저장 미리보기: 이 설정으로 그려 둠' :
      `저장 미리보기를 그리지 못했습니다. ${preview.error ?? ''}`
  const fit = capture ? Math.max(1, Math.floor(PNG_BOX / Math.max(capture.width, capture.height))) || PNG_BOX / Math.max(capture.width, capture.height) : 1
  const scale = actual ? 1 : capture && Math.max(capture.width, capture.height) > PNG_BOX ? PNG_BOX / Math.max(capture.width, capture.height) : fit
  const fieldProps = { onProblem: setProblem }

  const panel = ((): React.JSX.Element | null => {
    if (!doc || !shown) return <p className="dim-text">작업본을 읽는 중입니다…</p>
    const lock = editWhy
    if (item === 'model') {
      // Fields show the saved value; the live view shows what is being typed (`shown`).
      const m = doc.model
      const vec = (label: string, key: 'rotation' | 'ground', min: number, max: number, unit?: string) => (
        <div className="sc-vec sc-drag-vec"><span className="sc-vec-label">{label}</span>{(['x', 'y', 'z'] as const).map((axis) => (
          <DragField key={axis} label={axis.toUpperCase()} value={m[key][axis]} min={min} max={max} step={key === 'ground' ? 0.01 : 1} radius={key === 'ground' ? 10 : undefined} unit={unit} disabledWhy={lock} {...fieldProps}
            onPreview={(n) => previewValue('model', n === null ? null : { ...doc.model, [key]: { ...doc.model[key], [axis]: n } as SceneVec3 })}
            onCommit={(n) => save('model', { ...doc.model, [key]: { ...doc.model[key], [axis]: n } as SceneVec3 }, `${label} ${axis.toUpperCase()} ${n}`)} />
        ))}</div>
      )
      return <>
        <NumberField label="배율" value={m.scale} min={0.0001} max={10000} disabledWhy={lock} {...fieldProps}
          onPreview={(n) => previewValue('model', n === null ? null : { ...doc.model, scale: n })}
          onCommit={(n) => save('model', { ...doc.model, scale: n }, `배율 ${n}`)} />
        {vec('회전', 'rotation', -360, 360, '°')}
        {vec('바닥 기준점', 'ground', -1000, 1000)}
        {(view?.model?.scenes.length ?? 0) > 1 ? <label className="sc-field"><span>장면</span>
          <select value={m.sceneIndex} disabled={!!lock} onChange={(e) => save('model', { ...doc.model, sceneIndex: Number(e.target.value) }, `장면 ${Number(e.target.value) + 1}`)}>
            {view!.model!.scenes.map((s, i) => <option key={i} value={i}>{s.name || `장면 ${i + 1}`} · 삼각형 {s.triangles.toLocaleString()}</option>)}
          </select></label> : null}
        <p className="dim-text">{view?.model ? `삼각형 ${(view.model.scenes[m.sceneIndex]?.triangles ?? 0).toLocaleString()} · 재질 ${view.model.materials.length} · 동작 클립 ${view.model.clips.length}` : view?.modelProblem}</p>
        <p className="dim-text">위쪽이 +Y, 모델의 앞이 기준 방향을 보게 회전하고, 발밑을 바닥 기준점에 둡니다.</p>
        <div className="sc-actions">
          <button type="button" className="ed-btn-sm" disabled={!!lock} onClick={() => void replaceModel()}>GLB 바꾸기</button>
          <span className="dim-text">{lock ?? '되돌리기로 이전 GLB로 돌아갈 수 있습니다.'}</span>
        </div>
        <p className="dim-text sc-line">{replaced ?? ''}</p>
      </>
    }
    if (item === 'materials') {
      const list = view?.model?.materials ?? []
      const index = Math.min(materialIndex, Math.max(0, list.length - 1))
      const info = list[index]
      const saved = materialOf(doc, index)
      const unlitWhy = info?.unlit ? '무조명 재질이라 거칠기와 금속성이 그림에 영향을 주지 않습니다.' : null
      const change = (next: { color?: [number, number, number, number]; roughness?: number; metalness?: number }, reason: string, commit: boolean) => {
        const merged = { ...(saved ?? {}), ...next }
        const after = withMaterial(doc, index, { ...(merged.color ? { color: merged.color } : {}), ...(merged.roughness !== undefined ? { roughness: merged.roughness } : {}), ...(merged.metalness !== undefined ? { metalness: merged.metalness } : {}) })
        if (commit) save('materials', after, reason)
        else previewValue('materials', after)
      }
      if (!list.length) return <p className="dim-text">{view?.modelProblem ?? '이 모델에는 재질이 없습니다.'}</p>
      const color = saved?.color ?? null
      // What the colour field shows before any override: the GLB's own colour and alpha. Leaving the field without
      // picking another colour saves nothing.
      const shownColor = color ?? info?.baseColor ?? [1, 1, 1, 1]
      const shownHex = hexFromLinear(shownColor)
      return <>
        <div className="sc-list">
          {list.map((row, i) => <button key={i} type="button" className="sc-row" aria-pressed={i === index} onClick={() => { setPending(null); setMaterialIndex(i) }}
            style={{ background: i === index ? '#262626' : 'transparent', color: i === index ? '#ffffff' : '#a3a3a3' }}>
            {row.name || `재질 ${i + 1}`}{materialOf(doc, i) ? ' · 덮어씀' : ''}{row.unlit ? ' · 무조명' : ''}
          </button>)}
        </div>
        <p className="dim-text">고른 재질: {info?.name || `재질 ${index + 1}`} · {saved ? '덮어쓴 값' : '가져온 값 그대로'}</p>
        <label className="sc-field"><span>기본색</span>
          <input type="color" aria-label="기본색" disabled={!!lock} key={`${index}/${shownHex}`} defaultValue={shownHex}
            onChange={(e) => e.target.value === shownHex ? setPending(null) : change({ color: [...linearFromHex(e.target.value), shownColor[3]] }, '기본색', false)}
            onBlur={(e) => e.target.value === shownHex ? setPending(null) : change({ color: [...linearFromHex(e.target.value), shownColor[3]] }, `기본색 ${e.target.value}`, true)} />
          <span className="dim-text">{color ? hexFromLinear(color) : '원본 색'}</span>
        </label>
        <NumberField label="불투명도" value={shownColor[3]} min={0} max={1} step={0.05} disabledWhy={lock} {...fieldProps}
          onPreview={(n) => n === null ? setPending(null) : change({ color: [shownColor[0], shownColor[1], shownColor[2], n] }, '', false)}
          onCommit={(n) => change({ color: [shownColor[0], shownColor[1], shownColor[2], n] }, `불투명도 ${n}`, true)} />
        <NumberField label="거칠기" value={saved?.roughness ?? 1} min={0} max={1} step={0.05} disabledWhy={lock ?? unlitWhy} {...fieldProps}
          onPreview={(n) => n === null ? setPending(null) : change({ roughness: n }, '', false)} onCommit={(n) => change({ roughness: n }, `거칠기 ${n}`, true)} />
        <NumberField label="금속성" value={saved?.metalness ?? 0} min={0} max={1} step={0.05} disabledWhy={lock ?? unlitWhy} {...fieldProps}
          onPreview={(n) => n === null ? setPending(null) : change({ metalness: n }, '', false)} onCommit={(n) => change({ metalness: n }, `금속성 ${n}`, true)} />
        <div className="sc-actions">
          <button type="button" className="ed-btn-sm" disabled={!!lock || !saved} onClick={() => save('materials', withMaterial(doc, index, null), '가져온 재질 값으로')}>가져온 값으로</button>
          <span className="dim-text">{lock ?? (saved ? '' : '덮어쓴 값이 없습니다.')}</span>
        </div>
        <p className="dim-text sc-line">{unlitWhy ?? ''}</p>
      </>
    }
    if (item === 'lighting') {
      const l = doc.lighting
      const key = (patch: Partial<SceneDocument['lighting']['key']>) => ({ ...doc.lighting, key: { ...doc.lighting.key, ...patch } })
      return <>
        <DragField label="주 조명 방위각" value={l.key.azimuthDeg} min={-360} max={360} unit="°" disabledWhy={lock} {...fieldProps}
          onPreview={(n) => previewValue('lighting', n === null ? null : key({ azimuthDeg: n }))} onCommit={(n) => save('lighting', key({ azimuthDeg: n }), `조명 방위각 ${n}°`)} />
        <DragField label="주 조명 높이각" value={l.key.elevationDeg} min={-90} max={90} unit="°" disabledWhy={lock} {...fieldProps}
          onPreview={(n) => previewValue('lighting', n === null ? null : key({ elevationDeg: n }))} onCommit={(n) => save('lighting', key({ elevationDeg: n }), `조명 높이각 ${n}°`)} />
        <label className="sc-field"><span>주 조명 색</span>
          <input type="color" disabled={!!lock} key={l.key.color} defaultValue={l.key.color} onChange={(e) => previewValue('lighting', key({ color: e.target.value }))}
            onBlur={(e) => { if (e.target.value !== doc.lighting.key.color) save('lighting', key({ color: e.target.value }), `조명 색 ${e.target.value}`); else setPending(null) }} />
          <span className="dim-text">{l.key.color}</span>
        </label>
        <NumberField label="주 조명 세기" value={l.key.intensity} min={0} max={100} step={0.1} disabledWhy={lock} {...fieldProps}
          onPreview={(n) => previewValue('lighting', n === null ? null : key({ intensity: n }))} onCommit={(n) => save('lighting', key({ intensity: n }), `조명 세기 ${n}`)} />
        <NumberField label="전체 밝기" value={l.ambientIntensity} min={0} max={100} step={0.1} disabledWhy={lock} {...fieldProps}
          onPreview={(n) => previewValue('lighting', n === null ? null : { ...doc.lighting, ambientIntensity: n })} onCommit={(n) => save('lighting', { ...doc.lighting, ambientIntensity: n }, `전체 밝기 ${n}`)} />
        <p className="dim-text">조명은 장면에 고정되어, 방향을 바꿔도 같은 빛 아래에서 견줍니다.</p>
      </>
    }
    if (item === 'camera') {
      const c = doc.camera
      const at = c.directions.findIndex(({ id }) => id === dirId)
      const withDirection = (patch: { azimuthDeg?: number; elevationDeg?: number }) => ({ ...doc.camera, directions: doc.camera.directions.map((d, i) => i === at ? { ...d, ...patch } : d) })
      const p = c.projection
      return <>
        <p className="dim-text">시점: {c.view === 'top-down' ? '탑다운' : c.view === 'quarter' ? '쿼터뷰' : '옆모습'} · {c.directions.length}방향 · {p.kind === 'orthographic' ? '정사영' : '원근'}</p>
        <div className="sc-actions">
          <OnOff label="8방향" on={c.directions.length === 8} disabledWhy={lock ?? (c.view === 'side' ? '옆모습은 한 방향입니다.' : null)}
            set={(on) => save('camera', withDirectionCount(doc.camera, on), on ? '8방향으로 늘림' : '4방향으로 줄임')} />
          <span className="dim-text">{c.view === 'side' ? '옆모습은 한 방향입니다.' : at < 0 && !lock ? '방위각과 높이각을 고칠 방향을 아래에서 골라 주세요.' : ''}</span>
        </div>
        <label className="sc-field"><span>기준 방향</span>
          <select value={c.baseDirection} disabled={!!lock} onChange={(e) => save('camera', { ...doc.camera, baseDirection: e.target.value as SceneDirectionId }, `기준 방향 ${DIRECTION_WORDS[e.target.value as SceneDirectionId]}`)}>
            {c.directions.map(({ id }) => <option key={id} value={id}>{DIRECTION_WORDS[id]} ({id})</option>)}
          </select></label>
        <p className="dim-text">고친 방향: {dirId ? `${DIRECTION_WORDS[dirId]} (${dirId})` : '없음'} · 캔버스 아래 방향 단추로 고릅니다.</p>
        <DragField label="방위각" value={c.directions[at]?.azimuthDeg ?? 0} min={-360} max={360} unit="°" disabledWhy={lock ?? (at < 0 ? '방향을 골라 주세요.' : null)} {...fieldProps}
          onPreview={(n) => previewValue('camera', n === null ? null : withDirection({ azimuthDeg: n }))} onCommit={(n) => save('camera', withDirection({ azimuthDeg: n }), `${dirId} 방위각 ${n}°`)} />
        <DragField label="높이각" value={c.directions[at]?.elevationDeg ?? 0} min={-90} max={90} unit="°" disabledWhy={lock ?? (at < 0 ? '방향을 골라 주세요.' : null)} {...fieldProps}
          onPreview={(n) => previewValue('camera', n === null ? null : withDirection({ elevationDeg: n }))} onCommit={(n) => save('camera', withDirection({ elevationDeg: n }), `${dirId} 높이각 ${n}°`)} />
        {p.kind === 'orthographic' ? <NumberField label="세로 범위" value={p.span} min={0.01} max={1000} disabledWhy={lock} {...fieldProps}
          onPreview={(n) => previewValue('camera', n === null ? null : { ...doc.camera, projection: { kind: 'orthographic', span: n } })}
          onCommit={(n) => save('camera', { ...doc.camera, projection: { kind: 'orthographic', span: n } }, `세로 범위 ${n}`)} /> : <>
          <DragField label="세로 시야각" value={p.fovDeg} min={1} max={170} unit="°" disabledWhy={lock} {...fieldProps}
            onPreview={(n) => previewValue('camera', n === null ? null : { ...doc.camera, projection: { ...p, fovDeg: n } })}
            onCommit={(n) => save('camera', { ...doc.camera, projection: { ...p, fovDeg: n } }, `시야각 ${n}°`)} />
          <NumberField label="거리" value={p.distance} min={0.01} max={10000} disabledWhy={lock} {...fieldProps}
            onPreview={(n) => previewValue('camera', n === null ? null : { ...doc.camera, projection: { ...p, distance: n } })}
            onCommit={(n) => save('camera', { ...doc.camera, projection: { ...p, distance: n } }, `거리 ${n}`)} /></>}
        <div className="sc-vec sc-drag-vec"><span className="sc-vec-label">바라보는 점</span>{(['x', 'y', 'z'] as const).map((axis) => (
          <DragField key={axis} label={axis.toUpperCase()} value={c.target[axis]} min={-1000} max={1000} step={0.01} radius={10} disabledWhy={lock} {...fieldProps}
            onPreview={(n) => previewValue('camera', n === null ? null : { ...doc.camera, target: { ...doc.camera.target, [axis]: n } })}
            onCommit={(n) => save('camera', { ...doc.camera, target: { ...doc.camera.target, [axis]: n } }, `바라보는 점 ${axis.toUpperCase()} ${n}`)} />
        ))}</div>
      </>
    }
    if (item === 'canvas') {
      const r = doc.renderSettings
      const set = (patch: Partial<SceneDocument['renderSettings']>) => ({ ...doc.renderSettings, ...patch })
      return <>
        <div className="sc-vec"><span className="sc-vec-label">캔버스</span>
          {(['width', 'height'] as const).map((side) => <NumberField key={side} label={side === 'width' ? '가로' : '세로'} value={r.canvas[side]} min={16} max={1024} integer unit="px" disabledWhy={lock} {...fieldProps}
            onPreview={(n) => previewValue('renderSettings', n === null ? null : set({ canvas: { ...doc.renderSettings.canvas, [side]: n } }))}
            onCommit={(n) => save('renderSettings', set({ canvas: { ...doc.renderSettings.canvas, [side]: n } }), `캔버스 ${side === 'width' ? '가로' : '세로'} ${n}px`)} />)}
        </div>
        <div className="sc-vec"><span className="sc-vec-label">최소 여백</span>
          {(['top', 'right', 'bottom', 'left'] as const).map((side) => <NumberField key={side} label={{ top: '위', right: '오른', bottom: '아래', left: '왼' }[side]} value={r.margin[side]} min={0} max={512} integer disabledWhy={lock} {...fieldProps}
            onPreview={(n) => previewValue('renderSettings', n === null ? null : set({ margin: { ...doc.renderSettings.margin, [side]: n } }))}
            onCommit={(n) => save('renderSettings', set({ margin: { ...doc.renderSettings.margin, [side]: n } }), `여백 ${side} ${n}px`)} />)}
        </div>
        <div className="sc-vec sc-drag-vec"><span className="sc-vec-label">바닥 기준점</span>
          {(['x', 'y'] as const).map((axis) => <DragField key={axis} label={axis.toUpperCase()} value={r.anchor[axis]} min={0} max={1024} radius={64} disabledWhy={lock} {...fieldProps}
            onPreview={(n) => previewValue('renderSettings', n === null ? null : set({ anchor: { ...doc.renderSettings.anchor, [axis]: n } }))}
            onCommit={(n) => save('renderSettings', set({ anchor: { ...doc.renderSettings.anchor, [axis]: n } }), `기준점 ${axis.toUpperCase()} ${n}px`)} />)}
        </div>
        <div className="sc-actions">
          <OnOff label="외곽선" on={r.outline} disabledWhy={lock} set={(on) => save('renderSettings', set({ outline: on }), `외곽선 ${on ? '켬' : '끔'}`)} />
          <OnOff label="툰 셰이딩" on={r.toon} disabledWhy={lock} set={(on) => save('renderSettings', set({ toon: on }), `툰 셰이딩 ${on ? '켬' : '끔'}`)} />
        </div>
        <p className="dim-text">투명 배경으로 그립니다. 한 세트의 모든 컷이 같은 캔버스와 기준점을 씁니다.</p>
      </>
    }
    const clips = view?.model?.clips ?? []
    const t = take ? doc.takes.find(({ id }) => id === take.id) ?? null : null
    if (!t) return <p className="dim-text">컷 계획이 없습니다.</p>
    const replaceTake = (next: SceneTake) => doc.takes.map((row) => row.id === next.id ? next : row)
    const stills = doc.takes.filter(({ kind }) => kind === 'still').length
    const removeWhy = lock ?? (t.kind === 'still' && stills < 2 ? '정지 계획은 04 렌더에 필요해 지울 수 없습니다.' : null)
    const addWhy = lock ?? (clips.length ? null : '동작 클립이 없는 모델입니다.')
    const clipValue = t.clip ? String(t.clip.clipIndex) : ''
    return <>
      <div className="sc-list">
        {doc.takes.map((row) => <button key={row.id} type="button" className="sc-row" aria-pressed={row.id === t.id}
          style={{ background: row.id === t.id ? '#262626' : 'transparent', color: row.id === t.id ? '#ffffff' : '#a3a3a3' }}
          onClick={() => { setTakeId(row.id); setFrame(0); setPlaying(false) }}>{row.id} · {takeWords(row, clips)}</button>)}
      </div>
      <label className="sc-field"><span>클립</span>
        <select value={clipValue} disabled={!!lock} onChange={(e) => {
          const index = e.target.value === '' ? null : Number(e.target.value)
          if (t.kind === 'motion' && index === null) return
          const clip = index === null ? null : { modelHash: doc.model.blob.hash, clipIndex: index }
          save('takes', replaceTake(t.kind === 'still' ? { ...t, clip, frames: [{ ...t.frames[0], takenAtMs: clip ? 0 : null }] }
            : { ...t, clip: clip!, frames: evenTimes(clips[index!].durationMs, t.frames.length).map((ms) => ({ takenAtMs: ms, durationMs: t.frames[0].durationMs })) }), `${t.id} 클립 ${index === null ? '기본 자세' : clips[index].name}`)
        }}>
          {t.kind === 'still' ? <option value="">기본 자세</option> : null}
          {clips.map((clip, i) => <option key={i} value={i}>{clip.name || `클립 ${i + 1}`} · {clip.durationMs}ms</option>)}
        </select></label>
      {t.kind === 'still' ? <NumberField label="찍을 시각" value={t.frames[0].takenAtMs ?? 0} min={0} max={t.clip ? Math.max(0, (clips[t.clip.clipIndex]?.durationMs ?? 1) - 1) : 0} integer unit="ms"
        disabledWhy={lock ?? (t.clip ? null : '기본 자세는 찍을 시각이 없습니다.')} showWhy lockWhy={lock} {...fieldProps}
        onPreview={(n) => previewValue('takes', n === null ? null : replaceTake({ ...t, frames: [{ ...t.frames[0], takenAtMs: n }] }))}
        onCommit={(n) => save('takes', replaceTake({ ...t, frames: [{ ...t.frames[0], takenAtMs: n }] }), `${t.id} 시각 ${n}ms`)} /> : <>
        <NumberField label="컷 수" value={t.frames.length} min={1} max={120} integer disabledWhy={lock} {...fieldProps}
          onPreview={() => setPending(null)}
          onCommit={(n) => save('takes', replaceTake({ ...t, frames: evenTimes(clips[t.clip.clipIndex]?.durationMs ?? 1, n).map((ms) => ({ takenAtMs: ms, durationMs: t.frames[0].durationMs })) }), `${t.id} 컷 ${n}개`)} />
        <NumberField label="컷 시간" value={t.frames[0].durationMs} min={20} max={60000} integer unit="ms" disabledWhy={lock} {...fieldProps}
          onPreview={() => setPending(null)}
          onCommit={(n) => save('takes', replaceTake({ ...t, frames: t.frames.map((f) => ({ ...f, durationMs: n })) }), `${t.id} 컷 시간 ${n}ms`)} />
        <p className="dim-text">찍을 시각: {t.frames.map((f) => f.takenAtMs).join(', ')}ms</p>
        <OnOff label="반복" on={t.loop} disabledWhy={lock} set={(on) => save('takes', replaceTake({ ...t, loop: on }), `${t.id} 반복 ${on ? '켬' : '끔'}`)} />
      </>}
      <div className="sc-actions">
        <button type="button" className="ed-btn-sm" disabled={!!addWhy} onClick={() => {
          const id = newTakeId(doc.takes)
          save('takes', [...doc.takes, { id, kind: 'motion', clip: { modelHash: doc.model.blob.hash, clipIndex: 0 }, loop: true,
            frames: evenTimes(clips[0].durationMs, 4).map((ms) => ({ takenAtMs: ms, durationMs: 100 })) }], `동작 계획 ${id} 더하기`)
          setTakeId(id)
        }}>동작 계획 더하기</button>
        <button type="button" className="ed-btn-sm" disabled={!!removeWhy} onClick={() => { save('takes', doc.takes.filter(({ id }) => id !== t.id), `${t.id} 지우기`); setTakeId(null) }}>이 계획 지우기</button>
      </div>
      <p className="dim-text sc-line">{addWhy ?? removeWhy ?? '정지는 04 렌더, 동작은 05 동작에서 그립니다.'}</p>
    </>
  })()

  const generator = stageId === SCENE_STAGES.model ? (
    <section className="ed-side-sec">
      <div className="ed-side-head"><h2>모델 생성기</h2><span className="dim-text">아직 고르지 않음</span></div>
      <div className="sc-actions">
        <button type="button" className="ed-btn-sm" disabled>모델 생성기 · 아직 고르지 않음</button>
        <span className="dim-text">{SCENE_GENERATOR_WHY}</span>
      </div>
    </section>
  ) : null

  return (
    <div className="app ed-app sc-app" onKeyDown={key}>
      <EditorHeader name={view?.name ?? '3D'} stage={STAGE_WORDS[stageId]} onBack={onBack}>
        <span className="ed-run-text">{runWords}</span>
        {onStage && <button type="button" className="ed-toggle sc-head-btn" onClick={onStage}>단계 보기</button>}
        <span className="ed-state">{confirmWhy ?? `${versionWords} · 지금 작업본을 확정할 수 있습니다`}</span>
        <button type="button" className="ed-commit" disabled={confirmWhy !== null} onClick={confirm}>판 확정</button>
      </EditorHeader>
      <div className="ed-body">
        <nav className="ed-tools" aria-label="고칠 항목">
          <span className="ed-tools-label">항목</span>
          {items.map(([id, label]) => (
            <button key={id} type="button" className="ed-tool" aria-pressed={item === id} onClick={() => { setPending(null); setProblem(null); setItem(id) }}
              style={{ background: item === id ? '#262626' : 'transparent', color: item === id ? '#ffffff' : '#a3a3a3' }}>
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20"><path d={ITEM_ICONS[id]} /></svg>
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <section className="sc-center">
          <div className="sc-views">
            <div className="sc-live" ref={liveBox}>
              <canvas ref={live} className="sc-live-canvas" aria-label="3D 보기"
                style={{ cursor: mode === 'free' ? 'grab' : 'default' }}
                onPointerDown={(e) => { if (mode !== 'free') return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY } }}
                onPointerMove={turn} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}
                onWheel={(e) => { if (mode === 'free' && orbit) setOrbit({ ...orbit, zoom: Math.max(0.1, Math.min(20, orbit.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))) }) }} />
              <span className="sc-view-label">{viewWords}</span>
              <span className="sc-view-note">{modelState?.error ?? (ready ? mode === 'free' ? '끌어서 돌리고 휠로 확대합니다.' : '오른쪽 칸의 방위각과 높이각으로 바꿉니다.' : '모델을 여는 중입니다…')}</span>
            </div>
            <div className="sc-png">
              <div className="sc-png-box" style={{ width: PNG_BOX, height: PNG_BOX }}>
                <canvas ref={png} className="sc-png-canvas" aria-label="렌더 PNG 미리보기"
                  style={capture ? { width: capture.width * scale, height: capture.height * scale } : undefined} />
              </div>
              <p className="sc-png-label">창에서 그린 PNG · 저장 안 함</p>
              <p className="dim-text sc-png-facts">{captureError ? `${DIRECTION_WORDS[dirId ?? 'single']} · 컷 ${cut + 1}을 그리지 못했습니다. ${captureError}`
                : capture && dirId ? `${DIRECTION_WORDS[dirId]} · 컷 ${cut + 1}/${take?.frames.length ?? 1} · ${capture.width}×${capture.height}px · ${actual ? '1배' : `${Math.round(scale * 100)}%`}` : '그리는 중…'}</p>
              <p className="dim-text sc-png-facts">{captureError ? (capture ? '보이는 그림은 이전 설정의 그림입니다.' : '') : capture ? `모델 범위 ${capture.bounds}` : ''}</p>
            </div>
          </div>
          <footer className="sc-footer">
            <span className="sc-footer-label">방향</span>
            {shown?.camera.directions.map(({ id }) => (
              <button key={id} type="button" className="ed-btn-sm sc-dir" aria-pressed={id === dirId} onClick={() => setDirection(id)}
                style={{ background: id === dirId ? '#404040' : 'transparent', color: id === dirId ? '#ffffff' : '#a3a3a3' }}>
                {DIRECTION_WORDS[id]}{id === shown.camera.baseDirection ? ' 기준' : ''}
              </button>
            ))}
            <span className="sc-footer-label">보기</span>
            {(['free', 'render'] as const).map((value) => (
              <button key={value} type="button" className="ed-btn-sm" aria-pressed={mode === value} onClick={() => setMode(value)}
                style={{ background: mode === value ? '#404040' : 'transparent', color: mode === value ? '#ffffff' : '#a3a3a3' }}>
                {value === 'free' ? '자유 보기' : '렌더 카메라'}
              </button>
            ))}
          </footer>
          <footer className="sc-footer">
            <span className="sc-footer-label">계획</span>
            <select className="sc-take" value={take?.id ?? ''} onChange={(e) => { setTakeId(e.target.value); setFrame(0); setPlaying(false) }}>
              {shown?.takes.map((row) => <option key={row.id} value={row.id}>{row.id} · {takeWords(row, view?.model?.clips ?? [])}</option>)}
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
            <span className="sc-history-why">{[undoWhy, redoWhy].filter((v, i, all) => v && all.indexOf(v) === i).join(' · ') || `마지막 편집: ${view?.lastEdit?.reason ?? '없음'}`}</span>
            <span className="sc-preview-words">{previewWords}</span>
          </footer>
          <div className="sc-status" aria-live="polite">
            <span>{error || (busy ? '작업본 저장 중…' : pending ? `${FIELD_WORDS[pending.field]} 값을 미리 보는 중 · Enter나 칸 밖을 누르면 저장, Esc는 되돌림` : '작업본')}</span>
          </div>
        </section>
        <aside className="ed-side">
          <section className="ed-side-sec sc-props">
            <h2>{STAGE_WORDS[stageId]} · {items.find(([id]) => id === item)?.[1]}</h2>
            {panel}
            <p className="dim-text sc-line sc-problem">{problem ?? editWhy ?? ''}</p>
          </section>
          <section className="ed-side-sec ed-side-grow">
            <div className="ed-side-head"><h2>검사</h2><span className="dim-text">{view ? `막음 ${checks.filter((c) => c.level === 'block').length} · 알림 ${checks.filter((c) => c.level === 'warn').length}` : '읽는 중'}</span></div>
            <div className="sc-checks">
              {checks.length ? checks.map((check) => (
                <button key={check.id} type="button" className="sc-check" disabled={!check.cut} onClick={() => {
                  if (!check.cut) return
                  setDirection(check.cut.direction)
                  setFrame(check.cut.frame)
                  setPlaying(false)
                }}>
                  <span className="sc-check-level">{check.level === 'block' ? '막음' : '알림'}</span> {check.text}{check.cut ? ` · ${check.cut.direction} 컷 ${check.cut.frame + 1} 열기` : ''}
                </button>
              )) : <p className="dim-text">{view ? '걸린 검사가 없습니다.' : '검사를 읽는 중입니다…'}</p>}
            </div>
          </section>
          {fields.has('model') ? generator : null}
        </aside>
      </div>
    </div>
  )
}
