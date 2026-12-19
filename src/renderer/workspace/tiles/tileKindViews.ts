/**
 * W82 Tkind: what the tile kind boards show, as plain values (no screen): the target frame of a missing result, the wall
 * pieces and the piece a check's marks fall in, the sheet picture beside them, the cut at each room place, and the
 * holes a fill closed.
 */
import type { StageCheck, StageView } from '../../../shared/stages'
import { doorCanvas, doorCell, isBoxWall, tilesetCanvas, tilesetTileSize, wallPieceHeight, wallSlots, type TileKindSettings } from '../../../shared/tileKinds'
import type { TileWorkspacePlacement } from '../../../shared/tileWorkspace'

/** A part of a picture, in its own pixels. */
export interface PieceBox { x: number; y: number; width: number; height: number }

/** W82 Tkind (KindTileEmpty): the size the stage's result is to have, in pixels and in tiles. */
export function targetOf(settings: TileKindSettings): { width: number; height: number; columns: number; rows: number } {
  if (settings.kind === 'material') return { width: settings.material.tileSize, height: settings.material.tileSize, columns: 1, rows: 1 }
  if (settings.kind === 'tileset') {
    const { width, height } = tilesetCanvas(settings.tileset)
    const tile = tilesetTileSize(settings.tileset)
    return { width, height, columns: Math.round(width / tile.width), rows: Math.round(height / tile.height) }
  }
  if (settings.kind === 'door') {
    const { width, height } = doorCanvas(settings.door)
    const cell = doorCell(settings.door)
    return { width, height, columns: width / cell.width, rows: height / cell.height }
  }
  const { width, height } = wallSlots(settings.wall)
  return { width, height, columns: Math.round(width / settings.wall.tileSize), rows: Math.round(height / (isBoxWall(settings.wall) ? wallPieceHeight(settings.wall) : settings.wall.tileSize)) }
}

/** W82 Tkind (KindWall): each wall piece's box on the sheet (its top face and its front faces). */
export function wallPieces(settings: TileKindSettings | undefined): PieceBox[] {
  if (settings?.kind !== 'wall') return []
  const { wall } = settings
  return wallSlots(wall).boxes.map(([x, y]) => ({ x, y, width: wall.tileSize, height: wallPieceHeight(wall) }))
}

/** A check's marks as boxes (its spans, else its cells). */
export function marksOf(check: StageCheck): PieceBox[] {
  return check.areas?.length ? check.areas : check.cells.map(({ x, y }) => ({ x, y, width: 1, height: 1 }))
}

/** The piece most of the marks fall in (its index), or -1. */
export function markedPiece(pieces: PieceBox[], marks: PieceBox[]): number {
  const counts = pieces.map((box) => marks.reduce((sum, mark) => {
    if (mark.y < box.y || mark.y >= box.y + box.height) return sum
    return sum + Math.max(0, Math.min(mark.x + mark.width, box.x + box.width) - Math.max(mark.x, box.x))
  }, 0))
  const most = Math.max(0, ...counts)
  return most ? counts.indexOf(most) : -1
}

/**
 * KindTileEmpty: the dashed frame's size on screen: the target's shape fitted into 520 × 440, never smaller than 240 on
 * its short side (a 16 px material would be a dot), so its two lines fit inside.
 */
export function goalBoxOf(goal: { width: number; height: number }): { width: number; height: number } {
  const fit = Math.min(520 / goal.width, 440 / goal.height, Math.max(1, 240 / Math.min(goal.width, goal.height)))
  return { width: Math.round(goal.width * fit), height: Math.round(goal.height * fit) }
}

/**
 * KindWall: the sheet the blocked piece is cut from: a result waiting to be taken is the run's new picture (the work
 * copy on the stage can be an older, already mended one); otherwise the work copy (or the candidate being repaired).
 */
export function wallSheetPicture(p: { resultShown: boolean; resultPicture: string | null | undefined; checkPicture: string | undefined; cutPicture: string | undefined }): string | null {
  if (p.resultShown) return p.checkPicture ?? p.resultPicture ?? null
  return p.cutPicture ?? p.checkPicture ?? p.resultPicture ?? null
}

/**
 * The cut at a room place: the saved one while a check's pair is shown (the check was made on the saved room), else the
 * one 칸 배치 put there. The 쓰임 count and the outlines both read this, so they agree.
 */
export function roomCutAt(placements: readonly TileWorkspacePlacement[], placed: Readonly<Record<number, string>>, index: number, saved: boolean): string {
  return saved ? placements[index].cut : placed[index] ?? placements[index].cut
}

/** KindWallEdit: pixels see-through before and drawn after (the holes filled); colour changes are not counted. */
export function filledCells(before: Uint8ClampedArray, after: Uint8ClampedArray): number {
  let count = 0
  for (let i = 3; i < before.length; i += 4) if (before[i] === 0 && after[i] > 0) count++
  return count
}

/** KindTileEmpty: the 시안 the 시안 단계's newest version was confirmed from (not the one picked since). */
export function confirmedDesign(stage: Pick<StageView, 'design' | 'versions'>): NonNullable<StageView['design']>['candidates'][number] | undefined {
  const id = stage.versions.at(-1)?.candidateId
  return id ? stage.design?.candidates.find((candidate) => candidate.id === id) : undefined
}
