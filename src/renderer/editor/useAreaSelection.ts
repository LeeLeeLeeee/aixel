import { useEffect, useRef, useState } from 'react'
import {
  clearOutside,
  clearRect,
  colorsOutside,
  copyRect,
  fillRect,
  flipRect,
  moveRect,
  pasteEdits,
  rectFromCorners,
  combineAreas,
  cellAt,
  colorsArea,
  linePoints,
  flipArea as flipShape,
  inRect,
  loopArea,
  sameColorArea,
  type Area,
  type AreaMode,
  type CellEdit,
  type Clip,
  type ColorSource,
  type Grid,
  type Point
} from '../../core/methods/pixel/tools'
import type { EditorLayer, EditorRigPart, EditorView } from '../../shared/editor'
import type { PressKeys } from './Canvas'
import { gridOf } from './paint'
import { layerTarget, paintTarget, type PaintTarget } from './paintTarget'

export type AreaTool = 'select' | 'wand' | 'lasso'
/** What a press inside the area does instead of dragging it: keep only the pressed colours, or take them out. */
export type AreaFilter = 'keep' | 'drop'

/** W240: what was copied last, kept while another motion or stage is opened. */
let copied: Clip | null = null

export function useAreaSelection({
  view, active, part, stroke, setNote, setLive, setTool, paintCells, requirePaint, colorSource, rigPaintPending, across
}: {
  view: EditorView | null
  active: EditorLayer | null
  part: EditorRigPart | null
  stroke: { current: { samples: Point[]; start: Point } | null }
  setNote: (note: { text: string; refused: boolean }) => void
  setLive: (preview: { layerId: string; cells: CellEdit[] } | null) => void
  setTool: (tool: 'select') => void
  /** Saves cell edits as one edit where they go (the editor's `paintCells`). */
  paintCells: (to: PaintTarget, cells: CellEdit[], how?: { reason?: string; dither?: true }) => void
  rigPaintPending: { current: number }
  requirePaint: () => boolean
  colorSource: ColorSource
  /** Set when a move or a clear goes to several cuts or a whole group; `refused` runs when it was not done. */
  across: ((edit: { kind: 'move'; dx: number; dy: number } | { kind: 'clear' }, area: Area | null, refused?: () => void) => void) | null
}) {
  const [selection, setSelection] = useState<Area | null>(null)
  const [clip, setClip] = useState(copied)
  /** The picture cell under the pointer (⌘V pastes there), or null when the pointer is off the picture. */
  const hover = useRef<Point | null>(null)
  /** M13a: dragging the selected area: where the drag started and the area it started from. */
  /** `frameId`, `layerId`, `partId`: what the drag started on; a drag let go on another cut, layer or part moves nothing. */
  const [areaDrag, setAreaDrag] = useState<{ start: Point; from: Area; dx: number; dy: number; frameId: string; layerId: string | null; partId: string | null } | null>(null)
  const [selecting, setSelecting] = useState(false)
  /** 「이어진 칸만」 of the same-colour tool. */
  const [joined, setJoined] = useState(true)
  const [filter, setFilter] = useState<AreaFilter | null>(null)
  /** The area the filter began on and the colours pressed since; the result is always worked out from these. */
  const filtering = useRef<{ base: Area; colors: Set<string>; last: Point | null; shown: Area | null } | null>(null)
  useEffect(() => {
    // Another selection (or none) ends the filter it was not made by.
    if (filtering.current && (!selection || filtering.current.shown !== selection)) {
      filtering.current = null
      setFilter(null)
    }
  }, [selection])
  /** The shape being drawn: what it is added to or taken from, and the way the pointer went. */
  const drawing = useRef<{ base: Area | null; mode: AreaMode; points: Point[] } | null>(null)

  /**
   * M13a. What an area action changes: the chosen layer, or on the rig layer the chosen part's shape in this cut,
   * so only that part's cells change. Null (with the reason shown) when nothing may be changed.
   */
  const region = (action?: 'fill'): { grid: Grid; apply: (edits: CellEdit[], dither?: true) => boolean } | null => {
    if (!view) return null
    const to = paintTarget(active, part)
    if (to.kind === 'refused') {
      setNote({ text: to.why, refused: true })
      return null
    }
    if (to.kind === 'layer') return { grid: gridOf(view, to.layer), apply: (edits, dither) => (paintCells(to, edits, { reason: dither ? '섞기' : undefined, dither }), true) }
    const { placed } = to
    // Guided fills can grow the shape. The service checks the fence and occlusion for the whole edit.
    const canGrow = action === 'fill' && view.rig?.guidesEditable && view.frameId === view.frames[0]?.id &&
      view.rig.guides?.groups.some(({ parts }) => parts.includes(to.part.id))
    // 리뷰 중간 1: the shape's own picture (not its painted cells, which a cut empties) is what the part may hold. An
    // action reaching past it is refused whole: dropping those cells would erase what moved out.
    const x0 = Math.max(0, placed.x)
    const y0 = Math.max(0, placed.y)
    const x1 = Math.min(view.width, placed.x + placed.width) - 1
    const y1 = Math.min(view.height, placed.y + placed.height) - 1
    return {
      grid: { width: view.width, height: view.height, cells: to.part.cells },
      apply: (edits, dither) => {
        const off = canGrow ? 0 : edits.filter((c) => c.x < x0 || c.x > x1 || c.y < y0 || c.y > y1).length
        if (off > 0) {
          setNote({ text: `${to.part.name} 모양 그림(${placed.width}×${placed.height}px) 밖으로 ${off}픽셀 나감 · 아무것도 안 바뀜 · 모양 그림 안에서 옮기거나 붙이기`, refused: true })
          return false
        }
        paintCells(to, edits, { dither })
        return true
      }
    }
  }

  /** Runs one area action on the selection as one edit (one history row, one undo). */
  const onArea = (make: (grid: Grid, rect: Area) => CellEdit[], empty: string, done: (n: number) => string, action?: 'fill'): boolean => {
    if (!selection) {
      setNote({ text: '사각형 선택(M)으로 영역 고르기 먼저', refused: false })
      return false
    }
    const r = region(action)
    if (!r) return false
    const edits = make(r.grid, selection)
    if (edits.length === 0) {
      setNote({ text: empty, refused: false })
      return false
    }
    if (!r.apply(edits)) return false
    setNote({ text: done(edits.length), refused: false })
    return true
  }

  const clearArea = (): void => across && selection ? across({ kind: 'clear' }, selection) : void onArea(clearRect, '영역에 지울 픽셀 없음', (n) => `영역의 ${n}픽셀 지움`)
  const clearOutsideArea = (): void => void onArea(clearOutside, '영역 밖에 지울 픽셀 없음', (n) => `영역 밖 ${n}픽셀 지움`)
  const flipArea = (axis: 'x' | 'y'): void => {
    const way = axis === 'x' ? '좌우' : '위아래'
    const turned = onArea((g, rect) => flipRect(g, rect, axis), `${way}가 같아 바뀔 픽셀 없음`, (n) => `영역 ${way}로 뒤집음 · ${n}픽셀 바뀜`)
    if (turned && selection) setSelection(flipShape(selection, axis))
  }
  const fillArea = (): void => {
    if (!requirePaint()) return
    onArea((g, rect) => fillRect(g, rect, colorSource), '영역에 바뀔 픽셀 없음', (n) => `${n}픽셀 채움`, 'fill')
  }

  /** The picture the same-colour tool reads: the chosen layer, or on the rig layer the chosen part. */
  const pickedGrid = (): Grid | null => {
    if (!view || !active) return null
    if (active.kind !== 'rig-part') return gridOf(view, active)
    return part ? { width: view.width, height: view.height, cells: part.cells } : null
  }

  const startFilter = (kind: AreaFilter | null): void => {
    filtering.current = kind && selection ? { base: selection, colors: new Set(), last: null, shown: selection } : null
    setFilter(filtering.current ? kind : null)
  }

  /** Every colour the pointer goes over is taken, so one stroke picks a shape's shades together. */
  const filterCell = (kind: 'down' | 'move' | 'up', cell: Point): void => {
    const now = filtering.current
    const grid = pickedGrid()
    if (!now || !grid) return
    if (kind === 'down') now.last = cell
    if (!now.last) return
    for (const { x, y } of linePoints(now.last, cell)) {
      const color = inRect(now.base, x, y) ? cellAt(grid, x, y) : null
      if (color) now.colors.add(color)
    }
    now.last = kind === 'up' ? null : cell
    if (now.colors.size === 0) return
    const picked = colorsArea(grid, now.colors, now.base)
    now.shown = filter === 'keep' ? picked : combineAreas(grid, now.base, picked, 'subtract')
    setSelection(now.shown)
  }

  const sameColor = (grid: Grid, at: Point): Area | null => joined ? sameColorArea(grid, at) : colorsArea(grid, new Set([cellAt(grid, at.x, at.y)]))

  /** Shift adds to the area, Alt+Shift takes away from it; without them a press inside the area drags it. */
  const onSelectCell = (tool: AreaTool) => (kind: 'down' | 'move' | 'up', cell: Point, _pointer: Point, _pixels: unknown, keys: PressKeys): void => {
    if (!view) return
    if (filter) return filterCell(kind, cell)
    const size = { width: view.width, height: view.height }
    const mode: AreaMode = !keys.shift ? 'replace' : keys.alt ? 'subtract' : 'add'
    if (kind === 'down' && selection && mode === 'replace' && inRect(selection, cell.x, cell.y)) {
      return setAreaDrag({ start: cell, from: selection, dx: 0, dy: 0, frameId: view.frameId, layerId: active?.id ?? null, partId: part?.id ?? null })
    }
    if (areaDrag) {
      dragArea(kind, cell)
      const clicked = kind === 'up' && cell.x === areaDrag.start.x && cell.y === areaDrag.start.y
      const grid = clicked && tool === 'wand' ? pickedGrid() : null
      if (grid) setSelection(sameColor(grid, cell))
      return
    }
    if (kind === 'down') {
      stroke.current = { samples: [], start: cell }
      drawing.current = { base: selection, mode, points: [] }
      setSelecting(true)
    }
    const start = stroke.current?.start
    const now = drawing.current
    if (start && now) {
      now.points.push(cell)
      const grid = tool === 'wand' ? pickedGrid() : null
      const next = tool === 'select' ? rectFromCorners({ ...size, cells: [] }, start, cell)
        : tool === 'lasso' ? loopArea(size, now.points)
        : grid && inRect({ x: 0, y: 0, ...size }, start.x, start.y) ? sameColor(grid, start) : null
      setSelection(combineAreas(size, now.base, next, now.mode))
    }
    if (kind === 'up') {
      stroke.current = null
      drawing.current = null
      setSelecting(false)
    }
  }

  /** M13a: dragging inside the selection shows the area moved, and moves its cells when the button comes up. */
  const dragArea = (kind: 'down' | 'move' | 'up', cell: Point): void => {
    if (!view || !areaDrag) return
    const dx = cell.x - areaDrag.start.x
    const dy = cell.y - areaDrag.start.y
    const moved = { ...areaDrag.from, x: areaDrag.from.x + dx, y: areaDrag.from.y + dy }
    if (kind !== 'up') {
      setAreaDrag({ ...areaDrag, dx, dy })
      const layer = active && active.kind !== 'rig-part' && !active.lockedWhy ? active : null
      const shown = layer ? moveRect(gridOf(view, layer), areaDrag.from, dx, dy) : null
      setLive(layer && shown?.ok ? { layerId: layer.id, cells: shown.edits } : null)
      return
    }
    setAreaDrag(null)
    setLive(null)
    if (dx === 0 && dy === 0) return
    // 리뷰 중간 2: , or . (or a click) showing another cut, layer or part while dragging must not move that one.
    if (view.frameId !== areaDrag.frameId || (active?.id ?? null) !== areaDrag.layerId || (active?.kind === 'rig-part' && (part?.id ?? null) !== areaDrag.partId)) {
      return setNote({ text: '끄는 사이 컷이나 레이어 바뀜 · 영역 안 옮김', refused: true })
    }
    if (across) {
      setSelection(moved)
      return across({ kind: 'move', dx, dy }, areaDrag.from, () => setSelection(areaDrag.from))
    }
    const r = region()
    if (!r) return
    const result = moveRect(r.grid, areaDrag.from, dx, dy)
    if (!result.ok) return setNote({ text: result.reason, refused: true })
    if (result.edits.length === 0) return setSelection(moved)
    if (!r.apply(result.edits)) return
    setSelection(moved)
    setNote({ text: `영역 (${dx > 0 ? '+' : ''}${dx}, ${dy > 0 ? '+' : ''}${dy})픽셀 옮김`, refused: false })
  }

  const moveBy = (dx: number, dy: number): void => {
    if (!view) return
    if (across) {
      if (selection) setSelection({ ...selection, x: selection.x + dx, y: selection.y + dy })
      return across({ kind: 'move', dx, dy }, selection, () => setSelection(selection))
    }
    if (selection) {
      const r = region()
      if (!r) return
      const result = moveRect(r.grid, selection, dx, dy)
      if (!result.ok) return setNote({ text: result.reason, refused: true })
      if (result.edits.length === 0 || r.apply(result.edits)) setSelection(result.rect)
      return
    }
    // With no area chosen an arrow moves the whole layer, never a part's shape (the rig layer refuses it).
    const to = layerTarget(active)
    if (to.kind === 'refused') return setNote({ text: to.why, refused: true })
    const result = moveRect(gridOf(view, to.layer), { x: 0, y: 0, width: view.width, height: view.height }, dx, dy)
    if (!result.ok) return setNote({ text: result.reason, refused: true })
    paintCells(to, result.edits)
  }

  const copy = (): boolean => {
    if (!view || !active) return false
    const rect = selection ?? { x: 0, y: 0, width: view.width, height: view.height }
    // On the rig layer the chosen part's cells are copied, the same cells the area actions change.
    const rigPart = active.kind === 'rig-part' ? part : null
    copied = copyRect(rigPart ? { width: view.width, height: view.height, cells: rigPart.cells } : gridOf(view, active), rect)
    setClip(copied)
    setNote({ text: `「${rigPart?.name ?? active.name}」 ${rect.width}×${rect.height}px 복사함`, refused: false })
    return true
  }

  /** ⌘X: copies the area, then clears it as one edit. */
  const cut = (): void => {
    if (!selection) return setNote({ text: '사각형 선택(M)으로 영역 고르기 먼저', refused: false })
    const r = region()
    if (!r || !copy()) return
    const edits = clearRect(r.grid, selection)
    if (edits.length === 0) return setNote({ text: `${selection.width}×${selection.height}px 복사함 · 지울 픽셀 없음`, refused: false })
    if (r.apply(edits)) setNote({ text: `${edits.length}픽셀 잘라냄`, refused: false })
  }

  /**
   * ⌘V puts the copied cells with their top-left at the cell under the mouse; off the picture, at the selection's
   * top-left, else where they were copied from. `inPlace` (⌘⇧V, 「제자리 붙이기」) always uses where they came from.
   */
  const paste = (inPlace: boolean): void => {
    if (!view) return
    if (!clip) return setNote({ text: '붙일 것 없음 · ⌘C나 ⌘X로 복사 먼저', refused: false })
    if (active?.kind === 'rig-part' && rigPaintPending.current > 0) return setNote({ text: '모양 그림 저장 중 · 저장한 뒤 다시 붙이기', refused: true })
    const outside = colorsOutside(clip, view.palette)
    if (outside.length > 0) return setNote({ text: `팔레트 밖 색이 있어 안 붙임 · ${outside.slice(0, 4).join(', ')}`, refused: true })
    const r = region()
    if (!r) return
    const at = inPlace ? clip.origin : (hover.current ?? (selection ? { x: selection.x, y: selection.y } : clip.origin))
    const edits = pasteEdits(r.grid, clip, at)
    if (edits.length > 0 && !r.apply(edits)) return
    setSelection({ x: at.x, y: at.y, width: clip.width, height: clip.height, ...(clip.mask && { mask: clip.mask }) })
    setTool('select')
    setNote({ text: edits.length ? `${edits.length}픽셀 붙임` : '붙일 곳에 바뀔 것 없음', refused: false })
  }

  const shownSel = areaDrag ? { ...areaDrag.from, x: areaDrag.from.x + areaDrag.dx, y: areaDrag.from.y + areaDrag.dy } : selection
  return {
    selection, joined, setJoined, filter, startFilter,
    deselect: () => setSelection(null),
    /** W81: the work screen puts back the selection it was left with. */
    select: setSelection,
    shownSel,
    selecting,
    draggingArea: areaDrag !== null,
    hasClip: clip !== null,
    setPasteAt: (cell: Point | null) => { hover.current = cell },
    cancelAreaDrag: () => setAreaDrag(null),
    region, onSelectCell, moveBy, copy, cut, paste, clearArea, clearOutsideArea, flipArea, fillArea
  }
}
