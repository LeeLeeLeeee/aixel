import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Vector3 } from 'three'
import { bodyPlan, readBodyPlan, registerBodyPlans, SIZE_RANGE } from '../../shared/bodyPlan'
import {
  CHAIN_WORDS, CONTACT_WORDS, JOINT_WORDS, PART_SHAPES, REACH_WORDS, SHAPE_WORDS, editStructure, resizeBodyPart, partShape, testPoses, toParts, writtenChildren,
  type NewChain, type NewPart, type PartShape, type Reach
} from '../../shared/bodyPlanEdit'
import {
  CHAIN_KINDS, CONTACT_WAYS, JOINT_KINDS, defaultView, plainGeometry, rangeText, resolvePose,
  type ContactWay, type JointKind, type MannequinFit, type MannequinPose, type MannequinTemplate, type PartBuild, type Vec3Expr
} from '../../shared/mannequin'
import type { BodyPlanEdit, BodyPlanSketchSource, BodyPlanView } from '../../shared/mannequinLibrary'
import { bodyRestHeight, cameraFor, exprValue, fitWithin, guideRgba, partMask, posedModel, previewResizedModel, projectJoints, screenBounds, toScreen } from '../../shared/mannequinModel'
import { chainLabel, distinguishChainLabels, knownPartLabel } from '../../shared/partNames'
import { StepChips, type Step } from '../common/StepChips'
import { EditorHeader } from '../editor/Editor'
import { SelectionInspector } from '../common/SelectionInspector'
import { createMannequinView } from '../mannequin/mannequinView'
import { LibraryEditorFrame } from './LibraryEditorFrame'
import { BodyPlanHandles, partBindings, placeHidden, type DimensionEdit } from './BodyPlanHandles'
import { OnOff } from '../scene/SceneFields'
import { BodyValueGauges, GameSizeStage, PartOutlines } from './BodyPlanDirect'
import './bodyPlanDirect.css'
import type { SketchCharacterFields } from './Library'
import { GAME_SIZE_TIMES, MEASURE_WORDS, type BodyGameSize, type BodyMeasure } from '../../shared/bodySize'

type Raw = Record<string, unknown>

/** The sides hold still while a handle is dragged: only what is dragged is drawn again. `seen` lists what still shows on them. */
const Still = memo(function Still({ children }: { held: boolean; seen: readonly unknown[]; children: ReactNode }) {
  return children
}, (before, after) => after.held && before.seen.every((value, i) => value === after.seen[i]))

/** The pixel guide and sketch registration share the same coordinate space. */
export const SIZE = 96
export const VIEWS = {
  front: { label: '정면', view: defaultView('side', 's') },
  side: { label: '옆', view: defaultView('side', 'e') },
  quarter: { label: '쿼터뷰', view: defaultView('quarter', 'se') },
  top: { label: '위', view: { ...defaultView('side', 'e'), elevation: 90 } }
} as const

/** W116: what the model is pressed and dragged for. The right side shows only the picked thing's values. */
const MODES = { part: '부위', value: '체형 값', size: '게임 크기', chain: '사슬' } as const

/** The draft read in this window under its own id, so it never reads as a confirmed version of the plan. */
function draftPlan(view: BodyPlanView): MannequinTemplate {
  return readBodyPlan({ ...view.document, id: `~draft-${view.id}`, version: 1 }, '작업본')
}

/** The guide's fit: the plan at its default body, posed and fitted inside the 96-cell canvas. */
/** W75 size 리뷰 7: why the typed multiple cannot be kept (null when it can, or when the plan has no game size). */
export function gameSizeTypedWhy(text: string, size: BodyGameSize | null): string | null {
  if (!size) return null
  const typed = Number(text)
  const ok = text.trim() !== '' && Number.isFinite(typed) && typed >= GAME_SIZE_TIMES[0] && typed <= GAME_SIZE_TIMES[1]
  return ok ? null : `사람 키 배수 · ${GAME_SIZE_TIMES[0]}–${GAME_SIZE_TIMES[1]}`
}

/** W75 size 리뷰 7: 「판 확정」 waits for a wrong multiple to be fixed, else it would confirm the old one. */
export function bodyPlanConfirmWhy(viewWhy: string | null, gameSizeWhy: string | null): string | null {
  return gameSizeWhy ? `배수 먼저 · ${gameSizeWhy}` : viewWhy
}

/**
 * W75 size 두 번째 리뷰 5: why each button that confirms the draft is locked. A wrong multiple locks all three, else
 * each would confirm the old one. 「확정하고 캐릭터에 쓰기」 otherwise stays on as before (it uses a confirmed plan as is).
 */
export function bodyPlanLocks(viewWhy: string | null, gameSizeWhy: string | null, alreadyConfirmed: boolean): {
  confirm: string | null; useOnCharacter: string | null; newCharacter: string | null
} {
  const sized = gameSizeWhy ? bodyPlanConfirmWhy(null, gameSizeWhy) : null
  return {
    confirm: bodyPlanConfirmWhy(viewWhy, gameSizeWhy),
    useOnCharacter: sized,
    newCharacter: sized ?? (alreadyConfirmed ? null : viewWhy)
  }
}

/**
 * W75 size: the plan's game size — which side measure is how many times the game's person height. Not set: 키 ×1,
 * as 사람형 and 네발. A character takes it when it is made, so changing it here never resizes one already made.
 */
export function GameSizeField({ size, busy, onChange, onWhy }: {
  size: BodyGameSize | null; busy: boolean; onChange: (size: BodyGameSize | null) => void; onWhy: (why: string | null) => void
}): React.JSX.Element {
  const [times, setTimes] = useState(size ? String(size.times) : '1')
  const typed = Number(times)
  const why = gameSizeTypedWhy(times, size)
  const ok = why === null
  // A wrong multiple goes with the field, so it never keeps the confirm buttons locked out of sight.
  useEffect(() => {
    onWhy(why)
    return () => onWhy(null)
  }, [why, onWhy])
  const send = (measure: BodyMeasure | '', value: number): void => {
    const next = measure ? { measure, times: value } : null
    if (JSON.stringify(next) !== JSON.stringify(size)) onChange(next)
  }
  return (
    <div className="bp-game-size" role="group" aria-label="게임 크기">
      <label className="bp-line">게임 크기
        <select aria-label="잴 곳" value={size?.measure ?? ''} disabled={busy} onChange={(e) => send(e.target.value as BodyMeasure | '', ok ? typed : 1)}>
          <option value="">정하지 않음 · 키를 사람 키에 맞춤</option>
          <option value="height">{MEASURE_WORDS.height}</option>
          <option value="length">{MEASURE_WORDS.length}</option>
        </select>
        <input className="input input-sm" inputMode="decimal" aria-label="사람 키의 배수" value={times} disabled={busy || !size}
          onChange={(e) => setTimes(e.target.value.replace(/[^0-9.]/g, ''))}
          onBlur={() => { if (size && ok) send(size.measure, typed) }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
        <span>배 · 게임 설정의 사람 기준 키</span>
      </label>
      <p className={size && !ok ? 'hint hint-warn' : 'hint'}>
        {size && why ? why
          : '옆모습 기준 · 새 캐릭터부터 적용 · 이미 만든 캐릭터 크기 유지'}
      </p>
    </div>
  )
}

export function guideFit(plan: MannequinTemplate, pose: MannequinPose, view: MannequinFit['view']): MannequinFit {
  // Registered again before each use: reading the library's plans again replaces the window's list.
  registerBodyPlans([plan])
  const fit: MannequinFit = { template: plan.id, templateVersion: 1, body: {}, joints: {}, extras: [], rest: pose, view, scale: 40, ground: { x: 48, y: 90 } }
  const placed = { ...fit, ...fitWithin(fit, { left: 6, top: 6, right: SIZE - 7, bottom: SIZE - 7 }) }
  if (view.elevation !== 90) return placed
  const bounds = screenBounds(placed, posedModel(placed))
  const centerY = (bounds.top + bounds.bottom) / 2
  return { ...placed, ground: { ...placed.ground, y: placed.ground.y + SIZE / 2 - centerY } }
}

/** M15c: where a part starts (붙는 자리 0) and where its tip is (1) on the guide, in guide cells. */
function partLine(plan: MannequinTemplate, pose: MannequinPose, placed: MannequinFit, id: string): { a: { x: number; y: number }; b: { x: number; y: number } } | null {
  registerBodyPlans([plan])
  const model = posedModel(placed, pose)
  const part = model.parts.find((p) => p.id === id)
  const m = model.world.get(id)
  if (!part || !m) return null
  const camera = cameraFor(placed.view)
  const a = toScreen(placed, camera, new Vector3(0, 0, 0).applyMatrix4(m))
  const b = toScreen(placed, camera, part.tip.clone().applyMatrix4(m))
  return { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } }
}

/** Steps for a 치수 배율 (1 is the part's first size), inside the range the plan takes. */
const sizeSteps = (short: string, long: string): Step<number>[] =>
  [[0.5, `아주 ${short}`], [0.75, short], [1, '처음'], [1.25, long], [1.5, `아주 ${long}`]]
    .map(([value, word]) => ({ value: value as number, text: `${String(word)} ×${String(value)}` }))

function drawGuide(canvases: (HTMLCanvasElement | null)[], plan: MannequinTemplate, pose: MannequinPose, placed: MannequinFit): void {
  registerBodyPlans([plan])
  const model = posedModel(placed, pose)
  const rgba = guideRgba(partMask(placed, model, SIZE, SIZE), projectJoints(placed, model))
  const image = new ImageData(SIZE, SIZE)
  image.data.set(rgba)
  for (const canvas of canvases) canvas?.getContext('2d')?.putImageData(image, 0, 0)
}

/** The controls that apply to this part, measured at the plan's default body values. */
function partPlacement(view: BodyPlanView, id: string): { depth: boolean; across: boolean; attach: number | null } | null {
  const parts = toParts(view.document).parts as (PartBuild & { id: string; parent: string | null })[]
  const part = parts.find((p) => p.id === id)
  if (!part) return null
  const values = Object.fromEntries(view.draft.body.map((b) => [b.id, b.value]))
  const vector = ({ x, y, z }: Vec3Expr): Vector3 => new Vector3(exprValue(x, values), exprValue(y, values), exprValue(z, values))
  const joint = vector(part.joint)
  const parent = parts.find((p) => p.id === part.parent)
  const tip = parent ? vector(parent.tip) : null
  const tipLengthSq = tip?.lengthSq() ?? 0
  const attach = tip && tipLengthSq >= 0.1 ** 2 ? Number((joint.dot(tip) / tipLengthSq).toFixed(3)) : null
  return {
    depth: part.shapes.some(({ kind }) => kind === 'box' || kind === 'flat'),
    across: Math.abs(joint.x) >= 1e-9,
    attach: attach !== null && attach >= 0 && attach <= 1 ? attach : null
  }
}

/** The tree lists the written parts (a 좌우 짝 once), parents first. */
function treeRows(document: Raw): { id: string; label: string; pair: boolean; depth: number }[] {
  const parts = (document.parts as Raw[] | undefined) ?? []
  const depth = (id: unknown, n = 0): number => {
    const p = parts.find((q) => q.id === id)
    return p && p.parent ? depth(p.parent, n + 1) : n
  }
  return parts.map((p) => ({ id: String(p.id), label: String(p.label), pair: p.pair === true, depth: depth(p.id) }))
}

const EMPTY_PART: Omit<NewPart, 'parent'> = { id: '', label: '', shape: 'capsule', kind: 'bend', length: 0.3, thick: 0.08, way: 'down', attach: 1, pair: false, bind: null }
const EMPTY_CHAIN: NewChain = { kind: 'segments', name: '', parts: [], web: [], spread: 'even', pair: false }

/**
 * M11b 몸 틀 화면, M11f 직접 편집 (design v4 2-8): the part tree, the chosen part (치수, 닿는 곳, 빼기), adding a part
 * under it, chains, controls made from the pose shown, and the guide of a test pose at 1× and 4× in a fixed place.
 * Each change is one step of the draft's 편집 기록; 확정 makes a version and leaves the characters on the one they read.
 */
export function BodyPlanEditor({ root, id, onBack, libraryBack, onChanged, onUsed, onSketch, onNewCharacter }: {
  root: string; id: string; onBack: () => void; onChanged: () => void
  libraryBack?: () => void
  /** M12d: after 「확정하고 캐릭터에 쓰기」, with the character and the message to show on its 모형 stage. */
  onUsed?: (assetId: string, message: string) => void
  onSketch: (sketchId: string) => void
  onNewCharacter: (fields: SketchCharacterFields) => void
}): React.JSX.Element {
  const [view, setView] = useState<BodyPlanView | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [structureOpen, setStructureOpen] = useState(false)
  const [mode, setMode] = useState<keyof typeof MODES>('part')
  const [bodyValue, setBodyValue] = useState<string | null>(null)
  /** 날개 사슬: a pressed part goes into the 막 instead of the parts. */
  const [webPick, setWebPick] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [rightPick, setRightPick] = useState<string | null>(null)
  const [selectedAngle, setSelectedAngle] = useState<string | null>(null)
  const [poseId, setPoseId] = useState('stand')
  const [custom, setCustom] = useState<MannequinPose | null>(null)
  const [side, setSide] = useState<keyof typeof VIEWS>('quarter')
  const [picture, setPicture] = useState<'guide' | 'picture' | 'overlay'>('guide')
  const [gameSizeWhy, setGameSizeWhy] = useState<string | null>(null)
  const [opacity, setOpacity] = useState(50)
  /** M31: which of the candidate's pictures 「그림 보기」 and 「그림과 겹쳐 보기」 show. */
  const [sheet, setSheet] = useState<'flat' | 'volume'>('flat')
  const [source, setSource] = useState<BodyPlanSketchSource | null>()
  const [sourceError, setSourceError] = useState('')
  const [readAgain, setReadAgain] = useState(0)
  const [sourceAgain, setSourceAgain] = useState(0)
  const [newPart, setNewPart] = useState(EMPTY_PART)
  const [chain, setChain] = useState<NewChain>(EMPTY_CHAIN)
  const [control, setControl] = useState({ id: '', label: '', pair: false })
  const one = useRef<HTMLCanvasElement>(null)
  const four = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<ReturnType<typeof createMannequinView> | null>(null)
  const [dimension, setDimension] = useState<DimensionEdit | null>(null)
  const [fixedFit, setFixedFit] = useState<MannequinFit | null>(null)
  const [limitNote, setLimitNote] = useState('')
  const canvasPointer = useRef<number | null>(null)
  const poseDrag = useRef<{ key: string; min: number; max: number; before: number; start: number; x: number; y: number;
    clientX: number; clientY: number; custom: MannequinPose | null; picture: typeof picture; pointer: number } | null>(null)

  useEffect(() => {
    let active = true
    void window.aixelMannequinLibrary.openBody(root, id).then((r) => {
      if (!active) return
      if (r.ok) setView(r.value)
      else setError(r.error)
    })
    return () => { active = false }
  }, [root, id, readAgain])

  const sketchFit = view?.fromSketch?.fit
  const sketchId = view?.fromSketch?.sketchId
  useEffect(() => {
    if (!sketchId) return
    let active = true
    void window.aixelMannequinLibrary.bodySketchSource(root, id).then((r) => {
      if (!active) return
      setSource(r.ok ? r.value : null)
      setSourceError(r.ok ? '' : r.error)
    })
    return () => { active = false }
  }, [root, id, sketchId, sourceAgain])

  const plan = useMemo(() => {
    if (!view) return null
    try {
      return draftPlan(view)
    } catch {
      return null
    }
  }, [view])
  const writtenDoc = useMemo(() => view ? toParts(view.document) : null, [view])
  const bindings = useMemo(() => writtenDoc && selected ? partBindings(writtenDoc, selected) : null, [writtenDoc, selected])
  const restHeight = useMemo(() => plan ? bodyRestHeight(plan, {}) : 1, [plan])
  useEffect(() => setLimitNote(''), [selected, view?.hash])
  const tests = useMemo(() => (plan ? testPoses(plan) : []), [plan])
  // The pose as drawn (controls added in, 리뷰 4): the angle fields, a hand-set pose and 「지금 자세를 조절값으로」 start from it.
  const pose = useMemo((): MannequinPose => {
    const raw = custom ?? (poseId === 'sketch' ? sketchFit?.rest : tests.find((t) => t.id === poseId)?.pose) ?? {}
    return plan ? resolvePose(plan, raw) : raw
  }, [custom, tests, poseId, plan, sketchFit])

  const camera = picture === 'overlay' && sketchFit ? sketchFit.view : VIEWS[side].view
  const guide = useMemo(() => {
    if (!plan) return null
    try {
      return { fit: guideFit(plan, pose, camera), error: null }
    } catch (e) {
      return { fit: null, error: e instanceof Error ? e.message : String(e) }
    }
  }, [plan, pose, camera])
  const placed = fixedFit ?? guide?.fit
  const ready = view !== null
  useLayoutEffect(() => {
    const canvas = four.current
    if (!canvas) return
    try {
      const preview = createMannequinView(canvas, { dragStart() {}, drag() {}, dragEnd() {} })
      renderer.current = preview
      const resize = (): void => preview.resize(canvas.clientWidth, canvas.clientHeight)
      const observer = new ResizeObserver(resize)
      observer.observe(canvas)
      resize()
      return () => { observer.disconnect(); preview.dispose(); renderer.current = null }
    } catch {
      // The existing pixel guide also works without WebGL.
      return undefined
    }
  }, [ready])
  // 최소 and 최대 do not change the body shown.
  const shapeTrial = dimension?.type === 'body' && dimension.value === view?.draft.body.find((b) => b.id === dimension.id)?.value ? null : dimension
  const model = useMemo(() => {
    const dimension = shapeTrial
    if (!plan || !placed || !view) return null
    registerBodyPlans([plan])
    if (dimension === null) return posedModel(placed, pose)
    try {
      const document = dimension.type === 'size'
        ? resizeBodyPart(view.document, dimension.part, dimension, dimension.axis)
        : dimension.type === 'body'
          ? { ...view.document, body: (view.document.body as Raw[]).map((b) => b.id === dimension.id ? { ...b, value: dimension.value } : b) }
          : editStructure(view.document, dimension).document
      return previewResizedModel(plan, draftPlan({ ...view, document }), placed, pose)
    } catch {
      // Invalid trials leave the last saved model visible. The normal edit reports the validation error on release.
      return posedModel(placed, pose)
    }
  }, [plan, view, pose, placed, shapeTrial])
  useEffect(() => {
    if (guide?.error) return setError(guide.error)
    if (!plan || !placed) return
    try {
      if (renderer.current && model) {
        renderer.current.setGuideFrame(placed, SIZE)
        renderer.current.setModel(model, mode !== 'part' ? null : rightPick === selected ? selected?.replace(/_l(?=_|$)/, '_r') ?? null : selected)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [plan, placed, guide, model, mode, selected, rightPick])
  // The pixel guide shows the saved plan, so a drag on the model never draws it again.
  useEffect(() => {
    if (guide?.error || !plan || !placed) return
    try {
      drawGuide(renderer.current ? [one.current] : [one.current, four.current], plan, pose, placed)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [plan, pose, placed, guide])

  const send = (action: { type: 'edit'; edit: BodyPlanEdit } | { type: 'confirm' | 'undo' | 'redo' }, after?: (updated: BodyPlanView) => void): void => {
    if (!view || busy) return
    setBusy(true)
    const request = action.type === 'edit' ? { ...action, hash: view.hash } : { type: action.type, hash: view.hash }
    void window.aixelMannequinLibrary.actBody(root, id, request).then((r) => {
      setBusy(false)
      // The released shape stays drawn until it is written (or refused).
      setDimension(null)
      setFixedFit(null)
      if (!r.ok) {
        setNote('')
        return setError(r.error)
      }
      setError('')
      setNote(action.type === 'edit' ? `고침: ${r.value.undoReason ?? ''}`
        : action.type === 'undo' ? `되돌림: ${view.undoReason ?? ''}`
          : action.type === 'redo' ? `다시 함: ${view.redoReason ?? ''}` : `${view.next}판 확정`)
      setView(r.value)
      if (action.type === 'confirm') onChanged()
      after?.(r.value)
    })
  }
  const edit = (e: BodyPlanEdit, after?: () => void): void => send({ type: 'edit', edit: e }, after)
  const hold = (): void => {
    setFixedFit(placed ?? null)
    setLimitNote('')
  }
  /** The end of a drag: `send` lets go once the change is written. */
  const release = (next: BodyPlanEdit | null): void => {
    if (next && !busy) return edit(next)
    setDimension(null)
    setFixedFit(null)
  }
  // M12d (design-m12d 1-4): a plan drafted from a character's 06 is confirmed and goes onto that character in one press.
  const use = (assetId: string): void => {
    if (busy) return
    setBusy(true)
    void window.aixelMannequinLibrary.useBody(root, id).then((r) => {
      setBusy(false)
      if (!r.ok) {
        setNote('')
        return setError(r.error)
      }
      onChanged()
      if (onUsed) onUsed(assetId, r.value)
      else setNote(r.value)
    })
  }

  if (!view) {
    return (
      <div className="app ed-app bp-app">
        <EditorHeader name="몸 틀" stage="편집" onBack={onBack} />
        <div className="bp-note lib-empty">
          <p className="hint" role="status">{error ? '몸 틀 읽기 실패' : '몸 틀 읽는 중…'}</p>
          {error ? <>
            <button type="button" className="ed-btn-sm" onClick={() => { setError(''); setReadAgain((n) => n + 1) }}>다시 시도</button>
            <details><summary>오류 상세</summary><p className="hint">{error}</p></details>
          </> : null}
        </div>
      </div>
    )
  }
  const { draft } = view
  const document = writtenDoc ?? view.document
  const openCharacter = (confirmed: BodyPlanView): void => {
    if (confirmed.version === null || !four.current) return
    onNewCharacter({ bodyPlan: { id, version: confirmed.version }, name: confirmed.draft.label, request: source?.request || confirmed.draft.label })
  }
  const alreadyConfirmed = view.version !== null && view.confirmWhy !== null
  const locks = bodyPlanLocks(view.confirmWhy, gameSizeWhy, alreadyConfirmed)
  const confirmWhy = locks.confirm
  const toggleOverlay = (): void => {
    if (mode === 'size') setMode('part')
    if (picture === 'overlay') return setPicture('guide')
    setPicture('overlay')
    if (sketchFit) {
      const azimuth = ((sketchFit.view.azimuth % 180) + 180) % 180
      setSide(sketchFit.view.elevation >= 60 ? 'top' : azimuth < 22.5 || azimuth >= 157.5 ? 'front' : azimuth >= 67.5 && azimuth < 112.5 ? 'side' : 'quarter')
    }
    setPoseId('sketch')
    setCustom(null)
  }
  const rows = treeRows(document)
  const written = (document.parts as Raw[] | undefined) ?? []
  const chosen = written.find((p) => p.id === selected) ?? null
  const chosenSize = draft.parts.find((p) => p.id === selected) ?? null
  const children = chosen ? writtenChildren(document, String(chosen.id)) : []
  const contacts = (document.contacts as unknown[] | undefined) ?? []
  const contactOf = (part: string): ContactWay | '' => {
    // A plan sized by v1 code lists its 디딤 parts by id.
    if (contacts.includes(part)) return 'plant'
    const c = contacts.find((x) => x && typeof x === 'object' && (x as Raw).part === part) as Raw | undefined
    return c ? c.way as ContactWay : ''
  }
  const chains: Raw[] = Array.isArray(document.chains) ? document.chains as Raw[]
    : Object.entries((document.chains as Record<string, string[]> | undefined) ?? {}).map(([name, parts]) => ({ kind: 'limb', name, parts }))
  const controls = (document.controls as Raw[] | undefined) ?? []
  const displayedPart = rightPick === selected && selected ? selected.replace(/_l(?=_|$)/, '_r') : selected
  const part = plan && chosen ? plan.parts.find((p) => p.id === displayedPart) ?? null : null
  const state = busy ? '쓰는 중…' : confirmWhy ?? `${view.version ? `확정 ${view.version}판` : '확정 판 없음'} · 다음 ${view.next}판`
  const from = view.from ? bodyPlan(view.from.id, view.from.version) : null
  const users = view.users.length === 0
    ? '쓰는 캐릭터 없음'
    : `쓰던 판 유지 · 캐릭터 ${view.users.length}개 · ${view.users.map((u) => `${u.name} ${u.version}판`).join(', ')}`
  // M15c: values are picked from named steps (each pick is one edit); 「직접 적기」 stays for an exact value.
  // The typed range is what saving takes: 치수 SIZE_RANGE, 체형 값 above 0 (with 최소 ≤ 기본 ≤ 최대 checked on save).
  const chips = (label: string, value: number, steps: Step<number>[], put: (n: number) => void, range: { min: number; max: number; open?: boolean }, now = `지금 ${value}`): React.JSX.Element => (
    <StepChips key={`${view.hash}-${label}`} label={label} value={value} steps={steps} disabled={busy}
      onPick={(n) => { if (n !== value) put(n) }} now={now}
      typed={{ ...range, step: 0.01, onTyped: (n) => { if (n !== value) put(n) } }} />
  )
  const setPoseValue = (key: string, value: number | null): void => {
    if (value === null) return
    if (picture === 'picture') setPicture('guide')
    const next = { ...pose }
    if (value === 0) delete next[key]
    else next[key] = value
    setCustom(next)
  }
  const angle = part?.angles.find((a) => a.name === selectedAngle) ?? part?.angles[0]
  const beginPoseDrag = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (mode !== 'part' || e.button !== 0 || !plan || !placed || !part || !angle || picture === 'picture') return
    registerBodyPlans([plan])
    const joint = projectJoints(placed, posedModel(placed, pose)).find((j) => j.part === part.id && j.kind === 'joint')
    if (!joint) return
    const rect = e.currentTarget.getBoundingClientRect()
    const x = rect.left + joint.x * rect.width / SIZE, y = rect.top + joint.y * rect.height / SIZE
    const key = `${part.id}.${angle.name}`
    poseDrag.current = { key, min: angle.min, max: angle.max, before: pose[key] ?? 0, start: Math.atan2(e.clientY - y, e.clientX - x), x, y,
      clientX: e.clientX, clientY: e.clientY, custom, picture, pointer: e.pointerId }
    e.currentTarget.focus()
    e.currentTarget.setPointerCapture(e.pointerId)
    e.preventDefault()
  }
  const movePoseDrag = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const d = poseDrag.current
    if (!d) return
    if (Math.hypot(e.clientX - d.clientX, e.clientY - d.clientY) < 4) return
    let delta = (Math.atan2(e.clientY - d.y, e.clientX - d.x) - d.start) * 180 / Math.PI
    if (delta > 180) delta -= 360
    if (delta < -180) delta += 360
    const step = e.shiftKey ? 15 : 1
    const value = Math.round((d.before - delta) / step) * step
    setError(value < d.min || value > d.max ? `${angle?.label ?? '각도'} · ${d.min}–${d.max}° 끝에서 멈춤` : '')
    setPoseValue(d.key, Math.max(d.min, Math.min(d.max, value)))
  }
  const turnBy = (step: number): void => {
    if (mode !== 'part' || !part || !angle) return
    const key = `${part.id}.${angle.name}`
    const want = (pose[key] ?? 0) + step
    const value = Math.max(angle.min, Math.min(angle.max, want))
    setError(value !== want ? `${angle.label} · ${angle.min}–${angle.max}° 끝에서 멈춤` : '')
    setPoseValue(key, value)
  }
  const partWhy = !chosen ? '나무에서 부모 부위 먼저' : null
  // M15c (원칙 1): the new part's 붙는 자리 is a point dragged along its parent on the 4× guide, 0.05 at a time.
  const attachLine = mode === 'part' && structureOpen && plan && placed && chosen && picture === 'guide' ? (() => {
    try {
      return partLine(plan, pose, placed, String(chosen.id))
    } catch {
      return null
    }
  })() : null
  const setAttach = (want: number): void => {
    const n = Math.max(0, Math.min(1, Math.round(want * 20) / 20))
    setError(want < -0.025 || want > 1.025 ? '붙는 자리 · 뿌리 0과 끝 1 사이' : '')
    setNewPart((old) => ({ ...old, attach: n }))
  }
  const dragAttach = (e: React.PointerEvent<SVGCircleElement>): void => {
    const svg = e.currentTarget.ownerSVGElement
    if (!attachLine || !svg || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const r = svg.getBoundingClientRect()
    const p = { x: (e.clientX - r.left) * SIZE / r.width, y: (e.clientY - r.top) * SIZE / r.height }
    const { a, b } = attachLine
    const len = (b.x - a.x) ** 2 + (b.y - a.y) ** 2
    if (len > 0) setAttach(((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len)
  }
  const writtenIds = rows.map((r) => r.id)
  /** Picked parts stay in tree order (parents first), the order chains list them. */
  const toggle = (list: string[], pid: string): string[] => (list.includes(pid) ? list.filter((x) => x !== pid) : writtenIds.filter((x) => x === pid || list.includes(x)))
  const nextId = (stem: string, used: string[]): string => {
    for (let n = 1; ; n++) if (!used.some((u) => u === `${stem}_${n}` || u.startsWith(`${stem}_${n}_`))) return `${stem}_${n}`
  }
  const chainNames = chains.map((c) => String(c.name))
  // U5 (사용성 20): use the part and angle names written for the screen.
  const labelOf = (id: string): string => String(written.find((p) => p.id === id)?.label ?? plan?.parts.find((p) => p.id === id)?.label ?? knownPartLabel(id) ?? '이름 없는 부위')
  const chainParts = (c: Raw): string[] => [...((c.parts as string[] | undefined) ?? []), ...(typeof c.part === 'string' ? [c.part] : [])]
  const chainRows = distinguishChainLabels(chains.map((c) => {
    const kind = CHAIN_WORDS[c.kind as keyof typeof CHAIN_WORDS]
    const pair = c.pair === true ? ' (좌우)' : ''
    const parts = chainParts(c).map(labelOf).join(', ')
    const web = Array.isArray(c.web) ? ` · 막 ${(c.web as string[]).map(labelOf).join(', ')}` : ''
    return { chain: String(c.name), label: `${kind}${pair} · ${parts}${web}` }
  }))
  const chainName = (name: string): string => {
    const c = chains.find((x) => x.name === name)
    return chainLabel(name, c ? chainParts(c).map(labelOf) : [])
  }
  const angleText = (key: string): string => {
    const dot = key.lastIndexOf('.')
    const id = key.slice(0, dot), name = key.slice(dot + 1)
    return `${labelOf(id)} ${plan?.parts.find((p) => p.id === id)?.angles.find((a) => a.name === name)?.label ?? '각도'}`
  }
  const controlIds = controls.map((c) => String(c.id))
  const placement = chosenSize && plan ? partPlacement(view, chosenSize.id) : null
  const dimensionField = (label: string, value: number, min: number, max: number, put: (n: number) => void, open = false): React.JSX.Element => (
    <label key={label} className="bp-dimension">{label}
      <input key={`${view.hash}-${selected}-${label}`} type="number" step="any" min={min} max={Number.isFinite(max) ? max : undefined} defaultValue={value} disabled={busy}
        onBlur={(e) => {
          const n = e.currentTarget.valueAsNumber
          if (Number.isFinite(n) && (open ? n > min : n >= min) && n <= max && n !== value) put(n)
          else e.currentTarget.value = String(value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') e.currentTarget.value = String(value)
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
        }} />
    </label>
  )
  const boundValues = draft.body.filter((value) => bindings?.has(value.id))
  const unseen = placement && model && placed && displayedPart ? placeHidden(model, placed, displayedPart, placement) : []
  const boundRows = (value: string): typeof rows => rows.filter((r) => partBindings(document, r.id).has(value))
  const boundText = (value: string): string => boundRows(value).map((r) => `${r.label}${r.pair ? ' (좌우)' : ''}`).join(', ')
  const pickedValue = draft.body.find((b) => b.id === bodyValue) ?? null
  /** The written row a part of the model comes from (a right part is its left twin's row). */
  const rowOf = (part: string): (typeof rows)[number] | undefined => rows.find((row) => row.id === part || (row.pair && row.id.replace(/_l(?=_|$)/, '_r') === part))
  const chainKey = chain.kind === 'wing' && webPick ? 'web' : 'parts'
  /** A press on the tree or the model: `part` is the side pressed (the row's own on the tree). */
  const press = (row: (typeof rows)[number] | undefined, part?: string): void => {
    if (mode === 'chain') {
      if (row) setChain({ ...chain, [chainKey]: toggle(chain[chainKey], row.id) })
      return
    }
    if (mode === 'value') {
      setBodyValue(row ? draft.body.find((b) => partBindings(document, row.id).has(b.id))?.id ?? null : null)
      return
    }
    setMode('part')
    setRightPick(row && part && row.id !== part ? row.id : null)
    setSelected(row?.id ?? null)
  }
  const bound = new Set(mode === 'value' && pickedValue ? boundRows(pickedValue.id).map((r) => r.id) : [])
  const outlined = (part: string): 'part' | 'web' | null => {
    const row = rowOf(part)?.id
    if (!row) return null
    if (mode === 'value') return bound.has(row) ? 'part' : null
    return chain.parts.includes(row) ? 'part' : chain.kind === 'wing' && chain.web.includes(row) ? 'web' : null
  }
  const treeState = (row: string): string => mode === 'chain'
    ? chain.parts.includes(row) ? '넣음' : chain.kind === 'wing' && chain.web.includes(row) ? '막' : ''
    : mode === 'part' && row === selected ? '고름' : ''
  const changeMode = (next: keyof typeof MODES): void => {
    setMode(next)
    setLimitNote('')
    if (picture === 'picture' || (next === 'size' && picture === 'overlay')) setPicture('guide')
  }
  const gameSize = (document.gameSize as BodyGameSize | null | undefined) ?? null
  const caption = {
    part: angle ? `${angle.label} · 관절 중심으로 끌기 · 화살표 1° · Shift 15°` : selected ? '' : '부위를 고르면 손잡이가 나옵니다.',
    value: '동그라미는 기본, 양 끝 네모는 최소와 최대',
    size: gameSize ? '자 끝을 끌면 배수, 다른 자를 누르면 잴 곳' : '키나 몸길이 자를 누르면 크기를 정합니다.',
    chain: '부위를 누르면 사슬에 넣거나 뺍니다.'
  }[mode]
  const onSides = [custom, bodyValue, busy]
  const inspected = mode === 'part' ? selected : mode === 'value' ? pickedValue && `value:${pickedValue.id}` : mode
  const setSize = (axis: 'length' | 'thick', value: number): void => {
    if (!chosenSize) return
    edit({ type: 'size', part: chosenSize.id, ...chosenSize.size, [axis]: value, axis })
  }
  const rightSize = chosen?.rightSize as { length: number; thick: number } | undefined
  const shapeNow = chosen ? partShape(document, String(chosen.id)) : null
  const volumeShown = sheet === 'volume' && !!source?.volume
  const shown = volumeShown ? source!.volume : source?.png ?? null
  const ratio = sketchFit && placed ? placed.scale / sketchFit.scale * (view.fromSketch?.restHeight ?? restHeight) / restHeight : 0
  const overlayStyle = sketchFit && placed ? {
    left: `${100 * (placed.ground.x - sketchFit.ground.x * ratio) / SIZE}%`,
    top: `${100 * (placed.ground.y - sketchFit.ground.y * ratio) / SIZE}%`,
    width: `${100 * sketchFit.width * ratio / SIZE}%`,
    height: `${100 * sketchFit.height * ratio / SIZE}%`,
    opacity: opacity / 100
  } : undefined

  const actions = <>
        <button type="button" className="ed-btn-sm" disabled={busy || !view.undoReason} title={view.undoReason ? `되돌리기: ${view.undoReason}` : undefined} onClick={() => send({ type: 'undo' })}>되돌리기</button>
        <button type="button" className="ed-btn-sm" disabled={busy || !view.redoReason} title={view.redoReason ? `다시 하기: ${view.redoReason}` : undefined} onClick={() => send({ type: 'redo' })}>다시 하기</button>
        <span className="ed-state">{state}</span>
        <button type="button" className={view.forAsset || sketchId ? 'ed-btn-sm' : 'ed-commit'} disabled={busy || confirmWhy !== null} title={confirmWhy ?? undefined} onClick={() => send({ type: 'confirm' })}>판 확정</button>
        {view.forAsset ? <button type="button" className="ed-commit" disabled={busy || locks.useOnCharacter !== null} title={locks.useOnCharacter ?? undefined} onClick={() => use(view.forAsset!.assetId)}>확정하고 캐릭터에 쓰기</button> : null}
        {sketchId ? <button type="button" className="ed-commit" disabled={busy || source === undefined || locks.newCharacter !== null} title={locks.newCharacter ?? undefined}
          onClick={() => alreadyConfirmed ? openCharacter(view) : send({ type: 'confirm' }, openCharacter)}>
          {alreadyConfirmed ? '새 캐릭터 만들기' : '확정하고 새 캐릭터 만들기'}
        </button> : null}
  </>
  const content = <>
      {sketchId ? (
        <div className="bp-sketch-bar">
          <span>그림에서 만든 초안 · 후보 {view.fromSketch?.candidateId.split('-').at(-1)}</span>
          <button type="button" className="ed-btn-sm" aria-pressed={picture === 'picture'} disabled={!source?.png}
            onClick={() => { if (mode === 'size') setMode('part'); setPicture(picture === 'picture' ? 'guide' : 'picture') }}>그림 보기 <span className="lib-picked" aria-hidden="true">고름</span></button>
          <button type="button" className="ed-btn-sm" aria-pressed={picture === 'overlay'} disabled={!source?.png} onClick={toggleOverlay}>그림과 겹쳐 보기 <span className="lib-picked" aria-hidden="true">고름</span></button>
          <span className="bp-sheet" role="group" aria-label="보일 그림" style={{ visibility: source?.png && source.volume ? 'visible' : 'hidden' }}>
            <button type="button" className="ed-btn-sm" aria-pressed={sheet === 'flat'} onClick={() => setSheet('flat')}>단색 <span className="lib-picked" aria-hidden="true">고름</span></button>
            <button type="button" className="ed-btn-sm" aria-pressed={sheet === 'volume'} onClick={() => setSheet('volume')}>등고선 <span className="lib-picked" aria-hidden="true">고름</span></button>
          </span>
          <button type="button" className="ed-btn-sm" onClick={() => onSketch(sketchId)}>후보 다시 고르기</button>
          <label className="bp-opacity" style={{ visibility: picture === 'overlay' ? 'visible' : 'hidden' }}>
            투명도 <input type="range" aria-label="투명도" min={0} max={100} value={opacity} onChange={(e) => setOpacity(e.target.valueAsNumber)} />
            <span>{opacity}%</span>
          </label>
        </div>
      ) : null}
      {sketchId && source !== undefined && !source?.png ? (
        <div className="bp-sketch-bar">
          <span className="hint hint-warn" role="status">원본 그림 읽기 실패</span>
          <button type="button" className="ed-btn-sm" onClick={() => setSourceAgain((n) => n + 1)}>그림 다시 읽기</button>
          {sourceError ? <details><summary>오류 상세</summary><p className="hint">{sourceError}</p></details> : null}
        </div>
      ) : null}
      <div className="bp-body">
        <Still held={fixedFit !== null} seen={onSides}><aside className="bp-sidebar">
        <nav className="bp-tree" aria-label="부위 나무">
          <span className="field-label">부위 {rows.length}개{plan ? ` · 좌우 합쳐 ${plan.parts.length}개` : ''}</span>
          {rows.map((r) => {
            const state = treeState(r.id)
            return <button key={r.id} type="button" className="mq-part" aria-pressed={state !== ''} style={{ paddingLeft: 6 + r.depth * 10,
              background: state ? '#262626' : 'transparent', color: state ? '#ffffff' : '#a3a3a3' }}
              onClick={() => press(r)}>
              <span>{r.label}{r.pair ? ' (좌우)' : ''}</span>
              <span className="mq-part-state">{state}</span>
            </button>
          })}
        </nav>
        <section className="bp-fields" aria-label="몸 틀 값">
          <label className="field-label" htmlFor="bp-label">이름</label>
          <input key={`${view.hash}-label`} id="bp-label" className="input" defaultValue={draft.label} disabled={busy}
            onBlur={(e) => { if (e.target.value !== draft.label) edit({ type: 'label', label: e.target.value }) }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
          <p className="hint">
            {view.from ? `시작한 틀 · ${from?.label ?? '이름 없음'} ${view.from.version}판` : ' '}
            {plainGeometry(document.geometry) !== 'parts' ? ' 첫 부위·사슬·닿는 곳 편집 시 부위 목록으로 전환 · 모양 유지' : ''}
          </p>
          <details className="bp-structure" open={structureOpen} onToggle={(e) => setStructureOpen(e.currentTarget.open)}>
            <summary>더 보기 <span className="hint">몸 틀 구조 편집</span></summary>
            <div className="bp-structure-fields">
              <h3>부위 더하기</h3>
              <div className="bp-group" role="group" aria-label="부위 더하기">
                <p className="hint">{partWhy ?? `붙일 부모 · ${String(chosen?.label)}`}</p>
                <div className="bp-grid">
                  <label>이름<input className="input" aria-label="새 부위 이름" value={newPart.label} onChange={(e) => setNewPart({ ...newPart, label: e.target.value })} /></label>
                  <details className="bp-ids"><summary className="hint">영문 이름 · 비우면 자동</summary>
                    <label>영문 이름<input className="input" aria-label="새 부위 id" value={newPart.id} placeholder="자동" onChange={(e) => setNewPart({ ...newPart, id: e.target.value })} /></label>
                  </details>
                  <label>모양<select aria-label="새 부위 모양" value={newPart.shape} onChange={(e) => setNewPart({ ...newPart, shape: e.target.value as NewPart['shape'] })}>{PART_SHAPES.map((s) => <option key={s} value={s}>{SHAPE_WORDS[s]}</option>)}</select></label>
                  <label>관절<select aria-label="새 부위 관절 종류" value={newPart.kind} onChange={(e) => setNewPart({ ...newPart, kind: e.target.value as NewPart['kind'] })}>{JOINT_KINDS.map((k) => <option key={k} value={k}>{JOINT_WORDS[k]}</option>)}</select></label>
                  <label>뻗는 방향<select aria-label="새 부위 뻗는 방향" value={newPart.way} onChange={(e) => setNewPart({ ...newPart, way: e.target.value as Reach })}>{(Object.keys(REACH_WORDS) as Reach[]).map((w) => <option key={w} value={w}>{REACH_WORDS[w]}</option>)}</select></label>
                  <label>길이를 묶을 체형 값<select aria-label="새 부위 길이 묶기" value={newPart.bind ?? ''} onChange={(e) => setNewPart({ ...newPart, bind: e.target.value || null })}>
                    <option value="">묶지 않음</option>
                    {draft.body.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                  </select></label>
                  <label className="bp-check"><input type="checkbox" aria-label="새 부위 좌우 짝" checked={newPart.pair} onChange={(e) => setNewPart({ ...newPart, pair: e.target.checked })} />좌우 짝</label>
                </div>
                <StepChips label="새 부위 길이" value={newPart.length} steps={[[0.15, '짧게'], [0.3, '보통'], [0.45, '길게']].map(([v, w]) => ({ value: v as number, text: `${String(w)} ${String(v)}` }))}
                  onPick={(length) => setNewPart({ ...newPart, length })} now={`몸 키의 ${newPart.length}`}
                  typed={{ min: 0, open: true, max: 5, step: 0.01, onTyped: (length) => setNewPart((old) => ({ ...old, length })) }} />
                <StepChips label="새 부위 굵기" value={newPart.thick} steps={[[0.05, '가늘게'], [0.08, '보통'], [0.12, '굵게']].map(([v, w]) => ({ value: v as number, text: `${String(w)} ${String(v)}` }))}
                  onPick={(thick) => setNewPart({ ...newPart, thick })} now={`몸 키의 ${newPart.thick}`}
                  typed={{ min: 0, open: true, max: 5, step: 0.01, onTyped: (thick) => setNewPart((old) => ({ ...old, thick })) }} />
                <p className="hint">붙는 자리 · 부모 길이의 {newPart.attach} · {chosen ? '모형의 점 끌기' : '부모 먼저'}</p>
                <button type="button" className="ed-btn-sm" disabled={busy || !!partWhy} title={partWhy ?? undefined}
                  onClick={() => chosen && edit({ type: 'addPart', part: { ...newPart, id: newPart.id || nextId('part', writtenIds), parent: String(chosen.id) } }, () => setNewPart({ ...newPart, id: '', label: '' }))}>부위 더하기</button>
              </div>

              <h3>조절값</h3>
              <div className="bp-group" role="group" aria-label="조절값">
                {controls.length ? controls.map((c) => (
                  <div key={String(c.id)} className="bp-line">
                    <span>{String(c.label)}{c.pair === true ? ' (좌우)' : ''} · {Object.entries(c.at as Record<string, number>).map(([k, d]) => `${angleText(k)} ${d}°`).join(', ')}</span>
                    <button type="button" className="ed-btn-sm" disabled={busy} aria-label={`조절값 ${String(c.label)} 빼기`} onClick={() => edit({ type: 'removeControl', id: String(c.id) })}>빼기</button>
                  </div>
                )) : <p className="hint">조절값 없음</p>}
                {(plan?.controls ?? []).filter((c) => c.chain).map((c) => (
                  <div key={c.id} className="bp-line">
                    <span>{c.label} −1–1 · 사슬 {chainName(c.chain ?? '')}의 나누기로 만듦 · {Object.entries(c.at).map(([k, d]) => `${angleText(k)} ${d}°`).join(', ')}</span>
                  </div>
                ))}
                <p className="hint">{part ? `${part.label} 각도` : '나무에서 부위 먼저'}</p>
                {part?.angles.map((a) => (
                  <div key={a.name} className="bp-line">
                    <button type="button" className="ed-btn-sm" aria-pressed={angle?.name === a.name} onClick={() => setSelectedAngle(a.name)}>{a.label} 돌리기 <span className="lib-picked" aria-hidden="true">고름</span></button>
                    <span className="bp-angle-value">{a.label} {pose[`${part.id}.${a.name}`] ?? 0}°</span>
                    <span className="dim-text mq-range">{rangeText({ min: a.min, max: a.max, unit: '°' })}</span>
                  </div>
                ))}
                <div className="bp-grid">
                  <label>이름<input className="input" aria-label="조절값 이름" value={control.label} onChange={(e) => setControl({ ...control, label: e.target.value })} /></label>
                  <label className="bp-check"><input type="checkbox" aria-label="조절값 좌우 짝" checked={control.pair} onChange={(e) => setControl({ ...control, pair: e.target.checked })} />좌우 짝(왼쪽 자세로)</label>
                  <details className="bp-ids"><summary className="hint">영문 이름 · 비우면 자동</summary>
                    <label>영문 이름<input className="input" aria-label="조절값 id" value={control.id} placeholder="자동" onChange={(e) => setControl({ ...control, id: e.target.value })} /></label>
                  </details>
                </div>
                <button type="button" className="ed-btn-sm" disabled={busy}
                  onClick={() => edit({ type: 'control', id: control.id || nextId('ctl', controlIds), label: control.label, pair: control.pair, pose }, () => { setControl({ id: '', label: '', pair: false }); setCustom(null) })}>지금 자세를 조절값으로</button>
                <p className="hint">각도를 돌려 자세 만들기 · 조절값 1에 저장</p>
              </div>
            </div>
          </details>
        </section>
        </aside></Still>
        <section className="bp-previews" aria-label="미리보기">
          <div className="bp-line bp-modes">
            {libraryBack ? <h1 className="bp-heading">몸 틀 · 편집기</h1> : null}
            <div className="bp-choices" role="group" aria-label="편집할 것">
              {(Object.keys(MODES) as (keyof typeof MODES)[]).map((k) =>
                <button key={k} type="button" className="ed-btn-sm" aria-pressed={mode === k} onClick={() => changeMode(k)}>{MODES[k]}</button>)}
            </div>
            <div className="bp-choices" role="group" aria-label="보는 쪽" style={{ visibility: mode === 'size' ? 'hidden' : 'visible' }}>
              {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((k) =>
                <button key={k} type="button" className="ed-btn-sm" aria-pressed={side === k} onClick={() => { setSide(k); setPicture('guide') }}>{VIEWS[k].label}</button>)}
            </div>
          </div>
          <div className="bp-line">
            <label style={{ visibility: mode === 'size' ? 'hidden' : 'visible' }}>시험 자세
              <select aria-label="시험 자세" value={custom ? 'custom' : poseId} onChange={(e) => { setPoseId(e.target.value); setCustom(null); setPicture('guide') }}>
                {tests.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                {sketchFit ? <option value="sketch">그림 자세</option> : null}
                <option value="custom" disabled={!custom}>직접 잡은 자세</option>
              </select>
            </label>
            <p className={error ? 'hint hint-warn bp-message' : 'hint bp-message'} role="status">{error || note}</p>
          </div>
          <figure className="bp-preview" data-mode={mode}>
            <div className="bp-viewport">
              <div className="bp-model-area">
              <div className="bp-four-box">
                <canvas ref={four} className="bp-four" width={SIZE} height={SIZE} tabIndex={picture === 'picture' ? -1 : 0} aria-hidden={picture === 'picture'} aria-label="3D 몸 틀"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return
                    canvasPointer.current = e.pointerId
                    beginPoseDrag(e)
                  }} onPointerMove={movePoseDrag}
                  onPointerUp={(e) => {
                    if (canvasPointer.current !== e.pointerId) return
                    canvasPointer.current = null
                    const drag = poseDrag.current
                    poseDrag.current = null
                    if (picture === 'picture' || (drag && Math.hypot(e.clientX - drag.clientX, e.clientY - drag.clientY) >= 4)) return
                    const hit = renderer.current?.pick(e.clientX, e.clientY)
                    press(hit ? rowOf(hit) : undefined, hit ?? undefined)
                  }}
                  onLostPointerCapture={() => {
                    canvasPointer.current = null
                    if (!poseDrag.current) return
                    setCustom(poseDrag.current.custom)
                    setPicture(poseDrag.current.picture)
                    setError('')
                    poseDrag.current = null
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && poseDrag.current) {
                      const drag = poseDrag.current
                      canvasPointer.current = null
                      poseDrag.current = null
                      setCustom(drag.custom)
                      setPicture(drag.picture)
                      setError('')
                      if (e.currentTarget.hasPointerCapture(drag.pointer)) e.currentTarget.releasePointerCapture(drag.pointer)
                      return
                    }
                    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
                    e.preventDefault()
                    turnBy((e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 15 : 1))
                  }} />
                {picture === 'picture' && shown ? <img className="bp-sketch-picture" src={shown} alt={volumeShown ? '원본 등고선 그림' : '원본 그림'} /> : null}
                {picture === 'overlay' && shown && overlayStyle ? <div className="bp-sketch-overlay">
                  <img src={shown} alt={volumeShown ? '겹쳐 본 등고선 그림' : '겹쳐 본 원본 그림'} style={overlayStyle} />
                </div> : null}
                {attachLine ? (
                  <svg className="bp-attach" viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="false">
                    <line x1={attachLine.a.x} y1={attachLine.a.y} x2={attachLine.b.x} y2={attachLine.b.y} />
                    <circle role="slider" tabIndex={0} aria-label="새 부위 붙는 자리" aria-valuemin={0} aria-valuemax={1} aria-valuenow={newPart.attach}
                      aria-valuetext={`부모 길이의 ${newPart.attach}`}
                      cx={attachLine.a.x + (attachLine.b.x - attachLine.a.x) * newPart.attach} cy={attachLine.a.y + (attachLine.b.y - attachLine.a.y) * newPart.attach} r={2.2}
                      onPointerDown={(e) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId) }} onPointerMove={dragAttach}
                      onKeyDown={(e) => {
                        const to = { ArrowLeft: newPart.attach - 0.05, ArrowDown: newPart.attach - 0.05, ArrowRight: newPart.attach + 0.05, ArrowUp: newPart.attach + 0.05, Home: 0, End: 1 }[e.key]
                        if (to === undefined) return
                        e.preventDefault()
                        setAttach(to)
                      }} />
                  </svg>
                ) : null}
                {(mode === 'value' || mode === 'chain') && picture !== 'picture' && model && placed
                  ? <PartOutlines model={model} fit={placed} cells={SIZE} picked={outlined} /> : null}
                {mode === 'part' && picture !== 'picture' && !attachLine && model && placed && plan && chosen && chosenSize ? <BodyPlanHandles
                  key={chosenSize.id} model={model} fit={placed} cells={SIZE} pose={pose} part={displayedPart ?? chosenSize.id} writtenPart={chosenSize.id}
                  pair={chosen.pair === true} size={chosenSize.size} handleSize={displayedPart !== chosenSize.id ? rightSize : undefined} placement={placement} disabled={busy} rootPart={!chosen.parent} restHeight={restHeight}
                  onStart={hold}
                  onPreview={setDimension} onLimit={setLimitNote}
                  onPose={setCustom} custom={custom}
                  onEnd={release}
                  onAdd={(way, pair, attach, length) => {
                    const partId = nextId('part', writtenIds)
                    edit({ type: 'addPart', part: { ...EMPTY_PART, id: partId, label: `부위 ${partId.split('_').at(-1)}`,
                      parent: chosenSize.id, way, pair, attach, length, autoChain: true } }, () => {
                      setRightPick(pair && rightPick === selected ? `${partId}_l` : null)
                      setSelected(pair ? `${partId}_l` : partId)
                    })
                  }} /> : null}
              </div>
              </div>
              {mode === 'value' ? <BodyValueGauges values={draft.body} trial={dimension} picked={bodyValue} disabled={busy}
                onPick={setBodyValue} onStart={hold} onPreview={setDimension} onLimit={setLimitNote} onEnd={release} /> : null}
              {mode === 'size' && plan ? <GameSizeStage plan={plan} size={gameSize} disabled={busy}
                onStart={hold} onEnd={(size) => release(size && { type: 'gameSize', size })} onLimit={setLimitNote} /> : null}
            </div>
            <details className="bp-pixel-guide"><summary>가이드 1배</summary>
              <canvas ref={one} className="bp-one" width={SIZE} height={SIZE} aria-label="가이드 1배" />
            </details>
            <figcaption className="hint" aria-live="polite">{limitNote || caption}</figcaption>
          </figure>
          <p className="hint">{users}</p>
        </section>
        <Still held={fixedFit !== null} seen={onSides}><SelectionInspector selection={inspected} title={mode === 'part' ? chosenSize?.label ?? '' : mode === 'value' ? pickedValue?.label ?? '' : MODES[mode]} className="bp-inspector">
          {mode === 'size' ? (
            <GameSizeField key={`${view.hash}-game-size`} size={gameSize} busy={busy}
              onChange={(size) => edit({ type: 'gameSize', size })} onWhy={setGameSizeWhy} />
          ) : mode === 'value' ? pickedValue ? (
            <div className="bp-group" role="group" aria-label={`체형 값 ${pickedValue.label}`}>
              {dimensionField(`${pickedValue.label} 최소`, pickedValue.min, 0, pickedValue.value, (min) => edit({ type: 'body', id: pickedValue.id, min, max: pickedValue.max, value: pickedValue.value }), true)}
              {dimensionField(`${pickedValue.label} 기본`, pickedValue.value, pickedValue.min, pickedValue.max, (value) => edit({ type: 'body', id: pickedValue.id, min: pickedValue.min, max: pickedValue.max, value }))}
              {dimensionField(`${pickedValue.label} 최대`, pickedValue.max, pickedValue.value, Infinity, (max) => edit({ type: 'body', id: pickedValue.id, min: pickedValue.min, max, value: pickedValue.value }))}
              <p className="hint">함께 바뀌는 부위 · {boundText(pickedValue.id) || '없음'}</p>
            </div>
          ) : null : mode === 'chain' ? (
            <div className="bp-group" role="group" aria-label="사슬">
              <div className="bp-grid">
                <label>종류<select aria-label="사슬 종류" value={chain.kind} onChange={(e) => setChain({ ...chain, kind: e.target.value as NewChain['kind'] })}>{CHAIN_KINDS.map((k) => <option key={k} value={k}>{CHAIN_WORDS[k]}</option>)}</select></label>
                <label>나누기<select aria-label="사슬 나누기" value={chain.spread} disabled={chain.kind !== 'segments'} onChange={(e) => setChain({ ...chain, spread: e.target.value as NewChain['spread'] })}><option value="even">고르게</option><option value="tip">끝으로 갈수록 크게</option></select></label>
                <label className="bp-check"><input type="checkbox" aria-label="사슬 좌우 짝" checked={chain.pair} onChange={(e) => setChain({ ...chain, pair: e.target.checked })} />좌우 짝</label>
                <details className="bp-ids"><summary className="hint">영문 이름 · 비우면 자동</summary>
                  <label>영문 이름<input className="input" aria-label="사슬 이름" value={chain.name} placeholder="자동" onChange={(e) => setChain({ ...chain, name: e.target.value })} /></label>
                </details>
              </div>
              {chain.kind === 'wing' ? <div className="bp-line" role="group" aria-label="누르면 넣을 곳">
                <span className="hint">누르면 넣을 곳</span>
                {([[false, '부위'], [true, '날개 막']] as const).map(([web, word]) =>
                  <button key={word} type="button" className="ed-btn-sm bp-pick-to" aria-pressed={webPick === web} onClick={() => setWebPick(web)}>{word}</button>)}
              </div> : null}
              <p className="hint bp-chain-picked">{chain.parts.map(labelOf).join(', ') || '모형이나 나무에서 부위를 누르세요.'}{chain.kind === 'wing' && chain.web.length ? ` · 막 ${chain.web.map(labelOf).join(', ')}` : ''}</p>
              <button type="button" className="ed-btn-sm" disabled={busy}
                onClick={() => edit({ type: 'chain', chain: { ...chain, name: chain.name || nextId('chain', chainNames) } }, () => setChain(EMPTY_CHAIN))}>사슬 만들기</button>
              {chainRows.length ? chainRows.map(({ chain: name, label }) => (
                <div key={name} className="bp-line">
                  <span>{label}</span>
                  <button type="button" className="ed-btn-sm" disabled={busy} aria-label={`사슬 ${label} 빼기`} onClick={() => edit({ type: 'removeChain', name })}>빼기</button>
                </div>
              )) : <p className="hint">사슬 없음</p>}
            </div>
          ) : chosen && chosenSize ? (
            <div className="bp-group" role="group" aria-label="고른 부위">
              <label className="bp-line">부위 이름
                <input key={`${view.hash}-${chosenSize.id}`} className="input" defaultValue={chosenSize.label} disabled={busy}
                  onBlur={(e) => { if (e.target.value.trim() && e.target.value.trim() !== chosenSize.label) edit({ type: 'partDetails', part: chosenSize.id, label: e.target.value }) }}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
              </label>
              {shapeNow ? (
                <label className="bp-line">모양
                  <select aria-label={`${String(chosen.label)} 모양`} value={shapeNow} disabled={busy}
                    onChange={(e) => edit({ type: 'shape', part: String(chosen.id), shape: e.target.value as PartShape })}>
                    {PART_SHAPES.map((s) => <option key={s} value={s}>{SHAPE_WORDS[s]}</option>)}
                  </select>
                  <span className="dim-text">길이·굵기·붙는 자리 유지 · 상자와 납작 모양에 폭</span>
                </label>
              ) : null}
              <OnOff label="말 수 있게" on={chosen.curl === true} disabledWhy={busy ? '저장 중' : null} set={(on) => edit({ type: 'curl', part: String(chosen.id), on })} />
              {dimensionField('길이 배율', chosenSize.size.length, ...SIZE_RANGE, (n) => setSize('length', n))}
              {dimensionField('굵기 배율', chosenSize.size.thick, ...SIZE_RANGE, (n) => setSize('thick', n))}
              {placement?.depth ? dimensionField('폭', 1, 0.3, 3, (depth) => edit({ type: 'place', part: chosenSize.id, depth })) : null}
              {placement?.attach != null ? dimensionField('붙는 자리', placement.attach, 0, 1, (attach) => edit({ type: 'place', part: chosenSize.id, attach })) : null}
              {placement?.across ? dimensionField('벌림', 1, 0, 2, (across) => edit({ type: 'place', part: chosenSize.id, across })) : null}
              {unseen.length ? <p className="hint">{unseen.join(', ')} · 보는 쪽을 바꾸면 끌 수 있습니다.</p> : null}
              {rightSize ? <p className="hint">오른쪽에 저장된 배율 · 길이 ×{rightSize.length} · 굵기 ×{rightSize.thick}</p> : null}
              {rightSize || chosenSize.size.length !== 1 || chosenSize.size.thick !== 1 ? <button type="button" className="ed-btn-sm"
                disabled={busy} onClick={() => edit({ type: 'size', part: chosenSize.id, length: 1, thick: 1 })}>×1로 되돌리기</button> : null}
              {boundValues.map((b) => <div key={b.id}>
                {dimensionField(`체형 값 · ${b.label}`, b.value, b.min, b.max,
                  (value) => edit({ type: 'body', id: b.id, min: b.min, max: b.max, value }), true)}
                <p className="hint">함께 바뀌는 부위 · {boundText(b.id)}</p>
              </div>)}
              <details key={chosenSize.id} className="bp-part-details">
                <summary>치수 고르기 · 관절 · 닿는 곳 · 부위 빼기</summary>
                <div className="bp-group">
                  <label className="bp-line">관절
                    <select aria-label="고른 부위 관절" value={String(chosen.kind ?? '')} disabled={busy}
                      onChange={(e) => edit({ type: 'partDetails', part: chosenSize.id, kind: (e.target.value || null) as JointKind | null })}>
                      {!chosen.kind || (chosen.savedJointAngles as Raw | undefined)?.original ? <option value="">앱이 적은 각도</option> : null}
                      {JOINT_KINDS.map((k) => <option key={k} value={k}>{JOINT_WORDS[k]}</option>)}
                    </select>
                  </label>
                  <p className="hint">
                    {String(chosen.label)}{chosen.pair === true ? ' (좌우)' : ''} · {chosen.kind ? JOINT_WORDS[chosen.kind as keyof typeof JOINT_WORDS] : '앱이 적은 각도'} · 부모 {String(written.find((p) => p.id === chosen.parent)?.label ?? '없음(맨 위)')}
                  </p>
                  <p className="hint">치수 배율 · ×1 처음</p>
                  {chips(`${chosenSize.label} 길이`, chosenSize.size.length, sizeSteps('짧게', '길게'), (n) => setSize('length', n), { min: SIZE_RANGE[0], max: SIZE_RANGE[1] })}
                  {chips(`${chosenSize.label} 굵기`, chosenSize.size.thick, sizeSteps('가늘게', '굵게'), (n) => setSize('thick', n), { min: SIZE_RANGE[0], max: SIZE_RANGE[1] })}
                  {placement?.depth ? chips(`${chosenSize.label} 폭`, 1, [{ value: 0.75, text: '좁게 ×0.75' }, { value: 1.25, text: '넓게 ×1.25' }],
                    (depth) => edit({ type: 'place', part: chosenSize.id, depth }), { min: 0.3, max: 3 }, '지금 폭 기준') : null}
                  {placement?.across ? chips(`${chosenSize.label} 벌림`, 1, [{ value: 0.75, text: '모으기 ×0.75' }, { value: 1.25, text: '벌리기 ×1.25' }],
                    (across) => edit({ type: 'place', part: chosenSize.id, across }), { min: 0, max: 2 }, '지금 벌림 기준') : null}
                  {placement?.attach != null ? chips(`${chosenSize.label} 붙는 자리`, placement.attach,
                    [{ value: 0, text: '부모 뿌리' }, { value: 0.5, text: '가운데' }, { value: 1, text: '끝' }],
                    (attach) => edit({ type: 'place', part: chosenSize.id, attach }), { min: 0, max: 1 }) : null}
                  <label className="bp-line">닿는 곳
                    <select aria-label="닿는 곳" value={contactOf(String(chosen.id))} disabled={busy}
                      onChange={(e) => edit({ type: 'contact', part: String(chosen.id), way: (e.target.value || null) as ContactWay | null })}>
                      <option value="">없음</option>
                      {CONTACT_WAYS.map((w) => <option key={w} value={w}>{CONTACT_WORDS[w]}</option>)}
                    </select>
                  </label>
                  <p className="hint">빼면 연결된 사슬·닿는 곳·조절값도 변경{children.length ? ` · 자식 ${children.length}개 (${children.map(labelOf).join(', ')})` : ''}</p>
                  <div className="bp-line">
                    <button type="button" className="ed-btn-sm" disabled={busy || !chosen.parent} onClick={() => edit({ type: 'removePart', part: String(chosen.id), children: true }, () => setSelected(null))}>{children.length ? '자식까지 함께 빼기' : '부위 빼기'}</button>
                    <button type="button" className="ed-btn-sm" disabled={busy || !chosen.parent || !children.length} onClick={() => edit({ type: 'removePart', part: String(chosen.id), children: false }, () => setSelected(null))}>이 부위만 빼기(자식은 위 부위에)</button>
                  </div>
                </div>
              </details>
            </div>
          ) : <p className="hint">나무에서 부위 먼저</p>}
        </SelectionInspector></Still>
      </div>
  </>
  const leave = (open: () => void): boolean => {
    if (busy) return false
    open()
    return true
  }
  return libraryBack
    ? <LibraryEditorFrame className="bp-app bp-page" top={{ root, crumbs: [{ label: '라이브러리', onClick: () => leave(onBack) }, { label: draft.label }], children: actions }} onLeave={leave}>{content}</LibraryEditorFrame>
    : <div className="app ed-app bp-app"><EditorHeader name={draft.label} stage="몸 틀" onBack={() => leave(onBack)}>{actions}</EditorHeader>{content}</div>
}
