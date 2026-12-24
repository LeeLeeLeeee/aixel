/**
 * W201 이어 보기: the drawn motions, and the rooms of the game the character goes to. The game's folder is the one
 * game-workbench keeps for the same game id. aixel only reads there; anything missing means no room behind the picture.
 */
import { app, ipcMain } from 'electron'
import { readdir, readFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { openAsset } from '../core/asset'
import { exists, readJson } from '../core/fsx'
import { openLibrary } from '../core/library'
import { decodePng } from '../core/png'
import { pngUrl } from '../core/stages/pictures'
import { sequenceMotions } from '../core/stages/sequence'
import { SEQUENCE_IPC, type AixelSequenceApi, type SequenceGame, type SequenceRoom } from '../shared/sequence'

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const isPoint = (value: unknown): value is [number, number] => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
const list = (value: unknown): Json[] => Array.isArray(value) ? value.filter(isRecord) : []
const readRecord = async (path: string): Promise<Json> => {
  const value = await readJson(path).catch(() => null)
  return isRecord(value) ? value : {}
}

/** The game's screen as Workbench's `roomViewport` and `gameWindowSize` read it; null when the game is not enlarged. */
export function gameScreenOf(project: string): { width: number; height: number } | null {
  const value = (key: string): string | undefined => new RegExp(`^${key}\\s*=\\s*"?([^"\\n;]*)`, 'm').exec(project)?.[1].trim()
  const section = /^\[workbench_pixel_screen\]\n([^[]*)/m.exec(project)?.[1] ?? ''
  const pixelScreen = /^enabled\s*=\s*true/m.test(section)
  const own = { width: Number(value('window/size/viewport_width')) || 480, height: Number(value('window/size/viewport_height')) || 270 }
  if (!pixelScreen && !/^(viewport|canvas_items)$/.test(value('window/stretch/mode') ?? '')) return null
  return pixelScreen && !/^own_size\s*=\s*true/m.test(section) && Math.min(own.width / 480, own.height / 270) >= 2 ? { width: 480, height: 270 } : own
}

/** Floor tops of a side room: runs of solid cells with nothing solid over them. */
function floorsOf(pass: unknown, tile: number): SequenceRoom['floors'] {
  const rows = Array.isArray(pass) ? pass.filter((row) => typeof row === 'string') : []
  const solid = (x: number, y: number): boolean => ['#', '='].includes(rows[y]?.[x] ?? '')
  return rows.flatMap((row, y) => {
    const floors: SequenceRoom['floors'] = []
    for (let x = 0; y && x < row.length; x++) {
      if (!solid(x, y) || solid(x, y - 1)) continue
      const from = x
      while (solid(x + 1, y) && !solid(x + 1, y - 1)) x++
      floors.push({ left: from * tile, right: (x + 1) * tile, y: y * tile })
    }
    return floors
  })
}

/** Fields of a room picture that change nothing while the room stands still. */
const PLAIN = ['id', 'file', 'at', 'layer', 'order', 'lit', 'parallax']

async function readRoom(folder: string): Promise<SequenceRoom | null> {
  const map = await readRecord(join(folder, 'map.json'))
  const { size, tileSize } = map
  if (!isPoint(size) || typeof tileSize !== 'number' || !(tileSize > 0)) return null
  const [width, height] = [size[0] * tileSize, size[1] * tileSize]
  const picture = async (file: unknown, x: number, y: number) => {
    const path = typeof file === 'string' ? resolve(folder, file) : ''
    if (!path.startsWith(folder + sep)) throw new Error('방 폴더 밖의 그림입니다')
    const bytes = await readFile(path)
    decodePng(bytes)
    return { src: pngUrl(bytes), x, y }
  }
  const back = list(map.pictures).filter(({ layer }) => layer === 'back').sort((a, b) => Number(a.order) - Number(b.order))
  const origin = isRecord(map.preview) && isPoint(map.preview.origin) ? map.preview.origin : [0, 0]
  // Repeated, cropped or turned pictures are drawn by the game's own rules: the saved picture of the whole room, its people included, is right.
  const pictures = back.every((entry) => isPoint(entry.at) && Object.keys(entry).every((key) => PLAIN.includes(key)))
    ? await Promise.all([...back.map(({ file, at }) => picture(file, ...at as [number, number])), picture('map-ground.png', 0, 0)])
    : [await picture('map-preview.png', 0 - origin[0], 0 - origin[1])]
  const floors = map.view === 'side' ? floorsOf(map.pass, tileSize) : []
  const actors = list(map.actors)
  const at = (actors.find(({ tag }) => tag === 'player') ?? actors[0])?.at
  const [x, y] = isPoint(at) ? at : [width / 2, height / 2]
  const under = floors.filter((floor) => x >= floor.left && x < floor.right).sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y))[0]
  const { displayName } = await readRecord(join(folder, 'asset.json'))
  return { id: basename(folder), name: typeof displayName === 'string' ? displayName : basename(folder), width, height, pictures, floors, start: { x, y: under?.y ?? y } }
}

export async function sequenceGame(config: string, gameId: string | undefined): Promise<SequenceGame | null> {
  const game = gameId && list((await readRecord(config)).games).find(({ id }) => id === gameId)
  if (!game || typeof game.path !== 'string' || !await exists(join(game.path, 'project.godot'))) return null
  const project = await readFile(join(game.path, 'project.godot'), 'utf8')
  const { characterDir } = await readRecord(join(game.path, '.workbench', 'settings.json'))
  const root = resolve(game.path, typeof characterDir === 'string' ? characterDir : 'assets/characters')
  const folders = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map(({ name }) => join(root, name)).sort()
  const rooms = await Promise.all(folders.map((folder) => readRoom(folder).catch(() => null)))
  const name = [game.displayName, game.name].find((value) => typeof value === 'string' && value.trim())
  return { name: typeof name === 'string' ? name : basename(game.path), screen: gameScreenOf(project), rooms: rooms.filter((room) => room !== null) }
}

export function registerSequenceIpc(): void {
  ipcMain.handle(SEQUENCE_IPC.motions, (_event, ...[target, only]: Parameters<AixelSequenceApi['motions']>) => sequenceMotions(target, only))
  ipcMain.handle(SEQUENCE_IPC.game, async (_event, ...[target]: Parameters<AixelSequenceApi['game']>) => {
    const { meta } = await openAsset(await openLibrary(target.root), target.assetId)
    return sequenceGame(process.env.AIXEL_WORKBENCH_CONFIG ?? join(app.getPath('appData'), 'game-workbench', 'config.json'), meta.profile?.gameId)
  })
}
