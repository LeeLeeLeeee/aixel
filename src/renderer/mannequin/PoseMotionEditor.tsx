import { useDragFrames } from './useDragFrames'
/**
 * M10b 자세 모음과 모형 동작 편집기. The same part editing as the 모형 stage (part tree, 3D view with one ring per
 * angle, number fields, ranges, undo), on a library document: a 자세 모음 (one pose at a time) or a 모형 동작 (one key
 * cut at a time, with the cut strip, key fields, stepped playback and 「PNG로 저장」).
 */
import { shortcutKey } from '../common/shortcutKey'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Matrix4, Vector3, type Object3D } from 'three'
import { keptPose, motionGround, motionPose, rootCellsPerUnit, withCurls } from '../../shared/bodyMotion'
import { ro } from '../../shared/korean'
import { bodyPlanFor, holdsPoses, type BodyPlanRef } from '../../shared/bodyPlan'
import {
  CONTROL_PART, DIRECTION_AZIMUTH, ROOT_LABEL, ROOT_MOVE, controlStops, numberText, partDef, poseKeys, rootAngles,
  type MannequinFit, type MannequinPose, type PartDef
} from '../../shared/mannequin'
import { partMove, ringValue, rootMove } from '../../shared/mannequinHandles'
import type { MannequinDocKind, MannequinDocView, MannequinLibraryItem, PreviewModel, SheetClash, SheetSaved } from '../../shared/mannequinLibrary'
import { angleFrame, parentFrame, posedModel, type PosedModel } from '../../shared/mannequinModel'
import {
  EASES, EASE_WORDS, MS_LIMIT, WEAPON_ANGLE_LIMIT, copyToOtherSide, cutPose, flipPose, motionLength, newCutId, otherSideLabel, previewFit,
  type MotionDoc, type MotionWave, type PoseEntry, type PoseSetDoc
} from '../../shared/mannequinMotion'
import { createFootHold, createMannequinReach, reachParts, reachPosition } from '../../shared/mannequinReach'
import { cutRgba, motionForSheet, sheetFrame } from '../../shared/mannequinSheet'
import { followsValues, remadeMotion, templateById, valueLine } from '../../shared/motionTemplates'
import { LibraryEditorFrame } from '../library/LibraryEditorFrame'
import { SelectionInspector } from '../common/SelectionInspector'
import { EditorHeader } from '../editor/Editor'
import { NumberField, OnOff } from '../scene/SceneFields'
import type { Orbit, RingTurn } from './mannequinView'
import { playMotion } from './motionPlayback'
import { CurlHandle } from './CurlHandle'
import { partMiddle } from '../../shared/partCurl'
import { DIRECTION_WORDS, MannequinViewport, ROOT, drawScaled, message, useMannequinViewport } from './MannequinViewport'
import { StepChips, stepFor, type Step } from '../common/StepChips'
import { ReadRow, heightText, rangeWords } from './ReadRow'
import '../editor/editor.css'
import '../scene/sceneEditor.css'
import './mannequinEditor.css'
import './poseMotion.css'
import { modeHelp } from './modeHelp'
import { pixelFrame, pixelZoom, usePixelPanel } from './pixelFrame'

/** M15a: values picked from named steps instead of number fields. */
const MS_STEPS: Step<number>[] = [80, 90, 100, 120, 150, 200].map((n) => ({ text: String(n), value: n }))
/** W56b: a cut's 무기 각도 from the hand (+ counter-clockwise on screen). */
const WEAPON_STEPS: Step<number>[] = [-45, -20, 0, 20, 45].map((n) => ({ text: n > 0 ? `+${n}` : String(n), value: n }))
// 보통 is each default motion's own value (물고기 헤엄 15°, 물결 0.45; 탈것 0.021 키 a cut).
const WAVE_SIZE: Step<number>[] = [{ text: '작게', value: 8 }, { text: '보통', value: 15 }, { text: '크게', value: 30 }]
const WAVE_CYCLES: Step<number>[] = [1, 2, 3].map((n) => ({ text: `${n}번`, value: n }))
const WAVE_GROW: Step<number>[] = [{ text: '같게', value: 0 }, { text: '조금 크게', value: 0.45 }, { text: '두 배', value: 1 }]
const TRAVEL_STEPS: Step<number>[] = [{ text: '뒤로', value: -0.021 }, { text: '멈춤', value: 0 }, { text: '느리게', value: 0.01 }, { text: '보통', value: 0.021 }, { text: '빠르게', value: 0.04 }]
const SHEET_ELEVATIONS: Step<number>[] = [0, 20, 30, 40, 50].map((n) => ({ text: `${n}°`, value: n }))
/** One pixel of a cut's grip is this many ms; a drag stops on whole 10 ms. */
const MS_PER_PIXEL = 2

/** A 조절값's steps: its ends, 0 and 1 (the saved pose) and the half way, within its range. */
function controlSteps(k: { min: number; max: number }): Step<number>[] {
  const values = [...new Set([k.min, 0, 0.5, 1, k.max].filter((n) => n >= k.min && n <= k.max))].sort((a, b) => a - b)
  return values.map((n) => ({ text: numberText(n), value: n }))
}

const VIEW_PRESETS = [{ label: '옆모습', direction: 'e', elevation: 0 }, { label: '쿼터뷰', direction: 'se', elevation: 30 }, { label: '탑다운', direction: 's', elevation: 50 }] as const

/** 「왼 위팔 앞으로 들기 0° → 30°」, or how many values changed. */
function poseWords(ref: BodyPlanRef, before: MannequinPose, after: MannequinPose): string {
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => (before[k] ?? 0) !== (after[k] ?? 0))
  if (changed.length !== 1) return `값 ${changed.length}개`
  const info = poseKeys(bodyPlanFor(ref)).find((k) => k.key === changed[0])
  if (!info) return changed[0]
  return `${info.partLabel} ${info.label} ${numberText(before[changed[0]] ?? 0)}${info.unit} → ${numberText(after[changed[0]] ?? 0)}${info.unit}`
}

const poseMoved = (before: MannequinPose, after: MannequinPose): boolean =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].some((key) => Math.abs((after[key] ?? 0) - (before[key] ?? 0)) > 0.0001)

type FootHold = (pose: MannequinPose, previous: MannequinPose) => MannequinPose

interface DragStart {
  hold: FootHold | null
  pose: MannequinPose
  standIn: Vector3
  /** World → the part's parent frame (rotation only), for moving a part. */
  toParent: Matrix4
  /** The pose as the key keeps it (`pose` is as the screen shows it, see keptPose), and for a rootYCells motion its cells per 키 unit. */
  kept: MannequinPose
  cellsPerUnit: number | null
  /** The key pose the drag has made so far, saved when it ends. */
  last: MannequinPose | null
}

export function PoseMotionEditor({ root, kind, id, previewAssetId, onBack, poseCopy, libraryBack, backLabel }: {
  poseCopy?: { cutId: string; direction: string; elevation: number }
  root: string
  kind: MannequinDocKind
  id: string
  /** The character whose 모형 the motion is shown on first. */
  previewAssetId?: string
  onBack: () => void
  libraryBack?: () => void
  /** The screen `onBack` goes to, when it is not the 자세·동작 list. */
  backLabel?: string
}): React.JSX.Element {
  const [view, setView] = useState<MannequinDocView | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const leaveAfterSave = useRef<(() => void) | null>(null)
  const [error, setError] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [angleProblems, setAngleProblems] = useState<Record<string, string | null>>({})
  const [more, setMore] = useState(false)
  const moreButton = useRef<HTMLButtonElement>(null)
  const [dragging, setDragging] = useState(false)
  const [preview, setPreview] = useState<MannequinPose | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [partsOpen, setPartsOpen] = useState(true)
  const [pins, setPins] = useState<{ cut?: string; points: Map<string, Vector3> }>({ points: new Map() })
  const reachFrames = useDragFrames()
  const gizmoFrames = useDragFrames()
  const reachDrag = useRef<{ pointer: number; x: number; y: number; reach: NonNullable<ReturnType<typeof createMannequinReach>>; last: MannequinPose | null; hold: FootHold | null; released?: boolean } | null>(null)
  const [mode, setMode] = useState<'rotate' | 'translate'>('rotate')
  const [ring, setRing] = useState<string | null>(null)
  const [orbit, setOrbit] = useState<Orbit>({ azimuth: poseCopy ? DIRECTION_AZIMUTH[poseCopy.direction] : 315, elevation: poseCopy?.elevation ?? 15, zoom: 1 })
  const [poseId, setPoseId] = useState<string | null>(null)
  const [cutId, setCutId] = useState<string | null>(poseCopy?.cutId ?? null)
  const lastCut = useRef(0)
  const [playing, setPlaying] = useState(false)
  const [sheetView, setSheetView] = useState<{ direction: string; elevation: number }>(poseCopy ?? { direction: 'e', elevation: 0 })
  const [zoom, setZoom] = useState<1 | 2 | 4>(1)
  const [joints, setJoints] = useState(true)
  const [previews, setPreviews] = useState<PreviewModel[]>([])
  const [previewId, setPreviewId] = useState<string | null>(previewAssetId ?? null)
  const [saved, setSaved] = useState<SheetSaved | null>(null)
  const [saveNote, setSaveNote] = useState<string | null>(null)
  const [clash, setClash] = useState<SheetClash | null>(null)
  const [items, setItems] = useState<MannequinLibraryItem[]>([])
  const [setId, setSetId] = useState<string | null>(kind === 'poses' ? id : null)
  const [setView2, setSetView2] = useState<MannequinDocView | null>(null)
  const [listPose, setListPose] = useState<string | null>(null)
  const [name, setName] = useState('')
  const poseName = useRef<HTMLInputElement>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [msDrag, setMsDrag] = useState<{ id: string; ms: number } | null>(null)
  const grip = useRef<{ id: string; from: number; x: number; ms: number } | null>(null)
  const small = useRef<HTMLCanvasElement>(null)
  const zoomed = useRef<HTMLCanvasElement>(null)
  const dragStart = useRef<DragStart | null>(null)

  const doc = view?.document ?? null
  const motion = doc?.kind === 'motion' ? doc : null
  const poseSet = doc?.kind === 'poses' ? doc : null
  const templateId = doc?.template ?? 'humanoid'
  const templateVersion = doc?.templateVersion ?? 1
  // W232: a character's copy is edited on its 모형's body, which may curl where the version the copy was made on does not.
  const copyFit = poseCopy ? previews.find((p) => p.assetId === previewAssetId)?.fit : undefined
  const ref: BodyPlanRef = useMemo(() => {
    const own = { template: templateId, templateVersion }
    return copyFit && holdsPoses(own, copyFit) ? { template: copyFit.template, templateVersion: copyFit.templateVersion } : own
  }, [templateId, templateVersion, copyFit])
  const template = bodyPlanFor(ref)
  const part: PartDef | null = selected === ROOT || selected === null ? null : partDef(template, selected) ?? null
  const partLabel = part?.label ?? ROOT_LABEL
  const partAngles = part ? part.angles.filter((angle) => !motion || angle.name !== 'spin') : rootAngles()
  const ringAngle = partAngles.find((a) => a.name === ring) ?? partAngles[0] ?? null

  // ── 읽기와 편집 ──

  const perform = useCallback(async (work: () => Promise<void>): Promise<void> => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await work()
      leaveAfterSave.current?.()
    } catch (e) {
      setError(message(e))
    } finally {
      leaveAfterSave.current = null
      busyRef.current = false
      setBusy(false)
    }
  }, [])
  const readItems = useCallback(async () => {
    const list = await window.aixelMannequinLibrary.list(root)
    if (list.ok) setItems(list.value)
  }, [root])
  useEffect(() => {
    void perform(async () => {
      const opened = await window.aixelMannequinLibrary.open(root, kind, id)
      if (!opened.ok) throw new Error(opened.error)
      setView(opened.value)
      const models = await window.aixelMannequinLibrary.previews(root)
      if (models.ok) setPreviews(models.value)
      await readItems()
    })
  }, [root, kind, id, perform, readItems])

  const act = (action: Parameters<typeof window.aixelMannequinLibrary.act>[3]): void => {
    setPreview(null)
    void perform(async () => {
      const result = await window.aixelMannequinLibrary.act(root, kind, id, action)
      if (!result.ok) throw new Error(result.error)
      if (footPins?.size && (action.type === 'edit' || action.type === 'undo' || action.type === 'redo')) {
        const points = pinsAt(result.value.document)
        if (action.type === 'undo' || action.type === 'redo') {
          setPins({ cut: angleTarget, points })
          setProblem(null)
        } else if ([...footPins].some(([part, target]) => (points.get(part)?.distanceTo(target) ?? Infinity) > 0.002)) {
          setPins({ points: new Map() })
          setProblem('자세나 바닥이 바뀌어 발 위치 고정이 풀렸습니다.')
        }
      }
      setView(result.value)
      if (kind === 'poses') setSetView2(result.value)
      await readItems()
    })
  }
  const edit = (next: MotionDoc | PoseSetDoc, reason: string): void => {
    if (!view) return
    const before = view.document
    if (poseCopy && next.kind === 'motion' && before.kind === 'motion') {
      const keys = next.keys
      next = { ...next, cuts: next.cuts.map(cut => {
        const old = before.cuts.find(c => c.id === cut.id)
        if (!old || old.held || old.ms !== cut.ms || old.label !== cut.label || old.weaponAngle !== cut.weaponAngle ||
          JSON.stringify(keys[cut.id]) !== JSON.stringify(before.keys[cut.id])) return { ...cut, held: 'person' }
        return cut
      }) }
    }
    act({ type: 'edit', hash: view.hash, reason, document: next.kind === 'motion' && copyFit ? withCurls(next, copyFit) : next })
  }

  // The 자세 모음 the pose panel works on: this document, or (in a motion) one chosen set of the same template.
  const sets = items.filter((i) => i.kind === 'poses' && i.template !== null && i.templateVersion !== null && !i.problem && holdsPoses({ template: i.template, templateVersion: i.templateVersion }, ref))
  useEffect(() => {
    if (kind === 'poses' || setId || !sets.length) return
    setSetId(sets[0].id)
  }, [kind, setId, sets])
  useEffect(() => {
    if (kind === 'poses' || !setId) return
    void window.aixelMannequinLibrary.open(root, 'poses', setId).then((r) => setSetView2(r.ok ? r.value : null))
  }, [kind, root, setId])
  const panelSet = kind === 'poses' ? view : setView2
  const panelDoc = panelSet?.document.kind === 'poses' ? panelSet.document : null

  // ── 지금 자세 ──

  const cuts = motion?.cuts ?? []
  // The chosen cut is kept by id, so undo, redo and moves keep it; when it is gone, the cut now at its old place.
  const foundCut = cuts.findIndex((c) => c.id === cutId)
  const cutIndex = foundCut >= 0 ? foundCut : Math.max(0, Math.min(lastCut.current, cuts.length - 1))
  lastCut.current = cutIndex
  const pickCut = useCallback((i: number) => setCutId(motion?.cuts[i]?.id ?? null), [motion])
  // A cut just added is picked before the saved document comes back: until then the old place stays chosen.
  const cut = motion ? cuts[cutIndex] ?? null : null
  const isKey = !!(motion && cut && motion.keys[cut.id])
  const previousKeyIndex = motion && !isKey
    ? cuts.slice(0, cutIndex).reduce((last, item, index) => motion.keys[item.id] ? index : last, -1)
    : -1
  const previousKey = cuts[previousKeyIndex]
  const holdsLastKey = motion && !motion.loop && !cuts.slice(cutIndex + 1).some((item) => motion.keys[item.id])
  const ease = motion && cut
    ? motion.keys[cut.id]?.ease ?? (previousKey ? (holdsLastKey ? 'step' : motion.keys[previousKey.id].ease) : 'step')
    : 'step'
  const entry: PoseEntry | null = poseSet ? poseSet.poses.find((p) => p.id === poseId) ?? poseSet.poses[0] ?? null : null
  const angleTarget = cut?.id ?? entry?.id
  const footPins = pins.cut === angleTarget ? pins.points : null
  useEffect(() => setAngleProblems({}), [angleTarget, selected])
  useEffect(() => setPins({ points: new Map() }), [angleTarget, previewId])
  const angleProblem = Object.values(angleProblems).find((message) => message !== null)
  const current = useMemo<MannequinPose>(() => motion ? cutPose(motion, cutIndex) : entry?.pose ?? {}, [motion, cutIndex, entry])
  const shown = preview ?? current
  const where = motion && cut ? `컷 ${cutIndex + 1}` : entry ? entry.name : ''
  const editLock = !view ? '읽는 중' : playing ? '재생 중 · 고치기 잠김'
    : motion && !isKey ? `사이 컷 ${cutIndex + 1}` : poseSet && !entry ? '자세 없음' : null
  const editWhy = busy ? '저장 중' : editLock

  const withPose = (pose: MannequinPose, note?: string | null): MotionDoc | PoseSetDoc | null => {
    if (motion && cut) {
      const key = motion.keys[cut.id]
      const nextNote = note === undefined ? key?.note : note ?? undefined
      return { ...motion, keys: { ...motion.keys, [cut.id]: { pose, ease: key?.ease ?? 'step', ...(nextNote ? { note: nextNote } : {}) } } }
    }
    if (poseSet && entry) return { ...poseSet, poses: poseSet.poses.map((p) => (p.id === entry.id ? { ...p, pose } : p)) }
    return null
  }
  const commitPose = (requested: MannequinPose, words?: string): void => {
    const pose = withFixedFeet(requested, current)
    const next = withPose(pose)
    if (!next) return setPreview(null)
    if (JSON.stringify(pose) === JSON.stringify(current)) return setPreview(null)
    edit(next, `${where} · ${words ?? poseWords(ref, current, pose)}`)
  }
  const commitRef = useRef(commitPose)
  commitRef.current = commitPose

  // ── 모형과 보기 ──

  const previewModel = previews.find((p) => p.assetId === previewId && holdsPoses(ref, p.fit)) ?? null
  const view3d = useMemo(() => ({ azimuth: DIRECTION_AZIMUTH[sheetView.direction] ?? 270, elevation: sheetView.elevation }), [sheetView])
  const baseFit: MannequinFit = useMemo(() => previewModel ? { ...previewModel.fit, view: view3d } : previewFit(ref, view3d), [previewModel, ref, view3d])
  const ground = motion ? motionGround(motion) : 'floor'
  const sampled = useMemo(() => motion ? motionPose(baseFit, motion, cutIndex, shown) : shown, [baseFit, motion, cutIndex, shown])
  const fit: MannequinFit = useMemo(() => ({ ...baseFit, rest: sampled }), [baseFit, sampled])
  const model = useMemo(() => posedModel(baseFit, sampled, ground), [baseFit, sampled, ground])
  const latest = useRef({ fit, model })
  latest.current = { fit, model }
  // The key pose and, for a rootYCells motion, its cells per 키 unit: a drag saves into these (keptPose).
  const keyNow = useRef({ kept: shown, cellsPerUnit: null as number | null })
  keyNow.current = { kept: shown, cellsPerUnit: motion?.rootYCells ? rootCellsPerUnit(baseFit) : null }
  // One canvas for every cut (or every pose of the set): playing or picking never resizes the guide.
  const canvas = previewModel?.canvas ?? null
  const allPoses = useMemo(() => {
    if (!motion) return poseSet ? poseSet.poses.map((p) => p.pose) : [{}]
    const onSheet = motionForSheet(motion, baseFit, canvas)
    return onSheet.cuts.map((_, i) => motionPose(baseFit, onSheet, i))
  }, [baseFit, motion, poseSet, canvas])
  const guidePose = useMemo(() => {
    if (!motion) return sampled
    if (!preview) return allPoses[cutIndex] ?? sampled
    if (!canvas || !cut) return sampled
    const editing = { ...motion, keys: { ...motion.keys, [cut.id]: { pose: preview, ease } } }
    return motionPose(baseFit, motionForSheet(editing, baseFit, canvas), cutIndex)
  }, [motion, sampled, preview, allPoses, cutIndex, canvas, cut, ease, baseFit])
  // A character's 모형 keeps its 04 canvas in every view. The frame depends on the poses only, not on the cut shown,
  // so playback does not work it out again for every cut.
  const sampledPreview = preview && !previewModel ? sampled : null
  const frame = useMemo(() => sheetFrame(baseFit, sampledPreview ? [...allPoses, sampledPreview] : allPoses, canvas, ground), [baseFit, allPoses, sampledPreview, canvas, ground])
  const outsideCuts = motion ? frame.outside.filter((i) => i < motion.cuts.length).map((i) => i + 1) : []

  const pinsAt = (document: MotionDoc | PoseSetDoc): Map<string, Vector3> => {
    const points = new Map<string, Vector3>()
    if (!footPins?.size) return points
    const index = document.kind === 'motion' ? document.cuts.findIndex(({ id }) => id === angleTarget) : -1
    const pose = document.kind === 'motion' ? (index < 0 ? null : motionPose(baseFit, document, index))
      : document.poses.find(({ id }) => id === angleTarget)?.pose
    if (!pose) return points
    const posed = posedModel(baseFit, pose, document.kind === 'motion' ? motionGround(document) : 'floor')
    for (const part of footPins.keys()) {
      const at = reachPosition(posed, { part, at: 'tip' })
      if (at) points.set(part, at)
    }
    return points
  }

  const withFixedFeet = (pose: MannequinPose, fallback: MannequinPose): MannequinPose => {
    if (!footPins?.size) return pose
    let kept = pose
    const sample = (raw: MannequinPose): MannequinPose => motion ? motionPose(baseFit, motion, cutIndex, raw) : raw
    const holds = (model: PosedModel): boolean => [...footPins].every(([part, target]) =>
      (reachPosition(model, { part, at: 'tip' })?.distanceTo(target) ?? Infinity) <= 0.002)
    if (holds(posedModel(baseFit, sample(kept), ground))) return pose
    for (let pass = 0; pass < 3; pass++) {
      for (const [part, target] of footPins) {
        const before = sample(kept)
        const reach = createMannequinReach(baseFit, before, { part, at: 'tip' }, ground, kept)
        if (!reach) continue
        const { pose: solved } = reach.aim(target)
        kept = keptPose(kept, before, solved, Object.keys(solved), keyNow.current.cellsPerUnit).pose
      }
      if (holds(posedModel(baseFit, sample(kept), ground))) return kept
      if (footPins.size === 1) break
    }
    setProblem('발 위치 고정 · 닿을 수 있는 곳에서 멈춤')
    return fallback
  }
  const startFootHold = (fixedHeight = false): FootHold | null => {
    if (!footPins?.size) return null
    const sample = (raw: MannequinPose): MannequinPose => motion ? motionPose(baseFit, motion, cutIndex, raw) : raw
    const hold = createFootHold(baseFit, current, sample, ground, footPins, fixedHeight)
    return (pose, previous) => {
      const next = hold(pose, previous)
      if (next === previous) setProblem('발 위치 고정 · 닿을 수 있는 곳에서 멈춤')
      return next
    }
  }
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const modeRef = useRef(mode)
  modeRef.current = mode
  const ringRef = useRef(ringAngle?.name ?? null)
  ringRef.current = ringAngle?.name ?? null
  const lockRef = useRef(editWhy)
  lockRef.current = editWhy

  const previewDrag = (start: DragStart, pose: MannequinPose): void => {
    if (!start.hold) {
      start.last = pose
      setPreview(pose)
      return
    }
    gizmoFrames.move(() => {
      const previous = start.last ?? start.kept
      start.last = start.hold?.(pose, previous) ?? pose
      setPreview(start.last)
      return poseMoved(previous, start.last)
    })
  }

  const onDrag = useCallback((standIn: Object3D, turned: RingTurn): void => {
    const start = dragStart.current
    const { fit: now } = latest.current
    if (!start || lockRef.current) return
    const t = bodyPlanFor(now)
    const pid = selectedRef.current === ROOT ? null : selectedRef.current
    const def = pid ? partDef(t, pid) ?? null : null
    if (modeRef.current === 'rotate') {
      const name = ringRef.current
      const angle = (def ? def.angles : rootAngles()).find((a) => a.name === name)
      if (!name || !angle || turned.axis !== angle.axis) return
      const key = `${pid ?? ROOT}.${name}`
      const { rest, stopped } = ringValue({ ...now, rest: start.pose }, pid, name, start.pose[key] ?? 0, turned.degrees, turned.snap)
      setProblem(stopped ? `${stopped} · 끝에서 멈춤` : null)
      previewDrag(start, keptPose(start.kept, start.pose, rest, [key], start.cellsPerUnit).pose)
      return
    }
    standIn.updateMatrixWorld(true)
    const delta = new Vector3().setFromMatrixPosition(standIn.matrixWorld).sub(start.standIn)
    // Every value comes from the pose taken when the drag began (the 모형 editor builds on its current fit instead).
    const { rest, stopped } = def ? partMove(start.pose, start.pose, def, delta.applyMatrix4(start.toParent)) : rootMove(start.pose, start.pose, delta)
    const axes = (['x', 'y', 'z'] as const).map((axis) => `${pid ?? ROOT}.${axis}`)
    const pinnedHeight = !def && start.hold && start.cellsPerUnit === null
    const startHeight = start.pose['root.y'] ?? 0
    if (!def && start.cellsPerUnit === null && (pinnedHeight || startHeight < 0)) {
      const max = ROOT_MOVE.y[1]
      rest['root.y'] = Math.min(max, Math.max(pinnedHeight ? -max : startHeight, startHeight + delta.y))
    }
    const kept = keptPose(start.kept, start.pose, rest, axes, start.cellsPerUnit)
    // A rootYCells height has its own range in cells; below the floor the common root words would say 「배」.
    const cellsStop = !def && start.cellsPerUnit !== null && (kept.stopped || (start.pose['root.y'] ?? 0) + delta.y < ROOT_MOVE.y[0])
    const why = cellsStop ? '바닥에서 띄우기 · 0–2픽셀' : pinnedHeight && delta.y !== 0 ? null : stopped
    setProblem(why ? `${why} · 끝에서 멈춤` : null)
    previewDrag(start, kept.pose)
  }, [gizmoFrames])

  const viewport = useMannequinViewport({
    dragStart: () => {
      setDragging(true)
      const { fit: now, model: posed } = latest.current
      const pid = selectedRef.current === ROOT ? null : selectedRef.current
      const parent = parentFrame(now, posed, now.rest, pid)
      const world = pid ? posed.world.get(pid) ?? parent : parent
      dragStart.current = {
        pose: now.rest, standIn: new Vector3().setFromMatrixPosition(world), toParent: new Matrix4().extractRotation(parent).invert(),
        ...keyNow.current, last: null, hold: startFootHold(!pid && modeRef.current === 'translate' && keyNow.current.cellsPerUnit === null)
      }
    },
    drag: onDrag,
    dragEnd: () => {
      const start = dragStart.current
      gizmoFrames.finish(() => {
        setDragging(false)
        dragStart.current = null
        if (start && !lockRef.current) commitRef.current(start.last ?? start.kept)
      })
    }
  })
  const { viewer, viewSize } = viewport

  useEffect(() => viewer.current?.setModel(model, selected === ROOT ? null : selected), [model, selected])
  const fitIdentity = view ? `${templateId}/${templateVersion}/${previewModel?.assetId ?? ''}` : ''
  useEffect(() => {
    if (fitIdentity) viewer.current?.fitModel()
  }, [viewer, fitIdentity, more])
  const [fitCount, setFitCount] = useState(0)
  const fitView = (): void => {
    viewer.current?.fitModel()
    setOrbit((o) => ({ ...o, zoom: 1 }))
    setFitCount((n) => n + 1)
  }
  useEffect(() => viewer.current?.setOrbit(orbit), [orbit])
  useEffect(() => {
    if (!dragging) viewer.current?.setGizmo(selected ? gizmoFor(fit, model, selected, mode, !!editWhy, ringAngle?.name ?? null) : null)
  }, [fit, model, selected, mode, editWhy, ringAngle, dragging])
  useEffect(() => {
    // The canvas can take the pointer while keyboard focus is outside the editor.
    const cancelDrag = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || (!dragStart.current && !reachDrag.current)) return
      event.preventDefault()
      event.stopPropagation()
      const gizmo = !!dragStart.current
      gizmoFrames.cancel()
      reachFrames.cancel()
      dragStart.current = null
      reachDrag.current = null
      reachStart.current = null
      if (gizmo) viewer.current?.resetGizmo()
      setDragging(false)
      setPreview(null)
      setProblem(null)
    }
    window.addEventListener('keydown', cancelDrag, true)
    return () => window.removeEventListener('keydown', cancelDrag, true)
  }, [viewer, gizmoFrames, reachFrames])
  const [handles, setHandles] = useState<{ ring: { x: number; y: number } | null; tip: { x: number; y: number } | null }>({ ring: null, tip: null })
  const reachPoint = useMemo(() => part ? { part: part.id, at: 'tip' as const } : null, [part])
  useEffect(() => {
    const v = viewer.current
    const ring = v && selected && mode === 'rotate' && ringAngle && !editWhy
      ? v.project(new Vector3().setFromMatrixPosition(angleFrame(fit, model, fit.rest, selected === ROOT ? null : selected, ringAngle.name)))
      : null
    const endpoint = reachPoint && reachParts(template, reachPoint).some(({ angles }) => angles.some(({ name }) => name !== 'spin'))
      ? reachPosition(model, reachPoint) : null
    setHandles({ ring, tip: v && endpoint && !editLock ? v.project(endpoint) : null })
  }, [fit, model, selected, mode, editWhy, editLock, ringAngle, orbit, viewSize, reachPoint, template, fitCount])
  const tip = handles.tip
  const canPin = !!part && (template.contactWays ? template.contactWays[part.id] === 'plant' : template.contacts.includes(part.id))
  const togglePin = (): void => {
    if (!reachPoint) return
    const points = new Map(footPins)
    if (!points.delete(reachPoint.part)) {
      const at = reachPosition(model, reachPoint)
      if (at) points.set(reachPoint.part, at)
    }
    setPins({ cut: angleTarget, points })
    setProblem(null)
  }
  const reachAt = (reach: NonNullable<ReturnType<typeof createMannequinReach>>, dx: number, dy: number, animate = false): { pose: MannequinPose; settling: boolean } | null => {
    const delta = viewer.current?.planeDelta(dx, dy)
    if (!delta) return null
    const target = reach.origin.clone().add(delta)
    const { pose, stopped, settling } = animate ? reach.step(target) : { ...reach.aim(target), settling: false }
    const sampledStart = reachStart.current
    if (!sampledStart) return null
    setProblem(stopped ? '닿을 수 있는 곳에서 멈춤' : null)
    return { pose: keptPose(sampledStart.kept, sampledStart.sampled, pose, Object.keys(pose), keyNow.current.cellsPerUnit).pose, settling }
  }
  const reachStart = useRef<{ kept: MannequinPose; sampled: MannequinPose } | null>(null)
  const startReach = (): ReturnType<typeof createMannequinReach> => {
    if (!reachPoint || editWhy || (footPins?.has(reachPoint.part) ?? false)) return null
    reachStart.current = { kept: current, sampled }
    return createMannequinReach(baseFit, sampled, reachPoint, ground, current)
  }
  const endReach = (pointer: number, save: boolean): void => {
    const drag = reachDrag.current
    if (!drag || drag.released || drag.pointer !== pointer) return
    const finish = (): void => {
      reachDrag.current = null
      reachStart.current = null
      setDragging(false)
      if (save && drag.last) commitPose(drag.last)
      else {
        setPreview(null)
        setProblem(null)
      }
    }
    if (save) {
      drag.released = true
      reachFrames.finish(finish)
    } else {
      reachFrames.cancel()
      finish()
    }
  }
  const queuedTip = useRef<{ dx: number; dy: number } | null>(null)
  useEffect(() => { queuedTip.current = null }, [angleTarget, selected, previewId])
  const stepTip = (dx: number, dy: number): void => {
    const reach = startReach()
    if (!reach) return
    const next = reachAt(reach, dx, dy)
    reachStart.current = null
    if (next) commitPose(next.pose)
  }
  useEffect(() => {
    const queued = queuedTip.current
    if (busy || !queued) return
    queuedTip.current = null
    stepTip(queued.dx, queued.dy)
  })
  const tipHandle = tip && reachPoint && !footPins?.has(reachPoint.part) ? (
    <button key={selected} type="button" className="mq-reach-handle" aria-label={`${partLabel} 끝 끌기`} title="끝 끌기 · 방향키로 옮기기"
      style={{ left: tip.x, top: tip.y }}
      onPointerDown={(event) => {
        if (event.button !== 0 || reachDrag.current) return
        const reach = startReach()
        if (!reach) return
        event.currentTarget.setPointerCapture(event.pointerId)
        reachDrag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, reach, last: null, hold: startFootHold() }
        setDragging(true)
      }}
      onPointerMove={(event) => {
        const drag = reachDrag.current
        if (!drag || drag.released || drag.pointer !== event.pointerId) return
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y
        reachFrames.move(() => {
          const next = reachAt(drag.reach, dx, dy, true)
          if (!next) return false
          const previous = drag.last ?? current
          drag.last = drag.hold?.(next.pose, previous) ?? next.pose
          setPreview(drag.last)
          return next.settling || (!!drag.hold && poseMoved(previous, drag.last))
        })
      }}
      onPointerUp={(event) => endReach(event.pointerId, true)}
      onPointerCancel={(event) => endReach(event.pointerId, false)}
      onLostPointerCapture={(event) => endReach(event.pointerId, false)}
      onKeyDown={(event) => {
        const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
        if (!delta || reachDrag.current) return
        event.preventDefault()
        const step = event.shiftKey ? 16 : 4
        const dx = delta[0] * step, dy = delta[1] * step
        if (!busyRef.current) return stepTip(dx, dy)
        const queued = queuedTip.current
        queuedTip.current = { dx: (queued?.dx ?? 0) + dx, dy: (queued?.dy ?? 0) + dy }
      }} />
  ) : null

  const curlPart = part?.curl ? model.parts.find(({ id }) => id === part.id) : undefined
  const curlWorld = part ? model.world.get(part.id) : undefined
  const [curlAt, setCurlAt] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    setCurlAt(curlPart && curlWorld ? viewer.current?.project(partMiddle(curlPart).applyMatrix4(curlWorld)) ?? null : null)
  }, [curlPart, curlWorld, orbit, viewSize, fitCount])
  const curlHandle = part && curlPart && curlWorld && curlAt && !editLock ? (
    <CurlHandle key={`${part.id}/${angleTarget}`} def={part} part={curlPart} world={curlWorld} pose={current} at={{ left: curlAt.x, top: curlAt.y }} locked={!!editWhy}
      planeDelta={(dx, dy) => viewer.current?.planeDelta(dx, dy) ?? null}
      onPreview={(pose) => setPreview(pose && withFixedFeet(pose, current))} onCommit={(pose) => commitPose(pose)} onDragging={setDragging} />
  ) : null

  // ── 가이드 ──

  const { panel: guidePanel, size: guideSize } = usePixelPanel()
  const guideCells = useMemo(() => more
    ? new ImageData(new Uint8ClampedArray(cutRgba(frame.fit, guidePose, frame.width, frame.height, joints, ground)), frame.width, frame.height)
    : null, [frame, guidePose, joints, ground, more])
  const guideFrame = useMemo(() => pixelFrame(guideCells, { x: 0, y: 0, width: frame.width, height: frame.height }),
    [guideCells, frame.width, frame.height])
  const guideZoom = pixelZoom(guideFrame, guideSize)
  useEffect(() => {
    if (guideCells) drawScaled(guideCells, [[small.current, 1], [zoomed.current, guideZoom, guideFrame]])
  }, [guideCells, guideZoom, guideFrame])

  // ── 재생 ──

  // The cut on screen comes from the time since 재생 and each cut's start, so a late timer never pushes later cuts back.
  const playFrom = useRef(0)
  playFrom.current = cutIndex
  useEffect(() => {
    if (!playing || !motion) return
    return playMotion(motion, playFrom.current, (at) => setCutId(motion.cuts[at].id), () => setPlaying(false))
  }, [playing, motion])

  // ── 값 칸 ──

  const keys = poseKeys(template).filter((k) => k.part === (part?.id ?? ROOT))
  const controls = poseKeys(template).filter((k) => k.part === CONTROL_PART)
  const stops = controls.length ? controlStops(template, shown) : []
  const previewValue = (key: string, value: number | null): void => {
    if (value === null) return setPreview(null)
    setPreview(withFixedFeet({ ...current, [key]: value }, current))
  }
  const commitValue = (key: string, value: number): void => {
    const next = { ...current }
    if (value === 0) delete next[key]
    else next[key] = value
    commitPose(next)
  }
  const angles = partAngles.length ? (
    <div key={angleTarget} className="pm-angles" role="group" aria-label="돌리기 각도">
      {partAngles.map((angle) => {
        const key = `${part?.id ?? ROOT}.${angle.name}`
        const active = mode === 'rotate' && angle.name === ringAngle?.name
        return (
          <div className="pm-angle" key={key}>
            <NumberField label={angle.label} value={current[key] ?? 0} min={angle.min} max={angle.max} unit="°" disabledWhy={editWhy}
              keepInvalid displayValue={dragging && active && preview ? preview[key] ?? 0 : undefined}
              onPreview={(value) => previewValue(key, value)} onCommit={(value) => commitValue(key, value)}
              onProblem={(message) => setAngleProblems((previous) => ({ ...previous, [key]: message }))} />
            <button type="button" className="ed-btn-sm" aria-label={`${angle.label} 고리`} aria-pressed={active}
              onClick={() => { setRing(angle.name); setMode('rotate'); setProblem(null) }}>{active ? '고리 선택됨' : '고리 선택'}</button>
          </div>
        )
      })}
    </div>
  ) : <p className="dim-text pm-why">{partLabel} · 안 돌림 · 옮기기 가능</p>
  const moreFields = (
    <>
      <div className="mq-group">
        {keys.filter((k) => k.unit === '키').map((k) => k.key === 'root.y' && motion?.rootYCells
          ? <ReadRow key={k.key} label="바닥에서 띄우기" value={`${numberText(shown[k.key] ?? 0)}픽셀`} range="0–2픽셀" />
          : <ReadRow key={k.key} label={k.label} value={heightText(shown[k.key] ?? 0)} range={rangeWords(k)} />)}
      </div>
      <p className="dim-text pm-why">길이·굵기·관절 자리 · 캐릭터의 모형에서 조절</p>
      {!part && controls.length ? (
        // M11f: the body plan's 조절값, keyed like angles (a key without one blends from 0).
        <div className="mq-group" role="group" aria-label="조절값">
          <span className="mq-group-label">조절값 · 값 1이 저장한 자세</span>
          {controls.map((k) => {
            const steps = controlSteps(k)
            const now = current[k.key] ?? 0
            return <StepChips key={k.key} label={k.label} steps={steps} value={now} disabledWhy={editWhy} stacked original format={numberText}
              onPreview={(n) => previewValue(k.key, n)} onPick={(n) => commitValue(k.key, n)} />
          })}
          <p className="dim-text pm-why">{stops.length ? `범위 끝: ${stops.join(', ')}` : ''}</p>
        </div>
      ) : null}
    </>
  )

  // ── 자세 모음 칸 ──

  const otherLabel = part ? otherSideLabel(ref, part.id) : null
  const flipWhy = editWhy
  const copyWhy = editWhy ?? (!part ? '부위 먼저' : !otherLabel ? `${part.label} · 가운데 부위` : null)
  const flip = (): void => {
    const pose = flipPose(ref, current)
    // W56b: mirrored, the weapon turns the other way from the hand.
    if (!motion || !cut?.weaponAngle) return commitPose(pose, '좌우 뒤집기')
    const kept = withFixedFeet(pose, current)
    if (kept === current && kept !== pose) return
    const next = withPose(kept)
    if (!next || next.kind !== 'motion') return
    edit({ ...next, cuts: next.cuts.map((c) => (c.id === cut.id ? { ...c, weaponAngle: -(c.weaponAngle ?? 0) } : c)) }, `${where} · 좌우 뒤집기`)
  }
  const copy = (): void => {
    if (!part) return
    const next = copyToOtherSide(ref, current, part.id)
    if (next) commitPose(next, `${part.label} 값을 ${otherLabel}에 복사`)
  }
  const chosen = panelDoc?.poses.find((p) => p.id === listPose) ?? null
  const actOnSet = (next: PoseSetDoc, reason: string, select?: string): void => {
    if (!panelSet || !setId) return
    if (kind === 'poses') {
      edit(next, reason)
      if (select) setPoseId(select)
      return
    }
    void perform(async () => {
      const result = await window.aixelMannequinLibrary.act(root, 'poses', setId, { type: 'edit', hash: panelSet.hash, reason, document: next })
      if (!result.ok) throw new Error(result.error)
      setSetView2(result.value)
      if (select) setListPose(select)
      await readItems()
    })
  }
  const newPoseId = (list: PoseEntry[]): string => {
    let n = list.length + 1
    while (list.some((p) => p.id === `p${n}`)) n++
    return `p${n}`
  }
  /** 「자세로 저장」: the pose shown now under a name; an existing name asks first (덮어쓰기 or a new name). */
  const savePose = (overwrite: boolean): void => {
    if (!panelDoc) return
    const trimmed = name.trim()
    if (!trimmed) return setProblem('자세 이름 필요')
    const same = panelDoc.poses.find((p) => p.name === trimmed)
    if (same && !overwrite) return setConflict(trimmed)
    setConflict(null)
    const source = motion ? `컷 ${cutIndex + 1}` : entry?.name ?? ''
    // W232: a set of a body that curls less moves to this one's version, or the curled value could not be kept there.
    const known = new Set(poseKeys(bodyPlanFor(panelDoc)).map(({ key }) => key))
    const templateVersion = Object.keys(shown).every((key) => known.has(key)) ? panelDoc.templateVersion : ref.templateVersion
    if (same) return actOnSet({ ...panelDoc, templateVersion, poses: panelDoc.poses.map((p) => (p.id === same.id ? { ...p, pose: shown } : p)) }, `자세 「${trimmed}」 덮어쓰기 · ${source}에서`, same.id)
    const added: PoseEntry = { id: newPoseId(panelDoc.poses), name: trimmed, note: source ? `${source}에서 저장` : '', pose: shown }
    actOnSet({ ...panelDoc, templateVersion, poses: [...panelDoc.poses, added] }, `자세 「${trimmed}」 저장 · ${source}에서`, added.id)
  }
  const loadPose = (): void => {
    if (!chosen || !motion || !cut) return
    const kept = withFixedFeet(chosen.pose, current)
    if (kept === current && kept !== chosen.pose) return
    const next = withPose(kept, `자세: ${chosen.name}`)
    if (next) edit(next, `컷 ${cutIndex + 1} · 자세 「${chosen.name}」 불러오기`)
  }
  const saveWhy = busy ? '저장 중' : !panelDoc ? '자세 모음 읽는 중' : playing ? '재생 멈춤 먼저' : null
  const loadWhy = busy ? '저장 중' : playing ? '재생 멈춤 먼저' : !chosen ? '자세 고르기' : null

  const posePanel = kind === 'poses' && poseSet ? (
    <>
      <div className="pm-actions">
        <button type="button" className="ed-btn-sm" disabled={!!saveWhy} onClick={() => {
          const added: PoseEntry = { id: newPoseId(poseSet.poses), name: `새 자세 ${poseSet.poses.length + 1}`, note: '', pose: {} }
          actOnSet({ ...poseSet, poses: [...poseSet.poses, added] }, `자세 「${added.name}」 더하기`, added.id)
        }}>새 자세</button>
        <button type="button" className="ed-btn-sm" disabled={!!saveWhy || !entry} onClick={() => {
          if (!entry) return
          const rest = poseSet.poses.filter((p) => p.id !== entry.id)
          edit({ ...poseSet, poses: rest }, `자세 「${entry.name}」 지우기`)
          setPoseId(rest[0]?.id ?? null)
        }}>지우기</button>
        <button type="button" className="ed-btn-sm" disabled={!!saveWhy || !entry || !name.trim() || poseSet.poses.some((p) => p.name === name.trim())} onClick={() => {
          if (!entry) return
          edit({ ...poseSet, poses: poseSet.poses.map((p) => (p.id === entry.id ? { ...p, name: name.trim() } : p)) }, `자세 「${entry.name}」 이름을 「${name.trim()}」로`)
        }}>이름 바꾸기</button>
      </div>
    </>
  ) : null

  const poseStrip = panelDoc ? (
    <div className="pm-pose-strip" role="group" aria-label="자세 고르기">
      {motion ? (
        <div className="pm-pose-source">
          <select aria-label="자세 모음" value={setId ?? ''} onChange={(e) => { setSetId(e.target.value); setListPose(null) }}>
            {sets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button type="button" className="ed-btn-sm" disabled={!!loadWhy} title={loadWhy ?? undefined} onClick={loadPose}>이 컷에 불러오기</button>
        </div>
      ) : null}
      <div className="pm-strip">
        {panelDoc.poses.map((pose) => (
          <button key={pose.id} type="button" className="pm-pose-tile" aria-pressed={pose.id === (motion ? listPose : entry?.id)}
            disabled={busy || dragging} title={pose.note || pose.name}
            onClick={() => {
              if (motion) setListPose(pose.id)
              else { setPoseId(pose.id); setPreview(null); setProblem(null) }
            }}>
            <PoseThumbnail fit={baseFit} pose={pose.pose} ground={ground} />
            <span>{pose.name}</span>
          </button>
        ))}
      </div>
    </div>
  ) : null

  // ── 컷 띠와 키 칸 ──

  const cutWhy = busy ? '저장 중' : playing ? '재생 중 · 고치기 잠김' : null
  const setCuts = (next: MotionDoc, reason: string, select?: string): void => {
    edit(next, reason)
    if (select !== undefined) setCutId(select)
  }
  // W56b: only for a character with a weapon part (or a motion that already turns one), since others have no weapon.
  const showWeapon = !!motion && (!!previewModel?.weapon || motion.cuts.some((c) => c.weaponAngle))
  const setWeapon = (id: string, angle: number): void => {
    if (!motion) return
    const at = motion.cuts.findIndex((c) => c.id === id)
    const before = motion.cuts[at]
    if (!before || (before.weaponAngle ?? 0) === angle) return
    const cuts = motion.cuts.map((c) => {
      if (c.id !== id) return c
      const { weaponAngle: _, ...rest } = c
      return angle ? { ...rest, weaponAngle: angle } : rest
    })
    setCuts({ ...motion, cuts }, `컷 ${at + 1} · 무기 각도 ${before.weaponAngle ?? 0}° → ${angle}°`)
  }
  const setMs = (id: string, ms: number): void => {
    if (!motion) return
    const at = motion.cuts.findIndex((c) => c.id === id)
    const before = motion.cuts[at]
    if (!before || before.ms === ms) return
    setCuts({ ...motion, cuts: motion.cuts.map((c) => (c.id === id ? { ...c, ms } : c)) }, `컷 ${at + 1} · ${before.ms}ms → ${ms}ms`)
  }
  // M15a: a cut's time is dragged from the grip at its right end; the drag is one edit when let go.
  const gripStart = (c: MotionDoc['cuts'][number], event: React.PointerEvent<HTMLElement>): void => {
    event.stopPropagation()
    if (cutWhy) return setProblem(cutWhy)
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    grip.current = { id: c.id, from: c.ms, x: event.clientX, ms: c.ms }
    setMsDrag({ id: c.id, ms: c.ms })
  }
  const gripMove = (event: React.PointerEvent<HTMLElement>): void => {
    const g = grip.current
    if (!g) return
    const raw = Math.round((g.from + (event.clientX - g.x) * MS_PER_PIXEL) / 10) * 10
    const ms = Math.min(MS_LIMIT.max, Math.max(MS_LIMIT.min, raw))
    setProblem(ms !== raw ? `끝에서 멈춤` : null)
    grip.current = { ...g, ms }
    setMsDrag({ id: g.id, ms })
  }
  const gripEnd = (): void => {
    const g = grip.current
    grip.current = null
    setMsDrag(null)
    if (g) setMs(g.id, g.ms)
  }
  const addCut = (): void => {
    if (!motion || !cut) return
    const added = { id: newCutId(motion.cuts), label: '', ms: cut.ms, ...(cut.weaponAngle ? { weaponAngle: cut.weaponAngle } : {}) }
    const list = [...motion.cuts.slice(0, cutIndex + 1), added, ...motion.cuts.slice(cutIndex + 1)]
    setCuts({ ...motion, cuts: list }, `컷 ${cutIndex + 2} 더하기`, added.id)
  }
  const removeCut = (): void => {
    if (!motion || !cut) return
    const list = motion.cuts.filter((c) => c.id !== cut.id)
    const keys = Object.fromEntries(Object.entries(motion.keys).filter(([k]) => k !== cut.id))
    // The new first cut keeps the pose it had, as a key.
    if (cutIndex === 0 && !keys[list[0].id]) keys[list[0].id] = { pose: cutPose(motion, 1), ease: motion.keys[cut.id]?.ease ?? 'step' }
    setCuts({ ...motion, cuts: list, keys, hit: motion.hit?.cutId === cut.id ? null : motion.hit }, `컷 ${cutIndex + 1} 지우기`, list[Math.min(cutIndex, list.length - 1)].id)
  }
  const moveCut = (by: -1 | 1): void => {
    if (!motion || !cut) return
    const to = cutIndex + by
    const list = [...motion.cuts]
    ;[list[cutIndex], list[to]] = [list[to], list[cutIndex]]
    setCuts({ ...motion, cuts: list }, `컷 ${cutIndex + 1}을 ${to + 1}번째로`, cut.id)
  }
  const firstWhy = (to: number): string | null => {
    if (!motion) return null
    const list = [...motion.cuts]
    ;[list[cutIndex], list[to]] = [list[to], list[cutIndex]]
    return motion.keys[list[0].id] ? null : '첫 컷 · 키 컷'
  }
  const removeWhy = cutWhy ?? (cuts.length <= 1 ? '컷 1개' : null)
  const addWhy = cutWhy ?? (cuts.length >= 24 ? '컷 24개 한도' : null)
  const backWhy = cutWhy ?? (cutIndex === 0 ? '맨 앞 컷' : firstWhy(cutIndex - 1))
  const forwardWhy = cutWhy ?? (cutIndex >= cuts.length - 1 ? '맨 뒤 컷' : firstWhy(cutIndex + 1))
  const keyWhy = cutWhy ?? (isKey && cutIndex === 0 ? '첫 컷 · 키 컷' : null)
  const toggleKey = (): void => {
    if (!motion || !cut) return
    if (isKey) {
      const keys = Object.fromEntries(Object.entries(motion.keys).filter(([k]) => k !== cut.id))
      return setCuts({ ...motion, keys }, `컷 ${cutIndex + 1} 사이로`)
    }
    setCuts({ ...motion, keys: { ...motion.keys, [cut.id]: { pose: current, ease: 'step' } } }, `컷 ${cutIndex + 1} 키로`)
  }

  const cutThumbnails = useMemo(() => motion?.cuts.map((_, i) => motionPose(baseFit, motion, i)) ?? [], [baseFit, motion])
  const strip = motion ? (
    <div className="pm-strip" role="list" aria-label="컷 띠">
      {motion.cuts.map((c, i) => {
        const key = motion.keys[c.id]
        return (
          <button key={c.id} type="button" role="listitem" className="pm-cut" aria-pressed={i === cutIndex} aria-label={`컷 ${i + 1}`}
            style={{ background: i === cutIndex ? '#333333' : '#1a1a1a' }} onClick={() => { pickCut(i); setPreview(null); setProblem(null) }}>
            <PoseThumbnail fit={baseFit} pose={cutThumbnails[i]} ground={ground} />
            <span className="pm-cut-head">컷 {i + 1}{i === cutIndex ? ' · 고름' : ''}</span>
            <span className="pm-cut-line">{c.label || '이름 없음'}</span>
            <span className="pm-cut-line">{msDrag?.id === c.id ? msDrag.ms : c.ms}ms · {key ? i === 0 ? '첫 컷 · 키 컷' : '키 컷' : '사이 컷'}</span>
            <span className="pm-cut-line dim-text" hidden={!more || !key?.note} title={key?.note}>{key?.note}</span>
            <span className="pm-cut-line" style={{ color: '#fbbf24' }}>{outsideCuts.includes(i + 1) ? '캔버스 밖으로 나감' : ''}</span>
            <span className="pm-cut-grip" hidden={!more} aria-label={`컷 ${i + 1} 시간 끌기`}
              onPointerDown={(e) => gripStart(c, e)} onPointerMove={gripMove} onPointerUp={gripEnd} onPointerCancel={gripEnd} onClick={(e) => e.stopPropagation()} />
          </button>
        )
      })}
    </div>
  ) : null

  const keyPanel = motion && cut ? (
    <div className="pm-actions" role="group" aria-label="컷 값">
      <label className="pm-inline">이름
        <input key={`${cut.id}-${cut.label}`} className="pm-text" defaultValue={cut.label} disabled={!!cutWhy} aria-label="컷 이름"
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
          onBlur={(e) => { const label = e.currentTarget.value.trim(); if (label !== cut.label) setCuts({ ...motion, cuts: motion.cuts.map((c) => (c.id === cut.id ? { ...c, label } : c)) }, `컷 ${cutIndex + 1} 이름 「${label}」`) }} />
      </label>
      <div className="pm-ms pm-ms-chips">
        <StepChips key={cut.id} label="시간 ms" steps={MS_STEPS} value={cut.ms} disabledWhy={cutWhy} now={stepFor(MS_STEPS, cut.ms) ? '' : `${cut.ms}ms`}
          onPick={(ms) => setMs(cut.id, ms)} typed={{ min: MS_LIMIT.min, max: MS_LIMIT.max, unit: 'ms', onTyped: (ms) => setMs(cut.id, ms) }} />
      </div>
      {showWeapon ? (
        <div className="pm-ms pm-ms-chips" title="무기만 돌림 · 손을 축으로 · +는 반시계 · 지은 동작에서 보임">
          <StepChips key={`weapon-${cut.id}`} label="무기 각도 °" steps={WEAPON_STEPS} value={cut.weaponAngle ?? 0} disabledWhy={cutWhy}
            now={stepFor(WEAPON_STEPS, cut.weaponAngle ?? 0) ? '' : `${cut.weaponAngle}°`} onPick={(angle) => setWeapon(cut.id, angle)}
            typed={{ min: WEAPON_ANGLE_LIMIT.min, max: WEAPON_ANGLE_LIMIT.max, unit: '°', onTyped: (angle) => setWeapon(cut.id, angle) }} />
        </div>
      ) : null}
      <label className="pm-inline">사이 컷 채우기
        <select value={ease} disabled={!!cutWhy || !isKey} aria-label="사이 컷 채우기"
          onChange={(e) => { const ease = e.target.value as MotionDoc['keys'][string]['ease']; setCuts({ ...motion, keys: { ...motion.keys, [cut.id]: { ...motion.keys[cut.id], ease } } }, `컷 ${cutIndex + 1} 사이 컷 채우기 ${EASE_WORDS[ease]}`) }}>
          {EASES.map((e) => <option key={e} value={e}>{EASE_WORDS[e]}</option>)}
        </select>
      </label>
      <button type="button" className="ed-btn-sm pm-key-jump" disabled={!previousKey || playing} hidden={!previousKey}
        onClick={() => { pickCut(previousKeyIndex); setPreview(null); setProblem(null) }}>키 컷 {previousKeyIndex + 1}{ro(previousKeyIndex + 1)}</button>
      <button type="button" className="ed-btn-sm pm-key-toggle" disabled={!!keyWhy} onClick={toggleKey}>{isKey ? '◇ 사이로' : '◆ 키로'}</button>
      <span className="pm-chain">
        <span className="sc-footer-label">컷</span>
        <button type="button" className="ed-btn-sm" disabled={!!addWhy} onClick={addCut}>뒤에 더하기</button>
        <button type="button" className="ed-btn-sm" disabled={!!removeWhy} onClick={removeCut}>지우기</button>
        <button type="button" className="ed-btn-sm" disabled={!!backWhy} onClick={() => moveCut(-1)}>앞으로</button>
        <button type="button" className="ed-btn-sm" disabled={!!forwardWhy} onClick={() => moveCut(1)}>뒤로</button>
      </span>
      <span className="dim-text">{cutWhy ?? ([[isKey ? '◇ 사이로' : '◆ 키로', keyWhy], ['뒤에 더하기', addWhy], ['지우기', removeWhy], ['앞으로', backWhy], ['뒤로', forwardWhy]] as const)
        .filter(([, why]) => why).map(([button, why]) => `「${button}」 ${why}`).join(' · ')}</span>
    </div>
  ) : null

  const automatic = motion ? (
    <div className="pm-actions" role="group" aria-label="자동 값">
      <label className="pm-inline">바닥
        <select value={motion.ground ?? ''} disabled={!!cutWhy} onChange={(event) => {
          const value = event.target.value
          edit({ ...motion, ground: value === 'floor' || value === 'none' ? value : undefined }, '바닥 방식 바꾸기')
        }}>
          <option value="">몸 틀의 값</option><option value="floor">맞춤</option><option value="none">없음</option>
        </select>
      </label>
      {template.chainKinds?.filter((chain) => chain.kind === 'segments').map((chain) => {
        const axes = (['side', 'bend'] as const).filter((axis) => chain.parts.every((id) => partDef(template, id)?.angles.some((a) => a.name === axis)))
        if (!axes.length) return null
        const wave = motion.waves?.find(({ chain: name }) => name === chain.name)
        const label = partDef(template, chain.parts[0])?.label ?? chain.name
        const update = (next: MotionWave | null) => {
          const others = (motion.waves ?? []).filter(({ chain: name }) => name !== chain.name)
          edit({ ...motion, waves: next ? [...others, next] : others }, `${label} 물결 바꾸기`)
        }
        return (
          <div className="pm-row pm-chain" key={chain.name}>
            <OnOff label={`${label} 물결`} on={!!wave} disabledWhy={cutWhy}
              set={(on) => update(on ? { chain: chain.name, axis: axes[0], amplitude: 15, cycles: 1, grow: 0 } : null)} />
            {wave ? <>
              <select aria-label={`${label} 물결 축`} value={wave.axis} disabled={!!cutWhy}
                onChange={(e) => update({ ...wave, axis: e.target.value === 'side' ? 'side' : 'bend' })}>
                {axes.map((axis) => <option key={axis} value={axis}>{axis === 'side' ? '옆 휨' : '위아래 휨'}</option>)}
              </select>
              <StepChips label={`${label} 크기`} steps={WAVE_SIZE} value={Math.abs(wave.amplitude)} disabledWhy={cutWhy} original
                now={stepFor(WAVE_SIZE, Math.abs(wave.amplitude)) ? '' : `${numberText(Math.abs(wave.amplitude))}°`}
                onPick={(n) => update({ ...wave, amplitude: wave.amplitude < 0 ? -n : n })} />
              <OnOff label="반대로" on={wave.amplitude < 0} disabledWhy={cutWhy} set={(on) => update({ ...wave, amplitude: on ? -Math.abs(wave.amplitude) : Math.abs(wave.amplitude) })} />
              <StepChips label="횟수" steps={WAVE_CYCLES} value={wave.cycles} disabledWhy={cutWhy} original
                now={stepFor(WAVE_CYCLES, wave.cycles) ? '' : `${wave.cycles}번`} onPick={(n) => update({ ...wave, cycles: n })} />
              <StepChips label="끝으로" steps={WAVE_GROW} value={wave.grow} disabledWhy={cutWhy} original
                now={stepFor(WAVE_GROW, wave.grow) ? '' : `끝 ${numberText(1 + wave.grow)}배`} onPick={(n) => update({ ...wave, grow: n })} />
            </> : null}
          </div>
        )
      })}
      {template.chainKinds?.some((chain) => chain.kind === 'wheel') ? <>
        <StepChips label="컷마다 이동" steps={TRAVEL_STEPS} value={motion.travel} disabledWhy={cutWhy} original
          now={heightText(motion.travel)} onPick={(travel) => edit({ ...motion, travel }, '바퀴 이동 거리 바꾸기')} />
        <span className="dim-text">바퀴 · 이동 거리로 회전 · 무늬 {template.chainKinds.filter((chain) => chain.kind === 'wheel').map((chain) => chain.phases).join(', ')}장</span>
      </> : null}
    </div>
  ) : null

  const playRow = motion ? (
    <footer className="sc-footer pm-row">
      <button type="button" className="ed-btn-sm pm-play-toggle" disabled={busy || !!preview} onClick={() => { setPreview(null); setPlaying((p) => !p) }}>{playing ? '멈춤' : '재생'}</button>
      <button type="button" className="ed-btn-sm" disabled={playing || cutIndex === 0} onClick={() => pickCut(cutIndex - 1)}>한 컷 뒤</button>
      <button type="button" className="ed-btn-sm" disabled={playing || cutIndex >= cuts.length - 1} onClick={() => pickCut(cutIndex + 1)}>한 컷 앞</button>
      <OnOff label="반복" on={motion.loop} disabledWhy={cutWhy} set={(loop) => edit({ ...motion, loop }, loop ? '반복 켬' : '반복 끔')} />
      <span className="pm-play-state">{playing ? `재생 중 · 컷 ${cutIndex + 1}/${cuts.length} · ${cut?.ms ?? 0}ms` : '멈춤'} · 전체 {motionLength(cuts)}ms</span>
    </footer>
  ) : null

  // ── PNG 시트 ──

  const sheetWhy = busy ? '저장 중' : !view ? '읽는 중' : preview ? '저장 먼저' : null
  const saveSheet = (folder?: string): void => {
    if (!view || !motion) return
    setSaved(null)
    setSaveNote(null)
    setClash(null)
    void perform(async () => {
      const request = {
        hash: view.hash, direction: sheetView.direction, elevation: sheetView.elevation, zoom, joints,
        preview: previewModel ? { assetId: previewModel.assetId, version: previewModel.version } : null, ...(folder ? { folder, replace: true } : {})
      }
      const result = await window.aixelMannequinLibrary.saveSheet(root, id, request)
      if (!result.ok) throw new Error(result.error)
      if (!result.value) return setSaveNote('저장 취소')
      if (result.value.kind === 'clash') return setClash(result.value)
      setSaved(result.value)
    })
  }
  // A clash answer is for one request: another view, zoom, model or edit has to ask again before replacing anything.
  useEffect(() => setClash(null), [sheetView, zoom, joints, previewModel, view?.hash])
  const clashFiles = (files: string[]): string => {
    const cutFiles = files.filter((f) => f.includes('/'))
    const named = files.filter((f) => !f.includes('/'))
    return [...named, ...(cutFiles.length ? [`${cutFiles[0].split('/')[0]}/ 안 컷 PNG ${cutFiles.length}장`] : [])].join(', ')
  }
  const clashNote = clash ? [
    `「${clash.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? clash.folder}」 · 같은 이름 있음`,
    clash.overwrite.length ? `덮어쓸 파일 ${clash.overwrite.length}개 · ${clashFiles(clash.overwrite)}` : null,
    clash.remove.length ? `삭제할 PNG ${clash.remove.length}장 · ${clash.remove.join(', ')}` : null
  ].filter(Boolean).join(' · ') : null
  const outsideWords = outsideCuts.length && previewModel
    ? `PNG 미리보기에서 컷 ${outsideCuts.join(', ')} 잘림` : null
  const resultWarning = saved?.outside.length ? `저장한 PNG에서 컷 ${saved.outside.join(', ')} 잘림` : null
  const viewRow = (
    <div className="pm-actions">
      <label className="pm-inline">PNG 방향
        <select value={sheetView.direction} aria-label="방향" onChange={(e) => setSheetView((v) => ({ ...v, direction: e.target.value }))}>
          {Object.keys(DIRECTION_AZIMUTH).map((d) => <option key={d} value={d}>{DIRECTION_WORDS[d]}</option>)}
        </select>
      </label>
      <StepChips label="내려다보기" steps={SHEET_ELEVATIONS} value={sheetView.elevation} now=""
        onPick={(elevation) => setSheetView((v) => ({ ...v, elevation }))} />
      <label className="pm-inline">모형
        <select value={previewModel?.assetId ?? ''} aria-label="미리보기 모형" onChange={(e) => setPreviewId(e.target.value || null)}>
          <option value="">{template.label} 기본 체형</option>
          {previews.filter((p) => holdsPoses(ref, p.fit)).map((p) => <option key={p.assetId} value={p.assetId}>{p.name} · 모형 {p.version}판</option>)}
        </select>
      </label>
    </div>
  )
  const sheetRow = motion ? (
    <div className="pm-actions">
      {([1, 2, 4] as const).map((k) => (
        <button key={k} type="button" className="ed-btn-sm" aria-pressed={zoom === k} style={{ background: zoom === k ? '#404040' : 'transparent' }} onClick={() => setZoom(k)}>{k}배<span aria-hidden="true" style={{ visibility: zoom === k ? 'visible' : 'hidden' }}> ✓</span></button>
      ))}
      <OnOff label="관절 점" on={joints} set={setJoints} />
      <button type="button" className="ed-btn-sm" disabled={!!sheetWhy} onClick={() => saveSheet()}>{clash ? '다른 폴더에 저장' : 'PNG로 저장'}</button>
      {clash ? <button type="button" className="ed-btn-sm" disabled={!!sheetWhy} onClick={() => saveSheet(clash.folder)}>{clash.remove.length ? (clash.overwrite.length ? '덮어쓰기·삭제' : '삭제하고 저장') : '덮어쓰기'}</button> : null}
      {outsideWords || resultWarning ? <span className="pm-sheet-warning" role="status">{resultWarning ?? outsideWords}</span> : null}
      <span className="dim-text pm-saved" title={clash?.folder ?? saved?.folder}>{sheetWhy ?? saveNote
        ?? clashNote
        ?? (saved ? `저장함 · ${saved.files.length}개 파일 · ${saved.folder}` : null)}</span>
    </div>
  ) : null

  // ── 머리글 ──

  const confirmWhy = poseCopy ? '자세 화면에서 키 컷을 확정하세요' : busy ? '저장 중' : !view ? '읽는 중' : angleProblem ? '각도 범위 밖 · Esc'
    : preview ? '저장 또는 Esc 먼저' : view.confirmWhy
  const undoWhy = busy ? '저장 중' : !view?.undoReason ? '되돌릴 편집 없음' : null
  const redoWhy = busy ? '저장 중' : !view?.redoReason ? '다시 할 편집 없음' : null
  const saveState = error || (busy ? '저장 중…' : !view ? '읽는 중…' : angleProblem ? '각도 범위 밖 · Esc' : preview ? '미리 보는 중 · Esc로 취소'
    : view.confirmWhy ? `확정한 ${view.version}판` : '작업본에 저장됨')
  function key(event: React.KeyboardEvent): void {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName)
    if (event.key === 'Escape' && !typing && preview) {
      setPreview(null)
      setProblem(null)
      return
    }
    if (event.key === 'Escape' && !typing && more) {
      setMore(false)
      moreButton.current?.focus()
      return
    }
    if (dragging) return
    if (!(event.ctrlKey || event.metaKey) || shortcutKey(event) !== 'z' || typing || !view) return
    event.preventDefault()
    if (event.shiftKey ? !redoWhy : !undoWhy) act({ type: event.shiftKey ? 'redo' : 'undo', hash: view.hash })
  }
  const depth = (def: PartDef): number => (def.parent ? 1 + depth(partDef(template, def.parent) ?? { ...def, parent: null }) : 1)
  const title = kind === 'poses' ? '자세 모음' : '내 동작'

  const leave = (open: () => void): boolean => {
    if (busyRef.current) return false
    if (dragStart.current || reachDrag.current) {
      if (!gizmoFrames.flush() && !reachFrames.flush()) return false
      if (busyRef.current) {
        leaveAfterSave.current = open
        return false
      }
      open()
      return true
    }
    if ((preview || angleProblem) && !window.confirm('미리 보는 값을 취소하고 나갈까요?')) return false
    open()
    return true
  }
  const back = (): void => { leave(onBack) }
  const toolbar = (
    <div className="pm-toolbar" role="toolbar" aria-label="자세 편집 도구">
      {(['rotate', 'translate'] as const).map((value) => (
        <button key={value} type="button" className="ed-btn-sm" aria-pressed={mode === value} disabled={dragging}
          onClick={() => { setMode(value); setProblem(null) }}>{modeHelp(value === 'translate' && part ? 'nudge' : value, !!part)}</button>
      ))}
      {VIEW_PRESETS.map((p) => (
        <button key={p.label} type="button" className="ed-btn-sm" disabled={dragging} aria-pressed={sheetView.direction === p.direction && sheetView.elevation === p.elevation}
          onClick={() => { setSheetView({ direction: p.direction, elevation: p.elevation }); setOrbit((o) => ({ ...o, azimuth: DIRECTION_AZIMUTH[p.direction], elevation: p.elevation })) }}>{p.label}</button>
      ))}
      <button type="button" className="ed-btn-sm" disabled={dragging} onClick={fitView}>맞춰 보기</button>
      <button type="button" className="ed-btn-sm" disabled={dragging || !!undoWhy} title={undoWhy ?? view?.undoReason ?? undefined} onClick={() => view && act({ type: 'undo', hash: view.hash })}>되돌리기</button>
      <button type="button" className="ed-btn-sm" disabled={dragging || !!redoWhy} title={redoWhy ?? view?.redoReason ?? undefined} onClick={() => view && act({ type: 'redo', hash: view.hash })}>다시 하기</button>
      <span className="ed-state" role="status" title={saveState}>{saveState}</span>
      <button type="button" className="ed-commit" disabled={dragging || confirmWhy !== null} title={confirmWhy ?? undefined}
        onClick={() => view && act({ type: 'confirm', hash: view.hash })}>판 확정</button>
      <button ref={moreButton} type="button" className="ed-btn-sm" aria-expanded={more} aria-controls="pm-more"
        onClick={() => setMore((open) => !open)}>더 보기</button>
    </div>
  )
  const editor = (
    <div className="pm-work" onKeyDown={key}>
      {toolbar}
      {angleProblem || problem || (!busy && view && editWhy) ? <p className="pm-check mq-problem" role="status">{angleProblem ?? problem ?? editWhy}</p> : null}
      <div className="ed-body mq-body pm-body" data-more={more}>
        <div className="mq-part-rail" data-open={partsOpen}>
          <button type="button" className="ed-btn-sm mq-parts-toggle" aria-controls="pm-parts" aria-expanded={partsOpen} onClick={() => setPartsOpen((value) => !value)}>부위</button>
          <nav id="pm-parts" className="mq-parts" aria-label="부위" hidden={!partsOpen}>
            <span className="mq-group-label">{template.label}</span>
            {[{ id: ROOT, label: ROOT_LABEL, level: 0 }, ...template.parts.map((def) => ({ id: def.id, label: def.label, level: depth(def) }))].map((row) => (
              <button key={row.id} type="button" className="mq-part" aria-pressed={row.id === selected} title={row.label} style={{ paddingLeft: 8 + Math.min(3, row.level) * 4,
                background: row.id === selected ? '#262626' : 'transparent', color: row.id === selected ? '#ffffff' : '#a3a3a3' }}
                onClick={() => { setSelected(row.id); setProblem(null) }}>
                <span>{row.label}</span>
              </button>
            ))}
          </nav>
        </div>
        <section className="pm-center">
          <MannequinViewport viewport={viewport} setOrbit={setOrbit} tabIndex={0} onPick={(hit) => { setSelected(hit); setProblem(null) }}
            onEmptyPick={() => { setSelected(null); setProblem(null) }}
            label={selected ? `${partLabel} · ${modeHelp(mode === 'translate' && part ? 'nudge' : mode, !!part)}` : undefined}
            note={footPins?.size ? `고정한 발 ${footPins.size}개` : undefined}
            ring={handles.ring && ringAngle ? { at: handles.ring, text: `${numberText(shown[`${part?.id ?? ROOT}.${ringAngle.name}`] ?? 0)}°` } : null}>
            {tipHandle}
            {curlHandle}
          </MannequinViewport>
        </section>
        <SelectionInspector className="pm-props" selection={selected} title={entry ? `${entry.name} · ${partLabel}` : partLabel}>
          {canPin ? <button type="button" className="ed-btn-sm pm-pin" aria-pressed={!!part && !!footPins?.has(part.id)} disabled={!!editWhy || dragging} onClick={togglePin}>발 위치 고정</button> : null}
          <div className="mq-fields">{angles}</div>
        </SelectionInspector>
        <aside id="pm-more" className="pm-more-panel" aria-label="편집 옵션" hidden={!more}>
          {view?.undoReason || motion?.from ? <section className="pm-more-section">
            <h2>작업본</h2>
            {view?.undoReason ? <p className="dim-text pm-history">마지막 편집 · {view.undoReason}</p> : null}
            {motion?.from ? <TemplateNote doc={motion} disabled={busy || !!preview} onRemake={(next) => edit(next, '값으로 다시 만들기')} /> : null}
          </section> : null}
          <section className="pm-more-section">
            <h2>손잡이와 위치</h2>
            {moreFields}
          </section>
          {motion ? <section className="pm-more-section">
            <h2>컷 편집</h2>
            {keyPanel}
          </section> : null}
          <section className="pm-more-section pm-sets">
            <div className="ed-side-head"><h2>자세 모음</h2><span className="dim-text">{panelDoc ? `자세 ${panelDoc.poses.length}개` : ''}</span></div>
            {posePanel}
            <div className="pm-actions">
              <button type="button" className="ed-btn-sm" disabled={!!flipWhy} onClick={flip}>좌우 뒤집기</button>
              <button type="button" className="ed-btn-sm" disabled={!!copyWhy} onClick={copy}>{otherLabel ? `${otherLabel}에 복사` : '반대쪽으로 복사'}</button>
            </div>
            {flipWhy || copyWhy ? <p className="dim-text pm-why">{flipWhy ?? copyWhy}</p> : null}
            <div className="pm-actions">
              <input ref={poseName} className="pm-text" placeholder="자세 이름" value={name} aria-label="자세 이름" onChange={(e) => { setName(e.target.value); setConflict(null) }} />
              <button type="button" className="ed-btn-sm" disabled={!!saveWhy} onClick={() => savePose(false)}>자세로 저장</button>
              {conflict ? <>
                <button type="button" className="ed-btn-sm" disabled={!!saveWhy} onClick={() => savePose(true)}>덮어쓰기</button>
                <button type="button" className="ed-btn-sm" onClick={() => { poseName.current?.focus(); poseName.current?.select() }}>다른 이름</button>
              </> : null}
            </div>
            {saveWhy || conflict ? <p className="dim-text pm-why">{saveWhy ?? `「${conflict}」 · 같은 이름 있음 · 자세 1개 덮어씀`}</p> : null}
          </section>
          {motion ? <section className="pm-more-section">
            <h2>자동 값</h2>
            {automatic}
          </section> : null}
          <section className="pm-more-section">
            <h2>3D 보기와 가이드</h2>
            {viewRow}
            <div ref={guidePanel} className="pm-guide mq-box">
              <canvas ref={zoomed} className="mq-pixel" aria-label={`가이드 ${guideZoom}배`} />
              <div className="mq-pixel-inset mq-box"><canvas ref={small} className="mq-pixel" aria-label="가이드 1배" /></div>
            </div>
          </section>
          {motion ? <section className="pm-more-section">
            <h2>PNG 시트</h2>
            {sheetRow}
          </section> : null}
        </aside>
      </div>
      {poseStrip}
      {motion ? (
        <div className="pm-bottom">
          {strip}
          {playRow}
        </div>
      ) : null}
    </div>
  )
  const classes = `ed-app sc-app mq-app pm-app ${motion ? 'pm-motion' : 'pm-poses'}`
  if (libraryBack) return (
    <LibraryEditorFrame className={classes} onLeave={leave} top={{ root, crumbs: [
      { label: '라이브러리', onClick: () => { leave(libraryBack) } }, { label: backLabel ?? '자세·동작', onClick: back }, { label: doc?.name ?? title }
    ], after: <><span className="crumb-sep">/</span><h1 className="ed-title">{title} · 편집기</h1></> }} >{editor}</LibraryEditorFrame>
  )
  return (
    <div className={`app ${classes}`}>
      <EditorHeader name={doc?.name ?? title} stage={title} onBack={back} crumbs={poseCopy ? [{ label: '자세', onClick: back }] : undefined} />
      {editor}
    </div>
  )
}

const PoseThumbnail = memo(function PoseThumbnail({ fit, pose, ground }: { fit: MannequinFit; pose: MannequinPose; ground: 'floor' | 'none' }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const frame = sheetFrame(fit, [pose], null, ground)
    const rgba = cutRgba(frame.fit, pose, frame.width, frame.height, false, ground)
    drawScaled(new ImageData(new Uint8ClampedArray(rgba), frame.width, frame.height), [[canvas.current, 1]])
  }, [fit, pose, ground])
  return <canvas ref={canvas} aria-hidden="true" />
})

/** For rotate, the chosen angle's own frame with only its ring; for move, the part's frame (or the root's). */
function gizmoFor(fit: MannequinFit, model: PosedModel, selected: string, mode: 'rotate' | 'translate', locked: boolean, ring: string | null) {
  if (locked) return null
  const def = selected === ROOT ? null : model.template.parts.find((p) => p.id === selected) ?? null
  if (mode === 'rotate') {
    const angle = (def ? def.angles : rootAngles()).find((a) => a.name === ring)
    if (!angle) return null
    return { mode, world: angleFrame(fit, model, fit.rest, def?.id ?? null, angle.name), axes: { x: angle.axis === 'x', y: angle.axis === 'y', z: angle.axis === 'z' } }
  }
  const world = def ? model.world.get(def.id) ?? null : parentFrame(fit, model, fit.rest, null)
  return world ? { mode, world, axes: { x: true, y: true, z: true } } : null
}

/**
 * M11d-2 (design v4 6-3): a motion made from a 동작 틀 says so; once a key was changed by hand it stops following the
 * values, and 「값으로 다시 만들기」 makes the keys from the values again (one edit, so 되돌리기 brings the hand keys back).
 */
function TemplateNote({ doc, disabled, onRemake }: { doc: MotionDoc; disabled: boolean; onRemake: (next: MotionDoc) => void }): React.JSX.Element {
  const template = doc.from ? templateById(doc.from.template, doc.from.version) : null
  const remade = remadeMotion(doc)
  const follows = followsValues(doc)
  const values = template && doc.from ? valueLine(template, doc.from.values) : ''
  return (
    <div className="pm-template-note" role="group" aria-label="동작 틀 값">
      <p className="dim-text pm-history">{template ? `동작 틀 「${template.label}」 ${template.version}판 · ${values}` : `이 앱에 없는 동작 틀 ${doc.from?.template ?? ''}에서 만든 동작입니다.`}</p>
      {follows ? null : <p className="dim-text pm-history">키 컷 손수정 · 값 조절 꺼짐</p>}
      {follows || !remade ? null : <button type="button" className="ed-btn-sm" disabled={disabled} onClick={() => onRemake(remade)}>값으로 다시 만들기</button>}
    </div>
  )
}
