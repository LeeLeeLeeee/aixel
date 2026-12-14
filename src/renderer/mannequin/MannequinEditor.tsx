import { shortcutKey } from '../common/shortcutKey'
import { modeHelp } from './modeHelp'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Matrix4, Vector3, type Object3D } from 'three'
import { bodyPlanFor, readBodyPlan, registerBodyPlans } from '../../shared/bodyPlan'
import type { EditorTarget } from '../../shared/editor'
import {
  DIRECTION_AZIMUTH, JOINT_SHIFT, MANNEQUIN_STAGE, MANNEQUIN_STAGE_LABEL, ROOT_LABEL, SCALE_RANGE,
  numberText, poseKeys, rootAngles, type MannequinFit, type PartDef
} from '../../shared/mannequin'
import { bodyPercent, bodySteps, clampShift, editWords, fitEdits, opaqueBox, partMove, ringValue, rootMove } from '../../shared/mannequinHandles'
import { placeOnPicture } from '../../shared/placeOnPicture'
import { angleFrame, guideRgba, jointPosition, parentFrame, partMask, posedModel, projectJoints, screenBounds, type PosedModel } from '../../shared/mannequinModel'
import type { MannequinEditorView } from '../../shared/mannequinEditor'
import { RIG_STAGES } from '../../shared/rig'
import { checkStateWord, type StageView } from '../../shared/stages'
import { EditorHeader } from '../editor/Editor'
import type { MethodEditorProps } from '../editor/methodEditors'
import { OnOff } from '../scene/SceneFields'
import { useFocusCount } from '../useFocus'
import type { Orbit, RingTurn } from './mannequinView'
import { DIRECTION_WORDS, MannequinViewport, ROOT, drawScaled, message, useMannequinViewport } from './MannequinViewport'
import { ModelNextActions, PoseTaskLink } from './ModelNextActions'
import { ElevationChoices } from './ElevationChoices'
import { StepChips, type Step } from '../common/StepChips'
import { OpacityControl } from '../common/OpacityControl'
import { ReadRow, heightText, rangeWords } from './ReadRow'
import { MoreMenu } from './MoreMenu'
import '../editor/editor.css'
import '../scene/sceneEditor.css'
import './mannequinEditor.css'
import { wordJosa, wordRo } from '../../shared/korean'

/** 돌리기 (one ring), 옮기기 (the body, or a part's joint place), 자세 옮기기 (a part's own small move in the pose). */
type HandleMode = 'rotate' | 'translate' | 'nudge'
/** M15a: the 내려다보기 steps when the character has no 방향 그림 choices. */
const ELEVATION_STEPS: Step<number>[] = [0, 20, 30, 40, 50].map((n) => ({ text: `${n}°`, value: n }))
/** The zoomed overlay box keeps this size whatever the canvas size (smaller in a narrow window): nothing around it moves. */
// 2판 2-15: large enough for a 64-cell picture (and its 8-cell rim) at 4 times.
const ZOOM_BOX = 320
const ZOOM_BOX_NARROW = 160
const NARROW = '(max-width: 1279px)'
/** M29: cells drawn round the canvas in the overlay, dimmed, so a model past the edge shows where it went. */
const outsideCells = (canvas: { width: number; height: number }): number => Math.max(4, Math.ceil(Math.max(canvas.width, canvas.height) / 8))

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

/** The wheel or arrow-key value that was not saved, in words: the size and the ground point with their numbers. */
function unsavedWords(saved: MannequinFit, next: MannequinFit): string {
  const words: string[] = []
  if (next.scale !== saved.scale) words.push(`크기 몸 높이 1 = ${numberText(next.scale)}칸`)
  if (next.ground.x !== saved.ground.x || next.ground.y !== saved.ground.y) words.push(`바닥 기준점 ${numberText(next.ground.x)}, ${numberText(next.ground.y)}칸`)
  return words.join(', ') || editWords(saved, fitEdits(saved, next))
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

export function MannequinEditor({ target: given, onBack, onStage, onNextStage, onMotions, onOpenBody, onPlansChanged, note, onTask, onPoseTask }: MethodEditorProps & {
  onNextStage: (stageId: string) => void; onMotions: () => void
  /** M11f: open a library body plan (the character's own copy), and read the library's plans again after one is made. */
  onOpenBody?: (id: string) => void; onPlansChanged?: () => void
  /** M11d-2 (design v4 6-4): why the editor opened by itself after 04 (the fitting check did not pass). */
  note?: string | null
  /**
   * W74 C2 (계획 3.4 1): opened from 자세 확인. Every edit is already saved in the 모형 draft; the head goes back to the
   * task, which confirms 모형, 관절 and 부위 together, so this model is not confirmed alone here.
   */
  onTask?: () => void
  /** 리뷰 6: opened any other way, the 자세 확인 task screen (shown when the draft is the task's to confirm). */
  onPoseTask?: () => void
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
  const [mode, setMode] = useState<HandleMode>('rotate')
  /** The angle the rotate ring turns (one ring per angle); null means the part's first angle. */
  const [ring, setRing] = useState<string | null>(null)
  const [orbit, setOrbit] = useState<Orbit>({ azimuth: 315, elevation: 15, zoom: 1 })
  const orbitTarget = useRef<typeof target | null>(null)
  const [overPicture, setOverPicture] = useState(true)
  const [guideOpacity, setGuideOpacity] = useState(50)
  const [showJoints, setShowJoints] = useState(true)
  const [saved, setSaved] = useState<string | null>(null)
  const [planNote, setPlanNote] = useState<string | null>(null)
  const [picture, setPicture] = useState<ImageData | null>(null)
  const small = useRef<HTMLCanvasElement>(null)
  const zoomed = useRef<HTMLCanvasElement>(null)
  const smallPicture = useRef<HTMLCanvasElement>(null)
  const zoomedPicture = useRef<HTMLCanvasElement>(null)
  const dragStart = useRef<DragStart | null>(null)
  const latest = useRef<MannequinFit | null>(null)
  /** The wheel's scale not saved yet: saved once the wheel rests, or with the next edit, whichever comes first. */
  const wheelFit = useRef<MannequinFit | null>(null)
  const wheelTimer = useRef(0)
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
    if (orbitTarget.current !== target) {
      orbitTarget.current = target
      setOrbit({ ...answer.value.fit.view, zoom: 1 })
    }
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
  // W74 (계획 2.1): looking a stage up does not make or start its draft; the editor's own store holds the 모형 draft.
  useEffect(() => {
    if (!seenHash) return
    let active = true
    void window.aixelStages.readStage(target).then((result) => {
      if (active && result.ok) setStage(result.stage)
    })
    return () => { active = false }
  }, [target, seenHash])
  useEffect(() => {
    let active = true
    void window.aixelStages.readStage({ ...target, stageId: RIG_STAGES[1] }).then((result) => {
      if (active) setParts(result.ok ? result.stage : undefined)
    })
    return () => { active = false }
  }, [target, focus])

  // The 04 picture as cells, for the overlay and 「손질 그림에 맞추기」.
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

  /** Runs one save; answers the error it showed, or null when it went through. */
  const perform = useCallback(async (work: () => Promise<void>): Promise<string | null> => {
    if (busyRef.current) return null
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await work()
      return null
    } catch (e) {
      setError(message(e))
      return message(e)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [])

  /** Saves the difference between the saved fit and `next` as one edit (one undo step). */
  const commit = useCallback((next: MannequinFit): Promise<string | null> => {
    if (!view) return Promise.resolve(null)
    // Every edit is built on the wheel's unsaved scale (see `base`), so it saves that too.
    window.clearTimeout(wheelTimer.current)
    wheelFit.current = null
    const edits = fitEdits(view.fit, next)
    if (!edits.length) {
      setPreview(null)
      return Promise.resolve(null)
    }
    return perform(async () => {
      const result = await window.aixelMannequin.act(target, { type: 'edit', hash: view.hash, reason: editWords(view.fit, edits), edits })
      setPreview(null)
      if (!result.ok) throw new Error(result.error)
      await publish(result.value)
    })
  }, [view, target, perform, publish])
  const commitRef = useRef(commit)
  commitRef.current = commit

  /** Throws away the wheel or arrow-key value not saved yet (Esc, or 되돌리기 before it is saved). */
  const dropPending = (): void => {
    window.clearTimeout(wheelTimer.current)
    wheelFit.current = null
    setPreview(null)
    setProblem(null)
  }
  /** Saves the value not saved yet before leaving the screen, then leaves; a refused save keeps the editor open and says what was not saved. */
  const leave = (go: () => void) => (): void => {
    const last = wheelFit.current
    if (!last || !view) return go()
    const unsaved = unsavedWords(view.fit, last)
    void commit(last).then((failed) => {
      if (failed === null) return go()
      setError(`저장하지 못해 이 화면에 남았습니다 · 저장 못 한 값: ${unsaved} · ${failed}`)
      void publish().catch((e: unknown) => setError(message(e)))
    })
  }

  const history = (type: 'undo' | 'redo'): void => {
    // A value not saved yet is the newest change: 되돌리기 drops it and keeps the saved edits before it.
    if (type === 'undo' && wheelFit.current) return dropPending()
    const id = type === 'undo' ? view?.undoId : view?.redoId
    if (!view || !id) return
    window.clearTimeout(wheelTimer.current)
    wheelFit.current = null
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
      // The current fit's other values stay (the 동작 editor builds on the drag's start pose instead).
      const { rest, stopped } = rootMove(now.rest, start.fit.rest, moved.clone().sub(start.standIn))
      setPreview({ ...now, rest })
      setProblem(stopped ? `${stopped} · 끝에서 멈췄습니다` : null)
      return
    }
    if (modeRef.current === 'nudge') {
      // 자세 옮기기: the part's own small move in its parent's frame (+x outward on both sides), within its range.
      const delta = moved.clone().sub(start.standIn).applyMatrix4(new Matrix4().extractRotation(start.parent).invert())
      const { rest, stopped } = partMove(now.rest, start.fit.rest, def, delta)
      setPreview({ ...now, rest })
      setProblem(stopped ? `${stopped} · 끝에서 멈췄습니다` : null)
      return
    }
    const at = new Vector3().setFromMatrixPosition(local)
    const before = start.fit.joints[def.id] ?? { x: 0, y: 0, z: 0 }
    const { shift, stopped } = clampShift({ x: before.x + at.x - start.at.x, y: before.y + at.y - start.at.y, z: before.z + at.z - start.at.z })
    setPreview({ ...now, joints: { ...now.joints, [def.id]: shift } })
    setProblem(stopped ? `${def.label} 관절 위치 보정은 몸 높이의 ±${JOINT_SHIFT}배 안입니다 · 끝에서 멈췄습니다` : null)
  }, [])

  const viewport = useMannequinViewport({
    dragStart: () => {
      const now = latest.current
      if (!now) return
      window.clearTimeout(wheelTimer.current)
      const id = selectedRef.current === ROOT ? null : selectedRef.current
      const posed = posedModel(now)
      const parent = parentFrame(now, posed, now.rest, id)
      const def = id ? posed.template.parts.find((p) => p.id === id) : undefined
      const geometry = id ? posed.parts.find((p) => p.id === id) : undefined
      const at = def && geometry ? jointPosition(def, geometry, now.rest, now.joints) : new Vector3()
      const standIn = new Vector3().setFromMatrixPosition(def && geometry ? posed.world.get(def.id) ?? new Matrix4() : parent)
      dragStart.current = { fit: now, parent, at, standIn }
    },
    drag: onDrag,
    dragEnd: () => {
      dragStart.current = null
      const now = latest.current
      if (now) commitRef.current(now)
    }
  })
  const { viewer, viewSize } = viewport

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

  const margin = view ? outsideCells(view.canvas) : 0
  const drawn = { width: (view?.canvas.width ?? 64) + 2 * margin, height: (view?.canvas.height ?? 64) + 2 * margin }
  const zoom = view ? Math.max(1, Math.min(4, Math.floor(zoomBox / Math.max(drawn.width, drawn.height)))) : 4
  useEffect(() => {
    if (!view || !fit || !model) return
    const { width, height } = view.canvas
    const m = outsideCells(view.canvas)
    const [w, h] = [width + 2 * m, height + 2 * m]
    // The model alone, over the canvas and a band round it. Where the model lies in the band it is dimmed;
    // the band itself is darkened here only with no picture (the picture canvas darkens it otherwise).
    const shifted = { ...fit, ground: { x: fit.ground.x + m, y: fit.ground.y + m } }
    const mask = partMask(shifted, model, w, h)
    const guide = guideRgba(mask, showJoints ? projectJoints(shifted, model) : null)
    const cells = new ImageData(w, h)
    cells.data.set(guide)
    for (let i = 0; i < w * h; i++) {
      const [x, y] = [(i % w) - m, Math.floor(i / w) - m]
      if (x >= 0 && y >= 0 && x < width && y < height) continue
      const g = guide.subarray(i * 4, i * 4 + 4)
      if (g[3] > 0) cells.data[i * 4 + 3] = 110
      else if (!picture) cells.data.set([0, 0, 0, 110], i * 4)
    }
    drawScaled(cells, [[small.current, 1], [zoomed.current, zoom]])
  }, [view, fit, model, picture, showJoints, zoom])
  useEffect(() => {
    if (!picture || !view) return
    // The picture on the same padded grid as the model, with the band round the canvas darkened.
    const { width, height } = view.canvas
    const m = outsideCells(view.canvas)
    const [w, h] = [width + 2 * m, height + 2 * m]
    const cells = new ImageData(w, h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const [px, py] = [x - m, y - m]
      if (px < 0 || py < 0 || px >= width || py >= height) cells.data.set([0, 0, 0, 110], (y * w + x) * 4)
      else if (px < picture.width && py < picture.height) cells.data.set(picture.data.subarray((py * picture.width + px) * 4, (py * picture.width + px) * 4 + 4), (y * w + x) * 4)
    }
    drawScaled(cells, [[smallPicture.current, 1], [zoomedPicture.current, zoom]])
  }, [picture, view, zoom])
  const overlayOpacity = picture ? guideOpacity / 100 : 1

  // ── M15a: 배율과 바닥 기준점은 큰 그림 위에서 끕니다 ──

  const handleBox = useRef<HTMLDivElement>(null)
  const pull = useRef<{ kind: 'ground' | 'scale'; start: MannequinFit; at: { x: number; y: number }; height: number } | null>(null)
  const top = fit && model ? screenBounds(fit, model).top : null
  const cellAt = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const box = handleBox.current?.getBoundingClientRect()
    if (!box || !view || !box.width || !box.height) return null
    return { x: ((clientX - box.left) / box.width) * drawn.width - margin, y: ((clientY - box.top) / box.height) * drawn.height - margin }
  }
  /** The scale that puts the model's top at `height` cells over the ground, kept in range and said when it stops. */
  const scaleTo = (start: MannequinFit, from: number, height: number): MannequinFit => {
    const raw = from > 0 ? start.scale * (Math.max(0, height) / from) : start.scale
    const scale = Math.round(Math.min(SCALE_RANGE[1], Math.max(SCALE_RANGE[0], raw)) * 1000) / 1000
    setProblem(raw < SCALE_RANGE[0] || raw > SCALE_RANGE[1] ? `크기는 몸 높이 1 = ${SCALE_RANGE[0]}–${SCALE_RANGE[1]}칸에서 멈춥니다 · 끝에서 멈췄습니다` : null)
    return { ...start, scale }
  }
  const startPull = (kind: 'ground' | 'scale', event: React.PointerEvent<HTMLElement>): void => {
    const at = cellAt(event.clientX, event.clientY)
    if (editWhy || !base || !model || top === null || !at) return
    event.preventDefault()
    // A dragged handle keeps the focus, so the arrow keys go on from it.
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    // The drag starts from the wheel's unsaved scale and saves it with the drag, as one edit.
    window.clearTimeout(wheelTimer.current)
    pull.current = { kind, start: base, at, height: base.ground.y - top }
  }
  const movePull = (event: React.PointerEvent<HTMLElement>): void => {
    const p = pull.current
    const at = cellAt(event.clientX, event.clientY)
    if (!p || !at) return
    // Both handles stop on half cells, so one drag lands where it was let go.
    const half = (n: number): number => Math.round(n * 2) / 2
    // The model's top follows the pointer by the distance dragged, from wherever the handle was grabbed.
    if (p.kind === 'scale') return setPreview(scaleTo(p.start, p.height, p.height - half(at.y - p.at.y)))
    setPreview({ ...p.start, ground: groundTo({ x: p.start.ground.x + half(at.x - p.at.x), y: p.start.ground.y + half(at.y - p.at.y) }) })
  }
  const groundTo = (raw: { x: number; y: number }): { x: number; y: number } => {
    const ground = { x: Math.min(3000, Math.max(-1000, raw.x)), y: Math.min(3000, Math.max(-1000, raw.y)) }
    setProblem(ground.x !== raw.x || ground.y !== raw.y ? '바닥 기준점은 −1000–3000칸 안에서 멈춥니다 · 끝에서 멈췄습니다' : null)
    return ground
  }
  const endPull = (): void => {
    if (!pull.current) return
    pull.current = null
    const now = latest.current
    if (now) void commit(now)
  }
  /** Saves the value not saved yet once the wheel or the arrow keys have rested a moment. */
  const saveSoon = (): void => {
    window.clearTimeout(wheelTimer.current)
    wheelTimer.current = window.setTimeout(() => {
      const last = wheelFit.current
      if (last) void commit(last)
    }, 450)
  }
  /**
   * A run of wheel turns or arrow keys is one edit: it is kept apart from hover previews and saved once they rest.
   * An arrow key held down repeats without a keyup, so its wait starts on the keyup (`keyRest`), not here.
   */
  const nudge = (next: MannequinFit, rest: boolean): void => {
    wheelFit.current = next
    setPreview(next)
    window.clearTimeout(wheelTimer.current)
    if (rest) saveSoon()
  }
  const wheelScale = (event: React.WheelEvent): void => {
    if (editWhy || !base || !model || top === null || pull.current) return
    nudge(scaleTo(base, 1, event.deltaY < 0 ? 1.05 : 1 / 1.05), true)
  }
  /** U6: a focused handle moves with the arrow keys: ↕ by the wheel's step, the ground point by half a cell (Shift 5 cells). */
  const keyHandle = (kind: 'ground' | 'scale', event: React.KeyboardEvent): void => {
    const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
    if (kind === 'scale' ? !dy : !dx && !dy) return
    event.preventDefault()
    if (editWhy || !base || !model || top === null || pull.current) return
    if (kind === 'scale') return nudge(scaleTo(base, 1, dy < 0 ? 1.05 : 1 / 1.05), false)
    const step = event.shiftKey ? 5 : 0.5
    nudge({ ...base, ground: groundTo({ x: base.ground.x + dx * step, y: base.ground.y + dy * step }) }, false)
  }
  const keyRest = (event: React.KeyboardEvent): void => {
    if (event.key.startsWith('Arrow') && wheelFit.current) saveSoon()
  }
  // Leaving by a way other than this screen's buttons still saves the value not saved yet.
  useEffect(() => () => {
    window.clearTimeout(wheelTimer.current)
    const last = wheelFit.current
    if (last) void commitRef.current(last)
  }, [])

  // ── 값 칸 ──

  const editWhy = busy ? '작업본 저장 중입니다.' : !view ? '작업본을 읽는 중입니다.' : null
  const plan = view?.plan ?? null
  const keys = template ? poseKeys(template).filter((k) => k.part === (part?.id ?? ROOT)) : []
  const angleKeys = keys.filter((k) => k.unit === '°')
  const moveKeys = keys.filter((k) => k.unit === '키')
  const shift = part && fit ? fit.joints[part.id] ?? { x: 0, y: 0, z: 0 } : null
  const fitTo04 = (): void => {
    if (!fit || !picture) return
    // M50: the same 자리 맞춤 the stage's first draft uses, so right after opening it finds nothing to change.
    if (!opaqueBox(picture)) return setProblem('손질 그림에 칠한 칸이 없어 맞출 수 없습니다.')
    const placed = placeOnPicture(fit, picture)
    const next = { ...fit, ...placed }
    if (!view || fitEdits(view.fit, next).length === 0) return setProblem('크기와 바닥 기준점이 이미 손질 그림에 맞춰져 있습니다.')
    setProblem(null)
    commit(next)
  }
  const fitWhy = editWhy ?? (!picture ? '손질 그림을 읽는 중입니다.' : null)
  const facing = fit ? Object.entries(DIRECTION_AZIMUTH).find(([, az]) => az === fit.view.azimuth)?.[0] ?? null : null

  // Fields show the saved values (a preview is what the view shows): Enter saves only a value that differs from them.
  // Edits start from the saved fit, or from the wheel's scale while it waits to be saved.
  const base = wheelFit.current ?? view?.fit ?? null
  /** A hover preview; leaving goes back to the wheel's unsaved scale, if any. */
  const hover = (next: MannequinFit | null): void => setPreview(next ?? wheelFit.current)
  const panel = !fit || !template || !base ? <p className="dim-text">작업본을 읽는 중입니다…</p> : (
    <>
      {!part ? <>
        <details className="mq-section">
          <summary>체형</summary>
          <div className="mq-group">
            <span className="mq-group-label">바꿔도 모형의 전체 키는 그대로이고, 다른 곳이 그만큼 줄거나 늘어납니다</span>
            {template.body.map((b) => {
              const now = base.body[b.id] ?? b.value
              const steps = bodySteps(b)
              return (
                <StepChips key={b.id} label={b.label} steps={steps} value={now} disabledWhy={editWhy} stacked original
                  format={(n) => bodyPercent(b, n)}
                  onPreview={(n) => hover(n === null ? null : { ...base, body: { ...base.body, [b.id]: n } })}
                  onPick={(n) => {
                    if (n === now) return
                    void commit({ ...base, body: { ...base.body, [b.id]: n } }).then((failed) => {
                      if (!failed) setProblem('그림과 어긋나면 「손질 그림에 맞추기」를 누릅니다.')
                    })
                  }} />
              )
            })}
          </div>
        </details>
        <details className="mq-section">
          <summary>손질 그림을 보는 방향</summary>
          <div className="mq-group">
            <label className="sc-field"><span>바라보는 쪽</span>
              <select value={facing ?? ''} disabled={!!editWhy} onChange={(e) => commit({ ...fit, view: { ...fit.view, azimuth: DIRECTION_AZIMUTH[e.target.value] } })}>
                {facing ? null : <option value="">방위각 {numberText(fit.view.azimuth)}°</option>}
                {Object.keys(DIRECTION_AZIMUTH).map((id) => <option key={id} value={id}>{DIRECTION_WORDS[id]} ({DIRECTION_AZIMUTH[id]}°)</option>)}
              </select>
              <span />
            </label>
            {view?.directionSet ? null : (
              <StepChips label="내려다보기" steps={ELEVATION_STEPS} value={base.view.elevation} disabledWhy={editWhy} stacked original
                format={(n) => `${numberText(n)}°`}
                onPreview={(n) => hover(n === null ? null : { ...base, view: { ...base.view, elevation: n } })}
                onPick={(n) => commit({ ...base, view: { ...base.view, elevation: n } })} />
            )}
          </div>
          {view?.directionSet ? (
            <ElevationChoices fit={base} picture={picture} canvas={view.canvas} disabledWhy={fitWhy}
              defaultElevation={view.defaultElevation} onPreview={hover} onPick={commit} />
          ) : null}
        </details>
      </> : null}
      {angleKeys.length ? <div className="mq-group">
        <span className="mq-group-label">돌리기 · 3D 보기의 고리를 끌어 돌립니다</span>
        <div className="mq-rings" role="group" aria-label="고리로 돌릴 축">
          <span className="dim-text">도는 축</span>
          {partAngles.map((a) => (
            <button key={a.name} type="button" className="ed-btn-sm" aria-pressed={mode === 'rotate' && a.name === ringAngle?.name}
              style={{ background: mode === 'rotate' && a.name === ringAngle?.name ? '#404040' : 'transparent', color: mode === 'rotate' && a.name === ringAngle?.name ? '#ffffff' : '#a3a3a3' }}
              onClick={() => { setRing(a.name); setMode('rotate') }}>{a.label}</button>
          ))}
        </div>
        {angleKeys.map((k) => <ReadRow key={k.key} label={k.label} value={`${numberText(fit.rest[k.key] ?? 0)}°`} range={rangeWords(k)} />)}
      </div> : <p className="dim-text">{partLabel}{part ? '는 돌리지 않습니다. 몸 전체나 아래 부위를 돌립니다.' : ''}</p>}
      <div className="mq-group">
        <span className="mq-group-label">{part ? '자세에서 옮기기 · 아래 줄 조작 「자세 옮기기」로 끕니다' : '몸 전체 옮기기 · 아래 줄 조작 「옮기기」로 끕니다'}</span>
        {moveKeys.map((k) => <ReadRow key={k.key} label={k.label} value={heightText(fit.rest[k.key] ?? 0)} range={rangeWords(k)} />)}
      </div>
      {part && shift ? <div className="mq-group">
        <span className="mq-group-label">관절 위치 보정 · 아래 줄 조작 「관절 자리 옮기기」로 그림에 맞춥니다</span>
        {(['x', 'y', 'z'] as const).map((axis) => (
          <ReadRow key={axis} label={{ x: '왼쪽으로', y: '위로', z: '앞으로' }[axis]} value={heightText(shift[axis])} range={`±${JOINT_SHIFT}배`} />
        ))}
      </div> : null}
      {!part ? <>
        <div className="mq-group">
          <ReadRow label="크기" value={`몸 높이 1 = ${numberText(fit.scale)}칸`} range="큰 그림의 ↕" />
          <ReadRow label="바닥 기준점" value={`${numberText(fit.ground.x)}, ${numberText(fit.ground.y)}칸`} range="큰 그림의 십자" />
        </div>
        {plan ? <div className="mq-group" role="group" aria-label="몸 틀">
          <span className="mq-group-label">몸 틀</span>
          <p className="dim-text pm-why">{plan.name} · {plan.newer ? `몸 틀 ${plan.newer}판이 있음 · 「더 보기」에서 받습니다` : '이 틀의 최신 판'}</p>
        </div> : null}
      </> : null}
    </>
  )

  // ── 머리글, 아래 줄 ──

  const versionWords = view?.version ? `확정한 ${view.version}판` : '확정한 판 없음'
  const confirmWhy = busy ? '작업본 저장 중입니다.' : !view || !stage ? '단계 상태를 읽는 중입니다.' :
    preview ? '고치던 값을 저장하거나 Esc로 되돌려 주세요.' :
      stage.draft?.documentHash !== view.hash ? '단계 상태를 다시 읽는 중입니다.' : stage.confirmWhy
  // Going back to the task waits for a drag or a typed value to be saved (or dropped with Esc), like 판 확정.
  const taskWhy = busy ? '작업본 저장 중입니다.' : !view ? '작업본을 읽는 중입니다.' : preview ? '고치던 값을 저장하거나 Esc로 되돌려 주세요.' : null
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
        ? `${from}에서 ${result.value.plan.name}${wordRo(result.value.plan.name)} 바꿨습니다. 확정하면 관절 단계부터 앞 단계가 바뀐 것으로 봅니다.`
        : `이 캐릭터용 몸 틀 ${result.value.plan.name}${wordJosa(result.value.plan.name, '을', '를')} 만들고 모형을 옮겼습니다. 「몸 틀 열기」에서 고쳐 확정한 뒤 「새 판 받기」를 누릅니다.`)
      onPlansChanged?.()
    })
  }
  const undoWhy = busy ? '저장 중입니다.' : !view?.undoId && !wheelFit.current ? '되돌릴 편집이 없습니다.' : null
  const redoWhy = busy ? '저장 중입니다.' : !view?.redoId ? '다시 할 편집이 없습니다.' : null
  const moveWhy = part && part.angles.length === 0 && mode === 'rotate' ? `${part.label}${wordJosa(part.label, '은', '는')} 돌리지 않습니다. 「관절 자리 옮기기」로 맞춥니다.`
    : !part && mode === 'nudge' ? '자세 옮기기는 부위를 고르면 씁니다. 몸 전체는 「옮기기」로 옮깁니다.' : null
  const modeWords = modeHelp(mode, !!part)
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
    if (event.key === 'Escape' && !typing && preview) return dropPending()
    if (!(event.ctrlKey || event.metaKey) || shortcutKey(event) !== 'z' || typing) return
    event.preventDefault()
    history(event.shiftKey ? 'redo' : 'undo')
  }

  const depth = (def: PartDef): number => def.parent && template ? 1 + depth(template.parts.find((p) => p.id === def.parent) ?? { ...def, parent: null }) : 1

  return (
    <div className="app ed-app sc-app mq-app" onKeyDown={key}>
      <EditorHeader name={view?.name ?? MANNEQUIN_STAGE_LABEL} stage={MANNEQUIN_STAGE_LABEL} title="모형 맞추기" onBack={leave(onBack)}>
        {onStage && <button type="button" className="ed-toggle sc-head-btn" onClick={leave(onStage)}>단계 화면으로</button>}
        <button type="button" className="ed-btn-sm" disabled={!!fitWhy} onClick={fitTo04} aria-describedby="mq-fit-help">손질 그림에 맞추기</button>
        <MoreMenu>
          <section className="mq-more-sec">
            <span className="mq-group-label">보기</span>
            <div className="sc-actions">
              <OnOff label="관절 점" on={showJoints} set={setShowJoints} />
            </div>
          </section>
          <section className="mq-more-sec">
            <span className="mq-group-label">자세 PNG 저장</span>
            <div className="sc-actions">
              <OnOff label="손질 그림 겹치기" on={overPicture} set={setOverPicture} />
              <button type="button" className="ed-btn-sm" disabled={!!saveWhy} onClick={() => savePng(1)}>자세 PNG 저장 · 1배</button>
              <button type="button" className="ed-btn-sm" disabled={!!saveWhy} onClick={() => savePng(4)}>4배</button>
            </div>
            <p className="dim-text mq-line">{saveWhy ?? saved ?? '지금 자세를 부위 색과 관절 점으로 저장합니다.'}</p>
          </section>
          {plan ? <section className="mq-more-sec" role="group" aria-label="몸 틀 바꾸기">
            <span className="mq-group-label">몸 틀 · {plan.name} · {plan.newer ? `몸 틀 ${plan.newer}판이 있음` : '이 틀의 최신 판'}</span>
            <div className="sc-actions">
              <button type="button" className="ed-btn-sm" disabled={!!editWhy || !plan.newer} title={plan.newer ? undefined : '받을 새 판이 없습니다.'} onClick={() => planAct('takePlan')}>새 판 받기</button>
              <button type="button" className="ed-btn-sm" disabled={!!editWhy || !!plan.copyWhy} title={plan.copyWhy ?? undefined} onClick={() => planAct('copyPlan')}>이 캐릭터용 몸 틀 만들기</button>
              {onOpenBody && !plan.copyWhy ? <button type="button" className="ed-btn-sm" onClick={leave(() => onOpenBody(plan.id))}>몸 틀 열기</button> : null}
            </div>
            <p className="dim-text pm-why">{planNote ?? (plan.copyWhy ? plan.copyWhy : '몸 틀은 라이브러리에서 고칩니다. 새 판은 「새 판 받기」를 눌러야 이 캐릭터에 들어옵니다.')}</p>
          </section> : null}
        </MoreMenu>
        {onTask ? <>
          <span className="ed-state">{taskWhy ?? '고친 값은 작업본에 저장했습니다 · 확정은 자세 확인에서 한 번에 합니다'}</span>
          <button type="button" className="ed-commit" disabled={taskWhy !== null} onClick={leave(onTask)}>자세 확인으로 돌아가기</button>
        </> : <>
          {stage?.state === 'confirmed' && <ModelNextActions rigged={!!view?.partRig} parts={parts} onStage={(id) => leave(() => onNextStage(id))()} onMotions={leave(onMotions)} />}
          <span className="ed-state">{confirmWhy ?? `${versionWords} · 지금 작업본을 확정할 수 있습니다`}</span>
          <button type="button" className="ed-commit" disabled={confirmWhy !== null} onClick={confirm}>판 확정</button>
          <PoseTaskLink confirmWhy={stage?.confirmWhy} onPoseTask={onPoseTask ? leave(onPoseTask) : undefined} />
        </>}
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
          <MannequinViewport viewport={viewport} setOrbit={setOrbit} onPick={(hit) => { setSelected(hit); setProblem(null) }}
            ring={ringLabel && ringAngle && fit ? { at: ringLabel, text: `${ringAngle.label} ${numberText(fit.rest[`${part?.id ?? ROOT}.${ringAngle.name}`] ?? 0)}°` } : null}
            label={`${partLabel} · ${mode === 'rotate' ? `돌리기${ringAngle ? ` · ${ringAngle.label}` : ''}` : mode === 'nudge' ? '자세 옮기기' : part ? '관절 옮기기' : '몸 옮기기'}`}
            note="빈 곳을 끌면 보기가 돌고, 부위를 누르면 고릅니다. 고리와 화살표는 범위 끝에서 멈추고, Shift를 누르고 끌면 5°씩 돕니다." />
          <div className="mq-overlay">
            <div className="mq-overlay-one">
              <div className="mq-box" style={{ width: drawn.width, height: drawn.height }}>
                <div className="mq-image-stack">
                  <canvas ref={smallPicture} hidden={!picture} className="mq-pixel" aria-hidden="true" />
                  <canvas ref={small} className="mq-pixel" style={{ opacity: overlayOpacity }} aria-label="손질 그림과 모형 1배" />
                </div>
              </div>
              <span className="dim-text">1배</span>
            </div>
            <div className="mq-overlay-one">
              <div className="mq-box" style={{ width: zoomBox, height: zoomBox }} onWheel={wheelScale}>
                <div ref={handleBox} className="mq-handles" style={{ width: drawn.width * zoom, height: drawn.height * zoom }}>
                  <canvas ref={zoomedPicture} hidden={!picture} className="mq-pixel" aria-hidden="true" />
                  <canvas ref={zoomed} className="mq-pixel mq-guide" style={{ opacity: overlayOpacity }} aria-label={`손질 그림과 모형 ${zoom}배`} />
                  {fit && top !== null && view ? <>
                    <button type="button" className="mq-handle mq-handle-ground" aria-label="바닥 기준점"
                      title="끌거나 방향키로 바닥 기준점을 옮깁니다 (반 칸씩, Shift는 5칸씩)"
                      style={{ left: edgeClamp((fit.ground.x + margin) * zoom, drawn.width * zoom), top: edgeClamp((fit.ground.y + margin) * zoom, drawn.height * zoom) }}
                      onPointerDown={(e) => startPull('ground', e)} onPointerMove={movePull} onPointerUp={endPull} onPointerCancel={endPull} onKeyDown={(e) => keyHandle('ground', e)} onKeyUp={keyRest} />
                    <button type="button" className="mq-handle mq-handle-scale" aria-label="크기"
                      title="위아래로 끌거나, 휠을 굴리거나, ↑↓를 눌러 크기를 바꿉니다 (바닥 기준점은 그대로)"
                      style={{ left: edgeClamp((fit.ground.x + margin) * zoom, drawn.width * zoom), top: edgeClamp((top + margin) * zoom, drawn.height * zoom) }}
                      onPointerDown={(e) => startPull('scale', e)} onPointerMove={movePull} onPointerUp={endPull} onPointerCancel={endPull} onKeyDown={(e) => keyHandle('scale', e)} onKeyUp={keyRest}>↕</button>
                  </> : null}
                </div>
              </div>
              <span className="dim-text">{zoom}배 · 손질 그림 위에 부위 색, 관절은 검은 점 · 어두운 둘레는 캔버스 밖</span>
            </div>
            <div className="mq-overlay-side">
              <OpacityControl label="모형" visible={!!picture && !!model} value={guideOpacity} onChange={setGuideOpacity} />
              <p className="mq-handle-help"><strong>크기</strong> · 머리 위 ↕를 위아래로 끌거나 휠을 굴립니다. Tab으로 ↕를 고른 뒤 ↑↓를 눌러도 됩니다.</p>
              <p className="mq-handle-help"><strong>바닥</strong> · 흰 십자를 끕니다. 십자를 고른 뒤 방향키를 누르면 반 칸씩, Shift를 함께 누르면 5칸씩 옮깁니다.</p>
              <p className="dim-text mq-handle-help">끌기는 놓을 때, 휠과 방향키는 멈추고 잠시 뒤 한 번의 편집으로 저장합니다.</p>
            </div>
          </div>
          <footer className="sc-footer mq-tools">
            <div className="mq-tools-group" role="group" aria-label="조작">
              <span className="sc-footer-label">조작</span>
              {(['rotate', 'translate', 'nudge'] as const).map((value) => (
                <button key={value} type="button" className={value === 'translate' ? 'ed-btn-sm mq-translate' : 'ed-btn-sm'} aria-pressed={mode === value} onClick={() => setMode(value)}
                  style={{ background: mode === value ? '#404040' : 'transparent', color: mode === value ? '#ffffff' : '#a3a3a3' }}>
                  {value === 'rotate' ? '돌리기' : value === 'translate' ? part ? '관절 자리 옮기기' : '옮기기' : '자세 옮기기'}
                </button>
              ))}
            </div>
            <div className="mq-tools-group mq-tools-view" role="group" aria-label="보기">
              <span className="sc-footer-label">보기</span>
              <button type="button" className="ed-btn-sm" disabled={!fit}
                aria-pressed={!!fit && orbit.azimuth === fit.view.azimuth && orbit.elevation === fit.view.elevation}
                onClick={() => fit && setOrbit((o) => ({ ...o, ...fit.view }))}>손질 그림 방향</button>
              <button type="button" className="ed-btn-sm" onClick={() => setOrbit((o) => ({ ...o, azimuth: 0, elevation: 0 }))}>앞</button>
              <button type="button" className="ed-btn-sm" onClick={() => setOrbit((o) => ({ ...o, azimuth: 90, elevation: 0 }))}>왼옆</button>
              <button type="button" className="ed-btn-sm" onClick={() => setOrbit((o) => ({ ...o, azimuth: 0, elevation: 89 }))}>위</button>
            </div>
            <span className="sc-footer-why" title={moveWhy ?? modeWords}>{moveWhy ?? modeWords}</span>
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
        <aside className="ed-side mq-side">
          <p id="mq-fit-help" className="dim-text mq-fit-help">{note ? <strong>{note} </strong> : null}{fitWhy ? `손질 그림에 맞추기 · ${fitWhy}` : '손질 그림에 맞추기는 크기와 바닥 줄을 손질 그림의 칠한 칸에, 가로를 발 가운데에 맞춥니다.'}</p>
          <section className="ed-side-sec mq-props">
            <h2>{partLabel}</h2>
            <div className="mq-fields">{panel}</div>
            <p className="dim-text sc-line mq-problem">{problem ?? editWhy ?? ''}</p>
          </section>
          <section className="ed-side-sec">
            <div className="ed-side-head"><h2>검사</h2><span className="dim-text">{view ? `막음 ${view.checks.filter((c) => c.level === 'block' && !c.ok).length} · 저장한 값 기준` : '읽는 중'}</span></div>
            <div className="sc-checks">
              {view?.checks.map((check) => (
                <p key={check.id} className="mq-check">
                  <span className="sc-check-level">{checkStateWord(check)}</span> {check.label} · {check.text}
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
function gizmoFor(fit: MannequinFit, model: PosedModel, selected: string, mode: HandleMode, busy: boolean, ring: string | null) {
  if (busy) return null
  const def = selected === ROOT ? null : model.template.parts.find((p) => p.id === selected) ?? null
  if (mode === 'nudge') {
    const world = def ? model.world.get(def.id) ?? null : null
    return world ? { mode: 'translate' as const, world, axes: { x: true, y: true, z: true } } : null
  }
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

/** Keeps a handle inside the box: a ground point off the canvas shows at the edge it lies past. */
function edgeClamp(at: number, size: number): number {
  return Math.min(size, Math.max(0, at))
}
