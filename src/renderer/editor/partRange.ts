import { guideColor } from '../../shared/mannequinModel'
import type { EditorRig, EditorRigPart } from '../../shared/editor'

/**
 * W70b 부위 범위 보기, for the part and motion editors. 고른 부위: the chosen part in its own colours with a line round
 * it in its part colour (the stage picture's colours), the other parts faint by the strength bar, and its cells under
 * other parts drawn out over them, faintly over the front part, inside a dashed line. 부위 색 모두 보기: every part
 * washed in its colour. A line over the picture names the part and counts its cells, and the pointer names every part
 * on the cell under it, front first.
 */

/** 끔, the chosen part, or every part in its colour (부위 색 모두 보기). */
export type RangeMode = 'none' | 'part' | 'all'

export const RANGE_STRENGTH = 40
/** W70b: the hidden cells drawn out are half their own colour, half the part colour, so a dark figure's still show. */
export const HIDDEN_MIX = 0.5

function mixHex(a: string, b: string, t: number): string {
  const c = [1, 3, 5].map((at) => Math.round(Number.parseInt(a.slice(at, at + 2), 16) * (1 - t) + Number.parseInt(b.slice(at, at + 2), 16) * t))
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** The part's colour on the stage picture and next to its name: by its index in the document's part list. */
export function partColor(part: Pick<EditorRigPart, 'order'>, rig: Pick<EditorRig, 'parts'>): string {
  return guideColor(part.order, rig.parts.length)
}

/** Cells the part shows on top in this cut, and cells of its shape under another part. */
export function partCounts(rig: Pick<EditorRig, 'owners'>, part: Pick<EditorRigPart, 'id'>, cells: readonly (string | null)[]): { shown: number; hidden: number } {
  let shown = 0
  let hidden = 0
  rig.owners.forEach((owner, i) => {
    if (owner === part.id) shown++
    else if (cells[i] !== null) hidden++
  })
  return { shown, hidden }
}

/** The parts with a cell at this index in the shown cut, front first. */
export function partsAt(rig: Pick<EditorRig, 'parts' | 'owners'>, index: number): EditorRigPart[] {
  const there = rig.parts.filter((p) => p.cells[index] !== null && p.cells[index] !== undefined)
  there.sort((a, b) => (b.frameOrder ?? -1) - (a.frameOrder ?? -1))
  const top = rig.owners[index]
  // The owner is the one drawn on top; keep it first even if the cut's order and the shapes disagree.
  const front = there.findIndex((p) => p.id === top)
  if (front > 0) there.unshift(...there.splice(front, 1))
  return there
}

/** 「몸통 · 그 아래 왼 위팔(가려짐)」: every part on the cell, front first. */
export function partsAtWords(parts: readonly Pick<EditorRigPart, 'name'>[]): string {
  if (!parts.length) return '부위 없음'
  return [parts[0].name, ...parts.slice(1).map((p, i) => `${i === 0 ? '그 아래 ' : ''}${p.name}(가려짐)`)].join(' · ')
}

/** The part a 부위 고르기 press picks: the front part, or the next one down when the chosen part is on that cell. */
export function nextPartAt(stack: readonly EditorRigPart[], chosen: string | null): EditorRigPart | null {
  if (!stack.length) return null
  const at = stack.findIndex((p) => p.id === chosen)
  return at === -1 ? stack[0] : stack[(at + 1) % stack.length]
}

export interface WashCell {
  index: number
  color: string
  /** 0–1. */
  alpha: number
}

export interface Outline {
  cells: number[]
  color: string
  dashed: boolean
}

export interface PartRangeInput {
  rig: EditorRig
  /** The chosen part while the rig layer is the one edited, else null. */
  chosen: EditorRigPart | null
  rigActive: boolean
  /** The part under the pointer in the part list, or focused there. */
  inspected: EditorRigPart | null
  /** The part's cells to count and show (an effect preview's result where one is shown). */
  cellsOf: (part: EditorRigPart) => (string | null)[]
  /** The picture as seen. */
  picture: readonly (string | null)[]
  mode: RangeMode
  /** 0–100: how strong the other parts (고른 부위) or the part colours (모두 보기) are drawn. */
  strength: number
  /** 가려진 곳 보기: on the rig, the same as 고른 부위. */
  hiddenView: boolean
  /** A colour or area tool is in hand (not one of the part tools): the cells drawn out are drawn whole. */
  paintTool: boolean
}

export interface PartRangeView {
  /** The line over the picture. */
  line: string | null
  /** Cells drawn whole over the picture drawn at `faint`. */
  focus: { cells: (string | null)[]; label: string; faint: number } | null
  /** The chosen part's hidden cells, drawn out over the parts in front; `own` holds their own colours (the eyedropper). */
  pulled: { cells: (string | null)[]; own: (string | null)[]; alpha: number } | null
  wash: WashCell[]
  outlines: Outline[]
  /** The part the view is about (chosen, or looked at in the list), for pointedOutline. */
  targetId: string | null
}

const POINTED = '#ffffff'

const shownCells = (rig: EditorRig, partId: string): number[] => rig.owners.flatMap((owner, i) => (owner === partId ? [i] : []))

/**
 * W70b 리뷰2 5: the white rim round the part on top under the pointer, apart from partRangeView, so moving the
 * pointer redoes only this when the part under it changes. None on the part the view is already about.
 */
export function pointedOutline(rig: EditorRig, pointedId: string | null, targetId: string | null): Outline[] {
  if (!pointedId || pointedId === targetId) return []
  return [{ cells: shownCells(rig, pointedId), color: POINTED, dashed: false }]
}

/**
 * W70b 리뷰2 3: in a motion, the part a stroke starting on cell `index` paints when it is not the chosen part: the part
 * shown there (W60m), unless the chosen part's own cell is drawn out over it right now (`pulled`, the drawn-out cells
 * as the canvas draws them, null under 밑바탕 보기) or 가려진 곳 보기 shows (`hiddenShown`). Null keeps the chosen part.
 */
export function strokeOwner(input: { owners: (string | null)[]; index: number; chosenId: string | null; pulled: (string | null)[] | null; hiddenShown: boolean }): string | null {
  if (input.hiddenShown || (input.pulled?.[input.index] ?? null) !== null) return null
  const owner = input.owners[input.index] ?? null
  return owner && owner !== input.chosenId ? owner : null
}

/** The range of parts as drawn over the picture. It does not depend on the pointer (pointedOutline does). */
export function partRangeView(input: PartRangeInput): PartRangeView {
  const { rig, chosen, hiddenView, paintTool } = input
  const strong = input.strength / 100
  const inspected = input.inspected && input.inspected.id !== chosen?.id ? input.inspected : null
  const target = inspected ?? chosen
  const none: PartRangeView = { line: null, focus: null, pulled: null, wash: [], outlines: [], targetId: target?.id ?? null }

  if (rig.stage !== 'parts' && rig.stage !== 'motion') {
    // 관절 단계: only the list's hover shows a part, as before.
    if (!inspected) return none
    const own = input.picture.map((c, i) => (rig.owners[i] === inspected.id ? c : null))
    return { ...none, focus: { cells: own, label: `${inspected.name} · 올려 봄`, faint: 0.3 } }
  }

  const washAll = (skip: string | null): WashCell[] => {
    const colors = new Map(rig.parts.map((p) => [p.id, partColor(p, rig)]))
    return rig.owners.flatMap((owner, index) => (owner === null || owner === skip ? [] : [{ index, color: colors.get(owner) ?? '#ffffff', alpha: strong }]))
  }

  if (!target) {
    const line = input.rigActive ? '부위를 고르세요' : '지금 부위: 없음 · 다른 레이어를 고치는 중'
    return { ...none, line, wash: input.mode === 'all' ? washAll(null) : [] }
  }

  const cells = input.cellsOf(target)
  const shown = shownCells(rig, target.id)
  const hidden = rig.owners.flatMap((owner, i) => (owner !== target.id && cells[i] !== null ? [i] : []))
  const empty = shown.length + hidden.length === 0
  const line = `${inspected ? '올려 봄' : '지금 부위'}: ${target.name} · 보이는 칸 ${shown.length} · 가려진 칸 ${hidden.length}${empty ? ' · 이 컷에 칸이 없습니다' : ''}`
  const mode: RangeMode = inspected || hiddenView ? 'part' : input.mode
  if (mode === 'none') return { ...none, line }
  const color = partColor(target, rig)
  const rims: Outline[] = [{ cells: shown, color, dashed: false }, { cells: hidden, color, dashed: true }]
  // With a colour tool the chosen part keeps its own colours under 모두 보기, so what is painted is seen as it is.
  if (mode === 'all') return { ...none, line, wash: washAll(paintTool && !inspected ? target.id : null), outlines: rims }
  // A part with no cell in this cut: nothing to bring forward, so the picture is not made faint for nothing.
  if (empty) return { ...none, line }
  const own = input.picture.map((c, i) => (rig.owners[i] === target.id ? c : null))
  // With a colour tool the drawn-out cells are their own colours, whole, so what is painted there is seen as it is.
  const out = cells.map((c, i) => (rig.owners[i] === target.id || c === null ? null : paintTool ? c : mixHex(c, color, HIDDEN_MIX)))
  return {
    line,
    focus: { cells: own, label: line, faint: strong },
    pulled: hidden.length ? { cells: out, own: cells.map((c, i) => (rig.owners[i] === target.id ? null : c)), alpha: paintTool ? 1 : 0.85 } : null,
    wash: [],
    outlines: rims,
    targetId: target.id
  }
}
