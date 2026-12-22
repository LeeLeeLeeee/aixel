import { ownsEditingKeys } from '../../../common/ownsEditingKeys'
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
import { MANNEQUIN_STAGE } from '../../../../shared/mannequin'
import { usualTime } from '../../runWaitWords'
import { RunButton, useRunChoice } from '../../../common/RunChoice'
import { useAssetRuns } from '../../../common/TopBar'
import { recutWords } from '../../../stage/tasks/PoseTask'
import type { WorkspaceCheck, WorkspaceCommand, CharacterNavigation, WorkspaceCrumbMenu } from '../../contract'
import type { CanvasAt } from '../types'
import { assetViewOf } from '../../place'
import { WorkspaceFrame } from '../../WorkspaceFrame'
import { ToolGroup, ToolSep, type WorkspaceTool } from '../../WorkspaceTools'
import {
  addItem, blockColor, brushCells, connectedCells, diffSheet, duplicateShape, lineCells, moveItem, moveShape, newShapeId, paintCells, putShape,
  removeShape, resizeShape, rotateShape, shapeAt, shapeFromDrag
} from './blockEdit'
import { BlocksCanvas, type BlockTool, type CanvasHandlers, type CanvasRef, type Pixel } from './BlocksCanvas'
import { editBlocks, stepBlocks, useBlocks } from './useBlocks'
import './blocks.css'

/** Which 단계 탭 is 지금: 덩어리 while painting, 관절·부위 while the request runs and its candidate is shown. */
export type BlocksStage = 'blocks' | 'joints'

const SHAPE_WORDS: Record<BlockShape['kind'], string> = { rect: '사각형', circle: '원', capsule: '원통' }
const STATE_WORDS: Record<BlockDirection['state'], string> = {
  base: '기준', waiting: '옮기기 전', transferred: '옮김 · 확인 전', edited: '직접 고침', stale: '기준 바뀜 · 확인 필요', mirror: '뒤집음'
}
const BRUSH_SIZES = [1, 2, 3, 4, 6]
const RUNNING_WHY = '요청 중에는 고칠 수 없음'
const CANDIDATE_WHY = '후보를 받거나 「덩어리 고치기」 먼저'
const OUTSIDE_JOINTS = '덩어리 밖 관절'
const EMPTY_PARTS = '빈 부위'
const LOADING = '불러오는 중'

const elapsed = (from: string | null, now: number): string => {
  if (!from) return '0:00'
  const s = Math.max(0, Math.floor((now - Date.parse(from)) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** What follows a fitted 모형: painting 덩어리 comes before these while it goes on. */
const MODEL_NEXT = ['joints', 'confirm-model', 'stand', 'directions', 'motion', 'new']

export function BlocksWork({ root, assetId, onLibrary, tasks, onAccepted, send, hint, model }: {
  hint?: string
  root: string
  assetId: string
  onLibrary: () => void
  /** The 단계 탭 with `current` as 지금 (the character's own tabs and menus). */
  tasks: (current: BlocksStage) => CharacterNavigation
  /** 받기 끝: the pose work copies changed; the character reads its tasks again and goes on to 관절. */
  onAccepted: (recut: boolean) => void
  /** 리뷰 9: the 「보내기」 box opened from the tabs, shown beside the blocks with its own next action. */
  send?: { side: ReactNode; next: WorkspaceCommand } | null
  model?: {
    methods: ReactNode
    menu: WorkspaceCommand[]
    next: WorkspaceCommand | null
    secondary?: NonNullable<CharacterNavigation['todo']>['secondary']
    state: string | null
    bar: ReactNode
    dialog: ReactNode
    overlay?: (at: CanvasAt) => ReactNode
    /** W132: the 모형 as it is fitted now, over the picture. */
    fitted?: (at: CanvasAt) => ReactNode
    picture?: string | null
  }
}): React.JSX.Element {
  const [note, setNoteText] = useState<string | null>(hint ?? null)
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
  const runChoice = useRunChoice('none', null, { root, assetId })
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
  const [basisOpacity, setBasisOpacity] = useState(100)
  const [showModel, setShowModel] = useState(false)
  const [only, setOnly] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [shapeId, setShapeId] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [pointer, setPointer] = useState<Pixel | null>(null)
  const canvas = useRef<CanvasRef>(null)
  /** 덩어리 확인: the check is shown until the next change (「검사 전」 again). */
  const [paintingBlocks, setPaintingBlocks] = useState(false)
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

  // Show the drag live and record one edit on release.
  const [live, setLive] = useState<BlockSheet | null>(null)
  const [preview, setPreview] = useState<BlockShape | null>(null)
  const saved = direction ? data.sheetOf(direction) : null
  const sheet = live ?? saved
  const ink = useMemo(() => new Set(d?.ink ?? []), [d])
  const check: BlockCheck | null = useMemo(() => d && sheet ? checkBlocks(sheet, d.width, d.height, d.ink) : null, [d, sheet])
  const pickedBlock = sheet?.items.find((i) => i.id === selected) ?? sheet?.items[0] ?? null
  useEffect(() => { if (sheet && !sheet.items.some((i) => i.id === selected)) setSelected(sheet.items[0]?.id ?? null) }, [sheet, selected])
  useEffect(() => { setChecked(false); setShapeId(null); setLive(null) }, [direction])

  const run = data.run
  const transferring = run?.task.kind === 'blocks' ? !!run.task.transfer : asked?.kind === 'transfer'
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
  const editWhy = !data.ready ? LOADING : running ? RUNNING_WHY : candidate ? CANDIDATE_WHY
    : data.conflict ? '이전 편집 먼저 확인' : busy ?? (data.acting ? LOADING : null)
  const listWhy = editWhy ?? (d && view && d.direction !== view.base ? '기준 방향에서 목록을 고침' : null)

  const commit = (before: BlockSheet, after: BlockSheet): void => {
    if (!direction || before === after || editWhy) return
    if (editBlocks(root, assetId, direction, diffSheet(before, after))) setChecked(false)
  }
  const step = (back: boolean): void => {
    if (!direction || live || editWhy) return
    if (stepBlocks(root, assetId, direction, back)) setChecked(false)
    else if (data.canStep(direction, back)) setNote(back ? '추가한 덩어리의 칠과 도형 먼저 지우기' : '덩어리 목록 먼저 복원')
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
      const refused = await data.act(call)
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
      onAccepted(decision?.kind === 'fresh')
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
    if (e.defaultPrevented || ownsEditingKeys(e.target) || e.target instanceof HTMLInputElement) return
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); step(!e.shiftKey); return }
    if (mod && e.key.toLowerCase() === 'd' && shape && !editWhy) { e.preventDefault(); copyShape(); return }
    if (mod || e.altKey) return
    if ((e.key === 'Backspace' || e.key === 'Delete') && shape && !editWhy) { e.preventDefault(); dropShape(); return }
    if (model && !editWhy && (e.key === '[' || e.key === ']')) {
      e.preventDefault()
      setBrush(BRUSH_SIZES[Math.min(BRUSH_SIZES.length - 1, Math.max(0, BRUSH_SIZES.indexOf(brush) + (e.key === '[' ? -1 : 1)))])
      return
    }
    if (model && sheet && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const at = sheet.items.findIndex((item) => item.id === pickedBlock?.id)
      setSelected(sheet.items[at + (e.key === 'ArrowUp' ? -1 : 1)]?.id ?? pickedBlock?.id ?? null)
      return
    }
    const pick = toolList.find((x) => x.keyHint?.toLowerCase() === e.key.toLowerCase())
    if (pick && !pick.disabledWhy) { e.preventDefault(); pick.run() }
  }
  useEffect(() => {
    const on = (e: KeyboardEvent): void => keys.current(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])

  const toolOf = (id: BlockTool, icon: WorkspaceTool['icon'], label: string, key: string, why: string | null = editWhy): WorkspaceTool =>
    ({ id, icon, label, keyHint: key, pressed: tool === id, disabledWhy: why, run: () => { setTool(id); if (id !== 'hand') setPaintingBlocks(true); if (id !== 'move') setShapeId(null) } })
  const paintTools = [toolOf('brush', 'brush', '덩어리 칠하기 · 덮어 칠함', 'B'), toolOf('eraser', 'eraser', '덩어리 지우기 · 덩어리 없음으로', 'E'),
    toolOf('fill', 'fill', '덩어리 채우기 · 이어진 픽셀', 'G')]
  const shapeTools = [toolOf('rect', 'rect', '사각형 덩어리', 'M'), toolOf('circle', 'circle', '원 덩어리', 'C'), toolOf('capsule', 'capsule', '원통 덩어리', 'L')]
  const viewTools = [toolOf('move', 'move', '도형 옮기기 · 돌리기', 'V'), toolOf('hand', 'hand', '손', 'H', null)]
  const fitTool: WorkspaceTool = { id: 'fit', icon: 'fit', label: '전체 맞춰 보기', keyHint: '0', run: () => canvas.current?.fit() }
  const toolList = candidate || running ? [toolOf('hand', 'hand', '손', 'H', null), fitTool] : [...paintTools, ...shapeTools, ...viewTools]

  if (!data.ready || !view || !d || !sheet || !check) {
    return <main className="page">
      <p className="hint">{data.error ? `덩어리 읽기 실패 · ${data.error}` : '덩어리 읽는 중'}</p>
      {data.error && <button className="ws-btn" onClick={() => void data.retry()}>다시 시도</button>}
      <button className="ws-btn" onClick={onLibrary}>라이브러리</button>
    </main>
  }

  // ── 다음 행동과 상태 ──
  const isBase = d.direction === view.base
  const mirror = d.state === 'mirror'
  const stage: BlocksStage = (running && !transferring) || candidate || recut ? 'joints' : 'blocks'
  const navigation = tasks(stage)
  const modelMode = stage === 'blocks' && !running ? model : undefined
  const modelOnly = !!modelMode?.picture && !paintingBlocks && !d.touched &&
    navigation.map?.some(step => step.id === 'blocks' && step.status === '끝')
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
    if (modelOnly) return ''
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
  const outsideCount = candidate?.outside.length ?? 0
  const emptyPartCount = candidate?.emptyParts.length ?? 0
  const outsideJoint = candidate?.joints.find((j) => j.id === candidate.outside[0])
  const candidateChecks: WorkspaceCheck[] = candidate ? [
    ...(outsideCount ? [{ id: 'candidate-outside', level: 'block' as const, label: `${OUTSIDE_JOINTS} ${outsideCount}`,
      where: '', spot: outsideJoint ? { cells: [outsideJoint.point] } : undefined }] : []),
    ...(emptyPartCount ? [{ id: 'candidate-empty-parts', level: 'block' as const, label: `${EMPTY_PARTS} ${emptyPartCount}`, where: '' }] : []),
    ...candidate.problems.map((label, i) => ({ id: `candidate-problem-${i}`, level: 'block' as const, label, where: '' }))
  ] : []
  const recutText = recut ? recutWords(recut) : null

  let state: string
  let next: WorkspaceCommand | null
  if (running) {
    const word = run?.state === 'queued' ? '대기 중' : `요청 중 · ${elapsed(run?.startedAt ?? null, now)}`
    state = transferring ? `옮기는 중 · ${elapsed(run?.startedAt ?? null, now)}` : word
    next = { id: 'stop', label: '그만두기', run: () => void stop(), disabledWhy: busy }
  } else if (candidate && recutText && recut) {
    state = `${recutText.title} · ${recutText.text}`
    // The way forward is the next action; 취소 (keep the work copy as it was) waits on the second line.
    const first = recutText.buttons.find((b) => b.kind !== 'cancel') ?? recutText.buttons[0]
    next = { id: `recut-${first.kind}`, label: first.label, run: () => void accept({ kind: first.kind, sourceHash: recut.sourceHash }), disabledWhy: busy }
  } else if (candidate) {
    state = busy ?? '후보 · 받기 전'
    next = { id: 'accept', label: '받기', run: () => void accept(),
      disabledWhy: busy ?? (candidateChecks.map((c) => c.label).join(' · ') || null) }
  } else if (data.conflict) {
    state = data.conflict.missing ? `덩어리가 지워짐 · 미저장 편집 ${data.conflict.count}개` : data.conflict.same
      ? `${data.conflict.list ? '목록' : '칠·도형'} 충돌 · 미저장 편집 ${data.conflict.count}개`
      : `그림 판이 바뀜 · 이전 편집 ${data.conflict.count}개`
    next = { id: 'retry-blocks', label: data.conflict.same ? '다시 적용' : '새 판에 얹기', run: () => { setChecked(false); void data.resolvePicture('apply') },
      disabledWhy: data.conflict.canApply ? busy : data.conflict.missing ? '칠할 덩어리가 지워졌습니다' : data.conflict.same ? '도형이나 목록을 안전하게 합칠 수 없습니다' : '새 판의 원본 방향이 다름' }
  } else if (data.saveError) {
    state = '덩어리 저장 실패 · ' + data.saveError
    next = { id: 'retry-blocks', label: '다시 시도', run: () => void data.retry(), disabledWhy: busy }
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
    next = { id: 'request', ai: runChoice, aiTask: 'blocks', label: failed && askedRun?.task.kind === 'blocks' ? '다시 요청' : '관절·부위 요청', run: () => void request(), disabledWhy: why }
  }
  if (modelMode && !empty.length && !running && !failed && !data.conflict && !data.saveError && !busy) {
    const complete = sheet.items.filter((item) => check.counts[item.id] > 0).length
    state = `덩어리 ${complete}/${sheet.items.length} · 빈 곳 0`
    if (next?.id === 'request') next = { ...next, label: '관절로',
      disabledWhy: complete < sheet.items.length ? '모든 덩어리를 먼저 칠하기' : next.disabledWhy }
  }
  const painting = paintingBlocks || d.touched
  let secondary: NonNullable<CharacterNavigation['todo']>['secondary'] =
    painting && modelMode?.next?.id === 'confirm-model' ? [modelMode.next] : undefined
  let modelOver = modelMode?.overlay
  if (modelMode?.next && !data.conflict && !data.saveError && !failed && (!MODEL_NEXT.includes(modelMode.next.id) || !painting)) {
    next = modelMode.next
    secondary = modelMode.secondary
    if (MODEL_NEXT.includes(next.id)) modelOver ??= modelMode.fitted
    state = modelMode.state ?? state
  }
  if (modelOnly && !modelMode?.state && !failed && !data.conflict && !data.saveError && !busy && !data.saving) state = '모형 확정'
  if (failed && !running && !candidate && !data.saveError) state = failed.state === 'canceled' ? '그만둠 · 덩어리 그대로' : `요청 실패 · ${failed.failure?.reason ?? '이유 없음'}`

  // ── 둘째 줄 ──
  const aiOptions = { pick: runChoice, className: 'ws-btn', usual: usualTime(runs, 'blocks', MANNEQUIN_STAGE), generations: 0 }
  const transferWhy = editWhy ?? data.saveError ?? (view.directions[0].check.empty.length ? '기준 방향의 빈 곳 먼저' : runChoice.why)
  const transferAgain = d.state === 'stale' || (d.state === 'transferred' && d.touched)
  const transferAvailable = transferAgain || d.state === 'waiting'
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
        <RunButton {...aiOptions} label="관절·부위 다시 요청" disabled={!!busy || !!runChoice.why}
          onClick={() => void (async () => { if (await discard()) await request() })()} />
      </>}
    </>
  } else if (data.conflict) {
    bar = <>
      <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void data.resolvePicture('discard')}>{data.conflict.same ? '최신으로 다시 열기' : '이전 편집 버리기'}</button>
      <span className="ws-bar-note">{DIRECTION_WORDS[data.conflict.direction]} · {data.conflict.missing
        ? '다시 열면 지워진 덩어리의 칠과 도형만 버립니다' : data.conflict.uncertain
        ? '첫 편집과 같은 값이 저장됨 · 다시 적용하면 다음 편집부터 이어갑니다 · 다시 열면 이 방향의 미저장 편집을 버립니다' : data.conflict.same
        ? (data.conflict.canApply ? '다시 적용하면 겹친 칸에 내 칠을 씁니다 · ' : '') + '다시 열면 이 방향의 미저장 편집을 버립니다' : data.conflict.canApply
        ? '칠은 새 판의 같은 위치에 남은 픽셀에만 적용' : '새 판의 원본 방향이 달라 얹을 수 없음'}</span>
    </>
  } else {
    bar = <>
      {tool === 'brush' || tool === 'eraser' ? (
        <select className="ws-input bk-brush" aria-label="붓 크기" value={brush} onChange={(e) => setBrush(Number(e.target.value))} disabled={!!editWhy}>
          {BRUSH_SIZES.map((n) => <option key={n} value={n}>붓 {n} px</option>)}
        </select>
      ) : <span className="bk-tool-name" aria-label="지금 도구">{shapeMode && tool !== 'move' ? SHAPE_WORDS[tool as BlockShape['kind']] : toolName(tool)}</span>}
      <IconButton icon="blocks" label="덩어리 색 보기" tip="below" toggle={colors} onClick={() => setColors(!colors)} />
      <label className="bk-opacity"><span>투명도</span>
        <input type="range" min={0} max={100} value={opacity} aria-label="덩어리 투명도" aria-valuetext={`${opacity}%`} onChange={(e) => setOpacity(e.currentTarget.valueAsNumber)} />
        <span className="bk-num">{opacity}%</span></label>
      <IconButton icon="eye_off" label="고른 덩어리만 보기" tip="below" toggle={only} onClick={() => setOnly(!only)} />
      {checked && empty.length ? <IconButton icon="zoom_in" label="빈 곳으로 확대" tip="below" onClick={() => showEmpty(emptyAt)} /> : null}
      {!modelMode && (transferAgain ? (
        <button type="button" className="ws-btn" disabled={!!transferWhy} title={transferWhy ?? undefined} onClick={() => setOverwrite(true)}>다시 옮기기</button>
      ) : d.state === 'waiting' ? (
        <RunButton {...aiOptions} label="이 방향에 옮기기" disabled={!!transferWhy} title={transferWhy ?? undefined} onClick={() => void transfer(false)} />
      ) : null)}
    </>
  }

  // ── 오른쪽 ──
  const pickedIndex = pickedBlock ? sheet.items.findIndex((i) => i.id === pickedBlock.id) : -1
  const orderButtons = <div className="bk-order">
      <IconButton icon="up" label={`${pickedBlock?.name ?? ''} 목록에서 위로 · 겹친 곳을 가짐`} tip="below" disabledWhy={listWhy ?? (pickedIndex <= 0 ? '맨 위' : null)} onClick={() => reorder(-1)} />
      <IconButton icon="down" label={`${pickedBlock?.name ?? ''} 목록에서 아래로`} tip="below" disabledWhy={listWhy ?? (pickedIndex >= sheet.items.length - 1 ? '맨 아래' : null)} onClick={() => reorder(1)} />
      <span className="bk-small">순서 {pickedIndex + 1} / {sheet.items.length}</span>
    </div>
  const firstOverlap = check.overlaps[0]
  const owner = firstOverlap ? sheet.items.find((i) => i.id === firstOverlap.ids[0])?.name : null
  const list = (
    <section className={model ? "bk-side bk-list-below" : "bk-side"} aria-label="덩어리">
      <div className="bk-side-title">덩어리</div>
      <div className="bk-rows" role="group" aria-label="덩어리 목록">
        {sheet.items.map((item) => (
          <button key={item.id} type="button" className="bk-row" aria-pressed={item.id === pickedBlock?.id}
            title={item.parent ? `붙는 덩어리 · ${sheet.items.find((i) => i.id === item.parent)?.name ?? ''}` : undefined}
            onClick={() => { setSelected(item.id); setPaintingBlocks(true) }}>
            <span className="bk-swatch" style={{ background: blockColor(item.id) }} aria-hidden="true" />
            <span className="bk-row-name">{item.name}</span>
            <span className={`bk-row-word${counts(item.id) === '남음' ? ' bk-left' : ''}`}>{counts(item.id)}</span>
          </button>
        ))}
      </div>
      {modelMode && <div className="bk-methods" role="group" aria-label="만드는 방법">
        <button type="button" className="ws-btn" aria-pressed={paintingBlocks} disabled={!!editWhy} onClick={() => { setPaintingBlocks(true); setTool('brush') }}>덩어리로 칠하기</button>
        {modelMode.methods}
        <label className="bk-opacity"><span>기준 그림</span>
          <input type="range" min={0} max={100} value={basisOpacity} aria-label="기준 그림 투명도" onChange={(e) => setBasisOpacity(e.currentTarget.valueAsNumber)} />
          <span className="bk-num">{basisOpacity}%</span>
        </label>
      </div>}
      {candidate ? (
        <div className="bk-sec bk-sec-grow">
          <div className="bk-line"><span>{OUTSIDE_JOINTS}</span><b className={outsideCount ? 'bk-bad' : 'bk-ok'}>{outsideCount}</b></div>
          <div className="bk-line"><span>{EMPTY_PARTS}</span><b className={emptyPartCount ? 'bk-bad' : 'bk-ok'}>{emptyPartCount}</b></div>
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
        {modelMode ? <details className="bk-order-menu">
          <summary>{pickedBlock?.name} ▾</summary>
          {orderButtons}
        </details> : orderButtons}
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

  const runWords = run ? [`실행 ${run.number}`, run.worker.type === 'cli' ? RUN_TOOL_LABELS[run.worker.choice.tool] : null].filter(Boolean).join(' · ') : null
  const lastZoom = assetViewOf(root, assetId, d.width, d.height)?.zoom ?? null

  return (
    <WorkspaceFrame
      root={root}
      crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: assetName }]}
      crumbMenus={[
        ...(modelMode ? [{ id: 'model', label: '모형', menuLabel: '모형', items: [
          ...modelMode.menu,
          ...(transferAvailable && !candidate ? [{
            id: 'transfer', label: transferAgain ? '다시 옮기기' : '이 방향에 옮기기 · AI',
            disabledWhy: transferWhy, run: transferAgain ? () => setOverwrite(true) : () => void transfer(false)
          }] : [])
        ] }] : []),
        ...(view.directions.length > 1 ? [{
          id: 'dir', label: DIRECTION_WORDS[d.direction], menuLabel: '방향',
          disabledWhy: running ? RUNNING_WHY : candidate ? CANDIDATE_WHY : null,
          items: view.directions.map((x) => ({ id: x.direction, label: `${DIRECTION_WORDS[x.direction]} · ${dirWords(x)}`, on: x.direction === d.direction, run: () => setDir(x.direction) }))
        } satisfies WorkspaceCrumbMenu] : [])
      ]}
      {...navigation}
      todo={navigation.todo && { ...navigation.todo, secondary }}
      bar={model ? modelMode?.bar : bar}
      canvasBar={model ? {
        controls: bar,
        preview: modelMode && <button type="button" className="ws-btn" aria-pressed={showModel} disabled={!modelMode.picture}
          onClick={() => setShowModel(!showModel)}>모형 결과</button>
      } : undefined}
      state={state}
      next={send ? send.next : next}
      side={send?.side}
      tools={<>
        {candidate || running ? <ToolGroup tools={toolList} /> : <>
          <ToolGroup tools={paintTools} /><ToolSep /><ToolGroup tools={shapeTools} /><ToolSep /><ToolGroup tools={viewTools} />
        </>}
      </>}
      canvas={<>
        <BlocksCanvas ref={canvas} width={d.width} height={d.height} pictureUrl={d.pictureUrl} pictureOpacity={basisOpacity / 100} sheet={sheet} check={check}
          colors={colors || running} opacity={opacity} only={only && pickedBlock ? pickedBlock.id : null}
          marks={checked && !candidate && !running} focus={checked ? empty[emptyAt] ?? null : null}
          showShapes={shapeMode && !candidate && !running} selectedShape={shapeId} preview={preview} tool={tool} editable={!editWhy} brush={brush}
          candidate={candidate} candidateView={candidateView} startZoom={lastZoom} onZoom={setZoom} onPointer={setPointer} handlers={handlers}
          over={modelOver && ((zoom) => modelOver({ frameId: '', width: d.width, height: d.height, zoom, flip: false }))} />
        {modelMode?.dialog}
        {modelMode?.picture && showModel && <div className="bk-pop bk-model-preview" role="dialog" aria-label="모형 결과">
          <button type="button" className="ws-btn" onClick={() => setShowModel(false)}>닫기</button>
          <img src={modelMode.picture} alt="맞춘 모형" />
        </div>}
        {running ? <span className="bk-flag">관절 · 부위 {transferring ? '옮기는 중' : '요청 중'} · {elapsed(run?.startedAt ?? null, now)}</span>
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
              <RunButton {...aiOptions} label="덮어쓰고 옮기기" disabled={!!transferWhy} onClick={() => void transfer(true)} />
            </div>
          </div>
        ) : null}
      </>}
      palette={model ? null : list}
      timeline={model ? list : undefined}
      right={model ? undefined : candidate ? 'wide' : 'list'}
      checks={[...candidateChecks, ...checks]}
      checked={checked || !!candidate}
      onCheck={(c) => {
        const cell = c.spot?.cells?.[0]
        if (!cell) return
        if (c.id === 'candidate-outside') setCandidateView('joints')
        canvas.current?.show(cell, true)
      }}
      checkActions={checked && empty.length ? [{ id: 'fill', label: '가까운 덩어리로 채우기', run: () => void fillNearest(), disabledWhy: fillWhy }] : undefined}
      undo={{ id: 'undo', label: '되돌리기', key: '⌘Z', run: () => step(true), disabledWhy: editWhy ?? (data.canStep(d.direction, true) ? null : '되돌릴 것 없음') }}
      redo={{ id: 'redo', label: '다시 하기', key: '⇧⌘Z', run: () => step(false), disabledWhy: editWhy ?? (data.canStep(d.direction, false) ? null : '다시 할 것 없음') }}
      editMenu={[
        { id: 'undo', label: '되돌리기', key: '⌘Z', run: () => step(true), disabledWhy: editWhy ?? (data.canStep(d.direction, true) ? null : '되돌릴 것 없음') },
        { id: 'redo', label: '다시 하기', key: '⇧⌘Z', run: () => step(false), disabledWhy: editWhy ?? (data.canStep(d.direction, false) ? null : '다시 할 것 없음') },
        { id: 'dup', label: '도형 복제', key: '⌘D', run: copyShape, disabledWhy: editWhy ?? (shape ? null : '고른 도형 없음') },
        { id: 'drop', label: '도형 지우기', key: '⌫', run: dropShape, disabledWhy: editWhy ?? (shape ? null : '고른 도형 없음') }
      ]}
      viewMenu={[
        { id: 'zoom-in', label: '확대', key: '+', run: () => canvas.current?.zoomBy(1) },
        { id: 'zoom-out', label: '축소', key: '-', run: () => canvas.current?.zoomBy(-1) },
        { id: 'fit', label: '전체 맞춰 보기', key: '0', run: () => canvas.current?.fit() },
        { id: 'colors', label: '덩어리 색 보기', on: colors, run: () => setColors(!colors) }
      ]}
      note={data.localError ? '앱을 닫기 전에 저장 필요' : note || (candidate || running ? runWords : toolNote(tool))}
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
