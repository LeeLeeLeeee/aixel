import { asArray, asInt, asNullableString, asRecord, asString } from '../shared/json'
import type { PaletteRef } from '../shared/palettes'
import { parsePaletteRef } from './paletteRef'
import type { StyleRef } from '../shared/styles'
import { parseStyleRef } from './styleRef'

/** `profiles/<gameId>.json`, written by the game app (export bundle spec, 게임 프로필). aixel only reads it. */
export interface GameProfile {
  schemaVersion: 1
  gameId: string
  /** The game's name as game-workbench shows it (선택 칸, M42). */
  name?: string
  /** The game folder's leaf name, used for display when name is absent. */
  folderName?: string
  version: number
  view: 'side' | 'top'
  camera?: 'side' | 'top-down' | 'quarter'
  /** Pixels of quarter-view floor depth for live rendering. */
  floorThickness?: number
  tileSize: { width: number; height: number } | null
  palette: string[] | null
  paletteRef?: PaletteRef | null
  style: string | null
  styleRef?: StyleRef | null
  referenceHeight: number | null
  /** The game screen's height in pixels (W154 D2); only guides a new character's size. */
  screenHeight?: number
  uiExtras?: true
  characters: { name: string; file: string; player?: boolean; gameScale?: number }[]
  items: { name: string; file: string; grip: { x: number; y: number } }[]
}

export function parseGameProfile(value: unknown): GameProfile {
  const raw = asRecord(value, '게임 프로필')
  if (raw.schemaVersion !== 1) throw new Error('게임 프로필: schemaVersion이 1이 아닙니다')
  if (raw.view !== 'side' && raw.view !== 'top') throw new Error('게임 프로필: view는 side 또는 top입니다')
  const { camera } = raw
  if (camera !== undefined && camera !== 'side' && camera !== 'top-down' && camera !== 'quarter') {
    throw new Error('게임 프로필: camera는 side, top-down 또는 quarter입니다')
  }
  const floorThickness = camera === 'quarter' && raw.floorThickness !== undefined
    ? asInt(raw.floorThickness, '게임 프로필 floorThickness', 0) : 0
  if (floorThickness > 64) throw new Error('게임 프로필 floorThickness는 0~64입니다')
  const tile = raw.tileSize === null ? null : asRecord(raw.tileSize, '게임 프로필 tileSize')
  return {
    schemaVersion: 1,
    gameId: asString(raw.gameId, '게임 프로필 gameId'),
    ...(typeof raw.name === 'string' && raw.name.trim() ? { name: raw.name.trim() } : {}),
    ...(typeof raw.folderName === 'string' && raw.folderName.trim() ? { folderName: raw.folderName.trim() } : {}),
    version: asInt(raw.version, '게임 프로필 version', 1),
    view: raw.view,
    ...(camera === undefined ? {} : { camera }),
    ...(floorThickness > 0 && { floorThickness }),
    tileSize: tile === null ? null : { width: asInt(tile.width, 'tileSize.width', 1), height: asInt(tile.height, 'tileSize.height', 1) },
    palette: raw.palette === null ? null : asArray(raw.palette, '게임 프로필 palette').map((c, i) => asString(c, `palette[${i}]`)),
    ...(raw.paletteRef === undefined ? {} : { paletteRef: raw.paletteRef === null ? null : parsePaletteRef(raw.paletteRef) }),
    style: raw.style === undefined ? null : asNullableString(raw.style, '게임 프로필 style'),
    ...(raw.styleRef === undefined ? {} : { styleRef: raw.styleRef === null ? null : parseStyleRef(raw.styleRef) }),
    referenceHeight: raw.referenceHeight === null ? null : asInt(raw.referenceHeight, '게임 프로필 referenceHeight', 1),
    ...(raw.uiExtras === true && { uiExtras: true }),
    ...(raw.screenHeight === undefined ? {} : { screenHeight: asInt(raw.screenHeight, '게임 프로필 screenHeight', 1) }),
    characters: asArray(raw.characters, '게임 프로필 characters').map((entry, i) => {
      const c = asRecord(entry, `characters[${i}]`)
      return {
        name: asString(c.name, `characters[${i}].name`),
        file: asString(c.file, `characters[${i}].file`),
        ...(c.player === true && { player: true }),
        ...(typeof c.gameScale === 'number' && Number.isFinite(c.gameScale) && c.gameScale > 0 && { gameScale: c.gameScale })
      }
    }),
    items: asArray(raw.items, '게임 프로필 items').map((entry, i) => {
      const item = asRecord(entry, `items[${i}]`)
      const grip = asRecord(item.grip, `items[${i}].grip`)
      return {
        name: asString(item.name, `items[${i}].name`),
        file: asString(item.file, `items[${i}].file`),
        grip: { x: asInt(grip.x, `items[${i}].grip.x`), y: asInt(grip.y, `items[${i}].grip.y`) }
      }
    })
  }
}

/** Drawing snapshots keep the pinned profile without live floor depth and the screen height, which only guides new sizes. */
export function drawingProfile(profile: GameProfile | null): GameProfile | null {
  if (!profile) return null
  const { floorThickness: _live, screenHeight: _screen, uiExtras: _ui, ...snapshot } = profile
  return snapshot
}
