import { useDragFrames } from './useDragFrames'
import { CharacterStageFrame } from '../stage/CharacterStageFrame'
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
import { angleFrame, cameraFor, guideRgba, jointPosition, parentFrame, partMask, posedModel, projectJoints, screenBounds, toScreen, type PosedModel } from '../../shared/mannequinModel'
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
import { SelectionInspector } from '../common/SelectionInspector'
import { MannequinSplitView } from './MannequinSplitView'
import { createMannequinReach, reachParts, reachPosition } from '../../shared/mannequinReach'
import { pixelFrame, pixelZoom, usePixelPanel } from './pixelFrame'
import '../editor/editor.css'
import '../scene/sceneEditor.css'
import './mannequinEditor.css'

/** 돌리기 (one ring), 옮기기 (the body, or a part's joint place), 자세 옮기기 (a part's own small move in the pose). */
type HandleMode = 'rotate' | 'translate' | 'nudge'
/** M15a: the 내려다보기 steps when the character has no 방향 그림 choices. */
const ELEVATION_STEPS: Step<number>[] = [0, 20, 30, 40, 50].map((n) => ({ text: `${n}°`, value: n }))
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
  if (next.scale !== saved.scale) words.push(`크기 몸 높이 1 = ${numberText(next.scale)}픽셀`)
  if (next.ground.x !== saved.ground.x || next.ground.y !== saved.ground.y) words.push(`바닥 기준점 ${numberText(next.ground.x)}, ${numberText(next.ground.y)}픽셀`)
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

export function MannequinEditor({ target: given, onBack, onStage, onNextStage, onMotions, onOpenBody, onPlansChanged, note, onTask, onPoseTask, taskLabel }: MethodEditorProps & {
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
  taskLabel?: string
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
  const [selected, setSelected] = useState<string | null>(null)
  const [partsOpen, setPartsOpen] = useState(true)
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
  const [curlNote, setCurlNote] = useState<{ part: string; text: string } | null>(null)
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
  const { panel: pixelPanel, size: pixelSize } = usePixelPanel()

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
    if (reachDrag.current && !jointFrames.flush()) return
    if (jointSave.current) {
      void jointSave.current.then((failed) => { if (failed === null) go() })
      return
    }
    const last = wheelFit.current
    if (!last || !view) return go()
    const unsaved = unsavedWords(view.fit, last)
    void commit(last).then((failed) => {
      if (failed === null) return go()
      setError(`저장하지 못함 · ${unsaved} · ${failed}`)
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
      setProblem(stopped ? `${stopped} · 끝에서 멈춤` : null)
      return
    }
    const moved = new Vector3().setFromMatrixPosition(standIn.matrixWorld)
    if (!def) {
      // The current fit's other values stay (the 동작 editor builds on the drag's start pose instead).
      const { rest, stopped } = rootMove(now.rest, start.fit.rest, moved.clone().sub(start.standIn))
      setPreview({ ...now, rest })
      setProblem(stopped ? `${stopped} · 끝에서 멈춤` : null)
      return
    }
    if (modeRef.current === 'nudge') {
      // 자세 옮기기: the part's own small move in its parent's frame (+x outward on both sides), within its range.
      const delta = moved.clone().sub(start.standIn).applyMatrix4(new Matrix4().extractRotation(start.parent).invert())
      const { rest, stopped } = partMove(now.rest, start.fit.rest, def, delta)
      setPreview({ ...now, rest })
      setProblem(stopped ? `${stopped} · 끝에서 멈춤` : null)
      return
    }
    const at = new Vector3().setFromMatrixPosition(local)
    const before = start.fit.joints[def.id] ?? { x: 0, y: 0, z: 0 }
    const { shift, stopped } = clampShift({ x: before.x + at.x - start.at.x, y: before.y + at.y - start.at.y, z: before.z + at.z - start.at.z })
    setPreview({ ...now, joints: { ...now.joints, [def.id]: shift } })
    setProblem(stopped ? `${def.label} 관절 자리 · 몸 높이의 ±${JOINT_SHIFT}배 · 끝에서 멈춤` : null)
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
      if (!dragStart.current) return
      dragStart.current = null
      const now = latest.current
      if (now) commitRef.current(now)
    }
  })
  const { viewer, viewSize } = viewport

  useEffect(() => {
    if (model) viewer.current?.setModel(model, selected === ROOT ? null : selected)
  }, [model, selected])
  const fitIdentity = view && template ? `${assetId}/${template.id}/${template.version}` : ''
  useEffect(() => {
    if (fitIdentity) viewer.current?.fitModel()
  }, [fitIdentity, viewer])
  const [fitCount, setFitCount] = useState(0)
  const fitView = (): void => {
    viewer.current?.fitModel()
    setOrbit((o) => ({ ...o, zoom: 1 }))
    setFitCount((n) => n + 1)
  }
  useEffect(() => viewer.current?.setOrbit(orbit), [orbit])
  useEffect(() => {
    const v = viewer.current
    if (!v || !fit || !model) return
    if (selected === null) return v.setGizmo(null)
    v.setGizmo(gizmoFor(fit, model, selected, mode, busy, ringAngle?.name ?? null))
  }, [fit, model, selected, mode, busy, ringAngle])

  // The chosen angle's name and value beside its ring, moving with the drag.
  const [ringLabel, setRingLabel] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const v = viewer.current
    if (!v || !fit || !model || selected === null || mode !== 'rotate' || !ringAngle || busy) return setRingLabel(null)
    const at = new Vector3().setFromMatrixPosition(angleFrame(fit, model, fit.rest, selected === ROOT ? null : selected, ringAngle.name))
    setRingLabel(v.project(at))
  }, [fit, model, selected, mode, busy, ringAngle, orbit, viewSize, fitCount])

  // ── 04 겹쳐 보기 ──

  const [pullView, setPullView] = useState<{ frame: ReturnType<typeof pixelFrame>; zoom: number } | null>(null)
  const fittedFrame = useMemo(() => {
    const margin = view ? outsideCells(view.canvas) : 0
    const width = view?.canvas.width ?? 64
    const height = view?.canvas.height ?? 64
    const pictureFrame = pixelFrame(picture, { x: -margin, y: -margin, width: width + 2 * margin, height: height + 2 * margin })
    if (!fit || !model) return pictureFrame
    const { left, top, right, bottom } = screenBounds(fit, model)
    if (!Number.isFinite(left)) return pictureFrame
    const x = Math.min(pictureFrame.x, Math.floor(left) - 1)
    const y = Math.min(pictureFrame.y, Math.floor(top) - 1)
    return { x, y, width: Math.max(x + 1, pictureFrame.x + pictureFrame.width, Math.ceil(right) + 1) - x,
      height: Math.max(y + 1, pictureFrame.y + pictureFrame.height, Math.ceil(bottom) + 1) - y }
  }, [picture, view?.canvas, fit, model])
  const frame = pullView?.frame ?? fittedFrame
  const zoom = pullView?.zoom ?? pixelZoom(frame, pixelSize)
  const widthPx = frame.width * zoom
  const heightPx = frame.height * zoom
  const handleAt = (x: number, y: number) => ({
    left: edgeClamp((x - frame.x) * zoom, widthPx), top: edgeClamp((y - frame.y) * zoom, heightPx)
  })
  useEffect(() => {
    if (!view || !fit || !model) return
    const { width, height } = view.canvas
    const { x, y, width: w, height: h } = frame
    const shifted = { ...fit, ground: { x: fit.ground.x - x, y: fit.ground.y - y } }
    const mask = partMask(shifted, model, w, h)
    const guide = guideRgba(mask, showJoints ? projectJoints(shifted, model) : null)
    const cells = new ImageData(w, h)
    cells.data.set(guide)
    for (let i = 0; i < w * h; i++) {
      const px = (i % w) + x, py = Math.floor(i / w) + y
      if (px >= 0 && py >= 0 && px < width && py < height) continue
      if (guide[i * 4 + 3] > 0 || !picture) cells.data[i * 4 + 3] = 110
    }
    drawScaled(cells, [[zoomed.current, zoom]])
    if (!small.current) return
    // The 1× preview keeps the original picture canvas.
    const smallMask = partMask(fit, model, width, height)
    const preview = new ImageData(width, height)
    preview.data.set(guideRgba(smallMask, showJoints ? projectJoints(fit, model) : null))
    drawScaled(preview, [[small.current, 1]])
  }, [view, fit, model, picture, showJoints, zoom, frame])
  useEffect(() => {
    if (!picture || !view) return
    const { width, height } = view.canvas
    const cells = new ImageData(frame.width, frame.height)
    for (let y = 0; y < frame.height; y++) for (let x = 0; x < frame.width; x++) {
      const px = x + frame.x, py = y + frame.y
      const i = (y * frame.width + x) * 4
      if (px < 0 || py < 0 || px >= width || py >= height) cells.data[i + 3] = 110
      else if (px < picture.width && py < picture.height) {
        const from = (py * picture.width + px) * 4
        cells.data.set(picture.data.subarray(from, from + 4), i)
      }
    }
    drawScaled(picture, [[smallPicture.current, 1]])
    drawScaled(cells, [[zoomedPicture.current, zoom]])
  }, [picture, view, zoom, frame])
  const overlayOpacity = picture ? guideOpacity / 100 : 1

  // ── M15a: 배율과 바닥 기준점은 큰 그림 위에서 끕니다 ──

  const pull = useRef<{ kind: 'ground' | 'scale' | 'chin'; start: MannequinFit; x: number; y: number; zoom: number; height: number; last?: MannequinFit } | null>(null)
  const jointFrames = useDragFrames()
  const jointSave = useRef<Promise<string | null> | null>(null)
  const reachDrag = useRef<{ pointer: number; x: number; y: number; zoom: number; fit: MannequinFit;
    reach: NonNullable<ReturnType<typeof createMannequinReach>>; last: MannequinFit | null; released?: boolean } | null>(null)
  const jointPoint = part && mode !== 'translate' ? { part: part.id, at: 'joint' as const } : null
  const jointWorld = model && template && jointPoint && reachParts(template, jointPoint).length
    ? reachPosition(model, jointPoint) : null
  const jointScreen = fit && jointWorld ? toScreen(fit, cameraFor(fit.view), jointWorld) : null
  const startJoint = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (editWhy || !fit || !jointPoint || reachDrag.current || !event.isPrimary || event.button !== 0) return
    const reach = createMannequinReach(fit, fit.rest, jointPoint)
    if (!reach) return
    event.preventDefault()
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    window.clearTimeout(wheelTimer.current)
    reachDrag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, zoom, fit, reach, last: null }
  }
  const moveJoint = (event: React.PointerEvent<HTMLButtonElement>): void => {
    const drag = reachDrag.current
    if (!drag || drag.released || drag.pointer !== event.pointerId) return
    const camera = cameraFor(drag.fit.view)
    const unit = drag.fit.scale * drag.zoom
    const target = drag.reach.origin.clone().addScaledVector(camera.r, (event.clientX - drag.x) / unit)
      .addScaledVector(camera.u, (drag.y - event.clientY) / unit)
    jointFrames.move(() => {
      const result = drag.reach.step(target)
      drag.last = { ...drag.fit, rest: result.pose }
      setPreview(drag.last)
      setProblem(result.stopped ? '관절 · 닿을 수 있는 곳에서 멈춤' : null)
      return result.settling
    })
  }
  const endJoint = (event: React.PointerEvent<HTMLButtonElement>): void => {
    const drag = reachDrag.current
    if (!drag || drag.released || drag.pointer !== event.pointerId) return
    drag.released = true
    jointFrames.finish(() => {
      reachDrag.current = null
      if (!drag.last) {
        if (wheelFit.current) saveSoon()
        return
      }
      const saving = commit(drag.last)
      jointSave.current = saving
      void saving.then(() => { if (jointSave.current === saving) jointSave.current = null })
    })
  }
  const cancelJoint = (): void => {
    if (!reachDrag.current || reachDrag.current.released) return
    jointFrames.cancel()
    reachDrag.current = null
    dropPending()
  }
  const top = fit && model ? screenBounds(fit, model).top : null
  /** The scale that puts the model's top at `height` cells over the ground, kept in range and said when it stops. */
  const scaleTo = (start: MannequinFit, from: number, height: number): MannequinFit => {
    const raw = from > 0 ? start.scale * (Math.max(0, height) / from) : start.scale
    const scale = Math.round(Math.min(SCALE_RANGE[1], Math.max(SCALE_RANGE[0], raw)) * 1000) / 1000
    setProblem(raw < SCALE_RANGE[0] || raw > SCALE_RANGE[1] ? `크기 · 몸 높이 1 = ${SCALE_RANGE[0]}–${SCALE_RANGE[1]}픽셀 · 끝에서 멈춤` : null)
    return { ...start, scale }
  }
  const chin = view?.chin
  const chinTo = (row: number): number => Math.max(chin?.top ?? 0, Math.min((picture?.height ?? frame.height) - 1, Math.round(row)))
  const startPull = (kind: 'ground' | 'scale' | 'chin', event: React.PointerEvent<HTMLElement>): void => {
    if (editWhy || !base || !model || top === null || !event.isPrimary || event.button !== 0) return
    event.preventDefault()
    // A dragged handle keeps the focus, so the arrow keys go on from it.
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    // The drag starts from the wheel's unsaved scale and saves it with the drag, as one edit.
    window.clearTimeout(wheelTimer.current)
    pull.current = { kind, start: base, x: event.clientX, y: event.clientY, zoom, height: kind === 'chin' ? base.chinRow ?? chin?.row ?? 0 : base.ground.y - top }
    setPullView({ frame, zoom })
  }
  const movePull = (event: React.PointerEvent<HTMLElement>): void => {
    const p = pull.current
    if (!p) return
    // Both handles stop on half cells, so one drag lands where it was let go.
    const half = (n: number): number => Math.round(n * 2) / 2
    // The model's top follows the pointer by the distance dragged, from wherever the handle was grabbed.
    const dx = half((event.clientX - p.x) / p.zoom)
    const dy = half((event.clientY - p.y) / p.zoom)
    p.last = p.kind === 'scale' ? scaleTo(p.start, p.height, p.height - dy)
      : p.kind === 'chin' ? { ...p.start, chinRow: chinTo(p.height + dy) }
      : { ...p.start, ground: groundTo({ x: p.start.ground.x + dx, y: p.start.ground.y + dy }) }
    setPreview(p.last)
  }
  const groundTo = (raw: { x: number; y: number }): { x: number; y: number } => {
    const ground = { x: Math.min(3000, Math.max(-1000, raw.x)), y: Math.min(3000, Math.max(-1000, raw.y)) }
    setProblem(ground.x !== raw.x || ground.y !== raw.y ? '바닥 기준점 · −1000–3000픽셀 · 끝에서 멈춤' : null)
    return ground
  }
  const cancelPull = (): void => {
    if (!pull.current) return
    pull.current = null
    setPullView(null)
    dropPending()
  }
  const endPull = (): void => {
    const p = pull.current
    if (!p) return
    pull.current = null
    setPullView(null)
    if (p.last ?? wheelFit.current) void commit(p.last ?? p.start)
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
  const keyHandle = (kind: 'ground' | 'scale' | 'chin', event: React.KeyboardEvent): void => {
    const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
    if (kind !== 'ground' ? !dy : !dx && !dy) return
    event.preventDefault()
    if (editWhy || !base || !model || top === null || pull.current) return
    if (kind === 'scale') return nudge(scaleTo(base, 1, dy < 0 ? 1.05 : 1 / 1.05), false)
    if (kind === 'chin' && chin) return nudge({ ...base, chinRow: chinTo((base.chinRow ?? chin.row) + dy) }, false)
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

  const editWhy = busy ? '저장 중' : !view ? '작업본 읽는 중' : null
  const plan = view?.plan ?? null
  const keys = template ? poseKeys(template).filter((k) => k.part === (part?.id ?? ROOT)) : []
  const angleKeys = keys.filter((k) => k.unit === '°')
  const moveKeys = keys.filter((k) => k.unit === '키')
  const shift = part && fit ? fit.joints[part.id] ?? { x: 0, y: 0, z: 0 } : null
  const fitTo04 = (): void => {
    if (fitWhy || !fit || !picture || !view) return
    // M50: the same 자리 맞춤 the stage's first draft uses, so right after opening it finds nothing to change.
    const placed = placeOnPicture(fit, picture)
    const next = { ...fit, ...placed }
    if (fitEdits(view.fit, next).length === 0) return setProblem('손질 그림과 이미 맞음')
    setProblem(null)
    commit(next)
  }
  const hasPicturePixels = useMemo(() => !!picture && !!opaqueBox(picture), [picture])
  const pictureWhy = editWhy ?? (!picture ? '손질 그림 읽는 중' : null)
  const fitWhy = pictureWhy ?? (!hasPicturePixels ? '칠한 픽셀 없음' : null)
  const facing = fit ? Object.entries(DIRECTION_AZIMUTH).find(([, az]) => az === fit.view.azimuth)?.[0] ?? null : null

  // Fields show the saved values (a preview is what the view shows): Enter saves only a value that differs from them.
  // Edits start from the saved fit, or from the wheel's scale while it waits to be saved.
  const base = wheelFit.current ?? view?.fit ?? null
  /** A hover preview; leaving goes back to the wheel's unsaved scale, if any. */
  const hover = (next: MannequinFit | null): void => setPreview(next ?? wheelFit.current)
  /** M11f: 「새 판 받기」 and 「이 캐릭터용 몸 틀 만들기」, each one step of the 모형 draft. */
  const planAct = (type: 'takePlan' | 'copyPlan'): void => {
    if (!view) return
    void perform(async () => {
      const result = await window.aixelMannequin.act(target, { type, hash: view.hash })
      if (!result.ok) throw new Error(result.error)
      await publish(result.value)
      setPlanNote(type === 'takePlan' ? '몸 틀 바꿈 · 확정하면 관절·부위 다시 확인' : '이 캐릭터용 몸 틀 만듦 · 몸 틀 열기 → 판 확정 → 새 판 받기')
      onPlansChanged?.()
    })
  }
  /** W232: whether the part can curl; the body plan under the 모형 moves with it, in one undo step. */
  const setCurl = (on: boolean): void => {
    if (!view || !part) return
    void perform(async () => {
      const result = await window.aixelMannequin.act(target, { type: 'curl', hash: view.hash, part: part.id, on })
      if (!result.ok) throw new Error(result.error)
      await publish(result.value)
      setCurlNote({ part: part.id, text: result.value.note ?? '' })
      onPlansChanged?.()
    })
  }
  const panel = !fit || !template || !base ? <p className="dim-text">작업본 읽는 중</p> : (
    <>
      {!part ? <>
        <details className="mq-section">
          <summary>체형</summary>
          <div className="mq-group">
            <span className="mq-group-label">전체 키 고정 · 다른 체형 치수도 바뀜</span>
            {template.body.map((b) => {
              const now = base.body[b.id] ?? b.value
              const steps = bodySteps(b)
              return (
                <StepChips key={b.id} label={b.label} steps={steps} value={now} disabledWhy={editWhy} stacked original
                  format={(n) => bodyPercent(b, n)}
                  onPreview={(n) => hover(n === null ? null : { ...base, body: { ...base.body, [b.id]: n } })}
                  onPick={(n) => {
                    if (n !== now) void commit({ ...base, body: { ...base.body, [b.id]: n } })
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
            <ElevationChoices fit={base} picture={picture} canvas={view.canvas} disabledWhy={pictureWhy}
              defaultElevation={view.defaultElevation} onPreview={hover} onPick={commit} />
          ) : null}
        </details>
      </> : null}
      {part && model && (part.curl || model.parts.some((p) => p.id === part.id && p.tip.length() > 1e-6)) ? <div className="mq-group">
        <OnOff label="벤드" on={!!part.curl} disabledWhy={editWhy} set={setCurl} />
        <p className="dim-text pm-why" role="status">{curlNote?.part === part.id ? curlNote.text : part.curl ? '자세 화면에서 끌면 곡선으로 휩니다' : '켜면 부위가 척추처럼 곡선으로 휩니다'}</p>
      </div> : null}
      {angleKeys.length ? <div className="mq-group">
        <span className="mq-group-label">돌리기</span>
        <div className="mq-rings" role="group" aria-label="고리로 돌릴 축">
          <span className="dim-text">도는 축 · {mode === 'rotate' ? ringAngle?.label ?? '없음' : '없음'}</span>
          {partAngles.map((a) => (
            <button key={a.name} type="button" className="ed-btn-sm" aria-pressed={mode === 'rotate' && a.name === ringAngle?.name}
              style={{ background: mode === 'rotate' && a.name === ringAngle?.name ? '#404040' : 'transparent', color: mode === 'rotate' && a.name === ringAngle?.name ? '#ffffff' : '#a3a3a3' }}
              onClick={() => { setRing(a.name); setMode('rotate') }}>{a.label}</button>
          ))}
        </div>
        {angleKeys.map((k) => <ReadRow key={k.key} label={k.label} value={`${numberText(fit.rest[k.key] ?? 0)}°`} range={rangeWords(k)} />)}
      </div> : <p className="dim-text">{partLabel} · 안 돌림</p>}
      <div className="mq-group">
        <span className="mq-group-label">{part ? '자세 옮기기' : '몸 전체 옮기기'}</span>
        {moveKeys.map((k) => <ReadRow key={k.key} label={k.label} value={heightText(fit.rest[k.key] ?? 0)} range={rangeWords(k)} />)}
      </div>
      {part && shift ? <div className="mq-group">
        <span className="mq-group-label">관절 자리 옮기기</span>
        {(['x', 'y', 'z'] as const).map((axis) => (
          <ReadRow key={axis} label={{ x: '왼쪽으로', y: '위로', z: '앞으로' }[axis]} value={heightText(shift[axis])} range={`±${JOINT_SHIFT}배`} />
        ))}
      </div> : null}
      {!part ? <div className="mq-group">
        <ReadRow label="크기" value={`몸 높이 1 = ${numberText(fit.scale)}픽셀`} range="큰 그림의 ↕" />
        <ReadRow label="바닥 기준점" value={`${numberText(fit.ground.x)}, ${numberText(fit.ground.y)}픽셀`} range="큰 그림의 십자" />
      </div> : null}
      {plan ? <div className="mq-group" role="group" aria-label="몸 틀">
        <span className="mq-group-label">몸 틀</span>
        <div className="sc-actions">
          <span className="dim-text">{plan.name} · {plan.newer ? `몸 틀 ${plan.newer}판 있음` : '최신 판'}</span>
          <button type="button" className="ed-btn-sm" disabled={!!editWhy || !plan.newer} onClick={() => planAct('takePlan')}>새 판 받기</button>
        </div>
        {planNote ? <p className="dim-text pm-why" role="status">{planNote}</p> : null}
      </div> : null}
    </>
  )

  // ── 머리글, 아래 줄 ──

  const modeDetail = mode === 'rotate' && ringAngle ? ringAngle.label
    : part && mode === 'nudge' ? '관절 자리는 그대로'
    : part && mode === 'translate' ? '관절 기준 위치와 몸 비율 변경' : null
  const versionWords = view?.version ? `확정한 ${view.version}판` : '확정한 판 없음'
  const confirmWhy = busy ? '저장 중' : !view || !stage ? '단계 상태 읽는 중' :
    preview ? '저장 또는 Esc 먼저' :
      stage.draft?.documentHash !== view.hash ? '단계 상태 읽는 중' : stage.confirmWhy
  // Going back to the task waits for a drag or a typed value to be saved (or dropped with Esc), like 판 확정.
  const taskWhy = busy ? '저장 중' : !view ? '작업본 읽는 중' : preview ? '저장 또는 Esc 먼저' : null
  const confirm = (): void => {
    if (confirmWhy || !view) return
    void perform(async () => {
      const result = await window.aixelStages.confirmStage(target, view.hash)
      if (result.stage) setStage(result.stage)
      if (!result.ok) throw new Error(result.error)
      await publish()
    })
  }
  const undoWhy = busy ? '저장 중' : !view?.undoId && !wheelFit.current ? '되돌릴 편집 없음' : null
  const redoWhy = busy ? '저장 중' : !view?.redoId ? '다시 할 편집 없음' : null
  const moveWhy = part && part.angles.length === 0 && mode === 'rotate' ? `${part.label} · 안 돌림`
    : !part && mode === 'nudge' ? '부위 먼저' : null
  const toolWord = (value: HandleMode): string => value === 'translate' && part ? '몸 비율' : modeHelp(value, !!part)
  const modeWords = toolWord(mode)
  const savePng = (k: 1 | 4): void => {
    if (!view || !fit) return
    setSaved(null)
    void perform(async () => {
      const result = await window.aixelMannequin.savePng(target, { hash: view.hash, pose: fit.rest, zoom: k, overPicture })
      if (!result.ok) throw new Error(result.error)
      setSaved(result.value ? `저장함: ${result.value}` : '저장 취소')
    })
  }
  const saveWhy = busy ? '저장 중' : !view ? '작업본 읽는 중' : preview ? '저장 먼저' : null

  function key(event: React.KeyboardEvent): void {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName)
    if (event.key === 'Escape' && !typing && (preview || pull.current || dragStart.current || reachDrag.current)) {
      pull.current = null
      setPullView(null)
      jointFrames.cancel()
      reachDrag.current = null
      dragStart.current = null
      viewer.current?.resetGizmo()
      return dropPending()
    }
    if (!(event.ctrlKey || event.metaKey) || shortcutKey(event) !== 'z' || typing) return
    event.preventDefault()
    history(event.shiftKey ? 'redo' : 'undo')
  }

  const depth = (def: PartDef): number => def.parent && template ? 1 + depth(template.parts.find((p) => p.id === def.parent) ?? { ...def, parent: null }) : 1

  const checks = view?.checks.filter((check) => !check.ok) ?? []
  const blockers = checks.filter((check) => check.level === 'block')
  const pick = (id: string | null): void => {
    if (id !== selected && part && mode === 'translate') setMode('rotate')
    setSelected(id)
    setProblem(null)
  }

  const actions = <>
        {onStage && !taskLabel && <button type="button" className="ed-toggle sc-head-btn" onClick={leave(onStage)}>단계 화면으로</button>}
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
            {saveWhy || saved ? <p className="dim-text mq-line">{saveWhy ?? saved}</p> : null}
          </section>
          {plan ? <section className="mq-more-sec" role="group" aria-label="몸 틀 바꾸기">
            <span className="mq-group-label">몸 틀 · {plan.name} · {plan.newer ? `몸 틀 ${plan.newer}판 있음` : '최신 판'}</span>
            <div className="sc-actions">
              {plan.newer ? <button type="button" className="ed-btn-sm" disabled={!!editWhy} onClick={() => planAct('takePlan')}>새 판 받기</button> : null}
              <button type="button" className="ed-btn-sm" disabled={!!editWhy || !!plan.copyWhy} title={plan.copyWhy ?? undefined} onClick={() => planAct('copyPlan')}>이 캐릭터용 몸 틀 만들기</button>
              {onOpenBody && !plan.copyWhy ? <button type="button" className="ed-btn-sm" onClick={leave(() => onOpenBody(plan.id))}>몸 틀 열기</button> : null}
            </div>
            {planNote || plan.copyWhy ? <p className="dim-text pm-why">{planNote ?? plan.copyWhy}</p> : null}
          </section> : null}
        </MoreMenu>
        {onTask ? <>
          <span className="ed-state">{taskWhy ?? '작업본 저장됨'}</span>
          <button type="button" className="ed-commit" disabled={taskWhy !== null} onClick={leave(onTask)}>{taskLabel ?? '자세 확인으로 돌아가기'}</button>
        </> : <>
          {stage?.state === 'confirmed' && <ModelNextActions rigged={!!view?.partRig} parts={parts} onStage={(id) => leave(() => onNextStage(id))()} onMotions={leave(onMotions)} onAddParts={onStage ? leave(onStage) : undefined} />}
          <span className="ed-state">{confirmWhy ?? versionWords}</span>
          <button type="button" className="ed-commit" disabled={confirmWhy !== null} onClick={confirm}>판 확정</button>
          <PoseTaskLink confirmWhy={stage?.confirmWhy} onPoseTask={onPoseTask ? leave(onPoseTask) : undefined} />
        </>}
  </>
  return (
    <div className="app ed-app sc-app mq-app" onKeyDown={key}>
      <CharacterStageFrame root={root} onLibrary={leave(onBack)} leave={leave} state={confirmWhy ?? versionWords}
        legacy={<EditorHeader name={view?.name ?? MANNEQUIN_STAGE_LABEL} stage={MANNEQUIN_STAGE_LABEL} title="모형 맞추기" onBack={leave(onBack)}>{actions}</EditorHeader>}
        bar={<div className="ed-head-right">{actions}</div>}>
      <div className="ed-body mq-body">
        <div className="mq-part-rail" data-open={partsOpen}>
          <button type="button" className="ed-btn-sm mq-parts-toggle" aria-expanded={partsOpen} aria-controls="mq-parts"
            aria-label={partsOpen ? '부위 접기' : '부위 펼치기'} onClick={() => setPartsOpen(!partsOpen)}>부위 <span aria-hidden="true">{partsOpen ? '‹' : '›'}</span></button>
          <nav id="mq-parts" className="mq-parts" aria-label="부위" hidden={!partsOpen}>
          <span className="mq-group-label">{template?.label}</span>
          {[{ id: ROOT, label: ROOT_LABEL, level: 0 }, ...(template?.parts ?? []).map((def) => ({ id: def.id, label: def.label, level: depth(def) }))].map((row) => (
            <button key={row.id} type="button" className="mq-part" aria-pressed={row.id === selected} style={{ paddingLeft: 8 + Math.min(row.level, 3) * 4,
              background: row.id === selected ? '#262626' : 'transparent', color: row.id === selected ? '#ffffff' : '#a3a3a3' }}
              onClick={() => pick(row.id)}>
              <span>{row.label}</span>
            </button>
          ))}
          </nav>
        </div>
        <section className="mq-center">
          <MannequinSplitView narrow={narrow} model={<MannequinViewport viewport={viewport} setOrbit={setOrbit} onPick={pick} onEmptyPick={() => pick(null)} tabIndex={0}
            ring={ringLabel && ringAngle && fit ? { at: ringLabel, text: `${ringAngle.label} ${numberText(fit.rest[`${part?.id ?? ROOT}.${ringAngle.name}`] ?? 0)}°` } : null}
            label={selected ? `${partLabel} · ${modeWords}${modeDetail ? ` · ${modeDetail}` : ''}` : '3D 모형'} />} picture={<div className="mq-overlay">
            <div className="mq-overlay-heading">
              <strong>손질 그림</strong>
              <OpacityControl label="모형" visible={!!picture && !!model} value={guideOpacity} onChange={setGuideOpacity} />
            </div>
            <div ref={pixelPanel} className="mq-overlay-large" onWheel={selected === ROOT ? wheelScale : undefined}>
                <div className="mq-handles mq-box" style={{ width: widthPx, height: heightPx }}>
                  <canvas ref={zoomedPicture} hidden={!picture} className="mq-pixel" aria-hidden="true" />
                  <canvas ref={zoomed} className="mq-pixel mq-guide" style={{ opacity: overlayOpacity }} aria-label={`손질 그림과 모형 ${zoom}배`} />
                  {selected === ROOT && fit && top !== null && view ? <>
                    <button type="button" className="mq-handle mq-handle-ground" aria-label="바닥 기준점"
                      title="←↑↓→ · 0.5픽셀 · Shift 5픽셀"
                      style={handleAt(fit.ground.x, fit.ground.y)}
                      onPointerDown={(e) => startPull('ground', e)} onPointerMove={movePull} onPointerUp={endPull} onPointerCancel={cancelPull} onLostPointerCapture={cancelPull} onKeyDown={(e) => keyHandle('ground', e)} onKeyUp={keyRest} />
                    <button type="button" className="mq-handle mq-handle-scale" aria-label="크기"
                      title="바닥 기준점 고정 · ↕ · 휠 · ↑↓"
                      style={handleAt(fit.ground.x, top)}
                      onPointerDown={(e) => startPull('scale', e)} onPointerMove={movePull} onPointerUp={endPull} onPointerCancel={cancelPull} onLostPointerCapture={cancelPull} onKeyDown={(e) => keyHandle('scale', e)} onKeyUp={keyRest}>↕</button>
                  </> : null}
                  {picture && fit && chin && <button type="button" className="mq-handle-chin" aria-label="턱 선"
                    title={`턱 선 ${fit.chinRow ?? chin.row}줄 · 끌거나 ↑↓`}
                    style={{ left: (chin.left - frame.x) * zoom, width: (chin.right - chin.left) * zoom, top: ((fit.chinRow ?? chin.row) + 1 - frame.y) * zoom }}
                    onPointerDown={(e) => startPull('chin', e)} onPointerMove={movePull} onPointerUp={endPull}
                    onPointerCancel={cancelPull} onLostPointerCapture={cancelPull} onKeyDown={(e) => keyHandle('chin', e)} onKeyUp={keyRest}><span>턱</span></button>}
                  {jointScreen && part ? <button type="button" className="mq-reach-handle"
                    aria-label={`${part.label} 관절 끌기`} disabled={!!editWhy} style={handleAt(jointScreen.x, jointScreen.y)}
                    onPointerDown={startJoint} onPointerMove={moveJoint} onPointerUp={endJoint}
                    onPointerCancel={cancelJoint} onLostPointerCapture={cancelJoint} /> : null}
                </div>
              <span className="mq-pixel-zoom dim-text">{zoom}배</span>
              <div className="mq-pixel-inset">
                <div className="mq-image-stack mq-box">
                  <canvas ref={smallPicture} hidden={!picture} className="mq-pixel" aria-hidden="true" />
                  <canvas ref={small} className="mq-pixel" style={{ opacity: overlayOpacity }} aria-label="손질 그림과 모형 1배" />
                </div>
                <span className="dim-text">1배</span>
              </div>
            </div>
          </div>} />
          <footer className="sc-footer mq-tools">
            <div className="mq-tools-group" role="group" aria-label="조작">
              <span className="sc-footer-label">조작</span>
              {(['rotate', 'translate', 'nudge'] as const).map((value) => (
                <button key={value} type="button" className="ed-btn-sm" aria-pressed={mode === value} onClick={() => setMode(value)}
                  style={{ background: mode === value ? '#404040' : 'transparent', color: mode === value ? '#ffffff' : '#a3a3a3' }}>
                  {toolWord(value)}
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
              <button type="button" className="ed-btn-sm" onClick={fitView}>맞춰 보기</button>
            </div>
            <div className="mq-tools-group" role="group" aria-label="편집 기록">
              <button className="ed-btn-sm" type="button" disabled={!!undoWhy} title={undoWhy ?? view?.lastEdit?.reason} onClick={() => history('undo')}>되돌리기</button>
              <button className="ed-btn-sm" type="button" disabled={!!redoWhy} title={redoWhy ?? undefined} onClick={() => history('redo')}>다시 하기</button>
            </div>
            <span className="mq-history" title={view?.lastEdit?.reason}>{view?.lastEdit?.reason}</span>
            <span className="mq-tool-state" role="status">{error || (busy ? '작업본 저장 중' : problem ?? (preview ? '미리 보기 · Esc로 취소' : moveWhy ?? '작업본'))}</span>
          </footer>
          <section className="mq-checks" aria-label="검사" aria-live="polite">
            {checks.length > 0 ? <details key={blockers.length > 0 ? 'blocked' : 'notice'} open={blockers.length > 0}>
              <summary>{`검사 · 막음 ${blockers.length} · 알림 ${checks.length - blockers.length}`}</summary>
              {checks.map((check) => (
                <p key={check.id} className="mq-check">
                  <span className="sc-check-level">{checkStateWord(check)}</span> {check.label} · {check.text}
                </p>
              ))}
            </details> : <p>{view ? '검사 통과' : '검사 읽는 중'}</p>}
            <p id="mq-fit-help" className="dim-text">{note ? <strong>{note} </strong> : null}{fitWhy ?? '크기·바닥점 · 손질 그림에 맞춤'}</p>
          </section>
        </section>
        <SelectionInspector selection={selected} title={partLabel} className="mq-props">
          <div className="mq-fields">{panel}</div>
          {part && mode === 'translate' && <p className="dim-text">몸 비율을 바꾸면 모든 동작에 적용됩니다.</p>}
          <p className="dim-text sc-line mq-problem">{problem ?? editWhy ?? ''}</p>
        </SelectionInspector>
      </div>
      </CharacterStageFrame>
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
