/**
 * M33e 경로 그리기(설계 3-7절). 쓰임 셋(무기 끝 길, 투사체 길, 이펙트 모양), 그리는 법 셋(끌어서 그리기, 컷마다 찍기, 리그 무기 끝
 * 따라가기), 「이 경로 사용」 셋(베기 궤적, 밑그림, 날아감 길). 다른 화면에서 열면 머리에 「저장하고 ○○에 붙이기」가 있습니다.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { TIP_NO_POSES, TIP_NO_RIG, TIP_NO_TIPS } from '../../core/rigTipTrack'
import type { AssetRow } from '../../shared/api'
import { PATH_USES, PATH_USE_MEANINGS, shapePointInside, simplifyStroke, type PathPoint, type PathRef, type PathUse, type TimedPoint } from '../../shared/effects/paths'
import type { PathAttached, PathEditorProps, PathTarget, TipTrack } from '../../shared/effectPaths'
import type { EffectSetSummary } from '../../shared/effectSets'
import type { StageCharacter, StageMotion } from '../../shared/effectStage'
import { LibraryEditorFrame } from '../library/LibraryEditorFrame'
import { DragHandle, type HandleDrag } from '../workspace/effects/DragHandle'
import {
  canPullEnd, clampShapePoint, headAt, isTimed, motionCutAt, movePoint, nearestPoint, nearestSize, newWork, PATH_USE_WORDS, pathEndAt, pathLength, pullEnd, resizeWork,
  retimeWork, reverseWork, SHAPE_SIZES, stampPoint, stampTime, startCutAt, timingLine, workFromPath, workToDraft, type DrawMethod, type PathWork
} from './pathDraft'
import { cutStartMs } from './previewScene'
import './pathEditor.css'

const VIEW_W = 576
const VIEW_H = 384
const SPEEDS = [0.25, 0.5, 1] as const
const TIMED_METHODS: Record<DrawMethod, string> = { drag: '재생하며 끌기', stamp: '컷마다 누르기', tip: '관절 끝 따라가기' }
const TIP_STATUS: Record<string, string> = {
  [TIP_NO_RIG]: '이 동작에 리그 없음',
  [TIP_NO_TIPS]: '리그에 따라갈 관절 끝 없음',
  [TIP_NO_POSES]: '따라갈 관절 자세 없음'
}
const SHAPE_METHODS = { drag: '한 획', stamp: '점 잇기' }

type PathTool = DrawMethod | 'move'
type PointGesture = {
  kind: 'point'; pointerId: number; index: number | null; stamp: number | null
  before: PathWork; startX: number; startY: number; moved: boolean
}
type DrawGesture = {
  kind: 'draw'; pointerId: number; start: number; samples: TimedPoint[]; clipped: boolean
  startX: number; startY: number; moved: boolean; press: Press | null
}
/** 끌지 않고 누르기만 하면: 따라갈 관절 끝, 또는 캐릭터(보는 쪽). */
type Press = { boneId: string } | 'character'

type Base = { pathId: string; latest: number; revision: number; saved: string }

function Pills<T extends string | number>({ label, values, value, words, onPick, disabled }: {
  label: string; values: readonly T[]; value: T; words: (v: T) => string; onPick: (v: T) => void; disabled?: boolean
}): React.JSX.Element {
  return (
    <span className="path-pills" role="group" aria-label={label}>
      <span className="hint">{label}</span>
      {values.map((v) => (
        <button key={String(v)} type="button" className="pill" aria-label={words(v)} aria-pressed={v === value} disabled={disabled} onClick={() => onPick(v)}>
          <span aria-hidden="true" style={{ display: 'inline-block', width: '1em' }}>{v === value ? '✓' : ''}</span>{words(v)}
        </button>
      ))}
    </span>
  )
}

/** 「으로/로」: 받침이 없거나 ㄹ이면 「로」. */
function uro(word: string): string {
  const code = word.charCodeAt(word.length - 1) - 0xac00
  if (code < 0 || code > 11171) return '(으)로'
  const final = code % 28
  return final === 0 || final === 8 ? '로' : '으로'
}

const targetWords = (target: PathTarget): string =>
  target.kind === 'valueLayer' ? `${target.name}의 경로 선` : target.kind === 'frameGuide' ? `${target.name} 밑그림` : `${target.name} 투사체 경로`

type LoadMotion = (assetId: string, stageId: string) => ReturnType<Window['aixelEffectStage']['motion']>

function MotionCard({ assetId, stageId, name, selected, load, onPick }: {
  assetId: string; stageId: string; name: string; selected: boolean; load: LoadMotion; onPick: () => void
}): React.JSX.Element {
  const [motion, setMotion] = useState<StageMotion | null>(null)
  const [failed, setFailed] = useState(false)
  const [hover, setHover] = useState(false)
  const [focused, setFocused] = useState(false)
  const [frame, setFrame] = useState(0)
  const [reduce, setReduce] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    let live = true
    void load(assetId, stageId).then((result) => {
      if (!live) return
      if (result.ok) setMotion(result.value)
      else setFailed(true)
    })
    return () => { live = false }
  }, [load, assetId, stageId])
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setReduce(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  const animate = !reduce && (hover || focused)
  useEffect(() => {
    if (!animate || !motion || motion.frames.length < 2) { setFrame(0); return }
    const timer = window.setTimeout(() => setFrame((frame + 1) % motion.frames.length), motion.frames[frame].durationMs)
    return () => window.clearTimeout(timer)
  }, [animate, motion, frame])
  const image = motion?.frames[animate ? frame : 0]?.image
  return <button type="button" className="path-motion" aria-pressed={selected} onClick={onPick}
    onPointerEnter={(event) => { if (event.pointerType === 'mouse') setHover(true) }} onPointerLeave={() => setHover(false)}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
    <span className="path-motion-picture">{image ? <img src={image} alt="" /> : null}</span>
    <span>{name}</span>
    <small>{motion ? `${motion.frames.length}컷` : failed ? '읽기 실패' : '읽는 중'}</small>
  </button>
}

export function PathEditor({ root, open, use, target, backdrop, onAttached, onClose, onDirty }: PathEditorProps): React.JSX.Element {
  const newEffectTarget = target?.kind === 'valueLayer' && target.assetId === null && target.newEffect ? target : null
  const [work, setWorkState] = useState<PathWork>(() => ({
    ...newWork(use ?? 'weaponTip', backdrop),
    name: newEffectTarget?.name ?? ''
  }))
  const [initial, setInitial] = useState(work)
  const [history, setHistory] = useState<{ past: PathWork[]; future: PathWork[] }>({ past: [], future: [] })
  const [base, setBase] = useState<Base | null>(null)
  const [loading, setLoading] = useState(!!open)
  const [method, setMethod] = useState<PathTool>('drag')
  const [size, setSize] = useState({ width: VIEW_W, height: VIEW_H })
  const [paintTick, setPaintTick] = useState(0)
  const [t, setT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(0.5)
  const [under, setUnder] = useState(45)
  const [characters, setCharacters] = useState<StageCharacter[]>([])
  const [motion, setMotion] = useState<StageMotion | null>(null)
  const [motionWhy, setMotionWhy] = useState('')
  const [tip, setTip] = useState<TipTrack | null>(null)
  const [tipBone, setTipBone] = useState('')
  const [assets, setAssets] = useState<AssetRow[]>([])
  const [sets, setSets] = useState<EffectSetSummary[] | null>(null)
  const [frameAsset, setFrameAsset] = useState('')
  const [setId, setSetId] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [usingPath, setUsingPath] = useState(false)
  const [saveForm, setSaveForm] = useState<{ name: string; meaning: string; attach: boolean } | null>(null)
  const saveDialog = useRef<HTMLDialogElement>(null)
  const useDialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const images = useRef(new Map<string, HTMLImageElement>())
  const drag = useRef<DrawGesture | PointGesture | null>(null)
  const [heldTotal, setHeldTotal] = useState<number | null>(null)
  const [heldCanvas, setHeldCanvas] = useState<PathWork['canvas'] | null>(null)
  const [held, setHeld] = useState<{ x: number; y: number; text: string } | null>(null)
  const nudging = useRef<PathWork | null>(null)
  const pressing = useRef<{ pointerId: number; x: number; y: number; press: Press } | null>(null)
  const retiming = useRef<{ pointerId: number; before: PathWork; latest: PathWork } | null>(null)

  const readMotion = useMemo<LoadMotion>(() => {
    const requests = new Map<string, ReturnType<LoadMotion>>()
    return (assetId, stageId) => {
      const key = `${assetId}/${stageId}`
      const existing = requests.get(key)
      if (existing) return existing
      const request = window.aixelEffectStage.motion(root, assetId, stageId)
      requests.set(key, request)
      return request
    }
  }, [root])
  const timed = isTimed(work.use)
  const length = pathLength(work.points)
  const durations = useMemo(() => motion?.frames.map((f) => f.durationMs) ?? [], [motion])
  const motionRest = durations.length ? durations.reduce((s, d) => s + d, 0) - cutStartMs(durations, work.startCut) : 0
  const sceneLength = timed ? Math.max(length, motionRest, 1) : 1

  useEffect(() => {
    if (!usingPath) return
    const dialog = useDialog.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [usingPath])

  const saving = saveForm !== null
  useEffect(() => {
    if (!saving) return
    const dialog = saveDialog.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [saving])

  const recordWork = (before: PathWork): void => {
    setHistory((h) => ({ past: [...h.past.slice(-99), before], future: [] }))
  }
  const setWork = (next: PathWork, record = true): void => {
    if (record) recordWork(work)
    setWorkState(next)
    setMessage('')
  }
  const undo = (): void => {
    const last = history.past.at(-1)
    if (!last) return
    setHistory({ past: history.past.slice(0, -1), future: [work, ...history.future] })
    setWorkState({ ...last, name: work.name, meaning: work.meaning })
  }
  const redo = (): void => {
    const next = history.future[0]
    if (!next) return
    setHistory({ past: [...history.past, work], future: history.future.slice(1) })
    setWorkState({ ...next, name: work.name, meaning: work.meaning })
  }

  const changeDuration = (duration: number): void => {
    const gesture = retiming.current
    const before = gesture?.before ?? work
    const lengthBefore = pathLength(before.points)
    // A loaded length can fall between ticks of the native range input.
    if (duration === Math.max(20, Math.round(lengthBefore / 10) * 10)) {
      if (gesture) {
        gesture.latest = before
        setWork(before, false)
      }
      return
    }
    const next = retimeWork(before, duration)
    if (gesture) gesture.latest = next
    setWork(next, !gesture)
  }
  const finishRetiming = (pointerId: number): void => {
    const gesture = retiming.current
    if (!gesture || gesture.pointerId !== pointerId) return
    retiming.current = null
    if (gesture.latest !== gesture.before) recordWork(gesture.before)
  }

  // 열 경로와 바탕 목록.
  useEffect(() => {
    let live = true
    void window.aixelEffectStage.scene(root).then((r) => { if (live && r.ok) setCharacters(r.value.characters.filter((c) => c.motions.length)) })
    void window.aixel.currentLibrary().then((r) => { if (live && r.ok) setAssets(r.library.assets) })
    void Promise.resolve().then(() => window.aixelEffectSets.list(root)).then((r) => { if (live) setSets(r.ok ? r.value : []) }, () => { if (live) setSets([]) })
    if (open) {
      void Promise.all([window.aixelEffectPath.get(root, open), window.aixelEffectPath.revisions(root, open.pathId)]).then(([path, revisions]) => {
        if (!live) return
        setLoading(false)
        if (!path.ok) return setMessage(`경로 읽기 실패 · ${path.error}`)
        const loaded = workFromPath(path.value)
        setWorkState(loaded)
        setBase({ pathId: open.pathId, latest: revisions.ok ? revisions.value[0] ?? open.revision : open.revision, revision: open.revision, saved: JSON.stringify(loaded) })
      })
    }
    return () => { live = false }
  }, [root, open])

  // 새 길이면 첫 캐릭터를 바탕으로.
  useEffect(() => {
    if (open || base || !timed || work.attacker || work.points.length || !characters.length) return
    const c = characters[0]
    const attacker = { assetId: c.assetId, motion: c.motions[0].stageId }
    setWorkState((w) => ({ ...w, attacker }))
    setInitial((w) => w.attacker ? w : { ...w, attacker })
  }, [open, base, timed, work.attacker, work.points.length, characters])

  // 바탕 동작의 컷.
  const attackerKey = work.attacker ? `${work.attacker.assetId}/${work.attacker.motion}` : ''
  useEffect(() => {
    if (!timed || !work.attacker) { setMotion(null); return }
    let live = true
    setMotion(null)
    setMotionWhy('동작 컷 읽는 중')
    void readMotion(work.attacker.assetId, work.attacker.motion).then((r) => {
      if (!live) return
      if (!r.ok) { setMotion(null); setMotionWhy(`동작 읽기 실패 · ${r.error}`); return }
      setMotionWhy('')
      setMotion(r.value)
      for (const f of r.value.frames) {
        if (images.current.has(f.image)) continue
        const img = new Image()
        img.addEventListener('load', () => setPaintTick((n) => n + 1), { once: true })
        img.src = f.image
        images.current.set(f.image, img)
      }
    })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readMotion, timed, attackerKey])

  // 리그 뼈 끝.
  useEffect(() => {
    setTip(null)
    if (!timed || !work.attacker) return
    let live = true
    void window.aixelEffectPath.tipTrack(root, work.attacker.assetId, work.attacker.motion, 'right', work.startCut).then((r) => {
      if (!live) return
      const value: TipTrack = r.ok ? r.value : { ok: false, reason: r.error }
      setTip(value)
      if (value.ok) setTipBone((old) => value.tips.some((x) => x.boneId === old) ? old : value.tips[0].boneId)
    })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, timed, attackerKey, work.startCut])

  // 재생.
  useEffect(() => {
    if (!playing) return
    let frame = 0
    let last = performance.now()
    const tick = (now: number): void => {
      const dt = (now - last) * speed
      last = now
      setT((old) => {
        const next = old + dt
        if (drag.current?.kind === 'draw') return Math.min(next, 10_000)
        if (next >= sceneLength) { setPlaying(false); return sceneLength }
        return next
      })
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, speed, sceneLength])

  useEffect(() => {
    const element = canvas.current?.parentElement
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width && height) setSize({ width: Math.round(width), height: Math.round(height) })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // 보기 자리: 칸 → 화면. 캔버스 모서리를 끄는 동안에는 배율을 그대로 둡니다.
  const fitted = heldCanvas ?? work.canvas
  const view = useMemo(() => {
    if (!timed) {
      const zoom = Math.min(size.width / (fitted.width + 8), size.height / (fitted.height + 8))
      return { zoom, ox: size.width / 2, oy: size.height / 2 }
    }
    const w = Math.max(128, (motion?.width ?? 64) + 48)
    const h = Math.max(96, (motion?.height ?? 64) + 24)
    const zoom = Math.min(size.width / w, size.height / h)
    return { zoom, ox: size.width / 2, oy: size.height - 12 * zoom }
  }, [timed, motion, fitted.width, fitted.height, size])
  const flip = timed && work.facing === 'left' ? -1 : 1
  const toScreen = (p: { x: number; y: number }): { x: number; y: number } => ({ x: view.ox + p.x * flip * view.zoom, y: view.oy + p.y * view.zoom })
  const toCell = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const sx = (event.clientX - box.left) * size.width / box.width
    const sy = (event.clientY - box.top) * size.height / box.height
    const x = (sx - view.ox) / view.zoom
    const y = (sy - view.oy) / view.zoom
    if (timed) return { at: { x: Math.round(x) * flip || 0, y: Math.round(y) }, clipped: false }
    return {
      at: clampShapePoint({ x: Math.round(x), y: Math.round(y) }, work.canvas),
      clipped: !shapePointInside({ x, y }, work.canvas)
    }
  }

  const shownT = Math.min(t, sceneLength)
  const cut = timed ? motionCutAt(durations, work.startCut, shownT) : null

  // 그리기.
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    ctx.lineWidth = 1
    ctx.clearRect(0, 0, size.width, size.height)
    ctx.fillStyle = '#1c1c1c'
    ctx.fillRect(0, 0, size.width, size.height)
    const z = view.zoom
    if (timed) {
      const image = motion && cut !== null ? images.current.get(motion.frames[cut].image) : undefined
      if (motion && image?.complete) {
        ctx.save()
        ctx.globalAlpha = under / 100
        ctx.translate(view.ox, view.oy)
        ctx.scale(flip, 1)
        ctx.drawImage(image, -motion.foot.x * z, -motion.foot.y * z, motion.width * z, motion.height * z)
        ctx.restore()
      }
      ctx.strokeStyle = '#4a4a4a'
      ctx.beginPath()
      ctx.moveTo(0, view.oy + 0.5)
      ctx.lineTo(size.width, view.oy + 0.5)
      ctx.stroke()
    } else {
      ctx.strokeStyle = '#4a4a4a'
      ctx.strokeRect(view.ox - work.canvas.width / 2 * z, view.oy - work.canvas.height / 2 * z, work.canvas.width * z, work.canvas.height * z)
      ctx.beginPath()
      ctx.moveTo(view.ox - 6, view.oy); ctx.lineTo(view.ox + 6, view.oy)
      ctx.moveTo(view.ox, view.oy - 6); ctx.lineTo(view.ox, view.oy + 6)
      ctx.stroke()
    }
    const pts = drag.current?.kind === 'draw' ? drag.current.samples : work.points
    if (pts.length) {
      const line = (list: { x: number; y: number }[], color: string, dash: number[]): void => {
        ctx.strokeStyle = color
        ctx.lineWidth = Math.max(2, z * 0.8)
        ctx.setLineDash(dash)
        ctx.beginPath()
        list.forEach((p, i) => { const s = toScreen(p); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y) })
        if (!timed && work.closed && list.length > 2) ctx.closePath()
        ctx.stroke()
        ctx.setLineDash([])
      }
      if (timed && drag.current?.kind !== 'draw') {
        const head = headAt(pts, shownT)!
        line(pts, '#d0d0d0', [4, 5])
        line([...pts.filter((p) => p.tMs < shownT), { ...head, tMs: shownT }], '#ff9a3c', [])
        const s = toScreen(head)
        ctx.fillStyle = '#fff'
        ctx.beginPath(); ctx.arc(s.x, s.y, 6, 0, Math.PI * 2); ctx.fill()
      } else line(pts, '#ff9a3c', [])
      ctx.fillStyle = '#ffe15e'
      for (const p of pts) { const s = toScreen(p); ctx.fillRect(s.x - 3, s.y - 3, 6, 6) }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work, shownT, motion, under, view, flip, timed, cut, paintTick, size])

  const canvasHint = '캔버스 밖'
  const timeToStamp = timed ? stampTime(durations, work.startCut, shownT) : 0
  const moveIndex = (at: PathPoint): number | null => {
    if (method !== 'stamp' && method !== 'move') return null
    const reach = Math.max(1, 9 / view.zoom)
    if (method === 'move' || !timed) return nearestPoint(work.points, at, reach)
    const index = work.points.findIndex((point) => point.tMs === timeToStamp)
    return index >= 0 && nearestPoint([work.points[index]], at, reach) !== null ? index : null
  }
  const tips = timed && work.use === 'weaponTip' && tip?.ok ? tip.tips.flatMap((item) => {
    const at = headAt(item.points, shownT)
    return at ? [{ ...item, ...toScreen(at) }] : []
  }) : []
  /** 누른 자리의 관절 끝이나 캐릭터. 캐릭터는 그려진 픽셀만 칩니다. */
  const pressAt = (event: React.PointerEvent<HTMLCanvasElement>): Press | null => {
    if (!timed) return null
    const box = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - box.left) * size.width / box.width
    const y = (event.clientY - box.top) * size.height / box.height
    // 걷는 두 발처럼 가까이 있으면 더 가까운 쪽.
    const far = (item: { x: number; y: number }): number => Math.hypot(item.x - x, item.y - y)
    const near = tips.filter((item) => far(item) <= 12).sort((a, b) => far(a) - far(b))[0]
    if (near) return { boneId: near.boneId }
    const image = motion && cut !== null ? images.current.get(motion.frames[cut].image) : undefined
    if (!motion || !image?.complete) return null
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    const at = { x: Math.floor((x - view.ox) * flip / view.zoom + motion.foot.x), y: Math.floor((y - view.oy) / view.zoom + motion.foot.y) }
    if (!probe || at.x < 0 || at.y < 0 || at.x >= motion.width || at.y >= motion.height) return null
    probe.imageSmoothingEnabled = false
    probe.drawImage(image, -at.x, -at.y, motion.width, motion.height)
    return probe.getImageData(0, 0, 1, 1).data[3] ? 'character' : null
  }
  const runPress = (press: Press): void => {
    if (press !== 'character') return followTip(press.boneId)
    setWork({ ...work, facing: work.facing === 'left' ? 'right' : 'left' })
  }
  const onDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (busy || event.button !== 0 || drag.current) return
    const press = method === 'stamp' ? null : pressAt(event)
    if (method === 'tip' || method === 'move' && press && moveIndex(toCell(event).at) === null) {
      pressing.current = press && { pointerId: event.pointerId, x: event.clientX, y: event.clientY, press }
      return
    }
    const { at, clipped } = toCell(event)
    if (!timed) setMessage(clipped ? canvasHint : '')
    if (method === 'drag') {
      drag.current = { kind: 'draw', pointerId: event.pointerId, start: performance.now(), samples: [{ ...at, tMs: 0 }], clipped,
        startX: event.clientX, startY: event.clientY, moved: false, press }
      if (timed) { setT(0); setPlaying(true) }
    } else {
      const index = moveIndex(at)
      if (method === 'move' && index === null) return
      setPlaying(false)
      drag.current = { kind: 'point', pointerId: event.pointerId, index, before: work,
        stamp: method === 'stamp' ? timeToStamp : null, startX: event.clientX, startY: event.clientY, moved: false }
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const d = drag.current
    const { at, clipped } = toCell(event)
    if (!d) {
      event.currentTarget.style.cursor = moveIndex(at) !== null ? 'grab' : method !== 'stamp' && pressAt(event) ? 'pointer' : 'crosshair'
      return
    }
    if (d.pointerId !== event.pointerId) return
    if (clipped) setMessage(canvasHint)
    if (d.kind === 'point') {
      if (d.index === null) return
      d.moved ||= Math.hypot(event.clientX - d.startX, event.clientY - d.startY) >= 4
      if (d.moved) setWorkState(movePoint(d.before, d.index, at))
      return
    }
    d.clipped ||= clipped
    d.moved ||= Math.hypot(event.clientX - d.startX, event.clientY - d.startY) >= 4
    const tMs = Math.round((performance.now() - d.start) * (timed ? speed : 1))
    d.samples.push({ ...at, tMs })
    if (timed) setT(tMs)
    else setPaintTick((n) => n + 1)
  }
  const cancelDraw = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    pressing.current = null
    const d = drag.current
    if (!d || d.pointerId !== event.pointerId) return
    drag.current = null
    if (d.kind === 'point') {
      if (d.moved) setWorkState(d.before)
    } else {
      setPlaying(false)
      setT(0)
      setPaintTick((n) => n + 1)
    }
  }
  const onUp = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const pressed = pressing.current
    pressing.current = null
    if (pressed?.pointerId === event.pointerId && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 4) return runPress(pressed.press)
    const d = drag.current
    if (!d || d.pointerId !== event.pointerId) return
    drag.current = null
    if (d.kind === 'point') {
      const { at, clipped } = toCell(event)
      if (d.index !== null && (d.moved || Math.hypot(event.clientX - d.startX, event.clientY - d.startY) >= 4)) {
        const original = d.before.points[d.index]
        if (original.x !== at.x || original.y !== at.y) {
          recordWork(d.before)
          setWork(movePoint(d.before, d.index, at), false)
        } else {
          setWorkState(d.before)
        }
      } else if (d.stamp !== null) {
        setWork(stampPoint(d.before, at, d.stamp))
        if (timed) step(1)
      }
      if (clipped) setMessage(canvasHint)
      return
    }
    setPaintTick((n) => n + 1)
    setPlaying(false)
    if (!d.moved && d.press) { setT(0); return runPress(d.press) }
    const result = simplifyStroke(d.samples)
    if (!result.ok) { setMessage(d.clipped ? `${canvasHint} · ${result.message}` : result.message); setT(0); return }
    setWork({ ...work, points: timed ? result.value : result.value.map((p, i) => ({ ...p, tMs: i })) })
    if (d.clipped) setMessage(canvasHint)
    setT(0)
  }

  const cutStarts = useMemo(() => {
    const start = cutStartMs(durations, work.startCut)
    let acc = 0
    return durations.map((d) => { const s = acc - start; acc += d; return s }).filter((s) => s >= 0)
  }, [durations, work.startCut])
  function step(dir: 1 | -1): void {
    setPlaying(false)
    setT((old) => {
      const stops = cutStarts.length ? cutStarts : [0]
      if (dir > 0) return stops.find((s) => s > old + 0.5) ?? old
      return [...stops].reverse().find((s) => s < old - 0.5) ?? 0
    })
  }

  const pickUse = (next: PathUse): void => {
    if (next === work.use) return
    const meaning = work.meaning === PATH_USE_MEANINGS[work.use] ? PATH_USE_MEANINGS[next] : work.meaning
    const keep = isTimed(next) === timed
    setWork({ ...work, use: next, meaning, points: keep ? work.points : [] })
    if (!isTimed(next) && method === 'tip') setMethod('drag')
  }
  const endCell = (work.closed ? work.points[0] : work.points.at(-1)) ?? { x: 0, y: 0 }
  const endAt = toScreen(endCell)
  const firstAt = toScreen(work.points[0] ?? { x: 0, y: 0 })
  const clippedText = (count: number): string => count ? `경로 점 ${count}개를 테두리로 옮김` : ''
  const resizeShape = (size: number): void => {
    const resized = resizeWork(work, size)
    setWork(resized.work)
    setMessage(clippedText(resized.clipped))
  }
  const followTip = (boneId = tipBone): void => {
    if (!tip?.ok) return
    const found = tip.tips.find((x) => x.boneId === boneId) ?? tip.tips[0]
    setTipBone(found.boneId)
    setMethod('tip')
    setWork({ ...work, points: found.points })
    setT(0)
  }

  // W116 끌기: 끄는 동안은 화면만 바뀌고, 놓으면 되돌리기 한 번, Esc는 처음으로.
  const hold = (move: (before: PathWork, dx: number, dy: number, alt: boolean) => PathWork): HandleDrag => {
    const before = work
    let latest = before
    const finish = (): void => { setHeldTotal(null); setHeldCanvas(null); setHeld(null) }
    setPlaying(false)
    setMessage('')
    return {
      move: (dx, dy, { alt }) => { latest = move(before, dx, dy, alt); setWorkState(latest) },
      end: () => { finish(); if (JSON.stringify(latest) !== JSON.stringify(before)) recordWork(before) },
      cancel: () => { finish(); setMessage(''); setWorkState(before) }
    }
  }
  const nudge = (change: (before: PathWork, now: PathWork) => PathWork): void => {
    nudging.current ??= work
    setPlaying(false)
    setWorkState(change(nudging.current, work))
  }
  const settle = (): void => {
    const before = nudging.current
    nudging.current = null
    if (before && JSON.stringify(before) !== JSON.stringify(work)) recordWork(before)
  }

  // 시간줄의 눈금: 동작 전체와 경로를 한 줄에 둡니다. 끄는 동안에는 눈금이 늘거나 줄지 않습니다.
  const pathStart = cutStartMs(durations, work.startCut)
  const motionTotal = durations.reduce((sum, duration) => sum + duration, 0)
  const total = heldTotal ?? Math.max(motionTotal, pathStart + length, 100) * 1.1
  const percent = (ms: number): string => `${ms / total * 100}%`
  const tickMs = [20, 50, 100, 200, 500, 1000, 2000].find((ms) => total / ms <= 9) ?? 5000
  const msPerPx = (element: HTMLElement): number => total / element.closest('.path-track')!.getBoundingClientRect().width
  const moveStart = (before: PathWork, startCut: number): PathWork => {
    setT(0)
    return startCut === before.startCut ? before : { ...before, startCut }
  }

  const drafted = workToDraft({ ...work, name: work.name.trim() || '새 경로' }, motion)
  const startSave = (attach: boolean): void => {
    setMessage('')
    setSaveForm({ name: work.name, meaning: work.meaning, attach })
  }
  const dirty = JSON.stringify(work) !== (base?.saved ?? JSON.stringify(initial))
  const hasUnsavedChanges = dirty || !!saveForm && (saveForm.name !== work.name || saveForm.meaning !== work.meaning)
  useEffect(() => { onDirty?.(hasUnsavedChanges) }, [hasUnsavedChanges, onDirty])
  useEffect(() => () => onDirty?.(false), [onDirty])
  const savedText = loading ? '읽는 중' : base ? (dirty ? `${base.revision}판 · 저장 전` : `${base.revision}판 저장됨`) : '저장 전'
  const leave = (open: () => void): boolean => {
    if (busy || (hasUnsavedChanges && !window.confirm('경로 변경을 저장하지 않았습니다. 버리고 나갈까요?'))) return false
    open()
    return true
  }
  const close = (): void => { leave(onClose) }

  /** 저장할 것이 있으면 새 판으로 저장하고 그 판을 돌려줍니다. */
  async function ensureSaved(next: PathWork): Promise<PathRef | null> {
    const drafted = workToDraft(next, motion)
    if (!drafted.ok) { setMessage(drafted.why); return null }
    if (base && JSON.stringify(next) === base.saved) return { pathId: base.pathId, revision: base.revision }
    const r = await window.aixelEffectPath.save(root, base ? { pathId: base.pathId, latestRevision: base.latest } : null, drafted.draft)
    if (!r.ok) { setMessage(r.error); return null }
    setWorkState(next)
    setBase({ pathId: r.value.id, latest: r.value.revision, revision: r.value.revision, saved: JSON.stringify(next) })
    return { pathId: r.value.id, revision: r.value.revision }
  }
  const save = async (next: PathWork): Promise<void> => {
    setBusy(true)
    try {
      const ref = await ensureSaved(next)
      if (!ref) return
      setSaveForm(null)
      setMessage('')
      setUsingPath(true)
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  const attach = (to: PathTarget, next = work): void => {
    setBusy(true)
    setMessage('')
    void (async () => {
      const ref = await ensureSaved(next)
      if (!ref) return
      let result: PathAttached
      if (to.kind === 'setTravel') {
        const r = await window.aixelEffectSets.setTravelPath(root, to.setId, ref)
        if (!r.ok) return setMessage(r.error)
        result = { target: to, ref, ownerId: to.setId }
      } else {
        const r = await window.aixelEffectPath.attach(root, ref, to)
        if (!r.ok) return setMessage(r.error)
        result = r.value
      }
      setMessage(`${targetWords(to)} · 붙임`)
      await onAttached?.(result)
      setSaveForm(null)
      setUsingPath(false)
    })().catch((error: unknown) => setMessage(error instanceof Error ? error.message : String(error))).finally(() => setBusy(false))
  }

  const frameEffects = assets.filter((a) => a.kind === 'effect' && !a.problem && a.methodLabel !== '값으로 만들기')
  const attacker = characters.find((c) => c.assetId === work.attacker?.assetId)
  const cutCount = durations.length
  const tipWhy = !work.attacker ? '공격자 선택 필요' : tip === null ? '관절 끝 찾는 중' : tip.ok ? '' : `${TIP_STATUS[tip.reason] ?? tip.reason} · 컷마다 누르기`
  const methods: PathTool[] = timed ? ['drag', 'stamp', 'tip', 'move'] : ['drag', 'stamp', 'move']
  const where = timed ? `컷 ${cut === null ? '-' : cut + 1} · ${Math.round(shownT)} / ${length}ms` : `점 ${work.points.length}개`
  const travelWhy = !timed ? '시간이 있는 경로만 가능' : sets === null ? '묶음 읽는 중' : sets.length ? '' : '스킬 그림 묶음 없음'
  const replacesStamp = timed && method === 'stamp' && work.points.some((point) => point.tMs === timeToStamp)
  const pathNotice = replacesStamp ? '현재 컷의 경로 점 1개를 바꿈'
    : work.points.length ? `새로 그리기·비우기 · 기존 점 ${work.points.length}개 바꿈` : ''
  const name = work.name.trim() || '새 경로'
  const targetLabel = target ? targetWords(target) : ''

  return (
    <LibraryEditorFrame onLeave={leave} top={{ crumbs: [
      { label: '라이브러리', onClick: close }, { label: '경로', onClick: close }, { label: name }
    ], root }}>
      <main className="page path-page">
        <div className="path-bar">
          <button type="button" className="btn btn-sm" disabled={!history.past.length || busy} onClick={undo}>되돌리기</button>
          <button type="button" className="btn btn-sm" disabled={!history.future.length || busy} onClick={redo}>다시 하기</button>
          <span className="hint path-saved" data-testid="path-saved">{`경로 · ${savedText}${target ? ` · ${targetLabel}에서 열림` : ''}`}</span>
          <button type="button" className="btn btn-sm" disabled={loading || busy || !drafted.ok} onClick={() => startSave(false)}>판으로 저장</button>
          <button type="button" className="btn btn-sm" disabled={busy || !base || dirty || !drafted.ok} onClick={() => {
            setMessage('')
            setUsingPath(true)
          }}>이 경로 사용</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={close}>돌아가기</button>
          {target ? <button type="button" className="btn btn-sm btn-primary" disabled={loading || busy || !drafted.ok} onClick={() => startSave(true)}>
            {newEffectTarget ? '저장하고 붙이기' : `저장하고 ${targetLabel}${uro(targetLabel)} 붙이기`}
          </button> : null}
        </div>
        <p className="hint path-message" role="status" data-testid="path-message">{busy ? '저장 중' : message || (drafted.ok ? '' : drafted.why)}</p>
        <div className="path-rows">
          <Pills label="쓰임" values={PATH_USES} value={work.use} words={(v) => PATH_USE_WORDS[v]} onPick={pickUse} />
          <span className="hint why-slot">{work.points.length ? `캔버스 유형을 바꾸면 경로 점 ${work.points.length}개 지움` : ''}</span>
        </div>
        <div className="path-body">
          {timed ? <section className="card path-side" aria-label="공격자와 동작">
            <label className="path-field"><span className="strong">공격자</span>
              <select className="input" aria-label="공격자" value={work.attacker?.assetId ?? ''} disabled={!characters.length} onChange={(event) => {
                const character = characters.find((item) => item.assetId === event.target.value)
                if (!character) return
                setPlaying(false)
                setT(0)
                setWork({ ...work, attacker: { assetId: character.assetId, motion: character.motions[0].stageId }, startCut: 1 })
              }}>
                {!attacker ? <option value={work.attacker?.assetId ?? ''}>{characters.length ? '공격자 고르기' : '동작 있는 캐릭터 없음'}</option> : null}
                {characters.map((character) => <option key={character.assetId} value={character.assetId}>{character.name}</option>)}
              </select>
            </label>
            {attacker ? <div className="path-motions" role="group" aria-label="동작">
              {attacker.motions.map(({ stageId, name }) => <MotionCard key={`${attacker.assetId}/${stageId}`}
                assetId={attacker.assetId} stageId={stageId} name={name} load={readMotion} selected={work.attacker?.motion === stageId}
                onPick={() => {
                  if (work.attacker?.motion === stageId) return
                  setPlaying(false)
                  setT(0)
                  setWork({ ...work, attacker: { assetId: attacker.assetId, motion: stageId }, startCut: 1 })
                }} />)}
            </div> : null}
          </section> : null}
          <section className="path-middle" aria-label="경로 캔버스">
            <div className="path-rows path-tools" role="group" aria-label="그리는 법">
              {methods.map((m) => {
                const label = m === 'move' ? '점 옮기기' : timed || m === 'tip' ? TIMED_METHODS[m] : SHAPE_METHODS[m]
                return <button key={m} type="button" className="pill" title={m === 'tip' ? tipWhy : undefined}
                  aria-pressed={method === m} disabled={(m === 'tip' && !tip?.ok) || busy}
                  onClick={() => m === 'tip' ? followTip() : setMethod(m)}>{label}</button>
              })}
              {timed && tip?.ok ? <label className="path-field">
                <select className="input input-sm" aria-label="따라갈 관절 끝" value={tipBone} onChange={(event) => setTipBone(event.target.value)}>
                  {tip.tips.map(({ boneId, label }) => <option key={boneId} value={boneId}>{label}</option>)}
                </select>
              </label> : null}
              {timed && tipWhy ? <span className="hint" role="status">{tipWhy}</span> : null}
              {!timed ? <>
                <label className="path-inline">캔버스 <select className="input input-sm" value={work.canvas.width}
                  onChange={(event) => resizeShape(Number(event.target.value))}>
                  {SHAPE_SIZES.map((n) => <option key={n} value={n}>{`${n}×${n}px`}</option>)}
                </select></label>
                <Pills label="선" values={['open', 'closed'] as const} value={work.closed ? 'closed' : 'open'} words={(v) => v === 'open' ? '열린 선' : '닫힌 선'}
                  onPick={(v) => setWork({ ...work, closed: v === 'closed' })} />
              </> : null}
            </div>
            <div className="path-canvas-box">
              <canvas ref={canvas} width={size.width} height={size.height} className="path-canvas" data-testid="path-canvas" aria-label="경로 캔버스"
                onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={cancelDraw} onLostPointerCapture={cancelDraw} />
              <div className="path-handles">
                {!playing ? tips.map((item) => <button key={item.boneId} type="button" className={item.x < size.width / 2 ? 'path-tip is-left' : 'path-tip'} aria-label={`${item.label} 따라가기`} disabled={busy}
                  aria-pressed={method === 'tip' && item.boneId === tipBone} style={{ left: item.x, top: item.y }} onClick={() => followTip(item.boneId)}><span>{item.label}</span></button>) : null}
                {!timed ? ([1, -1] as const).map((side) => {
                  const corner = toScreen({ x: work.canvas.width / 2 * side, y: work.canvas.height / 2 * side })
                  return <DragHandle key={side} className="path-corner" label={side > 0 ? '캔버스 크기 손잡이' : '캔버스 크기 왼쪽 위 손잡이'}
                    value={`${work.canvas.width}×${work.canvas.height}px`} disabled={busy}
                    style={{ left: Math.max(8, Math.min(size.width - 8, corner.x)), top: Math.max(8, Math.min(size.height - 8, corner.y)) }}
                    start={() => {
                      setHeldCanvas(work.canvas)
                      return hold((before, dx, dy) => {
                        const far = Math.max(corner.x * side - view.ox * side + dx * side, corner.y * side - view.oy * side + dy * side)
                        const wanted = nearestSize(Math.max(0, far) * 2 / view.zoom)
                        const { work: next, clipped } = resizeWork(before, dx || dy ? wanted : before.canvas.width)
                        setHeld({ x: view.ox, y: 24, text: `${next.canvas.width}×${next.canvas.height}px` })
                        setMessage(clippedText(clipped))
                        return next
                      })
                    }}
                    nudge={(dx, dy) => nudge((before, now) => {
                      const at = SHAPE_SIZES.findIndex((n) => n === nearestSize(now.canvas.width)) + (dx || dy) * side
                      const { work: next, clipped } = resizeWork(before, SHAPE_SIZES[Math.max(0, Math.min(SHAPE_SIZES.length - 1, at))])
                      setMessage(clippedText(clipped))
                      return next
                    })} settle={settle} />
                }) : null}
                {canPullEnd(work) ? <>
                  {!work.closed ? <span className="path-close-spot" aria-hidden="true" style={{ left: firstAt.x, top: firstAt.y }} /> : null}
                  <DragHandle className="path-end" label={work.closed ? '닫힌 선 열기 손잡이' : '끝점 손잡이'} disabled={busy}
                    value={work.closed ? '끌어내면 열린 선' : '시작점에 놓으면 닫힌 선'}
                    style={{ left: endAt.x + (work.closed ? 16 : 0), top: endAt.y - (work.closed ? 16 : 0) }}
                    start={() => hold((before, dx, dy) => {
                      const at = { x: endCell.x + dx / view.zoom, y: endCell.y + dy / view.zoom }
                      const onStart = Math.hypot(at.x - before.points[0].x, at.y - before.points[0].y) * view.zoom < 14
                      const next = dx || dy ? pullEnd(before, at, onStart) : before
                      setHeld({ ...toScreen(at), text: next.closed ? '놓으면 닫힌 선' : '열린 선' })
                      return next
                    })}
                    nudge={(dx, dy, big) => nudge((_before, now) => {
                      const from = now.closed ? now.points[0] : now.points[now.points.length - 1]
                      const at = { x: from.x + dx * (big ? 8 : 1), y: from.y + dy * (big ? 8 : 1) }
                      return pullEnd(now, at, at.x === now.points[0].x && at.y === now.points[0].y)
                    })} settle={settle} />
                </> : null}
                {held ? <span className="path-held" style={{ left: held.x, top: held.y }}>{held.text}</span> : null}
              </div>
            </div>
            {timed ? <div className="path-play">
              <div className="path-play-buttons">
                <button type="button" className="btn btn-sm path-play-btn"
                  onClick={() => { if (!playing && shownT >= sceneLength) setT(0); setPlaying(!playing) }}>{playing ? '멈춤' : '재생'}</button>
                <button type="button" className="btn btn-sm" onClick={() => step(-1)}>◀ 컷</button>
                <button type="button" className="btn btn-sm" onClick={() => step(1)}>컷 ▶</button>
              </div>
              <div className="path-scrub">
                <span aria-hidden="true">{cutCount ? '동작' : ''}</span>
                <div className="path-track">
                  {cutCount ? <fieldset className="path-cuts">
                    <legend className="sr-only">시작 컷</legend>
                    {durations.map((duration, i) => <label key={i} style={{ left: percent(cutStartMs(durations, i + 1)), width: percent(duration) }}>
                      <input type="radio" name="path-start-cut" aria-label={`${i + 1}컷`} checked={work.startCut === i + 1}
                        onChange={() => { setPlaying(false); setT(0); setWork({ ...work, startCut: i + 1 }) }} />
                      <span aria-hidden="true">{i + 1}</span>
                    </label>)}
                  </fieldset> : null}
                </div>
                <span aria-hidden="true">경로</span>
                <div className="path-track">
                  {length ? <>
                    <DragHandle className="path-span" label="경로 막대 끌기" value={`시작 컷 ${work.startCut}`} disabled={busy || !cutCount}
                      style={{ left: percent(pathStart), width: percent(length) }}
                      start={(event) => {
                        const ms = msPerPx(event.currentTarget)
                        setHeldTotal(total)
                        return hold((before, dx) => moveStart(before, startCutAt(durations, cutStartMs(durations, before.startCut) + dx * ms)))
                      }}
                      nudge={(dx, dy) => nudge((_before, now) => moveStart(now, Math.max(1, Math.min(cutCount, now.startCut + (dx || -dy)))))}
                      settle={settle}><span>{heldTotal && cutCount ? `컷 ${work.startCut}부터 · ` : ''}{length}ms</span></DragHandle>
                    <DragHandle className="path-span-end" label="재생 시간 끌기" value={`${length}ms`} disabled={busy || work.points.length < 2}
                      style={{ left: percent(pathStart + length) }}
                      start={(event) => {
                        const ms = msPerPx(event.currentTarget)
                        setHeldTotal(total)
                        return hold((before, dx, _dy, alt) => dx ? retimeWork(before, pathEndAt(durations, before.startCut, pathLength(before.points) + dx * ms, alt ? 0 : 6 * ms)) : before)
                      }}
                      nudge={(dx, dy, big) => nudge((before, now) =>
                        retimeWork(before, Math.max(20, Math.min(10_000, pathLength(now.points) + (dx || -dy) * (big ? 80 : 10)))))}
                      settle={settle} />
                  </> : null}
                </div>
                <span aria-hidden="true">시각</span>
                <div className="path-track path-ruler">
                  {Array.from({ length: Math.floor(total / tickMs) + 1 }, (_, i) => <span key={i} aria-hidden="true" style={{ left: percent(i * tickMs) }}>{i * tickMs}</span>)}
                  <input type="range" aria-label="시간" min={0} max={Math.max(1, Math.round(sceneLength))} value={Math.round(shownT)}
                    style={{ left: `calc(${percent(pathStart)} - 8px)`, width: `calc(${percent(sceneLength)} + 16px)` }}
                    onChange={(event) => { setPlaying(false); setT(event.currentTarget.valueAsNumber) }} />
                </div>
              </div>
              <span className="mono path-where" data-testid="path-where">{where}</span>
            </div> : null}
            <p className="hint why-slot path-timing" data-testid="path-timing">{timed ? motionWhy || timingLine(durations, work.startCut, length) : where}</p>
            <details className="path-options">
              <summary>경로 옵션</summary>
              <div className="path-rows">
                {timed ? <>
                  <Pills label="보는 쪽" values={['right', 'left'] as const} value={work.facing} words={(v) => v === 'right' ? '오른쪽' : '왼쪽'}
                    onPick={(v) => setWork({ ...work, facing: v })} />
                  <Pills label="속도" values={SPEEDS} value={speed} words={(v) => `${v}×`} onPick={setSpeed} />
                  <label className="path-inline">밑바탕 투명도 · {under}%
                    <input type="range" aria-label="밑바탕 투명도" min={0} max={100} value={under} onChange={(event) => setUnder(event.currentTarget.valueAsNumber)} />
                  </label>
                  <label className="path-inline">재생 시간 · {length}ms
                    <input type="range" aria-label="재생 시간" min={20}
                      max={Math.max(2000, pathLength(retiming.current?.before.points ?? work.points) * 2)}
                      step={10} value={length || 20} disabled={work.points.length < 2}
                      onPointerDown={(event) => {
                        if (event.button !== 0 || retiming.current) return
                        retiming.current = { pointerId: event.pointerId, before: work, latest: work }
                        event.currentTarget.setPointerCapture(event.pointerId)
                      }}
                      onPointerUp={(event) => finishRetiming(event.pointerId)}
                      onPointerCancel={(event) => finishRetiming(event.pointerId)}
                      onLostPointerCapture={(event) => finishRetiming(event.pointerId)}
                      onChange={(event) => changeDuration(event.currentTarget.valueAsNumber)} />
                  </label>
                </> : null}
                <button type="button" className="btn btn-sm" disabled={work.points.length < 2} onClick={() => setWork(reverseWork(work))}>그린 순서 뒤집기</button>
                <button type="button" className="btn btn-sm" disabled={!work.points.length}
                  onClick={() => { setWork({ ...work, points: [] }); setT(0) }}>경로 비우기</button>
              </div>
              <p className="hint">{pathNotice}</p>
            </details>
          </section>
        </div>

        {saveForm ? <dialog ref={saveDialog} className="card path-use-dialog" aria-labelledby="path-save-title"
          onCancel={(event) => { event.preventDefault(); if (!busy) setSaveForm(null) }}>
          <form onSubmit={(event) => {
            event.preventDefault()
            if (busy || !saveForm.name.trim()) return
            const next = { ...work, name: saveForm.name.trim(), meaning: saveForm.meaning.trim() }
            if (saveForm.attach && target) attach(target, next)
            else void save(next)
          }}>
            <h2 id="path-save-title">{saveForm.attach ? '경로를 저장하고 붙이기' : '경로 저장'}</h2>
            <label className="path-field">이름
              <input className="input" aria-label="경로 이름" maxLength={40} required value={saveForm.name}
                onChange={(event) => setSaveForm({ ...saveForm, name: event.target.value })} />
            </label>
            <label className="path-field">뜻
              <input className="input" aria-label="경로 뜻" maxLength={300} value={saveForm.meaning}
                onChange={(event) => setSaveForm({ ...saveForm, meaning: event.target.value })} />
            </label>
            <p className="hint path-message" role="status">{busy ? '저장 중' : message}</p>
            <div className="path-rows">
              <button type="button" className="btn" disabled={busy} onClick={() => setSaveForm(null)}>취소</button>
              <button type="submit" className="btn btn-primary" disabled={busy || !saveForm.name.trim()}>{saveForm.attach ? '저장하고 붙이기' : '저장'}</button>
            </div>
          </form>
        </dialog> : null}

        {usingPath ? (
          <dialog ref={useDialog} className="card path-use-dialog" aria-labelledby="path-use-title" onCancel={(event) => {
            event.preventDefault()
            if (!busy) setUsingPath(false)
          }}>
            <h2 id="path-use-title">이 경로 사용</h2>
            {target ? (
              <button type="button" className="btn btn-primary" disabled={busy || !drafted.ok} onClick={() => attach(target)}>
                {newEffectTarget ? `${target.name}에 붙이기` : `${targetLabel}${uro(targetLabel)} 붙이기`}
              </button>
            ) : null}
            {!newEffectTarget ? (
              <button type="button" className="btn" disabled={busy || !drafted.ok} onClick={() => attach({ kind: 'valueLayer', assetId: null, name: '새 값 이펙트' })}>이 경로로 값 이펙트 만들기</button>
            ) : null}
            <label className="path-field"><span className="hint">붙일 컷 그림 이펙트</span>
              <select className="input input-sm" aria-label="붙일 컷 그림 이펙트" value={frameAsset} onChange={(e) => setFrameAsset(e.target.value)}>
                <option value="">{frameEffects.length ? '고르기' : '컷 그림 없음'}</option>
                {frameEffects.map((a) => <option key={a.assetId} value={a.assetId}>{a.name}</option>)}
              </select>
            </label>
            <button type="button" className="btn" disabled={busy || !drafted.ok || !frameAsset}
              onClick={() => attach({ kind: 'frameGuide', assetId: frameAsset, name: frameEffects.find((a) => a.assetId === frameAsset)?.name ?? '컷 그림 이펙트' })}>밑그림으로 쓰기</button>
            <label className="path-field"><span className="hint">붙일 묶음</span>
              <select className="input input-sm" aria-label="붙일 묶음" value={setId} disabled={!timed} onChange={(e) => setSetId(e.target.value)}>
                <option value="">{sets?.length ? '고르기' : '묶음 없음'}</option>
                {(sets ?? []).map((s) => <option key={s.setId} value={s.setId}>{s.name}</option>)}
              </select>
            </label>
            <button type="button" className="btn" disabled={busy || !drafted.ok || !timed || !setId}
              onClick={() => attach({ kind: 'setTravel', setId, name: sets?.find((s) => s.setId === setId)?.name ?? '묶음' })}>투사체 경로로 쓰기</button>
            <p className="hint why-slot">{travelWhy || '게임에서는 곧게 날아갑니다'}</p>
            <p className="hint path-message" role="status">{busy ? '경로 붙이는 중' : message}</p>
            <button type="button" className="btn" disabled={busy} onClick={() => setUsingPath(false)}>닫기</button>
          </dialog>
        ) : null}
      </main>
    </LibraryEditorFrame>
  )
}
