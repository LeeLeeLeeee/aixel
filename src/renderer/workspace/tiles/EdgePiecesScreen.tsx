import { DesignReferenceButton, DesignReferenceWindow, useDesignReference, type ReferenceControl } from '../../common/DesignReference'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { RunTask } from '../../../shared/runs'
import type { DesignCandidate, StageTarget } from '../../../shared/stages'
import {
  EDGE_ACCEPT_STEP_LABELS, EDGE_ASK_TEXT_MAX, edgeBandChoices, edgeBlockedPieces, edgeShownRun,
  type EdgeCheckReport, type EdgePieceCheck, type TileEdgeAskView, type TileEdgeRun
} from '../../../shared/tileEdgeAsk'
import { AIR_EDGE_PAINT, edgeAllowedBand, edgePiecePixels, edgeShape, edgeSidePixels, type EdgeGrid, type EdgePaint } from '../../../shared/tileEdgeShape'
import type { TileEdgeView } from '../../../shared/tileEdgeView'
import { testMapInUse, testMapPiece, testMapPixels, testMapPlaces, testMapUses, type TestMapSide } from '../../../shared/tileTestMap'
import { IconButton } from '../../common/IconButton'
import type { WorkspaceCheck, WorkspaceCommand, WorkspaceTaskGroup } from '../contract'
import { WorkspaceFrame } from '../WorkspaceFrame'
import { ToolGroup } from '../WorkspaceTools'
import { TestMapCanvas, type TestMapArea } from './TestMapCanvas'
import { MAP_SIDES } from './MapEdges'
import { kept, ZOOM_LABELS, type Zoom } from './TestMapScreen'
import { mapSavesOf } from './mapSaves'
import { CHECKER_UNDERLAY } from './underlay'
import './testMap.css'
import './edgeShape.css'
import './edgePieces.css'

/** What the stage screen lends: the 디자인 단계's runs (경계 다듬기 with `design.edge`). */
export interface EdgeRunControl {
  going: boolean
  stopping: boolean
  startedAt: string | null
  /** The newest 16조각 request run failed: which run, why (and its error record). */
  failed: { runId: string; reason: string; openError?: () => void } | null
  /** Why a run cannot start (AI 계정 …), or null. */
  why: string | null
  /** The AI that draws (「Codex」). */
  worker: string
  /** Starts a run on the 디자인 draft `seen` (left out: the one the screen has); the reply is an error, or null. */
  start(task: RunTask, seen?: string | null): Promise<string | null>
  cancel(): void
}

type Props = {
  target: StageTarget
  name: string
  tasks: WorkspaceTaskGroup[]
  run: EdgeRunControl
  /** 디자인 시안 (the result's size for 「막힌 조각만 다시 요청」). */
  candidates: DesignCandidate[]
  onLibrary(): void
  onClassic?: () => void
  onRemakeTileset?: () => void
  /** 「경계 모양 고치기」. */
  onEdge(): void
  /** After 받기: 손질. */
  onReceived(): void
  /** The 16조각 tab's choice of 16조각 요청 · 디자인 · 픽셀 · 정리 (TileWorkspace). */
  steps?: React.ReactNode
}

const PURPLE: [number, number, number] = [0x8b, 0x7c, 0xf6]
const SHEET_CELL = 36
// 검사 reports, kept while the app is open (a result is checked once).
const reports = new Map<string, EdgeCheckReport>()

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}

function loadPaint(side: TestMapSide): Promise<EdgePaint> {
  if (side.empty) return Promise.resolve(AIR_EDGE_PAINT)
  if (!side.picture) return Promise.resolve({ color: hexRgb(side.color) })
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(image, 0, 0)
      resolve({ width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data })
    }
    image.onerror = () => resolve({ color: hexRgb(side.color) })
    image.src = side.picture!
  })
}

function canvasOf(pixels: Uint8ClampedArray, grid: Pick<EdgeGrid, 'width' | 'height'>): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = grid.width
  canvas.height = grid.height
  const image = new ImageData(grid.width, grid.height)
  image.data.set(pixels)
  canvas.getContext('2d')!.putImageData(image, 0, 0)
  return canvas
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('그림을 읽지 못했습니다.'))
    image.src = url
  })
}

/** The 허용 띠 of a piece (outer ring left out, as the app sends it). */
function pieceBand(mask: number, grid: EdgeGrid, edge: TileEdgeRun): Uint8Array {
  if (mask === 0 || mask === 15) return new Uint8Array(grid.width * grid.height)
  return edgeAllowedBand(edgeShape(mask, grid, edge.values, edge.brush[String(mask)]), grid.width, grid.height, edge.band)
}

const elapsed = (from: string | null, now: number): string => {
  if (!from) return '0:00'
  const s = Math.max(0, Math.floor((now - Date.parse(from)) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

type Phase = 'loading' | 'prep' | 'asking' | 'failed' | 'checking' | 'checkFailed' | 'result' | 'blocked' | 'accepting' | 'stopped' | 'received' | 'changed'

export function EdgePiecesScreen(p: Props): React.JSX.Element {
  const { root, assetId } = p.target
  const reference = useDesignReference(p.target, 'edge-check-pixels')
  const key = `${root}\n${assetId}`
  const [shapeView, setShapeView] = useState<TileEdgeView | null>(null)
  const [ask, setAsk] = useState<TileEdgeAskView | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [paints, setPaints] = useState<{ upper: EdgePaint; lower: EdgePaint } | null>(null)
  const [band, setBand] = useState<number | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [report, setReport] = useState<EdgeCheckReport | null>(null)
  const [checkError, setCheckError] = useState('')
  const [checkTick, setCheckTick] = useState(0)
  const [now, setNow] = useState(Date.now())
  // A failed run of this request the person has gone past (fixed, dropped, asked again …): its popover stays closed.
  const [dismissed, setDismissed] = useState<string | null>(null)

  const reload = async (): Promise<TileEdgeAskView | null> => {
    await mapSavesOf('test', root, assetId).queue
    const [read, view] = await Promise.all([window.aixelStages.readEdgeShape(p.target), window.aixelStages.readEdgeAsk(p.target)])
    setShapeView(read)
    setAsk(view)
    return view
  }
  useEffect(() => {
    let live = true
    void reload().then((view) => {
      if (!live || !view) return
      setBand((b) => b ?? view.file.band)
      setText((t) => t ?? view.file.text)
    }, (cause: unknown) => { if (live) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { live = false }
  }, [root, assetId, p.run.going, p.candidates.length])
  useEffect(() => {
    if (!shapeView) return
    let live = true
    void Promise.all([loadPaint(shapeView.upper), loadPaint(shapeView.lower)]).then(([upper, lower]) => { if (live) setPaints({ upper, lower }) })
    return () => { live = false }
  }, [shapeView?.upper.picture, shapeView?.lower.picture])
  useEffect(() => {
    if (!p.run.going) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [p.run.going])

  // The result is checked once it is there (and not while a run draws a new one).
  const resultId = !p.run.going ? ask?.result?.candidateId ?? null : null
  useEffect(() => {
    setCheckError('')
    if (!resultId) return setReport(null)
    const cached = reports.get(`${key}\n${resultId}`)
    if (cached) return setReport(cached)
    setReport(null)
    let live = true
    void window.aixelStages.checkEdgeResult(p.target, resultId).then((reply) => {
      if (!live) return
      if (!reply.ok) return setCheckError(reply.error)
      reports.set(`${key}\n${resultId}`, reply.report)
      setReport(reply.report)
    }, (cause: unknown) => { if (live) setCheckError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { live = false }
  }, [resultId, checkTick])
  const checkAgain = () => { if (resultId) reports.delete(`${key}\n${resultId}`); setCheckTick((n) => n + 1) }

  const T = shapeView?.tileSize ?? 32
  const quarter = shapeView?.quarter ?? false
  const grid: EdgeGrid = { width: T, height: quarter ? Math.ceil(T / 2) : T, quarter }
  // W83 qmap: a quarter-view map shows once painted (before that, the 16 pieces as before).
  const map = shapeView?.map && testMapInUse(shapeView.map, quarter) ? shapeView.map : null
  const uses = useMemo(() => map ? testMapUses(map) : null, [map])
  const file = ask?.file
  const asked = file?.asked ?? null
  const accepted = file?.accepted ?? null
  const chosenBand = band ?? file?.band ?? 2
  const chosenText = text ?? file?.text ?? ''
  // 「빈 곳」 below is clear on purpose: not a missing picture.
  const missing = shapeView ? (['upper', 'lower'] as const).filter((side) => !shapeView[side].picture && !shapeView[side].empty) : []
  const blocked = report ? edgeBlockedPieces(report) : []
  const blocks = blocked.length + (report?.fitProblems.length ?? 0)

  const phase: Phase = !ask || !shapeView ? 'loading'
    : busy === 'accept' || ask.accepting ? 'accepting'
    : accepted?.stopped ? 'stopped'
    : p.run.going ? 'asking'
    : ask.result ? (report ? (blocks ? 'blocked' : 'result') : checkError ? 'checkFailed' : 'checking')
    : asked && p.run.failed ? 'failed'
    : accepted && ask.edgeChanged ? 'changed'
    : accepted && !asked ? 'received'
    : 'prep'

  // Sent and received results show the shapes used by their requests. Preparation shows the next request's shape.
  const sentPhase = phase === 'asking' || phase === 'failed' || phase === 'checking' || phase === 'checkFailed' || phase === 'result' || phase === 'blocked'
  const shownEdge: TileEdgeRun | null = phase === 'received' && accepted ? accepted.edge
    : ask ? edgeShownRun(ask.file, ask.edge, chosenBand, sentPhase) : null
  // 받기 going on in the app (this screen left and opened again meanwhile): read until it ends.
  useEffect(() => {
    if (!ask?.accepting || busy === 'accept') return
    const timer = setInterval(() => { void reload() }, 1500)
    return () => clearInterval(timer)
  }, [ask?.accepting, busy])
  // The received pieces as 정리 confirmed them.
  const [received, setReceived] = useState<HTMLCanvasElement[] | null>(null)
  useEffect(() => {
    setReceived(null)
    if (phase !== 'received') return
    let live = true
    void window.aixelStages.readEdgeReceived(p.target).then(async (reply) => {
      if (!live || !reply.ok || !reply.pieces) return
      const pieces = await Promise.all(reply.pieces.map(async (url) => {
        const image = await loadImage(url)
        const canvas = document.createElement('canvas')
        canvas.width = image.naturalWidth
        canvas.height = image.naturalHeight
        canvas.getContext('2d')!.drawImage(image, 0, 0)
        return canvas
      }))
      if (live) setReceived(pieces)
    }, () => undefined)
    return () => { live = false }
  }, [phase, accepted?.candidateId])
  const [pictures, setPictures] = useState(true)
  const [bandOn, setBandOn] = useState(true)
  const paintsShown = useMemo(() => pictures && paints ? paints
    : shapeView ? { upper: { color: hexRgb(shapeView.upper.color) } as EdgePaint,
      lower: shapeView.lower.empty ? AIR_EDGE_PAINT : { color: hexRgb(shapeView.lower.color) } as EdgePaint } : null, [pictures, paints, shapeView])
  // 옆뷰 over 「빈 곳」: the 위·아래·옆 장식 as the request sends them.
  const shapePixels = useMemo(() => shownEdge && paintsShown ? Array.from({ length: 16 }, (_, m) => {
    const shape = edgeShape(m, grid, shownEdge.values, shownEdge.brush[String(m)])
    return edgeSidePixels(edgePiecePixels(shape, grid, paintsShown.upper, paintsShown.lower,
      pictures ? shownEdge.values.line : 0, shownEdge.values.dark, { mask: m, anchor: shownEdge.values.anchor }), shape, grid, shownEdge.values.side)
  }) : null,
  [JSON.stringify(shownEdge), paintsShown, pictures, T, quarter])
  const bands = useMemo(() => shownEdge ? Array.from({ length: 16 }, (_, m) => pieceBand(m, grid, shownEdge)) : null, [JSON.stringify(shownEdge), T, quarter])
  const shapePieces = useMemo(() => shapePixels?.map((pixels) => canvasOf(pixels, grid)) ?? null, [shapePixels])
  const bandPieces = useMemo(() => shapePixels && bands ? shapePixels.map((pixels, m) => {
    const out = pixels.slice()
    for (let i = 0; i < bands[m].length; i++) if (bands[m][i]) for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(out[i * 4 + c] * 0.35 + PURPLE[c] * 0.65)
    return canvasOf(out, grid)
  }) : null, [shapePixels, bands])

  // Result pieces (from the 검사 report).
  const [resultPieces, setResultPieces] = useState<HTMLCanvasElement[] | null>(null)
  // The request's own island pieces (장식 색 줄임 · 접점 맞춤 뒤), the 경계 모양 side of 비교.
  const [sentPieces, setSentPieces] = useState<HTMLCanvasElement[] | null>(null)
  useEffect(() => {
    setResultPieces(null)
    setSentPieces(null)
    if (!report) return
    let live = true
    const canvases = (urls: string[]) => Promise.all(urls.map(async (url) => {
      const image = await loadImage(url)
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d')!.drawImage(image, 0, 0)
      return canvas
    }))
    void Promise.all([canvases(report.pieces.map(({ picture }) => picture)), canvases(report.pieces.map(({ sent }) => sent))])
      .then(([pieces, sent]) => { if (live) { setResultPieces(pieces); setSentPieces(sent) } }, () => undefined)
    return () => { live = false }
  }, [report])
  const beforePieces = sentPieces ?? shapePieces
  const [compare, setCompare] = useState<'none' | 'slide' | 'overlay' | 'specks'>('slide')
  const [overlayAlpha, setOverlayAlpha] = useState(50)
  const previewPieces = useMemo(() => {
    const mark = compare === 'specks' && report?.specks
    const overlay = compare === 'overlay' && beforePieces
    if (!resultPieces || (!mark && !overlay)) return resultPieces
    return resultPieces.map((piece, m) => {
      const canvas = document.createElement('canvas')
      canvas.width = piece.width
      canvas.height = piece.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(piece, 0, 0)
      if (overlay) {
        ctx.globalAlpha = overlayAlpha / 100
        ctx.drawImage(overlay[m], 0, 0)
      } else {
        ctx.fillStyle = '#ff00ff'
        for (const { x, y } of report?.pieces[m].specks ?? []) ctx.fillRect(x, y, 1, 1)
      }
      return canvas
    })
  }, [resultPieces, beforePieces, compare, overlayAlpha, report])

  // ── the blocked piece window ──
  const [fixing, setFixing] = useState(false)
  const [at, setAt] = useState(0)
  const [paintMode, setPaintMode] = useState(false)
  const [ink, setInk] = useState<string | null>(null)
  const [painted, setPainted] = useState<Map<number, string>>(new Map())
  useEffect(() => { setAt(0); setPaintMode(false); setPainted(new Map()) }, [report])
  const current: EdgePieceCheck | undefined = blocked[Math.min(at, blocked.length - 1)]
  // W83 W2: the blocked pieces 「모두 모양대로 채우기」 fills (those with pixels to fill), its progress, and what 되돌리기
  // puts back: the result before the fixes and the 시안 they made.
  const fillable = blocked.filter(({ errors }) => errors.length > 0)
  const [filling, setFilling] = useState<{ done: number; count: number } | null>(null)
  const [fixed, setFixed] = useState<{ back: string; made: string[] } | null>(null)

  // ── map ──
  const [zoom, setZoom] = useState<Zoom>(kept.get(key)?.zoom ?? 'fit')
  const [zoomArea, setZoomArea] = useState<TestMapArea | null>(kept.get(key)?.area ?? null)
  const [space, setSpace] = useState({ width: 1056, height: 592 })
  const [tool, setTool] = useState<'pick' | 'hand' | 'zoom'>('pick')
  const scroll = useRef({ left: kept.get(key)?.left ?? 0, top: kept.get(key)?.top ?? 0 })
  const remember = (patch: Partial<{ zoom: Zoom; area: TestMapArea | null; left: number; top: number }>) => {
    kept.set(key, { zoom, area: zoomArea, left: scroll.current.left, top: scroll.current.top, ...kept.get(key), ...patch })
  }
  const mapSize = map ? testMapPixels(map, T, quarter) : null
  const fitScale = mapSize ? Math.max(0.1, Math.min((space.width - (quarter ? 32 : MAP_SIDES)) / mapSize.width, (space.height - 32) / mapSize.height)) : 1
  const scaleFor = (area: TestMapArea) => Math.max(0.1, Math.min((space.width - 32) / area.width, (space.height - 32) / area.height))
  const scale = zoom === 'fit' ? fitScale : zoom === 'area' && zoomArea ? scaleFor(zoomArea) : typeof zoom === 'number' ? zoom : fitScale
  const setZoomTo = (value: Zoom, area: TestMapArea | null = null) => {
    setZoom(value)
    setZoomArea(area)
    if (area) scroll.current = { left: Math.max(0, area.x * scaleFor(area) - 16), top: Math.max(0, area.y * scaleFor(area) - 16) }
    remember({ zoom: value, area, left: scroll.current.left, top: scroll.current.top })
  }

  // ── actions ──
  const act = async (name: string, work: () => Promise<string | null>): Promise<void> => {
    if (busy) return
    setBusy(name)
    setNote('')
    try {
      const problem = await work()
      if (problem) setNote(problem)
    } catch (cause) {
      setNote(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }
  const savePrep = (nextBand: number, nextText: string): void => {
    void window.aixelStages.saveEdgePrep(p.target, nextBand, nextText).then((reply) => { if (!reply.ok) setNote(reply.error) })
  }
  const startAsk = () => act('ask', async () => {
    const reply = await window.aixelStages.askEdge(p.target, chosenBand, chosenText)
    if (!reply.ok) return reply.error
    const problem = await p.run.start({ kind: 'redo', redo: { kind: 'reason', reason: chosenText.trim() },
      design: { count: 1, fromCandidate: reply.base, band: true, edge: true } }, reply.draftHash)
    await reload()
    return problem
  })
  const viewReply = async (reply: { ok: true; view: TileEdgeAskView } | { ok: false; error: string }): Promise<string | null> => {
    if (!reply.ok) return reply.error
    setAsk(reply.view)
    return null
  }
  const pass = () => setDismissed(p.run.failed?.runId ?? null)
  const takeApp = () => act('app', async () => { pass(); return viewReply(await window.aixelStages.takeEdgeAppShape(p.target)) })
  const drop = () => act('drop', async () => { pass(); return resultId ? viewReply(await window.aixelStages.dropEdgeResult(p.target, resultId)) : null })
  const fix = (kind: 'fill' | 'paint') => act('fix', async () => {
    if (!resultId || !current) return null
    const pixels = [...painted].map(([i, color]) => ({ x: i % T, y: Math.floor(i / T), color }))
    pass()
    const reply = await window.aixelStages.fixEdgeResult(p.target, resultId, kind === 'fill' ? { kind, piece: current.piece } : { kind, piece: current.piece, pixels })
    setPainted(new Map())
    setPaintMode(false)
    const next = reply.ok ? reply.view.result?.candidateId : undefined
    if (next && next !== resultId) setFixed({ back: resultId, made: [next] })
    return viewReply(reply)
  })
  // W83 W2: every blocked piece filled by the shape, one after another with the one-piece fix; the screen reads the
  // result once at the end (or where it stopped, so pressing again goes on from the pieces still blocked).
  const fillAll = () => act('fillAll', async () => {
    if (!resultId || !fillable.length) return null
    pass()
    const pieces = fillable.map(({ piece }) => piece)
    let from = resultId
    const made: string[] = []
    let problem: string | null = null
    setFilling({ done: 0, count: pieces.length })
    try {
      for (const [i, piece] of pieces.entries()) {
        const reply = await window.aixelStages.fixEdgeResult(p.target, from, { kind: 'fill', piece })
        const next = reply.ok ? reply.view.result?.candidateId : undefined
        if (!reply.ok || !next) {
          problem = `조각 ${i + 1} / ${pieces.length}에서 멈춤 · ${reply.ok ? '결과를 찾을 수 없습니다.' : reply.error} · 다시 누르면 남은 조각부터`
          break
        }
        if (next !== from) made.push(next)
        from = next
        setFilling({ done: i + 1, count: pieces.length })
      }
    } finally {
      setFilling(null)
    }
    if (made.length) setFixed({ back: resultId, made })
    await reload()
    return problem
  })
  const undoFix = () => act('undo', async () => {
    if (!fixed) return null
    const reply = await window.aixelStages.restoreEdgeResult(p.target, fixed.back, fixed.made)
    if (reply.ok) setFixed(null)
    return viewReply(reply)
  })
  const askPiece = () => act('ask', async () => {
    if (!resultId || !current || !report || !bands || !asked) return null
    pass()
    const candidate = p.candidates.find(({ id }) => id === resultId)
    if (!candidate) return '결과 시안을 찾을 수 없습니다.'
    const sx = candidate.width / report.width, sy = candidate.height / report.height
    const cells: { x: number; y: number }[] = []
    const places = report.places.filter(({ piece }) => piece === current.piece)
    const pieceBandOf = bands[current.piece]
    for (const { x: tx, y: ty } of places) for (let i = 0; i < pieceBandOf.length; i++) {
      if (!pieceBandOf[i]) continue
      const x = tx + (i % T), y = ty + Math.floor(i / T)
      for (let row = Math.ceil(y * sy - 0.5); row < (y + 1) * sy - 0.5; row++) {
        for (let col = Math.ceil(x * sx - 0.5); col < (x + 1) * sx - 0.5; col++) cells.push({ x: col, y: row })
      }
    }
    // The fixes and the request added 시안 since the screen read the 디자인 단계: its draft is read again.
    const seen = await window.aixelStages.openStage(p.target)
    const draftHash = seen.ok ? seen.stage.draft?.documentHash ?? null : null
    return p.run.start({ kind: 'redo', redo: { kind: 'painted', cells, reason: `막힌 조각만 다시 · ${asked.text}` },
      design: { count: 1, fromCandidate: resultId, band: true, edge: true } }, draftHash)
  })
  // 받기 may end after the person left this screen: only a screen still open goes on to 손질.
  const open = useRef(true)
  useEffect(() => () => { open.current = false }, [])
  const accept = (id: string) => act('accept', async () => {
    pass()
    const reply = await window.aixelStages.acceptEdgeResult(p.target, id)
    if (!open.current) return null
    await reload()
    if (!reply.ok) return reply.error
    p.onReceived()
    return null
  })

  // ── right column ──
  const words = (m: number): string => {
    if (report && (phase === 'result' || phase === 'blocked')) {
      if (blocked.some(({ piece }) => piece === m)) return '막힘'
      if (uses?.[m] === 0) return '안 쓰임'
    }
    return ''
  }
  const sheetPieces = (phase === 'result' || phase === 'blocked') && resultPieces ? (compare === 'specks' ? previewPieces : resultPieces) : phase === 'received' && received ? received
    : bandOn ? bandPieces : shapePieces
  const sheet = <div className="es-sheet" role="group" aria-label="16조각" style={{ width: SHEET_CELL * 4, height: SHEET_CELL * (quarter ? 2 : 4) }}>
    {sheetPieces?.map((piece, m) => <SheetPiece key={m} piece={piece} m={m} quarter={quarter} words={words(m)}
      pressed={phase === 'blocked' && fixing && current?.piece === m}
      onClick={() => { const i = blocked.findIndex(({ piece: b }) => b === m); if (i >= 0) { setAt(i); setFixing(true) } }} />) ?? null}
  </div>
  const locked = phase === 'asking' || phase === 'accepting' || busy !== null
  const undoWhy = !fixed || resultId !== fixed.made.at(-1) ? '되돌릴 바꿈 없음' : locked ? '처리하는 중' : null
  const sideRows = shapeView ? (['lower', 'upper'] as const).map((side) => {
    const s = shapeView[side]
    return <div key={side} className="ep-side">
      {/* W84: 「빈 곳」 is the checker here as on the map and the pieces (it was the 빈 곳 colour). */}
      {s.picture ? <img src={s.picture} alt="" /> : s.empty ? <span className="ep-swatch tm-under-checker" />
        : <span className="ep-swatch" style={{ background: s.color }} />}
      <span className="tm-side-name">{s.name}</span>
      <span className={s.picture || s.empty ? 'ep-ok' : 'ep-bad'}>{s.picture ? '확정' : s.empty ? '투명' : '그림 없음'}</span>
    </div>
  }) : null
  const prepSide = phase === 'prep' || phase === 'asking' || phase === 'failed' || phase === 'changed'
  const right = <div className="tm-right es-right ep-right">
    <h2>{phase === 'result' || phase === 'blocked' ? '16조각 · AI 결과' : '16조각'}</h2>
    {sheet}
    <p className="tm-dim">{phase === 'result' || phase === 'blocked' ? (map ? '안 쓰인 조각도 검사함' : '16조각 전부 검사함')
      : missing.length ? `${missing.map((side) => shapeView![side].name).join(' · ')}는 색으로만 보임` : '보라 = 허용 띠'}</p>
    {prepSide ? <>
      <h2>{phase === 'asking' ? '보낸 것' : phase === 'failed' ? '마지막 요청' : '보낼 것'}</h2>
      {sideRows}
      {missing.length && phase !== 'asking' ? <button type="button" className="ws-btn ep-make" onClick={p.onLibrary}
        title="라이브러리에서 재질을 열어 확정한 뒤 다시 엽니다">이 재질 만들기</button> : null}
      <div className="es-row">
        <span className="es-row-name" title="AI가 바꿔도 되는 곳 · 경계 양쪽 몇 px">허용 띠</span>
        {phase === 'asking' ? <span className="ep-lock">잠김</span> : null}
        <select className="ws-btn ep-band" aria-label="허용 띠" value={phase === 'asking' && asked ? asked.edge.band : chosenBand} disabled={locked}
          onChange={(event) => { const v = Number(event.target.value); setBand(v); savePrep(v, chosenText) }}>
          {edgeBandChoices(T).map((n) => <option key={n} value={n}>양쪽 {n} px</option>)}
        </select>
      </div>
      <div className="ep-text-head"><h2>요청 글</h2>{phase === 'asking' ? <span className="ep-lock">잠김</span> : null}</div>
      <textarea className="ep-text" aria-label="요청 글" maxLength={EDGE_ASK_TEXT_MAX} disabled={locked}
        value={phase === 'asking' && asked ? asked.text : chosenText}
        onChange={(event) => setText(event.target.value)} onBlur={() => savePrep(chosenBand, chosenText)} />
      <p className="tm-dim">AI · {p.run.worker}</p>
    </> : null}
    {(phase === 'result' || phase === 'blocked') && report ? <>
      <h2>모양 검사 · 16조각 전부</h2>
      {phase === 'blocked' ? <>
        <Line name="막힌 조각" value={String(blocked.length)} bad />
        <Line name="띠 안 빈 픽셀" value={String(blocked.reduce((s, b) => s + b.empty - b.closed, 0))} bad />
        {blocked.some(({ closed }) => closed > 0) ? <Line name="닫힌 빈 곳" value={String(blocked.reduce((s, b) => s + b.closed, 0))} bad /> : null}
        <Line name="팔레트 밖 색" value={String(blocked.reduce((s, b) => s + b.offPalette, 0))} bad />
        {report.pairs ? <Line name="맞닿는 조합" value={`${report.pairs}쌍 · 어긋남 ${report.seamPixels}`} bad={report.seamPixels > 0} /> : null}
      </> : <>
        <Line name="띠 안에서 달라진 픽셀" value={`${report.changed}픽셀 · ${report.band ? Math.round(report.changed / report.band * 100) : 0}%`} warn={report.manyChanged} />
        <p className="tm-dim">띠 안에서 달라진 픽셀이 70%를 넘으면 알림</p>
        {report.pairs ? <Line name="맞닿는 조합" value={`${report.pairs}쌍 · 어긋남 ${report.seamPixels}`} /> : null}
        <Line name="팔레트 밖 색" value="0" />
      </>}
      <Line name="되돌린 픽셀" value={`${report.restored} · 알림`} note />
      {report.specks ? <>
        <Line name="띠 안 외딴 점" value={`${report.specks}픽셀 보존 · 장식인지 확인`} note />
        <button type="button" className="ws-btn" aria-pressed={compare === 'specks'}
          onClick={() => setCompare(compare === 'specks' ? 'none' : 'specks')}>외딴 점 위치 보기</button>
        {compare === 'specks' ? <p className="tm-dim">분홍 = 외딴 점 · 같은 조각의 위치를 모아 표시</p> : null}
      </> : null}
      {report.cleared ? <Line name="빈 곳에서 지운 픽셀" value={`${report.cleared} · 알림`} note /> : null}
      {report.fitProblems.map((problem) => <p key={problem} className="ep-bad-text">{problem}</p>)}
      <p className="tm-dim">띠 밖은 앱이 모양대로 되돌림 · 남은 오류만 막힘</p>
      {report.from === 'app' ? <p className="tm-dim">앱이 만든 모양 = 앱이 두 재질을 합성한 결과</p> : null}
      <div className="ep-pair">
        <button type="button" className="ws-btn" disabled={locked || !!p.run.why} title={p.run.why ?? undefined} onClick={startAsk}>다시 요청</button>
        <button type="button" className="ws-btn" disabled={locked} onClick={drop}>결과 버리기</button>
      </div>
    </> : null}
    {phase === 'received' || phase === 'stopped' || phase === 'accepting' ? <>
      <h2>받은 16조각</h2>
      <p className="tm-dim">{phase === 'received' ? (received ? '정리에서 확정한 그림 · 손질에서 다듬기' : '정리 그림을 읽는 중') : phase === 'accepting' ? '디자인 확정 → 픽셀 → 정리' : '멈춘 단계부터 이어서 함'}</p>
    </> : null}
  </div>

  // ── canvas ──
  const mapPieces = (phase === 'result' || phase === 'blocked') && previewPieces ? previewPieces
    : phase === 'received' ? received
    : bandOn ? bandPieces : shapePieces
  const shapeName = asked && phase !== 'prep' && phase !== 'changed' ? '보낸 경계 모양' : '경계 모양'
  const tag = phase === 'received' ? '받은 16조각 · 정리에서 확정한 그림'
    : phase === 'result' || phase === 'blocked' ? (phase === 'blocked' ? `빨강 = 되돌린 뒤에도 남은 오류 · 이 조각이 쓰인 ${current && map ? testMapPlaces(map, current.piece).length : 0}곳` : null)
    : missing.length && phase === 'prep' ? `${missing.map((side) => shapeView![side].name).join(' · ')}는 색만 있음 · 그림이 있어야 요청`
    : `${shapeName}${bandOn ? ` · 보라 = 허용 띠 · 경계 양쪽 ${shownEdge?.band ?? chosenBand} px` : ''}`
  const blockedPlaces = map && phase === 'blocked' ? blocked.flatMap(({ piece }) => testMapPlaces(map, piece)) : undefined
  const pressedPlace = map && phase === 'blocked' && current ? testMapPlaces(map, current.piece)[0] ?? null : null

  const failedPopover = phase === 'failed' && p.run.failed ? <div className="ep-pop" role="alert">
    <div className="ep-pop-head"><b className="ep-bad">요청 실패</b><span className="tm-dim">경계 모양 · 칠한 길은 그대로</span></div>
    <b>{p.run.failed.reason}</b>
    <div className="ep-pop-actions">
      <button type="button" className="ws-btn" onClick={p.onEdge}>경계 모양 고치기</button>
      <button type="button" className="ws-btn" disabled={locked} onClick={takeApp}>앱이 만든 모양으로 계속</button>
      {p.run.failed.openError ? <button type="button" className="ws-btn" onClick={p.run.failed.openError}>오류 자세히</button> : null}
    </div>
    <span className="tm-dim">앱이 만든 모양 = 앱이 두 재질을 합성한 결과 · 같은 검사</span>
  </div> : null
  // The last request run failed but an earlier result is still there (막힌 조각만 다시 요청 …): the result stays, and the
  // failure and its ways on are said apart from it.
  const lastFailure = p.run.failed && p.run.failed.runId !== dismissed ? p.run.failed : null
  const retryFailedPopover = lastFailure && asked && (phase === 'result' || phase === 'blocked' || phase === 'checking' || phase === 'checkFailed')
    ? <div className="ep-pop" role="alert">
      <div className="ep-pop-head"><b className="ep-bad">다시 요청 실패</b><span className="tm-dim">앞 결과는 그대로</span></div>
      <b>{lastFailure.reason}</b>
      <div className="ep-pop-actions">
        <button type="button" className="ws-btn" disabled={locked || !!p.run.why} title={p.run.why ?? undefined} onClick={() => { pass(); void startAsk() }}>다시 요청</button>
        <button type="button" className="ws-btn" disabled={locked} onClick={takeApp}>앱이 만든 모양으로 계속</button>
        <button type="button" className="ws-btn" onClick={pass}>앞 결과 보기</button>
        {lastFailure.openError ? <button type="button" className="ws-btn" onClick={lastFailure.openError}>오류 자세히</button> : null}
      </div>
    </div> : null
  // The 검사 itself failed (the result's grid could not be read …): the result can still be checked again, put away, or
  // replaced by a new request or the app's own shape.
  const checkFailedPopover = phase === 'checkFailed' && !retryFailedPopover ? <div className="ep-pop" role="alert">
    <div className="ep-pop-head"><b className="ep-bad">검사 못 함</b><span className="tm-dim">결과를 받기 전에 검사해야 함</span></div>
    <b>{checkError}</b>
    <div className="ep-pop-actions">
      <button type="button" className="ws-btn" disabled={locked} onClick={checkAgain}>다시 검사</button>
      <button type="button" className="ws-btn" disabled={locked} onClick={drop}>결과 버리기</button>
      <button type="button" className="ws-btn" disabled={locked || !!p.run.why} title={p.run.why ?? undefined} onClick={startAsk}>다시 요청</button>
      {ask?.result?.from === 'ai' ? <button type="button" className="ws-btn" disabled={locked} onClick={takeApp}>앱이 만든 모양으로 계속</button> : null}
    </div>
  </div> : null
  const stoppedPopover = phase === 'stopped' && accepted?.stopped ? <div className="ep-pop" role="alert">
    <div className="ep-pop-head"><b className="ep-bad">받기 멈춤</b><span className="tm-dim">{EDGE_ACCEPT_STEP_LABELS[accepted.stopped.step]} 단계에서</span></div>
    <b>{accepted.stopped.reason || '앱이 닫혀 끝나지 않았습니다'}</b>
    {accepted.stopped.step === 'pixel' && accepted.stopped.reason && asked ? <div className="ep-pop-actions">
      <button type="button" className="ws-btn" disabled={locked || !!p.run.why} title={p.run.why ?? undefined} onClick={() => { pass(); void startAsk() }}>다시 요청</button>
      {accepted.candidateId !== asked.base ? <button type="button" className="ws-btn" disabled={locked} onClick={takeApp}>앱이 만든 모양으로 계속</button> : null}
    </div> : null}
    <span className="tm-dim">디자인 확정 → 픽셀 → 정리 · 「이어서 하기」는 {EDGE_ACCEPT_STEP_LABELS[accepted.stopped.step]}부터</span>
  </div> : null
  const blockWindow = phase === 'blocked' && fixing && current ? <BlockWindow reference={reference} piece={current} index={Math.min(at, blocked.length - 1)} count={blocked.length} size={T} height={grid.height}
    paintMode={paintMode} palette={report?.palette ?? []} ink={ink} painted={painted} busy={locked}
    askWhy={p.run.why} onInk={setInk} onPaint={(i, color) => setPainted((now) => new Map(now).set(i, color))}
    onPrev={() => { setAt((at - 1 + blocked.length) % blocked.length); setPainted(new Map()) }}
    onNext={() => { setAt((at + 1) % blocked.length); setPainted(new Map()) }}
    onClose={() => { setFixing(false); setPaintMode(false); setPainted(new Map()) }}
    fillAll={fillable.length > 1 ? fillable.length : 0} onFillAll={fillAll}
    onAsk={askPiece} onFill={() => fix('fill')} onPaintMode={() => { setPaintMode(!paintMode); setPainted(new Map()); setInk(report?.palette[0] ?? null) }}
    onPaintDone={() => fix('paint')} /> : null

  const uncheckedPreview = phase === 'checkFailed' && ask?.result?.from === 'ai'
    ? p.candidates.find(({ id }) => id === resultId)?.preview : null
  let canvas: React.ReactNode
  if (error) canvas = <div className="tw-empty" role="alert">{error}</div>
  else if (!shapeView || !ask || !mapPieces) canvas = <div className="tw-empty">16조각을 읽는 중</div>
  else if (uncheckedPreview) canvas = <div className="es-stage">
    <div className="ep-unchecked tm-under-checker"><img src={uncheckedPreview} alt="검사 전 AI 결과" /></div>
    {retryFailedPopover}{checkFailedPopover}
  </div>
  else if (!map) {
    const s = Math.max(1, Math.floor(Math.min((space.width - 64) / (4 * T), 6)))
    canvas = <div className="es-stage">
      <div className={shapeView.lower.empty ? 'es-quarter tm-under-checker' : 'es-quarter'} aria-label="16조각 크게">
        {mapPieces.map((piece, m) => <img key={m} src={piece.toDataURL()} alt={`조각 ${m}`} style={{ width: T * s, height: grid.height * s }} />)}
      </div>
      {failedPopover}{retryFailedPopover}{checkFailedPopover}{stoppedPopover}{blockWindow}
    </div>
  } else {
    canvas = <div className="es-stage">
      <TestMapCanvas map={map} tileSize={T} upperColor={shapeView.upper.color} lowerColor={shapeView.lower.color} pieces={mapPieces} pictures border
        quarter={quarter} lowerEmpty={shapeView.lower.empty} underlay={CHECKER_UNDERLAY}
        grid={false} half={false} scale={scale} tool={tool} brush={1} ink={1} editable={false} scroll={scroll.current}
        marks={blockedPlaces} pressed={pressedPlace}
        compare={(phase === 'result' || phase === 'blocked') && compare === 'slide' && beforePieces ? { pieces: beforePieces, before: '경계 모양', after: 'AI 결과' } : null}
        onPickPlace={(place) => {
          const i = blocked.findIndex(({ piece }) => piece === testMapPiece(map, place.x, place.y))
          if (i >= 0) { setAt(i); setFixing(true) }
        }}
        onScroll={(left, top) => { scroll.current = { left, top }; remember({ left, top }) }}
        onStroke={() => undefined}
        onZoomArea={(area) => { if (area) setZoomTo('area', area); else setZoomTo(typeof zoom === 'number' ? (zoom === 4 ? 4 : zoom * 2 as 2 | 4) : 1) }}
        onArea={(width, height) => setSpace((now) => now.width === width && now.height === height ? now : { width, height })} />
      {tag && !(compare === 'slide' && (phase === 'result' || phase === 'blocked')) ? <span className={`tm-tag tm-tag-left${missing.length && phase === 'prep' ? ' ep-tag-bad' : ''}`}>{tag}</span> : null}
      {failedPopover}{retryFailedPopover}{checkFailedPopover}{stoppedPopover}{blockWindow}
    </div>
  }

  // ── state, next ──
  const sendWhy = missing.length ? `막힘 · ${missing.map((side) => shapeView![side].name).join(' · ')} 그림 없음` : null
  const askWhy = locked ? '처리하는 중' : sendWhy ?? p.run.why ?? (!chosenText.trim() ? '요청 글을 적어 주세요' : null)
  const state = phase === 'loading' ? '읽는 중'
    : phase === 'asking' ? `요청 중 · ${elapsed(p.run.startedAt, now)}`
    : phase === 'failed' ? '실패 · 결과 없음'
    : phase === 'checking' ? '검사하는 중'
    : phase === 'checkFailed' ? '검사 못 함 · 결과 받기 전'
    : phase === 'result' ? '결과 · 받기 전'
    : filling ? `채우는 중 · ${filling.done} / ${filling.count}조각`
    : phase === 'blocked' ? `검사 막힘 · ${blocked.length || report?.fitProblems.length}조각`
    : phase === 'accepting' ? '받는 중 · 디자인 → 픽셀 → 정리'
    : phase === 'stopped' ? `받기 멈춤 · ${EDGE_ACCEPT_STEP_LABELS[accepted!.stopped!.step]}`
    : phase === 'received' ? '받음'
    : phase === 'changed' ? '경계 모양 바뀜 · 다시 요청 필요'
    : sendWhy ?? '요청 전'
  const next: WorkspaceCommand | null = p.onRemakeTileset && ['prep', 'failed', 'result', 'stopped', 'changed'].includes(phase)
    ? { id: 'remake', label: '같은 설정으로 새 타일셋 만들기', run: p.onRemakeTileset }
    : phase === 'asking' ? { id: 'stop', label: '그만두기', run: p.run.cancel, disabledWhy: p.run.stopping ? '멈추는 중' : null }
    : phase === 'failed' ? { id: 'again', label: '다시 요청', run: startAsk, disabledWhy: askWhy }
    : phase === 'result' && resultId ? { id: 'accept', label: '받기', run: () => accept(resultId), disabledWhy: locked ? '처리하는 중' : null }
    : phase === 'blocked' ? { id: 'fix', label: '막힌 곳 고치기', run: () => { setFixing(true); setAt(0) }, disabledWhy: blocked.length ? null : report?.fitProblems[0] ?? null }
    : phase === 'checkFailed' ? { id: 'recheck', label: '다시 검사', run: checkAgain, disabledWhy: locked ? '처리하는 중' : null }
    : phase === 'stopped' && accepted ? { id: 'resume', label: '이어서 하기', run: () => accept(accepted.candidateId), disabledWhy: locked ? '처리하는 중' : null }
    : phase === 'received' ? { id: 'touch', label: '손질로', run: p.onReceived }
    : phase === 'checking' || phase === 'accepting' || phase === 'loading' ? null
    : { id: 'ask', label: 'AI에게 맡기기', run: startAsk, disabledWhy: askWhy }

  const pixelFailure = phase === 'stopped' && accepted?.stopped?.step === 'pixel' ? accepted.stopped.reason : null
  const checks: WorkspaceCheck[] = pixelFailure ? [{ id: 'accept-pixel', level: 'block', label: '픽셀 맞춤 실패', where: '', text: pixelFailure }]
    : report && (phase === 'result' || phase === 'blocked') ? [
    ...blocked.map((piece) => ({ id: `piece-${piece.piece}`, level: 'block' as const, label: '막힌 조각',
      where: [piece.empty > piece.closed ? `띠 안 빈 픽셀 ${piece.empty - piece.closed}` : '', piece.closed ? `닫힌 빈 곳 ${piece.closed}픽셀` : '', piece.offPalette ? `팔레트 밖 ${piece.offPalette}` : '', piece.seams ? `맞닿음 ${piece.seams}` : ''].filter(Boolean).join(' · ') })),
    ...report.fitProblems.map((problem, i) => ({ id: `fit-${i}`, level: 'block' as const, label: '픽셀 맞춤', where: problem })),
    ...(report.restored ? [{ id: 'restored', level: 'warn' as const, label: '띠 밖 되돌림', where: `${report.restored}픽셀` }] : []),
    ...(report.specks ? [{ id: 'specks', level: 'warn' as const, label: '띠 안 외딴 점', where: `${report.specks}픽셀 보존` }] : []),
    ...(report.cleared ? [{ id: 'cleared', level: 'warn' as const, label: '빈 곳 지움', where: `${report.cleared}픽셀` }] : []),
    ...(report.manyChanged ? [{ id: 'many', level: 'warn' as const, label: '띠 안에서 달라진 픽셀', where: `${Math.round(report.changed / report.band * 100)}%` }] : [])
  ] : []
  const resultShown = phase === 'result' || phase === 'blocked'
  const viewTools = [
    { id: 'pick', icon: 'cursor' as const, label: '막힌 조각 고르기 · 자리를 누름', pressed: tool === 'pick', run: () => setTool('pick') },
    { id: 'hand', icon: 'hand' as const, label: '손 · 끌어 옮기기', pressed: tool === 'hand', run: () => setTool('hand') },
    { id: 'zoom', icon: 'zoom_in' as const, label: '확대 · 끌면 그 영역 맞춰 보기', pressed: tool === 'zoom', run: () => setTool('zoom') },
    { id: 'fit', icon: 'fit' as const, label: '맞춰 보기', pressed: zoom === 'fit', run: () => setZoomTo('fit') }
  ]
  const noResult = resultShown ? null : '비교할 결과 없음'
  return <WorkspaceFrame root={root} crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.name }]}
    task="16조각" tasks={p.tasks} state={state} next={next}
    editMenu={[]}
    viewMenu={[
      ...(map ? (['fit', 1, 2, 4] as const).map((value) => ({ id: `zoom-${value}`, label: ZOOM_LABELS[value], on: zoom === value, run: () => setZoomTo(value) })) : []),
      ...(p.onClassic ? [{ id: 'classic', label: '단계 화면', run: p.onClassic }] : [])
    ]}
    bar={<div className="tm-bar">
      {p.steps}
      {p.onRemakeTileset && next?.id !== 'remake' ? <button type="button" className="ws-btn"
        onClick={p.onRemakeTileset}>같은 설정으로 새 타일셋 만들기</button> : null}
      <select className="ws-btn ep-against" aria-label="비교할 판" disabled={!!noResult} value="shape" title={noResult ?? '경계 모양과 AI 결과'}>
        <option value="shape">{noResult ?? '경계 모양'}</option>
      </select>
      <IconButton icon="slide" label="밀어 보기 · 경계 모양과" toggle={resultShown && compare === 'slide'} disabledWhy={noResult}
        onClick={() => setCompare(compare === 'slide' ? 'none' : 'slide')} />
      <IconButton icon="overlay" label="겹쳐 보기 · 경계 모양을 위에" toggle={resultShown && compare === 'overlay'} disabledWhy={noResult}
        onClick={() => setCompare(compare === 'overlay' ? 'none' : 'overlay')} />
      {resultShown && compare === 'overlay' ? <input className="ep-alpha" type="range" min={0} max={100} value={overlayAlpha} aria-label="경계 모양 투명도"
        onChange={(event) => setOverlayAlpha(Number(event.target.value))} /> : null}
      <span className="tm-sep" />
      <IconButton icon="image" label="그림 입혀 보기" toggle={pictures} disabledWhy={paints ? null : '재질 그림을 읽는 중'} onClick={() => setPictures(!pictures)} />
      <IconButton icon="seam" label="허용 띠 보기 · 보라" toggle={bandOn && !resultShown} disabledWhy={resultShown ? 'AI 결과를 보는 중' : null} onClick={() => setBandOn(!bandOn)} />
    </div>}
    tools={map ? <><ToolGroup tools={viewTools} />{blockWindow && paintMode ? <DesignReferenceButton control={reference} /> : null}</> : null}
    right="wide"
    palette={right}
    canvas={canvas}
    checks={checks}
    checked={resultShown || !!pixelFailure}
    onCheck={(check) => {
      const i = blocked.findIndex(({ piece }) => `piece-${piece}` === check.id)
      if (i >= 0) { setAt(i); setFixing(true) }
    }}
    undo={{ id: 'undo', label: '되돌리기', disabledWhy: undoWhy, run: undoFix }}
    redo={{ id: 'redo', label: '다시 하기', disabledWhy: '다시 할 바꿈 없음', run: () => undefined }}
    note={p.onRemakeTileset ? p.run.why : pixelFailure ? (asked ? '픽셀 맞춤 실패 · 다시 요청' : '픽셀 맞춤 실패 · 이어서 하기') : note || checkError || (phase === 'prep' ? (sendWhy ? '그림 없는 재질은 AI에게 보낼 수 없음' : '띠 밖은 경계 모양 그대로 · 바깥 줄은 띠에서 뺌')
      : phase === 'asking' ? '요청 중에는 보낸 값이 잠김' : phase === 'failed' ? p.run.failed?.reason
      : phase === 'blocked' ? '막힘이 남으면 받기 대신 고치기' : phase === 'changed' ? '받은 16조각 그림은 그대로 · 새 모양으로 다시 요청'
      : phase === 'checking' ? '띠 밖은 모양대로 되돌린 뒤 검사' : '')}
    info={map ? `${map.cols} × ${map.rows}칸 · ${Number(scale.toFixed(2))}배${quarter ? ' · 쿼터뷰' : ''}` : `조각 ${T} × ${grid.height} px`} />
}

function Line(p: { name: string; value: string; bad?: boolean; warn?: boolean; note?: boolean }): React.JSX.Element {
  return <div className="ep-line"><span>{p.name}</span><b className={p.bad && p.value !== '0' ? 'ep-bad' : p.warn ? 'ep-warn' : p.note ? 'ep-note' : undefined}>{p.value}</b></div>
}

function SheetPiece(p: { piece: HTMLCanvasElement; m: number; quarter: boolean; words: string; pressed: boolean; onClick(): void }): React.JSX.Element {
  const url = useMemo(() => p.piece.toDataURL(), [p.piece])
  const style = p.quarter ? { left: (p.m % 4) * SHEET_CELL, top: Math.floor(p.m / 4) * SHEET_CELL / 2, width: SHEET_CELL, height: SHEET_CELL / 2 }
    : { left: (p.m % 4) * SHEET_CELL, top: Math.floor(p.m / 4) * SHEET_CELL, width: SHEET_CELL, height: SHEET_CELL }
  return <button type="button" className="es-sheet-piece" aria-pressed={p.pressed} aria-label={`조각 ${p.m}`}
    title={p.words || undefined} style={style} onClick={p.onClick}>
    <img src={url} alt="" />
    {p.words ? <span className={`es-sheet-word${p.words === '막힘' ? ' ep-word-bad' : ''}`}>{p.words}</span> : null}
  </button>
}

function BlockWindow(p: {
  reference: ReferenceControl
  piece: EdgePieceCheck; index: number; count: number; size: number; height: number; paintMode: boolean; palette: string[]; ink: string | null
  painted: Map<number, string>; busy: boolean; askWhy: string | null
  /** W83 W2: the blocked pieces 「모두 모양대로 채우기」 fills (0: no button, one piece is this one's 채우기). */
  fillAll: number; onFillAll(): void
  onInk(color: string): void; onPaint(i: number, color: string): void; onPrev(): void; onNext(): void; onClose(): void
  onAsk(): void; onFill(): void; onPaintMode(): void; onPaintDone(): void
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  const scale = Math.max(3, Math.floor(192 / p.size))
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const painting = useRef(false)
  useEffect(() => { void loadImage(p.piece.picture).then(setImage, () => undefined) }, [p.piece.picture])
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !image) return
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const [i, color] of p.painted) { ctx.fillStyle = color; ctx.fillRect((i % p.size) * scale, Math.floor(i / p.size) * scale, scale, scale) }
    ctx.fillStyle = 'rgba(96,165,250,.55)'
    for (const { x, y } of p.piece.putBack) ctx.fillRect(x * scale, y * scale, scale, scale)
    ctx.fillStyle = 'rgba(229,72,77,.85)'
    for (const { x, y } of p.piece.errors) if (!p.painted.has(y * p.size + x)) ctx.fillRect(x * scale, y * scale, scale, scale)
  }, [image, p.piece, p.painted, scale])
  const at = (event: React.PointerEvent<HTMLCanvasElement>): number | null => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = Math.floor((event.clientX - rect.left) / rect.width * p.size), y = Math.floor((event.clientY - rect.top) / rect.height * p.height)
    return x >= 0 && y >= 0 && x < p.size && y < p.height ? y * p.size + x : null
  }
  const paint = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const i = at(event)
    if (i !== null && p.ink) p.onPaint(i, p.ink)
  }
  const n = p.piece.errors.length
  // The counts on the right are over every place of the piece on the island; here, the piece's own pixels.
  const what = [p.piece.empty > p.piece.closed ? '띠 안 빈 픽셀' : '', p.piece.closed ? '닫힌 빈 곳' : '', p.piece.offPalette ? '팔레트 밖 색' : '', p.piece.seams ? '맞닿는 줄 어긋남' : ''].filter(Boolean).join(' · ')
  return <div className="ep-block" role="dialog" aria-label="막힌 조각" onPointerDown={(event) => event.stopPropagation()}>
    <div className="es-win-head">
      <b>막힌 조각 {p.index + 1} / {p.count}</b>
      <IconButton icon="chev_l" label="이전 막힌 조각" disabledWhy={p.count > 1 ? null : '막힌 조각 하나'} onClick={p.onPrev} />
      <IconButton icon="chev_r" label="다음 막힌 조각" disabledWhy={p.count > 1 ? null : '막힌 조각 하나'} onClick={p.onNext} />
      <IconButton icon="x" label="닫기" onClick={p.onClose} />
    </div>
    <div ref={surface} className="ep-block-surface"><canvas ref={ref} className="es-win-canvas ep-block-canvas" width={p.size * scale} height={p.height * scale} role="img" aria-label="막힌 조각 픽셀"
      style={{ cursor: p.paintMode ? 'crosshair' : 'default' }}
      onPointerDown={(event) => { if (!p.paintMode) return; event.currentTarget.setPointerCapture(event.pointerId); painting.current = true; paint(event) }}
      onPointerMove={(event) => { if (painting.current) paint(event) }}
      onPointerUp={() => { painting.current = false }} />
      {p.paintMode ? <DesignReferenceWindow control={p.reference} host={surface} viewport={ref} art={ref} /> : null}
    </div>
    <span><b className="ep-bad">막힘</b> · {what} · 조각 안 {n}픽셀</span>
    {p.piece.closed ? <span className="ep-note">위 재질에 둘러싸인 빈 곳 · 모양대로 채우면 경계를 다시 엽니다</span> : null}
    {p.piece.restored ? <span className="ep-note">알림 · 띠 밖 {p.piece.restored}픽셀을 앱이 모양대로 되돌림(파랑)</span> : null}
    {p.paintMode ? <>
      <div className="ep-palette" role="group" aria-label="팔레트">
        {p.palette.map((color) => <button key={color} type="button" title={color} aria-label={color} aria-pressed={p.ink === color} style={{ background: color }} onClick={() => p.onInk(color)} />)}
      </div>
      <div className="ep-pair">
        <button type="button" className="ws-btn" onClick={p.onPaintMode}>그만 칠하기</button>
        <button type="button" className="ws-btn es-primary" disabled={!p.painted.size || p.busy} onClick={p.onPaintDone}>고친 {p.painted.size}픽셀로 다시 검사</button>
      </div>
    </> : <>
      <button type="button" className="ws-btn ep-wide" disabled={p.busy || !!p.askWhy} title={p.askWhy ?? undefined} onClick={p.onAsk}>막힌 조각만 다시 요청</button>
      <button type="button" className="ws-btn ep-wide" disabled={p.busy || !n} onClick={p.onFill}>어긋난 {n}픽셀을 모양대로 채우기</button>
      {p.fillAll ? <button type="button" className="ws-btn ep-wide" disabled={p.busy} onClick={p.onFillAll}>막힌 조각 모두 모양대로 채우기 ({p.fillAll})</button> : null}
      <button type="button" className="ws-btn ep-wide" disabled={p.busy} onClick={p.onPaintMode}>픽셀로 고치기</button>
      <span className="tm-dim">픽셀로 고치기 → 이 조각을 여기서 칠함 · 고친 뒤 다시 검사</span>
    </>}
  </div>
}
