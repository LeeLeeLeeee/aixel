export interface PaletteRef {
  paletteId: string
  version: number
}

/** The palette saved in an asset's request when the asset was made. */
export interface PaletteSnapshot extends PaletteRef {
  colors: string[]
}

export interface LibraryPalette extends PaletteSnapshot {
  schemaVersion: 1
  name: string
  updatedAt: string
}

export interface PaletteProfileUse {
  gameId: string
  /** The palette version the game linked. */
  version: number
}

export interface PaletteAssetUse {
  assetId: string
  name: string
  /** The version and colors kept in this asset's request. */
  version: number
  colors: string[]
}

export interface PaletteUsage {
  assets: PaletteAssetUse[]
  profiles: PaletteProfileUse[]
}

export interface PaletteListItem extends LibraryPalette {
  assetCount: number
  profiles: PaletteProfileUse[]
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
  assetCount: number
}

export type PaletteDeleteResult = { deleted: true } | ({ deleted: false } & PaletteUsage)

export interface AssetPaletteState {
  palette: PaletteSnapshot
  /** Null when the palette has no current file in this library. */
  currentVersion: number | null
  /** True when the current library version exists and differs from the saved version. */
  changed: boolean
}

export type PaletteReply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelPalettesApi {
  list(root: string): Promise<PaletteReply<PaletteListItem[]>>
  /** Reads the current version when version is omitted. */
  read(root: string, paletteId: string, version?: number): Promise<PaletteReply<LibraryPalette>>
  usage(root: string, paletteId: string): Promise<PaletteReply<PaletteUsage>>
  /** With no source, starts with two colors which can be edited. */
  create(root: string, name: string, source?: { assetId: string }): Promise<PaletteReply<LibraryPalette>>
  /** Opens a .gpl or JSON file picker. Null when canceled. */
  importFile(root: string): Promise<PaletteReply<LibraryPalette | null>>
  previewSave(root: string, paletteId: string, edit: PaletteEdit): Promise<PaletteReply<PaletteSavePreview>>
  save(root: string, paletteId: string, edit: PaletteEdit): Promise<PaletteReply<LibraryPalette>>
  /** Opens a .gpl save dialog and returns the saved path, or null when canceled. */
  exportGpl(root: string, paletteId: string): Promise<PaletteReply<string | null>>
  remove(root: string, paletteId: string): Promise<PaletteReply<PaletteDeleteResult>>
  /** Null when the asset has no saved palette. */
  assetPalette(root: string, assetId: string): Promise<PaletteReply<AssetPaletteState | null>>
}

export const PALETTE_IPC = {
  list: 'palettes:list',
  read: 'palettes:read',
  usage: 'palettes:usage',
  create: 'palettes:create',
  importFile: 'palettes:import-file',
  previewSave: 'palettes:preview-save',
  save: 'palettes:save',
  exportGpl: 'palettes:export-gpl',
  remove: 'palettes:remove',
  assetPalette: 'palettes:asset-palette'
} as const
