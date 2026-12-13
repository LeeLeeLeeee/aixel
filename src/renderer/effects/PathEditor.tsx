/**
 * M33e 경로 그리기(설계 3-7절). 쓰임 셋(무기 끝 길, 투사체 길, 이펙트 모양), 그리는 법 셋(끌어서 그리기, 컷마다 찍기, 리그 무기 끝
 * 따라가기), 「이 길로 만들기」 셋(베기 궤적, 밑그림, 날아감 길). 다른 화면에서 열면 머리에 「저장하고 ○○에 붙이기」가 있습니다.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AssetRow } from '../../shared/api'
import { PATH_USES, PATH_USE_LABELS, PATH_USE_MEANINGS, shapePointInside, simplifyStroke, type PathRef, type PathUse, type TimedPoint } from '../../shared/effects/paths'
import type { PathAttached, PathEditorProps, PathTarget, TipTrack } from '../../shared/effectPaths'
import type { EffectSetSummary } from '../../shared/effectSets'
import type { StageCharacter, StageMotion } from '../../shared/effectStage'
import { TopBar } from '../common/TopBar'
import {
  clampShapePoint, headAt, isTimed, motionCutAt, movePoint, nearestPoint, newWork, pathLength, retimeWork, reverseWork, SHAPE_SIZES, stampPoint,
  stampTime, timingLine, workFromPath, workToDraft, type DrawMethod, type PathWork
} from './pathDraft'
import { cutStartMs } from './previewScene'
import './pathEditor.css'

const VIEW_W = 576
const VIEW_H = 384
const SPEEDS = [0.25, 0.5, 1] as const
const METHOD_WORDS: Record<DrawMethod, { title: string; text: string }> = {
  drag: { title: '끌어서 그리기', text: '동작을 재생하면서 끕니다. 끈 시각이 그대로 길의 시각이 됩니다. 느리게 재생하면 길게 그릴 수 있습니다.' },
  stamp: { title: '컷마다 찍기', text: '컷을 넘기며 무기 끝 자리를 한 번씩 누릅니다. 빠른 베기를 정확히 맞출 때 씁니다.' },
  tip: { title: '무기 끝 따라가기 (리그)', text: '리그의 뼈 끝 자리를 동작 컷마다 계산해 길을 만듭니다.' }
}
const SHAPE_METHOD_WORDS: Record<'drag' | 'stamp', { title: string; text: string }> = {
  drag: { title: '끌어서 그리기', text: '빈 캔버스에 한 획으로 모양을 그립니다.' },
  stamp: { title: '점 찍기', text: '누를 때마다 점을 하나씩 이어 모양을 만듭니다.' }
}

type Base = { pathId: string; latest: number; saved: string }

function Pills<T extends string | number>({ label, values, value, words, onPick, disabled }: {
  label: string; values: readonly T[]; value: T; words: (v: T) => string; onPick: (v: T) => void; disabled?: boolean
}): React.JSX.Element {
  return (
    <span className="path-pills" role="group" aria-label={label}>
      <span className="hint">{label}</span>
      {values.map((v) => (
        <button key={String(v)} type="button" className="pill" aria-pressed={v === value} disabled={disabled} onClick={() => onPick(v)}>{words(v)}</button>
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
  target.kind === 'valueLayer' ? `${target.name}의 경로 선` : target.kind === 'frameGuide' ? `${target.name} 밑그림` : `${target.name} 날아감 길`

export function PathEditor({ root, open, use, target, backdrop, onAttached, onClose, onDirty }: PathEditorProps): React.JSX.Element {
  const newEffectTarget = target?.kind === 'valueLayer' && target.assetId === null && target.newEffect ? target : null
  const [work, setWorkState] = useState<PathWork>(() => ({
    ...newWork(use ?? 'weaponTip', backdrop),
    name: newEffectTarget?.name ?? ''
  }))
  const [history, setHistory] = useState<{ past: PathWork[]; future: PathWork[] }>({ past: [], future: [] })
  const [base, setBase] = useState<Base | null>(null)
  const [loading, setLoading] = useState(!!open)
  const [method, setMethod] = useState<DrawMethod>('drag')
  const [moving, setMoving] = useState(false)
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
  const canvas = useRef<HTMLCanvasElement>(null)
  const images = useRef(new Map<string, HTMLImageElement>())
  const drag = useRef<{ kind: 'draw'; start: number; samples: TimedPoint[]; clipped: boolean } | { kind: 'move'; index: number } | null>(null)

  const timed = isTimed(work.use)
  const length = pathLength(work.points)
  const durations = useMemo(() => motion?.frames.map((f) => f.durationMs) ?? [], [motion])
  const motionRest = durations.length ? durations.reduce((s, d) => s + d, 0) - cutStartMs(durations, work.startCut) : 0
  const sceneLength = timed ? Math.max(length, motionRest, 1) : 1

  const setWork = (next: PathWork, record = true): void => {
    if (record) setHistory((h) => ({ past: [...h.past.slice(-99), work], future: [] }))
    setWorkState(next)
    setMessage('')
  }
  const undo = (): void => {
    const last = history.past.at(-1)
    if (!last) return
    setHistory({ past: history.past.slice(0, -1), future: [work, ...history.future] })
    setWorkState(last)
  }
  const redo = (): void => {
    const next = history.future[0]
    if (!next) return
    setHistory({ past: [...history.past, work], future: history.future.slice(1) })
    setWorkState(next)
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
        if (!path.ok) return setMessage(`경로를 읽지 못했습니다 · ${path.error}`)
        const loaded = workFromPath(path.value)
        setWorkState(loaded)
        setBase({ pathId: open.pathId, latest: revisions.ok ? revisions.value[0] ?? open.revision : open.revision, saved: JSON.stringify(loaded) })
      })
    }
    return () => { live = false }
  }, [root, open])

  // 새 길이면 첫 캐릭터를 바탕으로.
  useEffect(() => {
    if (!timed || work.attacker || work.points.length || !characters.length || loading) return
    const c = characters[0]
    setWorkState((w) => ({ ...w, attacker: { assetId: c.assetId, motion: c.motions[0].stageId } }))
  }, [timed, work.attacker, work.points.length, characters, loading])

  // 바탕 동작의 컷.
  const attackerKey = work.attacker ? `${work.attacker.assetId}/${work.attacker.motion}` : ''
  useEffect(() => {
    if (!timed || !work.attacker) { setMotion(null); return }
    let live = true
    setMotionWhy('동작 컷을 읽는 중입니다…')
    void window.aixelEffectStage.motion(root, work.attacker.assetId, work.attacker.motion).then((r) => {
      if (!live) return
      if (!r.ok) { setMotion(null); setMotionWhy(`동작을 읽지 못했습니다 · ${r.error}`); return }
      setMotionWhy('')
      setMotion(r.value)
      for (const f of r.value.frames) {
        if (images.current.has(f.image)) continue
        const img = new Image()
        img.src = f.image
        images.current.set(f.image, img)
      }
    })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, timed, attackerKey])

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

  // 보기 자리: 칸 → 화면.
  const view = useMemo(() => {
    if (!timed) {
      const zoom = Math.min(VIEW_W / (work.canvas.width + 8), VIEW_H / (work.canvas.height + 8))
      return { zoom, ox: VIEW_W / 2, oy: VIEW_H / 2 }
    }
    const w = Math.max(128, (motion?.width ?? 64) + 48)
    const h = Math.max(96, (motion?.height ?? 64) + 24)
    const zoom = Math.min(VIEW_W / w, VIEW_H / h)
    return { zoom, ox: VIEW_W / 2, oy: VIEW_H - 12 * zoom }
  }, [timed, motion, work.canvas])
  const flip = timed && work.facing === 'left' ? -1 : 1
  const toScreen = (p: { x: number; y: number }): { x: number; y: number } => ({ x: view.ox + p.x * flip * view.zoom, y: view.oy + p.y * view.zoom })
  const toCell = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const sx = (event.clientX - box.left) * (VIEW_W / box.width)
    const sy = (event.clientY - box.top) * (VIEW_H / box.height)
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
    ctx.clearRect(0, 0, VIEW_W, VIEW_H)
    ctx.fillStyle = '#1c1c1c'
    ctx.fillRect(0, 0, VIEW_W, VIEW_H)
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
      ctx.lineTo(VIEW_W, view.oy + 0.5)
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
      if (method === 'stamp' || moving) {
        ctx.fillStyle = '#ffe15e'
        for (const p of pts) { const s = toScreen(p); ctx.fillRect(s.x - 3, s.y - 3, 6, 6) }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work, shownT, motion, under, view, flip, method, moving, timed, cut, playing])

  const canvasHint = '캔버스 안에만 찍힙니다'
  const onDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (busy) return
    const { at, clipped } = toCell(event)
    if (!timed) setMessage(clipped ? canvasHint : '')
    if (moving || (method === 'stamp' && timed)) {
      const index = nearestPoint(work.points, at, 4 / Math.min(1, view.zoom / 4))
      if (index !== null && (moving || work.points[index].tMs === stampTime(durations, work.startCut, shownT))) {
        setHistory((h) => ({ past: [...h.past.slice(-99), work], future: [] }))
        drag.current = { kind: 'move', index }
        event.currentTarget.setPointerCapture(event.pointerId)
        return
      }
    }
    if (moving) return
    if (method === 'stamp') {
      if (!timed) {
        setWork(stampPoint(work, at, 0))
        if (clipped) setMessage(canvasHint)
        return
      }
      const stamp = stampTime(durations, work.startCut, shownT)
      setWork(stampPoint(work, at, stamp))
      step(1)
      return
    }
    if (method !== 'drag') return
    drag.current = { kind: 'draw', start: performance.now(), samples: [{ ...at, tMs: 0 }], clipped }
    event.currentTarget.setPointerCapture(event.pointerId)
    if (timed) { setT(0); setPlaying(true) }
  }
  const onMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const d = drag.current
    if (!d) return
    const { at, clipped } = toCell(event)
    if (clipped) setMessage(canvasHint)
    if (d.kind === 'move') { setWorkState((w) => movePoint(w, d.index, at)); return }
    d.clipped ||= clipped
    const tMs = Math.round((performance.now() - d.start) * (timed ? speed : 1))
    d.samples.push({ ...at, tMs })
    setT(timed ? tMs : 0)
  }
  const onUp = (): void => {
    const d = drag.current
    drag.current = null
    if (!d || d.kind === 'move') return
    setPlaying(false)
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
  const resizeShape = (size: number): void => {
    const canvas = { width: size, height: size }
    const clipped = work.points.some((point) => !shapePointInside(point, canvas))
    const points = clipped ? work.points.map((point) => ({ ...point, ...clampShapePoint(point, canvas) })) : work.points
    setWork({ ...work, canvas, points })
    if (clipped) setMessage('캔버스 밖의 점을 테두리로 옮겼습니다.')
  }
  const followTip = (): void => {
    if (!tip?.ok) return
    const found = tip.tips.find((x) => x.boneId === tipBone) ?? tip.tips[0]
    setMethod('tip')
    setWork({ ...work, points: found.points })
    setT(0)
  }

  const drafted = workToDraft(work, timed && motion ? { width: motion.width, height: motion.height, heightCells: motion.heightCells } : null)
  const dirty = base ? JSON.stringify(work) !== base.saved : work.points.length > 0 || !!work.name
  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])
  useEffect(() => () => onDirty?.(false), [onDirty])
  const savedText = loading ? '경로를 읽는 중입니다…' : base ? (dirty ? `${base.latest}판 · 저장 안 한 고친 것 있음` : `${base.latest}판 저장됨`) : '아직 저장하지 않음'

  /** 저장할 것이 있으면 새 판으로 저장하고 그 판을 돌려줍니다. */
  async function ensureSaved(): Promise<PathRef | null> {
    if (!drafted.ok) { setMessage(drafted.why); return null }
    if (base && !dirty) return { pathId: base.pathId, revision: base.latest }
    const r = await window.aixelEffectPath.save(root, base ? { pathId: base.pathId, latestRevision: base.latest } : null, drafted.draft)
    if (!r.ok) { setMessage(r.error); return null }
    setBase({ pathId: r.value.id, latest: r.value.revision, saved: JSON.stringify(work) })
    return { pathId: r.value.id, revision: r.value.revision }
  }
  const save = (): void => {
    setBusy(true)
    void ensureSaved().then((ref) => {
      setBusy(false)
      if (ref) setMessage(`${ref.revision}판으로 저장했습니다`)
    })
  }
  const attach = (to: PathTarget): void => {
    setBusy(true)
    setMessage('')
    void (async () => {
      const ref = await ensureSaved()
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
      setMessage(`${targetWords(to)}에 붙였습니다`)
      await onAttached?.(result)
    })().catch((error: unknown) => setMessage(error instanceof Error ? error.message : String(error))).finally(() => setBusy(false))
  }

  const frameEffects = assets.filter((a) => a.kind === 'effect' && !a.problem && a.methodLabel !== '값으로 만들기')
  const attacker = characters.find((c) => c.assetId === work.attacker?.assetId)
  const cutCount = durations.length
  const tipWhy = !timed ? '' : !work.attacker ? '공격자를 고르면 리그 뼈 끝을 찾습니다' : tip === null ? '리그 뼈 끝을 찾는 중입니다…' : tip.ok ? '' : tip.reason
  const methodWords = timed ? METHOD_WORDS : SHAPE_METHOD_WORDS
  const methods: DrawMethod[] = timed ? ['drag', 'stamp', 'tip'] : ['drag', 'stamp']
  const where = timed ? `컷 ${cut === null ? '-' : cut + 1} · ${Math.round(shownT)} / ${length}ms` : `점 ${work.points.length}개`
  const travelWhy = !timed ? '시간 있는 길(투사체 길, 무기 끝 길)만 날아감 길로 씁니다' : sets === null ? '묶음을 읽는 중입니다…' : sets.length ? '' : '스킬 그림 묶음이 아직 없습니다'
  const name = work.name.trim() || '새 경로'

  return (
    <div className="app">
      <TopBar crumbs={[{ label: '라이브러리', onClick: onClose }, { label: '경로', onClick: onClose }, { label: name }]} root={root} />
      <main className="page path-page">
        <div className="path-bar">
          <button type="button" className="btn btn-sm" disabled={!history.past.length || busy} onClick={undo}>되돌리기</button>
          <button type="button" className="btn btn-sm" disabled={!history.future.length || busy} onClick={redo}>다시 하기</button>
          <span className="hint path-saved" data-testid="path-saved">{`경로 · ${savedText}${target ? ` · ${targetWords(target)}에서 열림` : ''}`}</span>
          <button type="button" className="btn btn-sm" disabled={busy || !drafted.ok || (!!base && !dirty)} onClick={save}>판으로 저장</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onClose}>돌아가기</button>
          {target ? <button type="button" className="btn btn-sm btn-primary" disabled={busy || !drafted.ok} onClick={() => attach(target)}>
            {newEffectTarget ? '저장하고 붙이기' : `저장하고 ${targetWords(target)}${uro(targetWords(target))} 붙이기`}
          </button> : null}
        </div>
        <div className="path-rows">
          <Pills label="쓰임" values={PATH_USES} value={work.use} words={(v) => PATH_USE_LABELS[v]} onPick={pickUse} />
          <span className="hint">무기 끝 길과 투사체 길은 동작 위에서, 이펙트 모양은 빈 캔버스에 그립니다</span>
        </div>
        {timed ? (
          <div className="path-rows">
            <span className="hint">바탕</span>
            <label className="path-field"><span className="hint">공격자</span>
              <select className="input input-sm" aria-label="공격자" value={work.attacker?.assetId ?? ''} onChange={(e) => {
                const c = characters.find((x) => x.assetId === e.target.value)
                setWork({ ...work, attacker: c ? { assetId: c.assetId, motion: c.motions[0].stageId } : null, startCut: 1 })
              }}>
                {characters.length ? null : <option value="">동작 있는 캐릭터 없음</option>}
                {characters.map((c) => <option key={c.assetId} value={c.assetId}>{c.name}</option>)}
              </select>
            </label>
            <label className="path-field"><span className="hint">동작</span>
              <select className="input input-sm" aria-label="동작" disabled={!attacker} value={work.attacker?.motion ?? ''}
                onChange={(e) => work.attacker && setWork({ ...work, attacker: { ...work.attacker, motion: e.target.value }, startCut: 1 })}>
                {attacker ? attacker.motions.map((m) => <option key={m.stageId} value={m.stageId}>{m.name}</option>) : <option value="">없음</option>}
              </select>
            </label>
            <label className="path-field"><span className="hint">시작 컷</span>
              <select className="input input-sm" aria-label="시작 컷" disabled={!cutCount} value={work.startCut}
                onChange={(e) => { setWork({ ...work, startCut: Number(e.target.value) }); setT(0) }}>
                {(cutCount ? Array.from({ length: cutCount }, (_, i) => i + 1) : [work.startCut]).map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <Pills label="보는 쪽" values={['right', 'left'] as const} value={work.facing} words={(v) => v === 'right' ? '오른쪽' : '왼쪽'}
              onPick={(v) => setWork({ ...work, facing: v })} />
            <span className="hint">기준점 · 공격자 발 아래 가운데</span>
          </div>
        ) : (
          <div className="path-rows">
            <span className="hint">바탕</span>
            <label className="path-field"><span className="hint">캔버스</span>
              <select className="input input-sm" aria-label="캔버스" value={work.canvas.width}
                onChange={(e) => resizeShape(Number(e.target.value))}>
                {SHAPE_SIZES.map((n) => <option key={n} value={n}>{`${n}×${n}px`}</option>)}
              </select>
            </label>
            <Pills label="선" values={['open', 'closed'] as const} value={work.closed ? 'closed' : 'open'} words={(v) => v === 'open' ? '열린 선' : '닫힌 선'}
              onPick={(v) => setWork({ ...work, closed: v === 'closed' })} />
            <span className="hint">기준점 · 캔버스 가운데 · 시간 없음(재생과 시점 줄이 빠집니다)</span>
          </div>
        )}

        <div className="path-body">
          <section className="card path-side" aria-label="그리는 법">
            <h3>그리는 법</h3>
            {methods.map((m) => {
              const off = m === 'tip' && !tip?.ok
              const words = m === 'tip' ? METHOD_WORDS.tip : methodWords[m as 'drag' | 'stamp']
              return (
                <button key={m} type="button" className="path-method" aria-pressed={method === m && !moving} disabled={off || busy}
                  onClick={() => { setMoving(false); if (m === 'tip') followTip(); else setMethod(m) }}>
                  <span className="strong">{`${words.title}${method === m && !moving ? ' · 고름' : off ? ' · 쓸 수 없음' : ''}`}</span>
                  <span className="hint">{m === 'tip' && off ? tipWhy : words.text}</span>
                </button>
              )
            })}
            {timed && tip?.ok ? (
              <label className="path-field"><span className="hint">따라갈 뼈 끝</span>
                <select className="input input-sm" aria-label="따라갈 뼈 끝" value={tipBone} onChange={(e) => setTipBone(e.target.value)}>
                  {tip.tips.map((x) => <option key={x.boneId} value={x.boneId}>{x.label}</option>)}
                </select>
              </label>
            ) : null}
            <div className="path-buttons">
              <button type="button" className="btn btn-sm" aria-pressed={moving} disabled={!work.points.length} onClick={() => setMoving(!moving)}>점 끌어 옮기기</button>
              {timed ? <button type="button" className="btn btn-sm" disabled={!cutCount} onClick={() => { setMoving(false); setMethod('stamp') }}>이 컷 점만 다시 찍기</button> : null}
              <button type="button" className="btn btn-sm" disabled={work.points.length < 2} onClick={() => setWork(reverseWork(work))}>그린 순서 뒤집기</button>
              <button type="button" className="btn btn-sm" disabled={!work.points.length} onClick={() => { setWork({ ...work, points: [] }); setT(0) }}>다시 그리기</button>
            </div>
            <p className="hint">그린 점을 끌어 옮기거나, 고른 컷의 점 하나만 다시 찍습니다. 다시 그리기는 길 전체를 지웁니다.</p>
            {timed ? (
              <label className="path-field"><span className="hint">{`전체 길이 · ${length}ms`}</span>
                <input type="range" aria-label="전체 길이" min={20} max={Math.max(2000, length * 2)} step={10} value={length || 20} disabled={work.points.length < 2}
                  onPointerDown={() => setHistory((h) => ({ past: [...h.past.slice(-99), work], future: [] }))}
                  onChange={(e) => setWorkState(retimeWork(work, e.currentTarget.valueAsNumber))} />
                <span className="hint">길이만 바뀝니다. 그린 속도 비율은 그대로입니다.</span>
              </label>
            ) : null}
            <label className="path-field"><span className="hint">이름</span>
              <input className="input" aria-label="경로 이름" maxLength={40} value={work.name} onChange={(e) => setWork({ ...work, name: e.target.value }, false)} />
            </label>
            <label className="path-field"><span className="hint">뜻</span>
              <input className="input" aria-label="경로 뜻" maxLength={300} value={work.meaning} onChange={(e) => setWork({ ...work, meaning: e.target.value }, false)} />
            </label>
          </section>

          <section className="path-middle" aria-label="그리는 칸">
            <div className="path-head">
              <span className="strong">그리는 칸</span>
              <span className="hint">{timed ? '옅은 그림 = 동작 컷 · 진한 선 = 지금까지 그린 길 · 점선 = 남은 길' : '네모 = 캔버스 · 십자 = 기준점'}</span>
            </div>
            <div className="path-canvas-box">
              <canvas ref={canvas} width={VIEW_W} height={VIEW_H} className="path-canvas" data-testid="path-canvas" aria-label="경로 그리는 칸"
                onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
            </div>
            <p className="hint">{timed ? '발밑 선 · 기준점' : ''}</p>
            <div className="path-play" style={{ visibility: timed ? 'visible' : 'hidden' }}>
              <button type="button" className="btn btn-sm path-play-btn" onClick={() => { if (!playing && shownT >= sceneLength) setT(0); setPlaying(!playing) }}>{playing ? '멈춤' : '재생'}</button>
              <button type="button" className="btn btn-sm" onClick={() => step(-1)}>◀ 컷</button>
              <button type="button" className="btn btn-sm" onClick={() => step(1)}>컷 ▶</button>
              <input type="range" aria-label="시간" min={0} max={Math.max(1, Math.round(sceneLength))} value={Math.round(shownT)}
                onChange={(e) => { setPlaying(false); setT(e.currentTarget.valueAsNumber) }} />
              <span className="mono path-where" data-testid="path-where">{where}</span>
            </div>
            <div className="path-play" style={{ visibility: timed ? 'visible' : 'hidden' }}>
              <Pills label="속도" values={SPEEDS} value={speed} words={(v) => `${v}×`} onPick={setSpeed} />
              <label className="path-field path-under"><span className="hint">{`밑바탕 투명도 · ${under}%`}</span>
                <input type="range" aria-label="밑바탕 투명도" min={0} max={100} value={under} onChange={(e) => setUnder(e.currentTarget.valueAsNumber)} />
              </label>
            </div>
            <p className="hint why-slot" data-testid="path-timing">{timed ? motionWhy || timingLine(durations, work.startCut, length) : `점 ${work.points.length}개 · ${work.closed ? '닫힌 선' : '열린 선'}`}</p>
          </section>

          <section className="card path-side" aria-label="이 길로 만들기">
            <h3>이 길로 만들기</h3>
            <button type="button" className="btn" disabled={busy || !drafted.ok} onClick={() => attach({ kind: 'valueLayer', assetId: null, name: '새 값 이펙트' })}>베기 궤적 만들기</button>
            <p className="hint">이 길을 따라가는 「경로 선」 층 하나로 새 값 이펙트를 만들고 값 편집기를 엽니다. 공격자, 동작, 시작 컷도 함께 채웁니다.</p>
            <label className="path-field"><span className="hint">붙일 프레임 이펙트</span>
              <select className="input input-sm" aria-label="붙일 프레임 이펙트" value={frameAsset} onChange={(e) => setFrameAsset(e.target.value)}>
                <option value="">{frameEffects.length ? '고르기' : '프레임 이펙트가 없습니다'}</option>
                {frameEffects.map((a) => <option key={a.assetId} value={a.assetId}>{a.name}</option>)}
              </select>
            </label>
            <button type="button" className="btn" disabled={busy || !drafted.ok || !frameAsset}
              onClick={() => attach({ kind: 'frameGuide', assetId: frameAsset, name: frameEffects.find((a) => a.assetId === frameAsset)?.name ?? '프레임 이펙트' })}>밑그림으로 쓰기</button>
            <p className="hint">그 이펙트의 요청 칸에 밑그림으로 붙고, 프레임 그리기 작업본에는 밑바탕으로 깔립니다.</p>
            <label className="path-field"><span className="hint">붙일 묶음</span>
              <select className="input input-sm" aria-label="붙일 묶음" value={setId} disabled={!timed} onChange={(e) => setSetId(e.target.value)}>
                <option value="">{sets?.length ? '고르기' : '묶음이 없습니다'}</option>
                {(sets ?? []).map((s) => <option key={s.setId} value={s.setId}>{`${s.name} · 날아감 칸`}</option>)}
              </select>
            </label>
            <button type="button" className="btn" disabled={busy || !drafted.ok || !timed || !setId}
              onClick={() => attach({ kind: 'setTravel', setId, name: sets?.find((s) => s.setId === setId)?.name ?? '묶음' })}>날아감 길로 쓰기</button>
            <p className="hint why-slot">{travelWhy || '게임의 투사체는 곧게 날아갑니다. 그린 길은 이어 보기와 안내에 씁니다.'}</p>
            <p className="hint why-slot path-message" role="status" data-testid="path-message">{busy ? '저장하는 중입니다…' : message || (drafted.ok ? '' : drafted.why)}</p>
          </section>
        </div>
      </main>
    </div>
  )
}
