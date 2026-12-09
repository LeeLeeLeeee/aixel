import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Matrix4, Vector3, type Object3D } from 'three'
import { bodyPlanFor, readBodyPlan, registerBodyPlans } from '../../shared/bodyPlan'
import type { EditorTarget } from '../../shared/editor'
import {
  DIRECTION_AZIMUTH, ELEVATION_RANGE, JOINT_SHIFT, MANNEQUIN_STAGE, MANNEQUIN_STAGE_LABEL, ROOT_LABEL, SCALE_RANGE,
  numberText, poseKeys, rangeText, rootAngles, type MannequinFit, type PartDef
} from '../../shared/mannequin'
import { clampRootMove, clampShift, editWords, fitEdits, fitToPicture, ringValue } from '../../shared/mannequinHandles'
import { angleFrame, guideRgba, jointPosition, parentFrame, partMask, posedModel, projectJoints, type PosedModel } from '../../shared/mannequinModel'
import type { MannequinEditorView } from '../../shared/mannequinEditor'
import { RIG_STAGES } from '../../shared/rig'
import type { StageView } from '../../shared/stages'
import { EditorHeader } from '../editor/Editor'
import type { MethodEditorProps } from '../editor/methodEditors'
import { DragField, NumberField, OnOff } from '../scene/SceneFields'
import { useFocusCount } from '../useFocus'
import { createMannequinView, type MannequinView, type Orbit, type RingTurn } from './mannequinView'
import { ModelNextActions } from './ModelNextActions'
import { ElevationChoices } from './ElevationChoices'
import '../editor/editor.css'
import '../scene/sceneEditor.css'
import './mannequinEditor.css'

const ROOT = 'root'
/** The zoomed overlay box keeps this size whatever the canvas size (smaller in a narrow window): nothing around it moves. */
const ZOOM_BOX = 256
const ZOOM_BOX_NARROW = 160
const NARROW = '(max-width: 1279px)'

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches)
  useEffect(() => {
    const query = window.matchMedia(NARROW)
    const change = (): void => setNarrow(query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])
  return narrow
}
const DIRECTION_WORDS: Record<string, string> = { s: '앞', sw: '왼앞', w: '왼옆', nw: '왼뒤', n: '뒤', ne: '오른뒤', e: '오른옆', se: '오른앞' }

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface DragStart {
  fit: MannequinFit
  parent: Matrix4
  at: Vector3
  standIn: Vector3
}

/** M11f: the library plan versions the model reads (and the newer one), read in this window before the model is drawn. */
function registerPlans(view: MannequinEditorView): void {
  const plans = view.plan.documents.flatMap((doc) => {
    try {
      return [readBodyPlan(doc, '몸 틀')]
    } catch {
      return []
    }
  })
  if (plans.length) registerBodyPlans(plans)
}

export function MannequinEditor({ target: given, onBack, onStage, onNextStage, onMotions, onOpenBody, onPlansChanged, note }: MethodEditorProps & {
  onNextStage: (stageId: string) => void; onMotions: () => void
  /** M11f: open a library body plan (the character's own copy), and read the library's plans again after one is made. */
  onOpenBody?: (id: string) => void; onPlansChanged?: () => void
  /** M11d-2 (design v4 6-4): why the editor opened by itself after 04 (the fitting check did not pass). */
  note?: string | null
}): React.JSX.Element {
  const { root, assetId } = given
  const target = useMemo((): EditorTarget & { stageId: string } => ({ root, assetId, stageId: MANNEQUIN_STAGE }), [root, assetId])
  const [view, setView] = useState<MannequinEditorView | null>(null)
  const [stage, setStage] = useState<StageView | null>(null)
  const [parts, setParts] = useState<StageView | undefined>()
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [error, setError] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [preview, setPreview] = useState<MannequinFit | null>(null)
  const [selected, setSelected] = useState<string>(ROOT)
  const [mode, setMode] = useState<'rotate' | 'translate'>('rotate')
  /** The angle the rotate ring turns (one ring per angle); null means the part's first angle. */
  const [ring, setRing] = useState<string | null>(null)
  const [viewSize, setViewSize] = useState({ width: 0, height: 0 })
  const [orbit, setOrbit] = useState<Orbit>({ azimuth: 315, elevation: 15, zoom: 1 })
  const [overPicture, setOverPicture] = useState(true)
  const [showJoints, setShowJoints] = useState(true)
  const [saved, setSaved] = useState<string | null>(null)
  const [planNote, setPlanNote] = useState<string | null>(null)
  const [picture, setPicture] = useState<ImageData | null>(null)
  const live = useRef<HTMLCanvasElement>(null)
  const liveBox = useRef<HTMLDivElement>(null)
  const small = useRef<HTMLCanvasElement>(null)
  const zoomed = useRef<HTMLCanvasElement>(null)
  const viewer = useRef<MannequinView | null>(null)
  const turn = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const dragStart = useRef<DragStart | null>(null)
  const latest = useRef<MannequinFit | null>(null)
  const reading = useRef(0)
  const focus = useFocusCount()
  const narrow = useNarrow()
  const zoomBox = narrow ? ZOOM_BOX_NARROW : ZOOM_BOX

  const fit = preview ?? view?.fit ?? null
  latest.current = fit
  const template = fit ? bodyPlanFor(fit) : null
  const model = useMemo(() => fit ? posedModel(fit) : null, [fit])
  const part: PartDef | null = template && selected !== ROOT ? template.parts.find(({ id }) => id === selected) ?? null : null
  const partLabel = part?.label ?? ROOT_LABEL
  const partAngles = template ? part ? part.angles : rootAngles() : []
  const ringAngle = partAngles.find((a) => a.name === ring) ?? partAngles[0] ?? null

  const publish = useCallback(async (snapshot?: MannequinEditorView): Promise<void> => {
    const read = ++reading.current
    const answer = snapshot ? { ok: true as const, value: snapshot } : await window.aixelMannequin.open(target)
    if (read !== reading.current) return
    if (!answer.ok) throw new Error(answer.error)
    registerPlans(answer.value)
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
    if (changed.assetId !== target.assetId) return
    if (changed.def.id === RIG_STAGES[1]) setParts(changed)
    if (changed.def.id !== MANNEQUIN_STAGE) return
    setStage(changed)
    refresh()
  }), [target, refresh])
  const seenHash = view?.hash ?? null
  useEffect(() => {
    if (!seenHash) return
    let active = true
    void window.aixelStages.openStage(target).then((result) => {
      if (active && result.ok) setStage(result.stage)
    })
    return () => { active = false }
  }, [target, seenHash])
  useEffect(() => {
    let active = true
    void window.aixelStages.openStage({ ...target, stageId: RIG_STAGES[1] }).then((result) => {
      if (active) setParts(result.ok ? result.stage : undefined)
    })
    return () => { active = false }
  }, [target, focus])

  // The 04 picture as cells, for the overlay and 「04에 맞추기」.
  const pictureUrl = view?.picture ?? null
  useEffect(() => {
    if (!pictureUrl) return
    let active = true
    const image = new Image()
    image.onload = () => {
      if (!active) return
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')
      if (!context) return
      context.drawImage(image, 0, 0)
      setPicture(context.getImageData(0, 0, image.width, image.height))
    }
    image.src = pictureUrl
    return () => { active = false }
  }, [pictureUrl])

  const perform = useCallback(async (work: () => Promise<void>): Promise<void> => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (e) {
      setError(message(e))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [])

  /** Saves the difference between the saved fit and `next` as one edit (one undo step). */
  const commit = useCallback((next: MannequinFit): void => {
    if (!view) return
    const edits = fitEdits(view.fit, next)
    if (!edits.length) {
      setPreview(null)
      return
    }
    void perform(async () => {
      const result = await window.aixelMannequin.act(target, { type: 'edit', hash: view.hash, reason: editWords(view.fit, edits), edits })
      setPreview(null)
      if (!result.ok) throw new Error(result.error)
      await publish(result.value)
    })
  }, [view, target, perform, publish])
  const commitRef = useRef(commit)
  commitRef.current = commit

  const history = (type: 'undo' | 'redo'): void => {
    const id = type === 'undo' ? view?.undoId : view?.redoId
    if (!view || !id) return
    setPreview(null)
    void perform(async () => {
      const result = await window.aixelMannequin.act(target, { type, hash: view.hash, id })
      if (!result.ok) throw new Error(result.error)
      await publish(result.value)
    })
  }

  // ── 3D 보기 ──

  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const modeRef = useRef(mode)
  modeRef.current = mode

  const ringRef = useRef(ringAngle?.name ?? null)
  ringRef.current = ringAngle?.name ?? null

  const onDrag = useCallback((standIn: Object3D, turned: RingTurn): void => {
    const start = dragStart.current
    const now = latest.current
    if (!start || !now) return
    const t = bodyPlanFor(now)
    const id = selectedRef.current === ROOT ? null : selectedRef.current
    const def = id ? t.parts.find((p) => p.id === id) ?? null : null
    standIn.updateMatrixWorld(true)
    const local = start.parent.clone().invert().multiply(standIn.matrixWorld)
    if (modeRef.current === 'rotate') {
      // The ring turns one angle about its own axis: only that value moves, from where it was when the drag began.
      const name = ringRef.current
      const angle = (def ? def.angles : rootAngles()).find((a) => a.name === name)
      if (!name || !angle || turned.axis !== angle.axis) return
      const { rest, stopped } = ringValue(now, id, name, start.fit.rest[`${id ?? ROOT}.${name}`] ?? 0, turned.degrees, turned.snap)
      setPreview({ ...now, rest })
      setProblem(stopped ? `${stopped} · 끝에서 멈췄습니다` : null)
      return
    }
    const moved = new Vector3().setFromMatrixPosition(standIn.matrixWorld)
    if (!def) {
      const delta = moved.clone().sub(start.standIn)
      const from = (axis: 'x' | 'y' | 'z'): number => start.fit.rest[`root.${axis}`] ?? 0
      const { rest, stopped } = clampRootMove(now.rest, { x: from('x') + delta.x, y: from('y') + delta.y, z: from('z') + delta.z })
      setPreview({ ...now, rest })
      setProblem(stopped ? '몸 전체는 옆과 앞뒤로 ±2 키, 바닥에서 0–2 키까지 옮깁니다 · 끝에서 멈췄습니다' : null)
      return
    }
    const at = new Vector3().setFromMatrixPosition(local)
    const before = start.fit.joints[def.id] ?? { x: 0, y: 0, z: 0 }
    const { shift, stopped } = clampShift({ x: before.x + at.x - start.at.x, y: before.y + at.y - start.at.y, z: before.z + at.z - start.at.z })
    setPreview({ ...now, joints: { ...now.joints, [def.id]: shift } })
    setProblem(stopped ? `${def.label} 관절 위치 보정은 ±${JOINT_SHIFT} 키 안입니다 · 끝에서 멈췄습니다` : null)
  }, [])

  useLayoutEffect(() => {
    const canvas = live.current
    const box = liveBox.current
    if (!canvas || !box) return
    const created = createMannequinView(canvas, {
      dragStart: () => {
        const now = latest.current
        if (!now) return
        const id = selectedRef.current === ROOT ? null : selectedRef.current
        const posed = posedModel(now)
        const parent = parentFrame(now, posed, now.rest, id)
        const def = id ? posed.template.parts.find((p) => p.id === id) : undefined
        const geometry = id ? posed.parts.find((p) => p.id === id) : undefined
        const at = def && geometry ? jointPosition(def, geometry, now.rest, now.joints) : new Vector3()
        const standIn = new Vector3().setFromMatrixPosition(def && geometry ? posed.world.get(def.id) ?? new Matrix4() : parent)
        dragStart.current = { fit: now, parent, at, standIn }
      },
      drag: (standIn, turned) => onDrag(standIn, turned),
      dragEnd: () => {
        dragStart.current = null
        const now = latest.current
        if (now) commitRef.current(now)
      }
    })
    viewer.current = created
    const resize = (): void => {
      created.resize(box.clientWidth, box.clientHeight)
      setViewSize({ width: box.clientWidth, height: box.clientHeight })
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(box)
    return () => {
      observer.disconnect()
      created.dispose()
      viewer.current = null
    }
  }, [onDrag])

  useEffect(() => {
    if (model) viewer.current?.setModel(model, selected === ROOT ? null : selected)
  }, [model, selected])
  useEffect(() => viewer.current?.setOrbit(orbit), [orbit])
  useEffect(() => {
    const v = viewer.current
    if (!v || !fit || !model) return
    v.setGizmo(gizmoFor(fit, model, selected, mode, busy, ringAngle?.name ?? null))
  }, [fit, model, selected, mode, busy, ringAngle])

  // The chosen angle's name and value beside its ring, moving with the drag.
  const [ringLabel, setRingLabel] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const v = viewer.current
    if (!v || !fit || !model || mode !== 'rotate' || !ringAngle || busy) return setRingLabel(null)
    const at = new Vector3().setFromMatrixPosition(angleFrame(fit, model, fit.rest, selected === ROOT ? null : selected, ringAngle.name))
    setRingLabel(v.project(at))
  }, [fit, model, selected, mode, busy, ringAngle, orbit, viewSize])

  // ── 04 겹쳐 보기 ──

  const zoom = view ? Math.max(1, Math.min(4, Math.floor(zoomBox / Math.max(view.canvas.width, view.canvas.height)))) : 4
  useEffect(() => {
    if (!view || !fit || !model) return
    const { width, height } = view.canvas
    const mask = partMask(fit, model, width, height)
    const guide = guideRgba(mask, showJoints ? projectJoints(fit, model) : null)
    const cells = new ImageData(width, height)
    for (let i = 0; i < width * height; i++) {
      const p = picture && i * 4 < picture.data.length ? picture.data.subarray(i * 4, i * 4 + 4) : null
      const g = guide.subarray(i * 4, i * 4 + 4)
      const joint = g[3] > 0 && !mask.cells[i]
      if (g[3] > 0 && (joint || !p || p[3] === 0)) cells.data.set(joint ? g : [g[0], g[1], g[2], 200], i * 4)
      else if (g[3] > 0 && p) cells.data.set([(g[0] + p[0]) >> 1, (g[1] + p[1]) >> 1, (g[2] + p[2]) >> 1, 255], i * 4)
      else if (p && p[3] > 0) cells.data.set(p, i * 4)
    }
    for (const [canvas, k] of [[small.current, 1], [zoomed.current, zoom]] as const) {
      if (!canvas) continue
      canvas.width = width * k
      canvas.height = height * k
      const context = canvas.getContext('2d')
      if (!context) continue
      const one = document.createElement('canvas')
      one.width = width
      one.height = height
      one.getContext('2d')?.putImageData(cells, 0, 0)
      context.imageSmoothingEnabled = false
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.drawImage(one, 0, 0, width * k, height * k)
    }
  }, [view, fit, model, picture, showJoints, zoom])

  // ── 값 칸 ──

  const editWhy = busy ? '작업본 저장 중입니다.' : !view ? '작업본을 읽는 중입니다.' : null
  const plan = view?.plan ?? null
  const fieldProps = { disabledWhy: editWhy, onProblem: setProblem }
  const setRest = (key: string, value: number | null): MannequinFit | null => {
    if (!fit) return null
    const rest = { ...fit.rest }
    if (value === null) delete rest[key]
    else rest[key] = value
    return { ...fit, rest }
  }
  const previewRest = (key: string, value: number | null): void => {
    if (!view) return
    setPreview(value === null ? null : { ...(preview ?? view.fit), rest: { ...(preview ?? view.fit).rest, [key]: value } })
  }
  const keys = template ? poseKeys(template).filter((k) => k.part === (part?.id ?? ROOT)) : []
  const angleKeys = keys.filter((k) => k.unit === '°')
  const moveKeys = keys.filter((k) => k.unit === '키')
  const shift = part && fit ? fit.joints[part.id] ?? { x: 0, y: 0, z: 0 } : null
  const fitTo04 = (): void => {
    if (!fit || !picture) return
    const placed = fitToPicture(fit, picture)
    if (!placed) return setProblem('04 그림에 칠한 칸이 없어 맞출 수 없습니다.')
    const next = { ...fit, ...placed }
    if (!view || fitEdits(view.fit, next).length === 0) return setProblem('배율과 바닥 기준점이 이미 04 그림에 맞춰져 있습니다.')
    setProblem(null)
    commit(next)
  }
  const fitWhy = editWhy ?? (!picture ? '04 그림을 읽는 중입니다.' : null)
  const facing = fit ? Object.entries(DIRECTION_AZIMUTH).find(([, az]) => az === fit.view.azimuth)?.[0] ?? null : null

  // Fields show the saved values (a preview is what the view shows): Enter saves only a value that differs from them.
  const base = view?.fit ?? null
  const baseShift = part && base ? base.joints[part.id] ?? { x: 0, y: 0, z: 0 } : null
  const panel = !fit || !template || !base ? <p className="dim-text">작업본을 읽는 중입니다…</p> : (
    <>
      {angleKeys.length ? <div className="mq-group">
        <span className="mq-group-label">돌리기 · 4-6 범위</span>
        <div className="mq-rings" role="group" aria-label="손잡이로 돌릴 각도">
          <span className="dim-text">손잡이</span>
          {partAngles.map((a) => (
            <button key={a.name} type="button" className="ed-btn-sm" aria-pressed={a.name === ringAngle?.name}
              style={{ background: a.name === ringAngle?.name ? '#404040' : 'transparent', color: a.name === ringAngle?.name ? '#ffffff' : '#a3a3a3' }}
              onClick={() => { setRing(a.name); setMode('rotate') }}>{a.label}</button>
          ))}
        </div>
        {angleKeys.map((k) => (
          <div key={k.key} className="mq-row">
            <DragField label={k.label} value={base.rest[k.key] ?? 0} min={k.min} max={k.max} unit="°" {...fieldProps}
              onPreview={(n) => previewRest(k.key, n)} onCommit={(n) => { const next = setRest(k.key, n); if (next) commit(next) }} />
            <span className="dim-text mq-range">{rangeText(k)}</span>
          </div>
        ))}
      </div> : <p className="dim-text">{partLabel}{part ? '는 돌리지 않습니다. 몸 전체나 아래 부위를 돌립니다.' : ''}</p>}
      <div className="mq-group">
        <span className="mq-group-label">{part ? '자세에서 옮기기' : '몸 전체 옮기기'}</span>
        {moveKeys.map((k) => (
          <div key={k.key} className="mq-row">
            <DragField label={k.label} value={base.rest[k.key] ?? 0} min={k.min} max={k.max} step={0.01} unit="키" {...fieldProps}
              onPreview={(n) => previewRest(k.key, n)} onCommit={(n) => { const next = setRest(k.key, n); if (next) commit(next) }} />
            <span className="dim-text mq-range">{rangeText(k)}</span>
          </div>
        ))}
      </div>
      {part && shift && baseShift ? <div className="mq-group">
        <span className="mq-group-label">관절 위치 보정 · 그림에 맞추기</span>
        {(['x', 'y', 'z'] as const).map((axis) => (
          <div key={axis} className="mq-row">
            <DragField label={{ x: '왼쪽으로', y: '위로', z: '앞으로' }[axis]} value={baseShift[axis]} min={-JOINT_SHIFT} max={JOINT_SHIFT} step={0.005} unit="키" {...fieldProps}
              onPreview={(n) => setPreview(n === null ? null : { ...fit, joints: { ...fit.joints, [part.id]: { ...shift, [axis]: n } } })}
              onCommit={(n) => commit({ ...fit, joints: { ...fit.joints, [part.id]: { ...shift, [axis]: n } } })} />
            <span className="dim-text mq-range">±{JOINT_SHIFT} 키</span>
          </div>
        ))}
      </div> : null}
      {!part ? <>
        {plan ? <div className="mq-group" role="group" aria-label="몸 틀">
          <span className="mq-group-label">몸 틀</span>
          <p className="dim-text pm-why">{plan.name} · {plan.newer ? `몸 틀 v${plan.newer}가 있음` : '이 틀의 최신 판'}</p>
          <div className="sc-actions">
            <button type="button" className="ed-btn-sm" disabled={!!editWhy || !plan.newer} title={plan.newer ? undefined : '받을 새 판이 없습니다.'} onClick={() => planAct('takePlan')}>새 판 받기</button>
            <button type="button" className="ed-btn-sm" disabled={!!editWhy || !!plan.copyWhy} title={plan.copyWhy ?? undefined} onClick={() => planAct('copyPlan')}>이 캐릭터용 몸 틀 만들기</button>
            {onOpenBody && !plan.copyWhy ? <button type="button" className="ed-btn-sm" onClick={() => onOpenBody(plan.id)}>몸 틀 열기</button> : null}
          </div>
          <p className="dim-text pm-why">{planNote ?? (plan.copyWhy ? plan.copyWhy : '몸 틀은 라이브러리에서 고칩니다. 새 판은 「새 판 받기」를 눌러야 이 캐릭터에 들어옵니다.')}</p>
        </div> : null}
        <div className="mq-group">
          <span className="mq-group-label">체형 · 바꾸면 키 1로 다시 맞춤</span>
          {template.body.map((b) => (
            <div key={b.id} className="mq-row">
              <NumberField label={b.label} value={base.body[b.id] ?? b.value} min={b.min} max={b.max} step={0.01} {...fieldProps}
                onPreview={(n) => setPreview(n === null ? null : { ...fit, body: { ...fit.body, [b.id]: n } })}
                onCommit={(n) => commit({ ...fit, body: { ...fit.body, [b.id]: n } })} />
              <span className="dim-text mq-range">{numberText(b.min)}–{numberText(b.max)}</span>
            </div>
          ))}
        </div>
        <div className="mq-group">
          <span className="mq-group-label">04 그림을 보는 방향</span>
          <label className="sc-field"><span>바라보는 쪽</span>
            <select value={facing ?? ''} disabled={!!editWhy} onChange={(e) => commit({ ...fit, view: { ...fit.view, azimuth: DIRECTION_AZIMUTH[e.target.value] } })}>
              {facing ? null : <option value="">방위각 {numberText(fit.view.azimuth)}°</option>}
              {Object.keys(DIRECTION_AZIMUTH).map((id) => <option key={id} value={id}>{DIRECTION_WORDS[id]} ({DIRECTION_AZIMUTH[id]}°)</option>)}
            </select>
            <span />
          </label>
          <div className="mq-row">
            <DragField label="내려다보기" value={base.view.elevation} min={ELEVATION_RANGE[0]} max={ELEVATION_RANGE[1]} unit="°" {...fieldProps}
              onPreview={(n) => setPreview(n === null ? null : { ...fit, view: { ...fit.view, elevation: n } })}
              onCommit={(n) => commit({ ...fit, view: { ...fit.view, elevation: n } })} />
            <span className="dim-text mq-range">{ELEVATION_RANGE[0]}–{ELEVATION_RANGE[1]}°</span>
          </div>
          <div className="mq-row">
            <NumberField label="배율" value={base.scale} min={SCALE_RANGE[0]} max={SCALE_RANGE[1]} step={0.1} unit="칸" {...fieldProps}
              onPreview={(n) => setPreview(n === null ? null : { ...fit, scale: n })} onCommit={(n) => commit({ ...fit, scale: n })} />
            <span className="dim-text mq-range">키 1 = 칸 수</span>
          </div>
          {(['x', 'y'] as const).map((axis) => (
            <div key={axis} className="mq-row">
              <DragField label={axis === 'x' ? '바닥 기준 가로' : '바닥 기준 세로'} value={base.ground[axis]} min={Math.max(-1000, base.ground[axis] - 16)} max={Math.min(3000, base.ground[axis] + 16)} step={0.5} unit="칸" {...fieldProps}
                onPreview={(n) => setPreview(n === null ? null : { ...fit, ground: { ...fit.ground, [axis]: n } })}
                onCommit={(n) => commit({ ...fit, ground: { ...fit.ground, [axis]: n } })} />
              <span className="dim-text mq-range">−1000–3000칸 안에서 놓고 다시 끌기</span>
            </div>
          ))}
        </div>
        {view?.directionSet ? (
          <ElevationChoices fit={base} picture={picture} canvas={view.canvas} disabledWhy={fitWhy}
            defaultElevation={view.defaultElevation} onPreview={setPreview} onPick={commit} />
        ) : null}
      </> : null}
    </>
  )

  // ── 머리글, 아래 줄 ──

  const versionWords = view?.version ? `확정한 판 v${view.version}` : '확정한 판 없음'
  const confirmWhy = busy ? '작업본 저장 중입니다.' : !view || !stage ? '단계 상태를 읽는 중입니다.' :
    preview ? '고치던 값을 저장하거나 Esc로 되돌려 주세요.' :
      stage.draft?.documentHash !== view.hash ? '단계 상태를 다시 읽는 중입니다.' : stage.confirmWhy
  const confirm = (): void => {
    if (confirmWhy || !view) return
    void perform(async () => {
      const result = await window.aixelStages.confirmStage(target, view.hash)
      if (result.stage) setStage(result.stage)
      if (!result.ok) throw new Error(result.error)
      await publish()
    })
  }
  /** M11f: 「새 판 받기」 and 「이 캐릭터용 몸 틀 만들기」, each one step of the 모형 draft. */
  const planAct = (type: 'takePlan' | 'copyPlan'): void => {
    if (!view) return
    const from = view.plan.name
    void perform(async () => {
      const result = await window.aixelMannequin.act(target, { type, hash: view.hash })
      if (!result.ok) throw new Error(result.error)
      await publish(result.value)
      setPlanNote(type === 'takePlan'
        ? `${from}에서 ${result.value.plan.name}로 바꿨습니다. 확정하면 05부터 앞 단계가 바뀐 것으로 봅니다.`
        : `이 캐릭터용 몸 틀 ${result.value.plan.name}을 만들고 모형을 옮겼습니다. 「몸 틀 열기」에서 고쳐 확정한 뒤 「새 판 받기」를 누릅니다.`)
      onPlansChanged?.()
    })
  }
  const undoWhy = busy ? '저장 중입니다.' : !view?.undoId ? '되돌릴 편집이 없습니다.' : null
  const redoWhy = busy ? '저장 중입니다.' : !view?.redoId ? '다시 할 편집이 없습니다.' : null
  const moveWhy = part && part.angles.length === 0 && mode === 'rotate' ? `${part.label}는 돌리지 않습니다. 옮기기로 관절 위치를 맞춥니다.` : null
  const savePng = (k: 1 | 4): void => {
    if (!view || !fit) return
    setSaved(null)
    void perform(async () => {
      const result = await window.aixelMannequin.savePng(target, { hash: view.hash, pose: fit.rest, zoom: k, overPicture })
      if (!result.ok) throw new Error(result.error)
      setSaved(result.value ? `저장함: ${result.value}` : '저장을 그만뒀습니다.')
    })
  }
  const saveWhy = busy ? '저장 중입니다.' : !view ? '작업본을 읽는 중입니다.' : preview ? '고치던 값을 먼저 저장해 주세요.' : null

  function key(event: React.KeyboardEvent): void {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName)
    if (event.key === 'Escape' && !typing && preview) {
      setPreview(null)
      setProblem(null)
      return
    }
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' || typing) return
    event.preventDefault()
    history(event.shiftKey ? 'redo' : 'undo')
  }

  const depth = (def: PartDef): number => def.parent && template ? 1 + depth(template.parts.find((p) => p.id === def.parent) ?? { ...def, parent: null }) : 1

  return (
    <div className="app ed-app sc-app mq-app" onKeyDown={key}>
      <EditorHeader name={view?.name ?? MANNEQUIN_STAGE_LABEL} stage={MANNEQUIN_STAGE_LABEL} onBack={onBack}>
        {onStage && <button type="button" className="ed-toggle sc-head-btn" onClick={onStage}>단계 보기</button>}
        <button type="button" className="ed-btn-sm" disabled={!!fitWhy} onClick={fitTo04} aria-describedby="mq-fit-help">04에 맞추기</button>
        {stage?.state === 'confirmed' && <ModelNextActions rigged={!!view?.partRig} parts={parts} onStage={onNextStage} onMotions={onMotions} />}
        <span className="ed-state">{confirmWhy ?? `${versionWords} · 지금 작업본을 확정할 수 있습니다`}</span>
        <button type="button" className="ed-commit" disabled={confirmWhy !== null} onClick={confirm}>판 확정</button>
      </EditorHeader>
      <div className="ed-body mq-body">
        <nav className="mq-parts" aria-label="부위">
          <span className="mq-group-label">부위 · {template?.label ?? ''}</span>
          {[{ id: ROOT, label: ROOT_LABEL, level: 0 }, ...(template?.parts ?? []).map((def) => ({ id: def.id, label: def.label, level: depth(def) }))].map((row) => (
            <button key={row.id} type="button" className="mq-part" aria-pressed={row.id === selected} style={{ paddingLeft: 8 + row.level * (narrow ? 4 : 10),
              background: row.id === selected ? '#262626' : 'transparent', color: row.id === selected ? '#ffffff' : '#a3a3a3' }}
              onClick={() => { setSelected(row.id); setProblem(null) }}>
              <span>{row.label}</span>
              <span className="mq-part-state">{row.id === selected ? '고름' : ''}</span>
            </button>
          ))}
        </nav>
        <section className="mq-center">
          <div className="sc-live" ref={liveBox}>
            <canvas ref={live} className="sc-live-canvas" aria-label="3D 모형 보기"
              onPointerDown={(e) => {
                if (viewer.current?.onHandle()) return
                turn.current = { x: e.clientX, y: e.clientY, moved: false }
              }}
              onPointerMove={(e) => {
                const t = turn.current
                if (!t) return
                const dx = e.clientX - t.x
                const dy = e.clientY - t.y
                if (!t.moved && Math.abs(dx) + Math.abs(dy) < 3) return
                if (!t.moved) e.currentTarget.setPointerCapture(e.pointerId)
                turn.current = { x: e.clientX, y: e.clientY, moved: true }
                setOrbit((o) => ({ ...o, azimuth: (o.azimuth - dx * 0.5 + 360) % 360, elevation: Math.max(-80, Math.min(89, o.elevation + dy * 0.5)) }))
              }}
              onPointerUp={(e) => {
                const t = turn.current
                turn.current = null
                if (t && !t.moved) {
                  const hit = viewer.current?.pick(e.clientX, e.clientY)
                  if (hit) { setSelected(hit); setProblem(null) }
                }
              }}
              onPointerCancel={() => { turn.current = null }}
              onWheel={(e) => setOrbit((o) => ({ ...o, zoom: Math.max(0.3, Math.min(8, o.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))) }))} />
            {ringLabel && ringAngle && fit ? <span className="mq-ring-label" style={{ left: Math.max(4, Math.min(viewSize.width - 150, ringLabel.x + 18)), top: Math.max(4, Math.min(viewSize.height - 28, ringLabel.y - 26)) }}>
              {ringAngle.label} {numberText(fit.rest[`${part?.id ?? ROOT}.${ringAngle.name}`] ?? 0)}°
            </span> : null}
            <span className="sc-view-label">{partLabel} · {mode === 'rotate' ? `돌리기${ringAngle ? ` · ${ringAngle.label}` : ''}` : part ? '관절 옮기기' : '몸 옮기기'}</span>
            <span className="sc-view-note">빈 곳을 끌면 보기가 돌고, 부위를 누르면 고릅니다. 손잡이는 범위 끝에서 멈추고, Shift를 누르고 끌면 5°씩 돕니다.</span>
          </div>
          <div className="mq-overlay">
            <div className="mq-overlay-one">
              <div className="mq-box" style={{ width: view?.canvas.width ?? 64, height: view?.canvas.height ?? 64 }}>
                <canvas ref={small} className="mq-pixel" aria-label="04 그림과 모형 1배" />
              </div>
              <span className="dim-text">1배</span>
            </div>
            <div className="mq-overlay-one">
              <div className="mq-box" style={{ width: zoomBox, height: zoomBox }}>
                <canvas ref={zoomed} className="mq-pixel" aria-label={`04 그림과 모형 ${zoom}배`} />
              </div>
              <span className="dim-text">{zoom}배 · 04 그림 위에 부위 색, 관절은 검은 점</span>
            </div>
            <div className="mq-overlay-side">
              <OnOff label="관절 점" on={showJoints} set={setShowJoints} />
              <OnOff label="PNG에 04 겹치기" on={overPicture} set={setOverPicture} />
              <div className="sc-actions">
                <button type="button" className="ed-btn-sm" disabled={!!saveWhy} onClick={() => savePng(1)}>자세 PNG 저장 · 1배</button>
                <button type="button" className="ed-btn-sm" disabled={!!saveWhy} onClick={() => savePng(4)}>4배</button>
              </div>
              <p className="dim-text mq-line">{saveWhy ?? saved ?? '지금 자세를 부위 색과 관절 점으로 저장합니다.'}</p>
            </div>
          </div>
          <footer className="sc-footer">
            <span className="sc-footer-label">손잡이</span>
            {(['rotate', 'translate'] as const).map((value) => (
              <button key={value} type="button" className="ed-btn-sm" aria-pressed={mode === value} onClick={() => setMode(value)}
                style={{ background: mode === value ? '#404040' : 'transparent', color: mode === value ? '#ffffff' : '#a3a3a3' }}>
                {value === 'rotate' ? '돌리기' : '옮기기'}
              </button>
            ))}
            <span className="sc-footer-label">보기</span>
            <button type="button" className="ed-btn-sm" disabled={!fit} onClick={() => fit && setOrbit((o) => ({ ...o, azimuth: fit.view.azimuth, elevation: fit.view.elevation }))}>04 방향</button>
            <button type="button" className="ed-btn-sm" onClick={() => setOrbit((o) => ({ ...o, azimuth: 0, elevation: 0 }))}>앞</button>
            <button type="button" className="ed-btn-sm" onClick={() => setOrbit((o) => ({ ...o, azimuth: 90, elevation: 0 }))}>왼옆</button>
            <button type="button" className="ed-btn-sm" onClick={() => setOrbit((o) => ({ ...o, azimuth: 0, elevation: 89 }))}>위</button>
            <span className="sc-footer-why">{moveWhy ?? ''}</span>
          </footer>
          <footer className="sc-footer">
            <button className="ed-btn-sm" type="button" disabled={!!undoWhy} onClick={() => history('undo')}>되돌리기</button>
            <button className="ed-btn-sm" type="button" disabled={!!redoWhy} onClick={() => history('redo')}>다시 하기</button>
            <span className="mq-history">{undoWhy ?? `마지막 편집: ${view?.lastEdit?.reason ?? '없음'}`}{redoWhy && redoWhy !== undoWhy ? ` · ${redoWhy}` : ''}</span>
          </footer>
          <div className="sc-status" aria-live="polite">
            <span>{error || (busy ? '작업본 저장 중…' : preview ? '고친 값을 미리 보는 중 · 놓거나 Enter면 저장, Esc는 되돌림' : '작업본')}</span>
          </div>
        </section>
        <aside className="ed-side">
          <p id="mq-fit-help" className="dim-text mq-fit-help">{note ? <strong>{note} </strong> : null}{fitWhy ? `04에 맞추기 · ${fitWhy}` : '04에 맞추기는 배율과 바닥 줄을 04 그림의 칠한 칸에, 가로를 발 가운데에 맞춥니다.'}</p>
          <section className="ed-side-sec mq-props">
            <h2>{partLabel}</h2>
            <div className="mq-fields">{panel}</div>
            <p className="dim-text sc-line mq-problem">{problem ?? editWhy ?? ''}</p>
          </section>
          <section className="ed-side-sec ed-side-grow">
            <div className="ed-side-head"><h2>검사</h2><span className="dim-text">{view ? `막음 ${view.checks.filter((c) => c.level === 'block' && !c.ok).length} · 저장한 값 기준` : '읽는 중'}</span></div>
            <div className="sc-checks">
              {view?.checks.map((check) => (
                <p key={check.id} className="mq-check">
                  <span className="sc-check-level">{check.level === 'block' ? check.ok ? '통과' : '막음' : '알림'}</span> {check.label} · {check.text}
                </p>
              )) ?? <p className="dim-text">검사를 읽는 중입니다…</p>}
            </div>
          </section>
        </aside>
      </div>
    </div>
  )
}

/** Where the handle goes: for rotate, the chosen angle's own frame with only its ring; for move, the part's frame. */
function gizmoFor(fit: MannequinFit, model: PosedModel, selected: string, mode: 'rotate' | 'translate', busy: boolean, ring: string | null) {
  if (busy) return null
  const def = selected === ROOT ? null : model.template.parts.find((p) => p.id === selected) ?? null
  const angle = (def ? def.angles : rootAngles()).find((a) => a.name === ring)
  if (mode === 'rotate') {
    if (!angle) return null
    const world = angleFrame(fit, model, fit.rest, def?.id ?? null, angle.name)
    return { mode, world, axes: { x: angle.axis === 'x', y: angle.axis === 'y', z: angle.axis === 'z' } }
  }
  const world = def ? model.world.get(def.id) ?? null : parentFrame(fit, model, fit.rest, null)
  if (!world) return null
  return { mode, world, axes: { x: true, y: true, z: true } }
}
