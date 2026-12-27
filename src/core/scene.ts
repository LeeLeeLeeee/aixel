import { randomUUID } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LIGHTS, sceneGround, type GameScene, type SceneChoice, type ScenePart, type ScenePicture } from '../shared/gameScene'
import { pixelScreen } from '../shared/paint'
import { crop } from './ai/view'
import { TILE_PACK_BASES } from '../shared/tilePack'
import { framePng } from './kinds/run'
import { tilePackRoom } from './kinds/tilePack'
import { openAsset } from './asset'
import { opaqueBox } from './effectPreview'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { listAssetIds, openLibrary, readProfile } from './library'
import { getMethod } from './method'
import type { PixelDocument } from './methods/pixel/document'
import { readPalette } from './palette'
import { blankImage, decodePng, encodePng, paste, type Rgba } from './png'
import { StageStore } from './stage'
import { profilePicture } from './stages/character'
import { pictureStageOf } from './stages/kinds'
import { pngUrl } from './stages/pictures'

interface Source {
  id: string
  name: string
  date: string
  player?: boolean
  gameScale?: number
  read: () => Promise<Rgba>
}

function visible(image: Rgba): Rgba | null {
  const box = opaqueBox(image)
  if (!box) return null
  const { left, right, top, bottom } = box
  return crop(image, { x: left, y: top, width: right - left + 1, height: bottom - top + 1 })
}

function sceneChoice(value: unknown): value is SceneChoice {
  if (!value || typeof value !== 'object') return false
  const saved = value as Partial<SceneChoice>
  return !!saved.light && LIGHTS.includes(saved.light) &&
    [saved.hero, saved.background, saved.floor].every(id => id === null || typeof id === 'string')
}

const heroId = (id: string) => id.replace(/^(profile:[^/]+)\/v\d+\/characters\//, '$1/characters/')

/** Only confirmed pictures of this game or unassigned pictures are candidates. */
export async function gameScene(root: string, gameId: string, change?: Partial<SceneChoice>): Promise<GameScene> {
  if (!gameId || gameId.startsWith('.') || /[/\\]/.test(gameId)) throw new Error('게임을 다시 골라 주세요.')
  const lib = await openLibrary(root)
  const profile = await readProfile(lib, gameId)
  const height = profile.screenHeight ?? 180
  const file = join(lib.root, 'scenes', `${gameId}.json`)
  const found = await exists(file)
  const saved = found ? await readJson(file).catch(() => null) : null
  const broken = found && !sceneChoice(saved)
  const warnings = []
  if (broken) warnings.push('장면 파일을 읽지 못해 기본 장면을 엽니다. 새로 고르면 이전 파일을 따로 보관합니다.')
  const wanted = { ...(sceneChoice(saved) ? saved : {}), ...change }
  const sources: Record<ScenePart, Source[]> = { background: [], floor: [], hero: [] }
  for (const entry of profile.characters) {
    const image = await profilePicture(lib, entry).then((bytes) => visible(decodePng(bytes))).catch(() => null)
    if (image) sources.hero.push({ id: heroId(`profile:${entry.file}`), name: entry.name, player: entry.player, gameScale: entry.gameScale, date: '', read: async () => image })
  }
  const hasHero = sources.hero.length > 0
  const players = sources.hero.filter(row => row.player)
  for (const id of await listAssetIds(lib)) {
    const asset = await openAsset(lib, id).catch(() => null)
    if (!asset || (asset.meta.profile && asset.meta.profile.gameId !== gameId)) continue
    const { kind, method, name } = asset.meta
    const part = kind === 'tileset' ? 'floor' : kind === 'background' ? 'background' : !hasHero && kind === 'character' ? 'hero' : null
    if (!part) continue
    const version = await pictureStageOf(asset).then((stage) => new StageStore(asset, stage).latestVersion()).catch(() => null)
    if (!version) continue
    sources[part].push({ id, name, date: version.committedAt, read: async () => {
      const doc = version.document
      const tiles = part === 'floor' && method === 'pixel' ? doc as PixelDocument : null
      if (tiles?.finish?.kind === 'material' && tiles.finish.terrainPack) {
        const images = new Map<string, Rgba>()
        for (const [i, frame] of tiles.frames.slice(0, TILE_PACK_BASES.length).entries()) {
          images.set(TILE_PACK_BASES[i].id, decodePng(await framePng(asset, tiles, frame.id)))
        }
        for (const { id, picture } of tiles.finish.terrainPack.pictures) {
          images.set(id, decodePng(await asset.blobs.get(picture)))
        }
        // The preview room's continuous ground starts at row 5. Only repeat the deepest row below it.
        const room = tilePackRoom(tiles.width, images)
        const floor = blankImage(room.width, Math.max(1, height - sceneGround(height)))
        const start = 5 * tiles.width
        paste(floor, room, 0, -start)
        const deep = crop(room, { x: 0, y: room.height - tiles.width, width: room.width, height: tiles.width })
        for (let y = room.height - start; y < floor.height; y += tiles.width) paste(floor, deep, 0, y)
        return floor
      }
      const bytes = await getMethod(method).renderPreview(doc, { blobs: asset.blobs })
      if (!bytes) throw new Error(`${name} 그림을 읽을 수 없습니다.`)
      const image = decodePng(bytes)
      return part === 'hero' ? visible(image) ?? image : image
    } })
  }
  const options: GameScene['options'] = { background: [], floor: [], hero: [] }
  const choice: SceneChoice = { background: null, floor: null, hero: null, light: wanted.light && LIGHTS.includes(wanted.light) ? wanted.light : 'upperLeft' }
  const used = new Set<number>()
  let profileColors = profile.palette ?? []
  if (profile.paletteRef) {
    const { paletteId, version } = profile.paletteRef
    const pinned = await readPalette(lib, paletteId, version).catch(() => null)
    if (pinned) profileColors = pinned.colors
    else warnings.push(`프로필 팔레트 ${version}판을 읽을 수 없습니다.`)
  }
  const palette = new Set(profileColors.map((color) => parseInt(color.slice(1), 16)))
  const picture = async (part: ScenePart): Promise<ScenePicture | null> => {
    const rows = sources[part].sort((a, b) => b.date.localeCompare(a.date))
    const selected = part === 'hero' && wanted.hero ? heroId(wanted.hero) : wanted[part]
    let row = rows.find(({ id }) => id === selected)
    if (part === 'hero' && !wanted.hero && hasHero && rows.length > 1) {
      row = players.length === 1 ? players[0] : undefined
    } else if (!row && (part !== 'hero' || !wanted.hero)) {
      row = rows[0]
    }
    options[part] = rows.map(({ id, name }) => ({ id, name }))
    if (!row) return null
    const image = await row.read().catch(() => null)
    if (!image) {
      rows.splice(rows.indexOf(row), 1)
      return picture(part)
    }
    choice[part] = row.id
    const { data, width, height } = image
    for (let i = 0; palette.size && i < data.length; i += 4) {
      if (!data[i + 3]) continue
      const rgb = data[i] * 65536 + data[i + 1] * 256 + data[i + 2]
      if (palette.delete(rgb)) used.add(rgb)
    }
    const scale = row.gameScale ?? 1
    return { src: pngUrl(encodePng(image)), ...(scale !== 1 && { original: { width, height } }),
      width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
  }
  const background = await picture('background'), floor = await picture('floor'), hero = await picture('hero')
  const colors = profileColors.filter((color) => used.has(parseInt(color.slice(1), 16)))
  const screen = pixelScreen(height) ?? { width: Math.round(height * 16 / 9), height }
  if (change && broken) await copyFile(file, file + '.broken-' + randomUUID())
  if (change) await writeJsonAtomic(file, {
    background: wanted.background ?? null, floor: wanted.floor ?? null, hero: wanted.hero ?? null, light: choice.light
  } satisfies SceneChoice)
  return { warning: warnings.join(' ') || undefined, snapshot: { ...choice, height: hero?.height ?? 64, colors }, screen, options, pictures: { background, floor, hero } }
}
