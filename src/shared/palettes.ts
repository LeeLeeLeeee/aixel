import type { StageDef } from './stages'

export function palettePictureStageIds(stages: readonly Pick<StageDef, 'id' | 'candidates'>[], exportStage: string): string[] {
  const index = stages.findIndex(({ id }) => id === exportStage)
  const earlier = stages.slice(0, index < 0 ? stages.length : index).reverse().filter((stage) => !stage.candidates)
  return [exportStage, ...earlier.map(({ id }) => id)]
}

export interface PaletteRef {
  paletteId: string
  version: number
}

/** A library palette saved in an asset's request when the asset was made. */
export interface PaletteSnapshot extends PaletteRef {
  colors: string[]
}

export interface ProfilePaletteSnapshot {
  colors: string[]
  paletteId?: never
  version?: never
}

export type AssetPaletteSnapshot = PaletteSnapshot | ProfilePaletteSnapshot

export interface LibraryPalette extends PaletteSnapshot {
  schemaVersion: 1
  name: string
  updatedAt: string
}

export interface PaletteProfileUse {
  gameId: string
  /** The game's name from its profile (M42). */
  name?: string
  folderName?: string
  /** The palette version the game linked. */
  version: number
}

export interface PaletteAssetUse {
  assetId: string
  name: string
  /** The version and colors kept in this asset's request. */
  version: number
  colors: string[]
  /** W66: the game whose profile the asset was made with, when there was one. */
  gameId?: string
}

export interface PaletteUsage {
  assets: PaletteAssetUse[]
  /** Independent copies, never a save notification or deletion constraint. */
  variants?: Pick<PaletteAssetUse, 'assetId' | 'name' | 'version' | 'colors'>[]
  profiles: PaletteProfileUse[]
}

export interface PaletteColorUsage extends PaletteUsage {
  /** Number of linked assets with an opaque pixel of each color. */
  colorAssetCounts: Record<string, number>
}

export interface PaletteListItem extends LibraryPalette {
  assetCount: number
  variantCount?: number
  profiles: PaletteProfileUse[]
  /** W66 (U16): per game, how many assets made with its profile use this palette. */
  gamesUsing: Record<string, number>
}

export interface PaletteEdit {
  name: string
  colors: string[]
}

export interface PaletteSavePreview {
  fromVersion: number
  toVersion: number
  /** The number of positions whose color changes, including added or removed positions. */
  changedColors: number
  /** Number of linked assets with a snapshot color absent from the proposed version. */
  assetCount: number
}

export type PaletteDeleteResult = { deleted: true } | ({ deleted: false } & PaletteUsage)

export type AssetPaletteState =
  | { state: 'profile'; palette: ProfilePaletteSnapshot; currentVersion: null; changed: false }
  | { state: 'missing' | 'unreadable'; palette: PaletteSnapshot; currentVersion: null; changed: false }
  | { state: 'same' | 'changed'; palette: PaletteSnapshot; currentVersion: number; changed: boolean }

export type PaletteReply<T> = { ok: true; value: T } | { ok: false; error: string }

export type PaletteListReply = PaletteReply<PaletteListItem[]> & {
  /** IDs of palettes omitted because their current files could not be read. */
  unreadable?: string[]
}

export interface PicturePalette {
  frames: number
  full: string[]
  used: string[]
}

export interface AixelPalettesApi {
  picture(root: string, assetId: string): Promise<PaletteReply<PicturePalette>>
  list(root: string): Promise<PaletteListReply>
  /** Reads the current version when version is omitted. */
  read(root: string, paletteId: string, version?: number): Promise<PaletteReply<LibraryPalette>>
  usage(root: string, paletteId: string): Promise<PaletteReply<PaletteColorUsage>>
  /** With no source, starts with two colors which can be edited. */
  create(root: string, name: string, source?: { assetId: string; usedOnly?: boolean }): Promise<PaletteReply<LibraryPalette>>
  /** Opens a .gpl or JSON file picker. Null when canceled. */
  importFile(root: string): Promise<PaletteReply<LibraryPalette | null>>
  previewSave(root: string, paletteId: string, edit: PaletteEdit): Promise<PaletteReply<PaletteSavePreview>>
  save(root: string, paletteId: string, edit: PaletteEdit): Promise<PaletteReply<LibraryPalette>>
  /** Opens a .gpl save dialog and returns the saved path, or null when canceled. */
  exportGpl(root: string, paletteId: string): Promise<PaletteReply<string | null>>
  remove(root: string, paletteId: string): Promise<PaletteReply<PaletteDeleteResult>>
}

export const PALETTE_IPC = {
  picture: 'palettes:picture',
  list: 'palettes:list',
  read: 'palettes:read',
  usage: 'palettes:usage',
  create: 'palettes:create',
  importFile: 'palettes:import-file',
  previewSave: 'palettes:preview-save',
  save: 'palettes:save',
  exportGpl: 'palettes:export-gpl',
  remove: 'palettes:remove'
} as const
