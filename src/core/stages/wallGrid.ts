/**
 * W185: walls and doors are drawn on their own grid. A design larger than that grid is sent back to be drawn again
 * instead of being scaled down; only a wall or door already confirmed from it keeps the old scaling.
 */
import { BOX_WALL_MATERIAL_SLOT, BOX_WALL_VARIANTS, isBoxWall, wallSlots, type BoxWallSettings, type TileKindSettings, type WallSettings } from '../../shared/tileKinds'
import type { GridRedraw } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import { isAssetInputRef } from '../kinds/tileRegistry'
import type { PixelDocument } from '../methods/pixel/document'
import { StageStore, type InputRef } from '../stage'
import { readFinishedMaterial } from './assetInputs'
import { DESIGN, PIXEL } from './character'

export type PieceWall = Exclude<WallSettings, BoxWallSettings>
/** A wall drawn piece by piece (「앞면만」, 「기존 조각」) instead of composed from a material. */
export const pieceWallOf = (settings: TileKindSettings | undefined): PieceWall | null =>
  settings?.kind === 'wall' && !isBoxWall(settings.wall) ? settings.wall : null

export interface GridDesign { tool: string; blob: string; width: number; height: number; runId: string | null; inputs?: InputRef[] }

/** How many cells across one repeat of a box wall's or door's design is, and the material it was copied from. */
export async function designCell(asset: AssetHandle, settings: Extract<TileKindSettings, { kind: 'wall' | 'door' }>, design: GridDesign):
  Promise<{ cell: number; known?: number; material: PixelDocument | null }> {
  const pin = design.tool === 'asset' ? design.inputs?.find((input) => isAssetInputRef(input) && input.slot === BOX_WALL_MATERIAL_SLOT) : undefined
  const material = pin ? (await readFinishedMaterial(asset.lib, pin)).doc : null
  if (material) return { cell: material.width, known: material.width, material }
  const { width, height } = design
  if (settings.kind === 'door') return { cell: width, ...(width === settings.door.tileSize && height === width && { known: width }), material }
  const { tileSize: size, view, variants } = settings.wall as BoxWallSettings
  const strip = size * (view === 'quarter' ? variants ?? BOX_WALL_VARIANTS : BOX_WALL_VARIANTS)
  const drawn = height === size && (width === size || (width === strip && (design.runId !== null || (settings.wall as BoxWallSettings).material.source === 'words')))
  // Any other picture is read as four cells across (boxWallSynthesis.json `swatchTiles`).
  return drawn ? { cell: size, known: size, material } : { cell: width / 4, material }
}

/** Whether a confirmed 02 was made from this very picture, so running it again must give the same pixels. */
export async function confirmedFrom(asset: AssetHandle, blob: string): Promise<boolean> {
  const pixels = new StageStore<PixelDocument>(asset, PIXEL), designs = new StageStore<PixelDocument>(asset, DESIGN)
  for (const number of await pixels.listVersions()) {
    const input = (await pixels.readVersion(number)).inputs.find(({ stageId }) => stageId === DESIGN)
    const picture = input && (await designs.readVersion(input.version)).document.layers.find((layer) => layer.kind === 'reference')
    if (picture?.kind === 'reference' && picture.image.hash === blob) return true
  }
  return false
}

/** What to say, and the button to offer, when a wall or door design does not fit its grid; null when it can be used. */
export async function gridRedraw(asset: AssetHandle, settings: TileKindSettings, design: GridDesign): Promise<GridRedraw | null> {
  const pieces = pieceWallOf(settings)
  let found: GridRedraw | null = null
  if (pieces) {
    const { width, height } = wallSlots(pieces)
    if (design.width !== width || design.height !== height) {
      found = { text: `이 시안은 ${design.width}×${design.height}px이고 조각 틀은 ${width}×${height}px입니다.`, label: '조각 틀에 맞게 새로 그리기' }
    }
  } else if (settings.kind === 'door' || settings.kind === 'wall') {
    const size = settings.kind === 'door' ? settings.door.tileSize : settings.wall.tileSize
    const { cell } = await designCell(asset, settings, design)
    if (cell > size) found = gridRedrawWords(Math.round(cell), size, settings.kind)
  }
  return found && !await confirmedFrom(asset, design.blob) ? found : null
}

export const gridRedrawWords = (cell: number, size: number, kind: 'wall' | 'door'): GridRedraw =>
  ({ text: `이 재질은 ${cell}칸입니다.`, label: `${size}칸 ${kind === 'door' ? '문짝' : '벽'}에 맞게 새로 그리기` })
