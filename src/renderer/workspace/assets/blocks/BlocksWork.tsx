/**
 * W82 I5 덩어리 나누기 (판 BlockFlow · BlockPaint · BlockShapes · BlockCheck · BlockAsk · BlockAI · BlockDirs).
 * 「몸과 동작」의 첫 탭: 사람이 픽셀 손질 그림을 머리 · 몸통 · 팔 · 다리 덩어리로 칠하거나 도형으로 나누고(덩어리 확인으로
 * 빈 곳 0까지), AI가 그 안에서 관절과 부위를 정한 후보를 보고 받는다. 받은 뒤에는 관절 탭(I6)이 이어 받는다.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { checkBlocks, fillBlocks, type BlockCheck, type BlockDirection, type BlockShape, type BlockSheet, type BlockView } from '../../../../shared/blocks'
import type { PoseRecutAsk, PoseRecutDecision } from '../../../../shared/characterTasks'
import { DIRECTION_WORDS, type Direction } from '../../../../shared/rig'
import { RUN_TOOL_LABELS } from '../../../../shared/runs'
import { IconButton } from '../../../common/IconButton'
import { useRunChoice } from '../../../common/RunChoice'
import { useAssetRuns } from '../../../common/TopBar'
import { recutWords } from '../../../stage/tasks/PoseTask'
import type { WorkspaceCheck, WorkspaceCommand, WorkspaceTaskGroup } from '../../contract'
import { assetViewOf } from '../../place'
import { WorkspaceFrame } from '../../WorkspaceFrame'
import { ToolGroup, ToolSep, type WorkspaceTool } from '../../WorkspaceTools'
import {
  addItem, blockColor, brushCells, connectedCells, diffSheet, duplicateShape, emptyPatch, lineCells, moveItem, moveShape, newShapeId, paintCells, putShape,
  removeShape, resizeShape, rotateShape, shapeAt, shapeFromDrag, type SheetPatch
} from './blockEdit'
import { BlocksCanvas, type BlockTool, type CanvasHandlers, type CanvasRef, type Pixel } from './BlocksCanvas'
import { editBlocks, redoBlocks, undoBlocks, useBlocks } from './useBlocks'
import './blocks.css'

/** Which 단계 탭 is 지금: 덩어리 while painting, 관절·부위 while the request runs and its candidate is shown. */
export type BlocksStage = 'blocks' | 'joints'

const SHAPE_WORDS: Record<BlockShape['kind'], string> = { rect: '사각형', circle: '원', capsule: '원통' }
const STATE_WORDS: Record<BlockDirection['state'], string> = {
  base: '기준', waiting: '옮기기 전', transferred: '옮김 · 확인 전', edited: '직접 고침', stale: '기준 바뀜 · 확인 필요', mirror: '뒤집음'
}
const RUNNING_WHY = '요청 중에는 고칠 수 없음'
const CANDIDATE_WHY = '후보를 받거나 「덩어리 고치기」 먼저'
/**
 * One undo step: the change it made, the change that takes it back, its number on the save line while it is live and,
 * once undone, the time it was undone (2차 리뷰 4: undo and redo leave what a later edit covered).
 */
type Step = { forward: SheetPatch; back: SheetPatch; seq: number; undoneAt: number }
const LOADING = '불러오는 중'

const elapsed = (from: string | null, now: number): string => {
  if (!from) return '0:00'
  const s = Math.max(0, Math.floor((now - Date.parse(from)) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function BlocksWork({ root, assetId, onLibrary, tasks, onAccepted, send }: {
  root: string
  assetId: string
  onLibrary: () => void
  /** The 단계 탭 with `current` as 지금 (the character's own tabs and menus). */
  tasks: (current: BlocksStage) => WorkspaceTaskGroup[]
  /** 받기 끝: the pose work copies changed; the character reads its tasks again and goes on to 관절. */
  onAccepted: () => void
  /** 리뷰 9: the 「보내기」 box opened from the tabs, shown beside the blocks with its own next action. */
  send?: { side: ReactNode; next: WorkspaceCommand } | null
}): React.JSX.Element {
  const [note, setNoteText] = useState<string | null>(null)
  const [assetName, setAssetName] = useState('')
  useEffect(() => {
    let live = true
    void window.aixel.currentLibrary().then((r) => {
      if (live && r.ok) setAssetName(r.library.assets.find((a) => a.assetId === assetId)?.name ?? '')
    }, () => undefined)
    return () => { live = false }
  }, [assetId])
  const setNote = useCallback((text: string) => setNoteText(text), [])
  const runs = useAssetRuns(root, assetId)
  const data = useBlocks(root, assetId, runs)
  const runChoice = useRunChoice()
  const { view } = data
  const [dir, setDir] = useState<Direction | null>(null)
  // 리뷰 4: a candidate belongs to the direction it was asked from; the screen stays there until it is taken or put away.
  const shown = view?.candidate?.direction ?? dir
  const d = view ? view.directions.find((x) => x.direction === shown) ?? view.directions[0] : null
  const direction = d?.direction ?? null

  // ── 도구와 보기 ──
  const [tool, setTool] = useState<BlockTool>('brush')
  const [brush, setBrush] = useState(2)
  const [colors, setColors] = useState(true)
  const [opacity, setOpacity] = useState(60)
  const [only, setOnly] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [shapeId, setShapeId] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [pointer, setPointer] = useState<Pixel | null>(null)
  const canvas = useRef<CanvasRef>(null)
  /** 덩어리 확인: the check is shown until the next change (「검사 전」 again). */
  const [checked, setChecked] = useState(false)
  const [emptyAt, setEmptyAt] = useState(0)
  const [adding, setAdding] = useState<{ name: string; parent: string } | null>(null)
  const [overwrite, setOverwrite] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [candidateView, setCandidateView] = useState<'joints' | 'parts'>('joints')
  const [recut, setRecut] = useState<PoseRecutAsk | null>(null)
  /** The run this screen asked for (or found on opening): its failure is said after the view forgets it. */
  const [asked, setAsked] = useState<{ runId: string; kind: 'request' | 'transfer' } | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // A change while dragging is shown only; the release puts the sheet before it on the undo list and saves.
  const [live, setLive] = useState<BlockSheet | null>(null)
  const [preview, setPreview] = useState<BlockShape | null>(null)
  // 리뷰 5: an undo step is the change it made, undone on the newest sheet, so another direction's later change stays.
  const history = useRef(new Map<Direction, { undo: Step[]; redo: Step[] }>())
  const [, setHistoryTick] = useState(0)
  const stacks = (key: Direction): { undo: Step[]; redo: Step[] } => {
    const found = history.current.get(key)
    if (found) return found
    const made = { undo: [], redo: [] }
    history.current.set(key, made)
    return made
  }

  const saved = direction ? data.sheetOf(direction) : null
  const sheet = live ?? saved
  const ink = useMemo(() => new Set(d?.ink ?? []), [d])
  const check: BlockCheck | null = useMemo(() => d && sheet ? checkBlocks(sheet, d.width, d.height, d.ink) : null, [d, sheet])
  const pickedBlock = sheet?.items.find((i) => i.id === selected) ?? sheet?.items[0] ?? null
  useEffect(() => { if (sheet && !sheet.items.some((i) => i.id === selected)) setSelected(sheet.items[0]?.id ?? null) }, [sheet, selected])
  useEffect(() => { setChecked(false); setShapeId(null); setLive(null) }, [direction])

  const run = data.run
  const candidate = view?.candidate ?? null
  const running = !!view?.runId && !candidate && (!run || run.state === 'queued' || run.state === 'running')
  useEffect(() => { if (view?.runId && view.runId !== asked?.runId) setAsked({ runId: view.runId, kind: 'request' }) }, [view?.runId])
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])
  const askedRun = asked ? runs.find((r) => r.runId === asked.runId) ?? null : null
  const failed = askedRun && (askedRun.state === 'failed' || askedRun.state === 'canceled') && !running && !candidate ? askedRun : null
  // The view says nothing of a run that stopped: its runs list does; open again once it ends.
  useEffect(() => { if (askedRun && (askedRun.state === 'failed' || askedRun.state === 'canceled' || askedRun.state === 'done')) void data.reopen() }, [askedRun?.state])

  // 2차 리뷰 (나): until this screen's reading answers, the sheet shown may be old; the picture takes no edit.
  const editWhy = !data.ready ? LOADING : running ? RUNNING_WHY : candidate ? CANDIDATE_WHY : busy
  // A save refused after its edit (maybe after the screen was left and opened again) is said here once.
  useEffect(() => {
    const refused = data.takeNote()
    if (refused) setNote(refused)
  })
  const listWhy = editWhy ?? (d && view && d.direction !== view.base ? '기준 방향에서 목록을 고침' : null)

  const commit = (before: BlockSheet, after: BlockSheet): void => {
    if (!direction || before === after) return
    const forward = diffSheet(before, after)
    // 리뷰 8: picking a shape without moving it changes nothing: no undo step, no 「검사 전」.
    if (emptyPatch(forward)) return
    const seq = editBlocks(root, assetId, direction, forward)
    if (seq === null) return
    const s = stacks(direction)
    s.undo.push({ forward, back: diffSheet(after, before), seq, undoneAt: 0 })
    s.redo = []
    setHistoryTick((n) => n + 1)
    setChecked(false)
  }
  const step = (back: boolean): void => {
    if (!direction || !sheet || editWhy) return
    const s = stacks(direction)
    const taken = (back ? s.undo : s.redo).pop()
    if (!taken) return
    if (back) s.redo.push({ ...taken, undoneAt: undoBlocks(root, assetId, direction, taken.back, taken.seq) })
    else {
      const seq = redoBlocks(root, assetId, direction, taken.forward, taken.undoneAt)
      // Covered everywhere since: nothing to do again, and nothing left to take back.
      if (seq !== null) s.undo.push({ ...taken, seq })
    }
    setHistoryTick((n) => n + 1)
    setChecked(false)
  }

  // ── 그림 위 조작 ──
  const strokeBefore = useRef<BlockSheet | null>(null)
  const handlers: CanvasHandlers = {
    stroke: (phase, from, to) => {
      if (!d || !sheet || !pickedBlock) return
      if (phase === 'start') strokeBefore.current = sheet
      const before = strokeBefore.current
      if (!before) return
      if (phase === 'end') {
        strokeBefore.current = null
        const after = live
        setLive(null)
        if (after) commit(before, after)
        return
      }
      const cells = lineCells(from, to).flatMap((c) => brushCells(c.x, c.y, brush, d.width, d.height, ink))
      setLive((cur) => paintCells(cur ?? before, cells, tool === 'eraser' ? null : pickedBlock.id))
    },
    fill: (at) => {
      if (!d || !sheet || !check || !pickedBlock) return
      const cells = connectedCells(at.y * d.width + at.x, check.owners, d.width, ink)
      commit(sheet, paintCells(sheet, cells, pickedBlock.id))
    },
    draw: (a, b, done) => {
      if (!sheet || !pickedBlock || (tool !== 'rect' && tool !== 'circle' && tool !== 'capsule')) return
      const shape = shapeFromDrag(preview?.id ?? newShapeId(sheet), pickedBlock.id, tool, a, b)
      if (!done) return setPreview(shape)
      setPreview(null)
      commit(sheet, putShape(sheet, shape))
      setShapeId(shape.id)
    },
    pick: (at) => {
      if (!sheet) return null
      const shape = shapeAt(sheet, at.x, at.y)
      setShapeId(shape?.id ?? null)
      if (shape) setSelected(shape.blockId)
      return shape
    },
    grab: (shape, handle, to, done) => {
      if (!sheet) return
      const base = saved ?? sheet
      const moved = handle.kind === 'corner' ? resizeShape(shape, handle.index, to)
        : handle.kind === 'rotate' ? rotateShape(shape, to)
          : moveShape(shape, Math.round(to.x - handle.from.x), Math.round(to.y - handle.from.y))
      const after = putShape(base, moved)
      if (!done) return setLive(after)
      setLive(null)
      commit(base, after)
    }
  }

  // ── 목록 ──
  const reorder = (stepBy: -1 | 1): void => {
    if (!sheet || !pickedBlock) return
    commit(sheet, moveItem(sheet, pickedBlock.id, stepBy))
  }
  const addBlock = (): void => {
    if (!sheet || !adding?.name.trim()) return
    const made = addItem(sheet, adding.name, adding.parent)
    commit(sheet, made.sheet)
    setSelected(made.id)
    setAdding(null)
  }
  const shape = sheet?.paint.shapes.find((s) => s.id === shapeId) ?? null
  const dropShape = (): void => {
    if (!sheet || !shape || editWhy) return
    commit(sheet, removeShape(sheet, shape.id))
    setShapeId(null)
  }
  // 2차 리뷰 8: ⌘D while the request runs or a candidate waits makes nothing (no edit, no undo step).
  const copyShape = (): void => {
    if (!sheet || !shape || editWhy) return
    const made = duplicateShape(sheet, shape.id)
    if (!made) return
    commit(sheet, made.sheet)
    setShapeId(made.id)
  }

  // ── 확인 ──
  const empty = check?.empty ?? []
  const fillWhy = !check ? '읽는 중' : !empty.length ? '빈 곳 없음' : check.owners.every((o) => !o) ? '칠한 덩어리 없음' : editWhy
  const fillNearest = async (): Promise<void> => {
    if (!d || !sheet || fillWhy) return
    commit(sheet, fillBlocks(sheet, d.width, d.height, d.ink))
  }
  const showEmpty = (i: number): void => {
    if (!d || !empty.length) return
    const n = ((i % empty.length) + empty.length) % empty.length
    setEmptyAt(n)
    const c = empty[n]
    canvas.current?.show({ x: c % d.width, y: Math.floor(c / d.width) }, true)
  }

  // ── 요청 · 후보 · 받기 ──
  const choice = { ...runChoice.choice, effort: runChoice.choice.effort ?? 'medium' }
  const target = { root, assetId }
  const act = async (label: string, call: (hash: string) => Promise<{ ok: true; value: BlockView } | { ok: false; error: string }>): Promise<boolean> => {
    setBusy(label)
    try {
      const hash = await data.afterSaves()
      if (!hash) {
        setNote(data.takeNote() ?? `${label} 못 함 · 저장 못 함`)
        return false
      }
      const refused = data.apply(await call(hash))
      if (refused) setNote(`${label} 못 함 · ${refused}`)
      return !refused
    } finally {
      setBusy(null)
    }
  }
  const request = async (): Promise<void> => {
    if (!direction) return
    setNote('')
    let runId: string | null = null
    const ok = await act('관절·부위 요청', async (hash) => {
      const r = await window.aixelBlocks.request(target, { hash, direction, choice })
      if (r.ok) runId = r.value.runId
      return r
    })
    if (ok && runId) setAsked({ runId, kind: 'request' })
  }
  const transfer = async (force: boolean): Promise<void> => {
    if (!direction) return
    setOverwrite(false)
    let runId: string | null = null
    const ok = await act('옮기기', async (hash) => {
      const r = await window.aixelBlocks.transfer(target, { hash, direction, choice, overwrite: force })
      if (r.ok) runId = r.value.runId
      return r
    })
    if (ok && runId) setAsked({ runId, kind: 'transfer' })
  }
  const stop = async (): Promise<void> => {
    if (!view?.runId) return
    setBusy('그만두는 중')
    try {
      await window.aixelRuns.cancelRun(view.runId)
    } finally {
      setBusy(null)
    }
  }
  const discard = async (): Promise<boolean> => {
    if (!view?.runId) return false
    const runId = view.runId
    setRecut(null)
    return act('버리기', (hash) => window.aixelBlocks.discard(target, { hash, runId }))
  }
  const accept = async (decision?: PoseRecutDecision): Promise<void> => {
    if (!view?.runId || !candidate) return
    const runId = view.runId
    setNote('')
    let still = false
    const ok = await act('받기', async (hash) => {
      const r = await window.aixelBlocks.accept(target, { hash, runId, candidateHash: candidate.hash, decision })
      if (r.ok) still = !!r.value.candidate
      return r
    })
    if (!ok) return
    if (!still) {
      setRecut(null)
      setNote('관절·부위 받음')
      data.release()
      onAccepted()
      return
    }
    // 이전 편집을 옮길지 묻는 질문: 자세 작업의 다시 자르기 질문을 읽어 같은 후보에 답을 넣고 다시 받는다.
    const read = await window.aixelStages.readCharacterTasks(target)
    setRecut(read.ok ? read.view.pose?.recut ?? null : null)
    if (decision?.kind === 'cancel') setNote('받지 않음 · 이전 작업본 그대로')
  }

  // ── 키 ──
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined)
  keys.current = (e) => {
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); step(!e.shiftKey); return }
    if (mod && e.key.toLowerCase() === 'd' && shape) { e.preventDefault(); copyShape(); return }
    if (mod || e.altKey) return
    if ((e.key === 'Backspace' || e.key === 'Delete') && shape && !editWhy) { e.preventDefault(); dropShape(); return }
    const pick = toolList.find((x) => x.keyHint?.toLowerCase() === e.key.toLowerCase())
    if (pick && !pick.disabledWhy) { e.preventDefault(); pick.run() }
  }
  useEffect(() => {
    const on = (e: KeyboardEvent): void => keys.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])

  const toolOf = (id: BlockTool, icon: WorkspaceTool['icon'], label: string, key: string, why: string | null = editWhy): WorkspaceTool =>
    ({ id, icon, label, keyHint: key, pressed: tool === id, disabledWhy: why, run: () => { setTool(id); if (id !== 'move') setShapeId(null) } })
  const paintTools = [toolOf('brush', 'brush', '덩어리 칠하기 · 덮어 칠함', 'B'), toolOf('eraser', 'eraser', '덩어리 지우기 · 덩어리 없음으로', 'E'),
    toolOf('fill', 'fill', '덩어리 채우기 · 이어진 픽셀', 'G')]
  const shapeTools = [toolOf('rect', 'rect', '사각형 덩어리', 'M'), toolOf('circle', 'circle', '원 덩어리', 'C'), toolOf('capsule', 'capsule', '원통 덩어리', 'L')]
  const viewTools = [toolOf('move', 'move', '도형 옮기기 · 돌리기', 'V'), toolOf('hand', 'hand', '손', 'H', null)]
  const fitTool: WorkspaceTool = { id: 'fit', icon: 'fit', label: '전체 맞춰 보기', keyHint: '0', run: () => canvas.current?.fit() }
  const toolList = candidate || running ? [toolOf('hand', 'hand', '손', 'H', null), fitTool] : [...paintTools, ...shapeTools, ...viewTools]

  if (!view || !d || !sheet || !check) {
    return <main className="page"><p className="hint">{data.error ? `덩어리 읽기 실패 · ${data.error}` : '덩어리 읽는 중'}</p></main>
  }

  // ── 다음 행동과 상태 ──
  const isBase = d.direction === view.base
  const mirror = d.state === 'mirror'
  const stage: BlocksStage = (running && asked?.kind !== 'transfer') || candidate || recut ? 'joints' : 'blocks'
  const dirWords = (x: BlockDirection): string => x.state === 'mirror' && x.mirrorOf ? `뒤집음 · ${DIRECTION_WORDS[x.mirrorOf]}`
    : x.state === 'base' ? `기준 · ${x.check.empty.length || !x.ink.length ? '칠하는 중' : '칠함'}` : STATE_WORDS[x.state]
  const shapeMode = tool === 'rect' || tool === 'circle' || tool === 'capsule' || tool === 'move'
  const counts = (id: string): string => {
    if (running) return '요청 중'
    if (candidate) {
      const j = candidate.joints.filter((x) => x.blockId === id).length
      const p = candidate.parts.filter((x) => x.blockId === id).length
      return `관절 ${j} · 부위 ${p}`
    }
    if (shapeMode) {
      const mine = sheet.paint.shapes.filter((s) => s.blockId === id)
      if (!mine.length) return '도형 없음'
      const kinds = (['capsule', 'circle', 'rect'] as const).map((k) => [k, mine.filter((s) => s.kind === k).length] as const).filter(([, n]) => n)
      return kinds.map(([k, n]) => `${SHAPE_WORDS[k]} ${n}`).join(' · ')
    }
    return check.counts[id] ? `${check.counts[id]}픽셀` : '남음'
  }
  const overlapCount = check.overlaps.length
  const detachedCount = check.detached.reduce((n, x) => n + x.cells.length, 0)
  const candidateProblems = candidate ? candidate.outside.length + candidate.emptyParts.length + candidate.problems.length : 0
  const recutText = recut ? recutWords(recut) : null

  let state: string
  let next: WorkspaceCommand | null
  if (running) {
    const word = run?.state === 'queued' ? '대기 중' : `요청 중 · ${elapsed(run?.startedAt ?? null, now)}`
    state = asked?.kind === 'transfer' ? `옮기는 중 · ${elapsed(run?.startedAt ?? null, now)}` : word
    next = { id: 'stop', label: '그만두기', run: () => void stop(), disabledWhy: busy }
  } else if (candidate && recutText && recut) {
    state = `${recutText.title} · ${recutText.text}`
    // The way forward is the next action; 취소 (keep the work copy as it was) waits on the second line.
    const first = recutText.buttons.find((b) => b.kind !== 'cancel') ?? recutText.buttons[0]
    next = { id: `recut-${first.kind}`, label: first.label, run: () => void accept({ kind: first.kind, sourceHash: recut.sourceHash }), disabledWhy: busy }
  } else if (candidate) {
    state = busy ?? '후보 · 받기 전'
    next = { id: 'accept', label: '받기', run: () => void accept(),
      disabledWhy: busy ?? (candidateProblems ? '덩어리 밖 관절 · 빈 부위 · 문제를 먼저 고침' : null) }
  } else if (!data.ready) {
    state = LOADING
    next = { id: 'check', label: '덩어리 확인', run: () => undefined, disabledWhy: LOADING }
  } else if (!checked) {
    state = busy ?? (data.saving ? '저장 중' : d.state === 'stale' ? '기준 바뀜 · 확인 필요' : shapeMode ? `도형 ${sheet.paint.shapes.length} · 칠한 것과 합침` : `안 칠한 픽셀 ${empty.length}`)
    next = { id: 'check', label: '덩어리 확인', run: () => { setChecked(true); setEmptyAt(0) }, disabledWhy: !d.ink.length ? '빈 그림' : busy }
  } else if (empty.length) {
    state = `빈 곳 ${empty.length}픽셀`
    next = { id: 'empty', label: '빈 곳 보기', run: () => showEmpty(emptyAt + 1), disabledWhy: null }
  } else {
    state = busy ?? `빈 곳 0 · 겹침 ${overlapCount}`
    const why = mirror ? `${d.mirrorOf ? DIRECTION_WORDS[d.mirrorOf] : '원본'} 방향에서 요청` : !isBase && view.directions[0].check.empty.length ? '기준 방향의 빈 곳 먼저'
      : busy ?? runChoice.why ?? (data.saving ? '저장 중' : null)
    next = { id: 'request', label: failed && askedRun?.task.kind === 'blocks' ? '다시 요청' : '관절·부위 요청', run: () => void request(), disabledWhy: why }
  }
  if (failed && !running && !candidate) state = failed.state === 'canceled' ? '그만둠 · 덩어리 그대로' : `요청 실패 · ${failed.failure?.reason ?? '이유 없음'}`

  // ── 둘째 줄 ──
  const transferWhy = editWhy ?? (view.directions[0].check.empty.length ? '기준 방향의 빈 곳 먼저' : runChoice.why)
  let bar: React.ReactNode
  if (running) {
    bar = <>
      <button type="button" className="ws-btn bk-mode" disabled title={RUNNING_WHY}>관절</button>
      <button type="button" className="ws-btn bk-mode" disabled title={RUNNING_WHY}>부위</button>
    </>
  } else if (candidate) {
    bar = <>
      <button type="button" className="ws-btn bk-mode" aria-pressed={candidateView === 'joints'} onClick={() => setCandidateView('joints')}>관절</button>
      <button type="button" className="ws-btn bk-mode" aria-pressed={candidateView === 'parts'} onClick={() => setCandidateView('parts')}>부위</button>
      <span className="ws-tool-sep bk-sep" aria-hidden="true" />
      <label className="bk-opacity"><span>덩어리</span>
        <input type="range" min={0} max={100} value={opacity} aria-label="덩어리 투명도" aria-valuetext={`${opacity}%`} onChange={(e) => setOpacity(e.currentTarget.valueAsNumber)} />
        <span className="bk-num">{opacity}%</span></label>
      <span className="ws-tool-sep bk-sep" aria-hidden="true" />
      {recutText && recut ? recutText.buttons.filter((b) => b.kind !== next?.id.slice('recut-'.length)).map(({ kind, label }) => (
        <button key={kind} type="button" className="ws-btn" disabled={!!busy} onClick={() => void accept({ kind, sourceHash: recut.sourceHash })}>{label}</button>
      )) : <>
        <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void discard()}>버리기</button>
        <IconButton icon="wand" label="관절·부위 다시 요청" tip="below" disabledWhy={busy}
          onClick={() => void (async () => { if (await discard()) await request() })()} />
      </>}
    </>
  } else {
    bar = <>
      {tool === 'brush' || tool === 'eraser' ? (
        <select className="ws-input bk-brush" aria-label="붓 크기" value={brush} onChange={(e) => setBrush(Number(e.target.value))} disabled={!!editWhy}>
          {[1, 2, 3, 4, 6].map((n) => <option key={n} value={n}>붓 {n} px</option>)}
        </select>
      ) : <span className="bk-tool-name" aria-label="지금 도구">{shapeMode && tool !== 'move' ? SHAPE_WORDS[tool as BlockShape['kind']] : toolName(tool)}</span>}
      <IconButton icon="blocks" label="덩어리 색 보기" tip="below" toggle={colors} onClick={() => setColors(!colors)} />
      <label className="bk-opacity"><span>투명도</span>
        <input type="range" min={0} max={100} value={opacity} aria-label="덩어리 투명도" aria-valuetext={`${opacity}%`} onChange={(e) => setOpacity(e.currentTarget.valueAsNumber)} />
        <span className="bk-num">{opacity}%</span></label>
      <IconButton icon="eye_off" label="고른 덩어리만 보기" tip="below" toggle={only} onClick={() => setOnly(!only)} />
      {checked && empty.length ? <IconButton icon="zoom_in" label="빈 곳으로 확대" tip="below" onClick={() => showEmpty(emptyAt)} /> : null}
      {d.state === 'stale' || (d.state === 'transferred' && d.touched) ? (
        <button type="button" className="ws-btn" disabled={!!transferWhy} title={transferWhy ?? undefined} onClick={() => setOverwrite(true)}>다시 옮기기</button>
      ) : d.state === 'waiting' ? (
        <button type="button" className="ws-btn" disabled={!!transferWhy} title={transferWhy ?? undefined} onClick={() => void transfer(false)}>이 방향에 옮기기</button>
      ) : null}
    </>
  }

  // ── 오른쪽 ──
  const pickedIndex = pickedBlock ? sheet.items.findIndex((i) => i.id === pickedBlock.id) : -1
  const firstOverlap = check.overlaps[0]
  const owner = firstOverlap ? sheet.items.find((i) => i.id === firstOverlap.ids[0])?.name : null
  const list = (
    <section className="bk-side" aria-label="덩어리">
      <div className="bk-side-title">덩어리</div>
      <div className="bk-rows" role="group" aria-label="덩어리 목록">
        {sheet.items.map((item) => (
          <button key={item.id} type="button" className="bk-row" aria-pressed={item.id === pickedBlock?.id}
            title={item.parent ? `붙는 덩어리 · ${sheet.items.find((i) => i.id === item.parent)?.name ?? ''}` : undefined}
            onClick={() => setSelected(item.id)}>
            <span className="bk-swatch" style={{ background: blockColor(item.id) }} aria-hidden="true" />
            <span className="bk-row-name">{item.name}</span>
            <span className={`bk-row-word${counts(item.id) === '남음' ? ' bk-left' : ''}`}>{counts(item.id)}</span>
          </button>
        ))}
      </div>
      {candidate ? (
        <div className="bk-sec bk-sec-grow">
          <div className="bk-line"><span>덩어리 밖 관절</span><b className={candidate.outside.length ? 'bk-bad' : 'bk-ok'}>{candidate.outside.length}</b></div>
          <div className="bk-line"><span>빈 부위</span><b className={candidate.emptyParts.length ? 'bk-bad' : 'bk-ok'}>{candidate.emptyParts.length}</b></div>
          {candidate.problems.map((text, i) => <div key={i} className="bk-small bk-bad">{text}</div>)}
          <div className="bk-fill" />
          <button type="button" className="ws-btn bk-wide" disabled={!!busy} onClick={() => void discard()}>덩어리 고치기</button>
        </div>
      ) : running ? (
        <div className="bk-sec">
          <div className="bk-small">빈 곳 {empty.length} · 겹침 {overlapCount}</div>
          <div className="bk-small">실패해도 칠한 덩어리는 그대로</div>
        </div>
      ) : <>
        <div className="bk-order">
          <IconButton icon="up" label={`${pickedBlock?.name ?? ''} 목록에서 위로 · 겹친 곳을 가짐`} tip="below" disabledWhy={listWhy ?? (pickedIndex <= 0 ? '맨 위' : null)} onClick={() => reorder(-1)} />
          <IconButton icon="down" label={`${pickedBlock?.name ?? ''} 목록에서 아래로`} tip="below" disabledWhy={listWhy ?? (pickedIndex >= sheet.items.length - 1 ? '맨 아래' : null)} onClick={() => reorder(1)} />
          <span className="bk-small">순서 {pickedIndex + 1} / {sheet.items.length}</span>
        </div>
        <button type="button" className="ws-btn ws-btn-quiet bk-wide bk-add" disabled={!!listWhy} title={listWhy ?? '덩어리 더하기 · 무기, 꼬리, 망토'}
          aria-expanded={!!adding} onClick={() => setAdding(adding ? null : { name: '', parent: pickedBlock?.id ?? sheet.items[0].id })}>
          <span aria-hidden="true">＋</span> 덩어리 더하기
        </button>
        {shape ? (
          <div className="bk-sec">
            <div className="bk-sec-title">고른 도형</div>
            <div className="bk-small">{SHAPE_WORDS[shape.kind]} · {sheet.items.find((i) => i.id === shape.blockId)?.name} · {Math.round(shape.angle)}°</div>
            <div className="bk-order">
              <IconButton icon="dup" label="도형 복제" keyHint="⌘D" tip="below" disabledWhy={editWhy} onClick={copyShape} />
              <IconButton icon="trash" label="도형 지우기" keyHint="⌫" tip="below" disabledWhy={editWhy} onClick={dropShape} />
            </div>
          </div>
        ) : null}
        {checked ? (
          <div className="bk-sec">
            <div className="bk-line">{empty.length ? <span><b className="bk-bad">막힘</b> 빈 곳 {empty.length}픽셀</span> : <span>빈 곳 <b className="bk-ok">0</b></span>}</div>
            {empty.length ? <>
              <div className="bk-order">
                <IconButton icon="chev_l" label="앞 빈 곳" tip="below" onClick={() => showEmpty(emptyAt - 1)} />
                <IconButton icon="chev_r" label="다음 빈 곳" tip="below" onClick={() => showEmpty(emptyAt + 1)} />
                <span className="bk-small">{emptyAt + 1} / {empty.length}</span>
              </div>
              <button type="button" className="ws-btn bk-wide" disabled={!!fillWhy} title={fillWhy ?? undefined} onClick={() => void fillNearest()}>가까운 덩어리로 채우기</button>
            </> : null}
            {overlapCount ? <>
              <div className="bk-line"><span><b className="bk-warn">알림</b> 겹침 {overlapCount}픽셀</span></div>
              <div className="bk-small">목록 위 {owner} 덩어리가 가짐</div>
            </> : null}
            {detachedCount ? <div className="bk-line"><span><b className="bk-warn">알림</b> 떨어짐 {detachedCount}픽셀</span></div> : null}
          </div>
        ) : null}
      </>}
    </section>
  )

  // ── 상태줄 검사 목록 ──
  const where = (cells: number[]): WorkspaceCheck['spot'] => ({ cells: cells.slice(0, 200).map((c) => ({ x: c % d.width, y: Math.floor(c / d.width) })) })
  const checks: WorkspaceCheck[] = checked ? [
    ...(empty.length ? [{ id: 'empty', level: 'block' as const, label: '빈 곳', where: `${empty.length}픽셀`, spot: where(empty) }] : []),
    ...(overlapCount ? [{ id: 'overlap', level: 'warn' as const, label: `겹침 · 목록 위 ${owner} 덩어리가 가짐`, where: `${overlapCount}픽셀`, spot: where(check.overlaps.map((o) => o.cell)) }] : []),
    ...check.detached.map((x, i) => ({ id: `detached-${i}`, level: 'warn' as const, label: `떨어짐 · ${sheet.items.find((it) => it.id === x.id)?.name ?? ''}`,
      where: `${x.cells.length}픽셀`, spot: where(x.cells) }))
  ] : []

  const s = stacks(d.direction)
  const runWords = run ? [`실행 ${run.number}`, run.worker.type === 'cli' ? RUN_TOOL_LABELS[run.worker.choice.tool] : null].filter(Boolean).join(' · ') : null
  const lastZoom = assetViewOf(root, assetId, d.width, d.height)?.zoom ?? null

  return (
    <WorkspaceFrame
      root={root}
      crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: assetName }]}
      crumbMenus={view.directions.length > 1 ? [{
        id: 'dir', label: DIRECTION_WORDS[d.direction], menuLabel: '방향',
        disabledWhy: running ? RUNNING_WHY : candidate ? CANDIDATE_WHY : null,
        items: view.directions.map((x) => ({ id: x.direction, label: `${DIRECTION_WORDS[x.direction]} · ${dirWords(x)}`, on: x.direction === d.direction, run: () => setDir(x.direction) }))
      }] : undefined}
      tasks={tasks(stage)}
      bar={bar}
      state={state}
      next={send ? send.next : next}
      side={send?.side}
      tools={<>
        {candidate || running ? <ToolGroup tools={toolList} /> : <>
          <ToolGroup tools={paintTools} /><ToolSep /><ToolGroup tools={shapeTools} /><ToolSep /><ToolGroup tools={viewTools} />
        </>}
      </>}
      canvas={<>
        <BlocksCanvas ref={canvas} width={d.width} height={d.height} pictureUrl={d.pictureUrl} sheet={sheet} check={check}
          colors={colors || running} opacity={opacity} only={only && pickedBlock ? pickedBlock.id : null}
          marks={checked && !candidate && !running} focus={checked ? empty[emptyAt] ?? null : null}
          showShapes={shapeMode && !candidate && !running} selectedShape={shapeId} preview={preview} tool={tool} editable={!editWhy} brush={brush}
          candidate={candidate} candidateView={candidateView} startZoom={lastZoom} onZoom={setZoom} onPointer={setPointer} handlers={handlers} />
        {running ? <span className="bk-flag">관절 · 부위 {asked?.kind === 'transfer' ? '옮기는 중' : '요청 중'} · {elapsed(run?.startedAt ?? null, now)}</span>
          : candidate ? <span className="bk-flag">후보 · 관절 {candidate.joints.length} · 부위 {candidate.parts.length}</span> : null}
        {adding ? (
          <div className="bk-pop" role="dialog" aria-label="덩어리 더하기">
            <div className="bk-sec-title">덩어리 더하기</div>
            <label className="bk-field"><span>이름</span>
              <input className="ws-input" aria-label="덩어리 이름" value={adding.name} autoFocus placeholder="무기"
                onChange={(e) => setAdding({ ...adding, name: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') addBlock(); if (e.key === 'Escape') setAdding(null) }} />
            </label>
            <label className="bk-field"><span>붙는 덩어리</span>
              <select className="ws-input" aria-label="붙는 덩어리" value={adding.parent} onChange={(e) => setAdding({ ...adding, parent: e.target.value })}>
                {sheet.items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select>
            </label>
            <div className="bk-pop-foot">
              <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setAdding(null)}>그만두기</button>
              <button type="button" className="ws-btn" disabled={!adding.name.trim()} onClick={addBlock}>더하기</button>
            </div>
          </div>
        ) : null}
        {overwrite ? (
          <div className="bk-pop" role="dialog" aria-label="다시 옮기기">
            <div className="bk-sec-title">고친 곳을 덮어씁니다</div>
            <div className="bk-small">{DIRECTION_WORDS[d.direction]}에 직접 칠한 덩어리를 기준 방향에서 다시 옮긴 것으로 바꿈</div>
            <div className="bk-pop-foot">
              <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setOverwrite(false)}>그만두기</button>
              <button type="button" className="ws-btn" onClick={() => void transfer(true)}>덮어쓰고 옮기기</button>
            </div>
          </div>
        ) : null}
      </>}
      palette={list}
      right={candidate ? 'wide' : 'list'}
      checks={checks}
      checked={checked}
      onCheck={(c) => {
        const cell = c.spot?.cells?.[0]
        if (cell) canvas.current?.show(cell, true)
      }}
      checkActions={checked && empty.length ? [{ id: 'fill', label: '가까운 덩어리로 채우기', run: () => void fillNearest(), disabledWhy: fillWhy }] : undefined}
      undo={{ id: 'undo', label: '되돌리기', key: '⌘Z', run: () => step(true), disabledWhy: editWhy ?? (s.undo.length ? null : '되돌릴 것 없음') }}
      redo={{ id: 'redo', label: '다시 하기', key: '⇧⌘Z', run: () => step(false), disabledWhy: editWhy ?? (s.redo.length ? null : '다시 할 것 없음') }}
      editMenu={[
        { id: 'undo', label: '되돌리기', key: '⌘Z', run: () => step(true), disabledWhy: editWhy ?? (s.undo.length ? null : '되돌릴 것 없음') },
        { id: 'redo', label: '다시 하기', key: '⇧⌘Z', run: () => step(false), disabledWhy: editWhy ?? (s.redo.length ? null : '다시 할 것 없음') },
        { id: 'dup', label: '도형 복제', key: '⌘D', run: copyShape, disabledWhy: editWhy ?? (shape ? null : '고른 도형 없음') },
        { id: 'drop', label: '도형 지우기', key: '⌫', run: dropShape, disabledWhy: editWhy ?? (shape ? null : '고른 도형 없음') }
      ]}
      viewMenu={[
        { id: 'zoom-in', label: '확대', key: '+', run: () => canvas.current?.zoomBy(1) },
        { id: 'zoom-out', label: '축소', key: '-', run: () => canvas.current?.zoomBy(-1) },
        { id: 'fit', label: '전체 맞춰 보기', key: '0', run: () => canvas.current?.fit() },
        { id: 'colors', label: '덩어리 색 보기', on: colors, run: () => setColors(!colors) }
      ]}
      note={note || (candidate || running ? runWords : toolNote(tool))}
      info={[`${d.width} × ${d.height} px`, `${zoom}배`, pointer ? `픽셀 ${pointer.x}, ${pointer.y}` : null].filter(Boolean).join(' · ')}
    />
  )
}

/** 둘째 줄 첫 자리(96): 붓 크기, 아니면 지금 도구 이름. The slot keeps its width so nothing after it moves. */
function toolName(tool: BlockTool): string {
  return tool === 'fill' ? '채우기' : tool === 'move' ? '옮기기' : tool === 'hand' ? '손' : ''
}

function toolNote(tool: BlockTool): string {
  switch (tool) {
    case 'brush': return '덩어리 칠하기 B'
    case 'eraser': return '덩어리 지우기 E'
    case 'fill': return '덩어리 채우기 G'
    case 'rect': case 'circle': case 'capsule': return `${SHAPE_WORDS[tool]} 덩어리 · 끌어서 그림`
    case 'move': return '도형 옮기기 V · 모서리로 크기, 위 손잡이로 돌림'
    case 'hand': return '손 H'
  }
}
