import { join } from 'node:path'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, openLibrary, type Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { facing, type Camera } from './facing'

export const WALKER_COLORS = ['#2a1d3a', '#7d4bb0', '#b98ae0', '#e8b04a', '#c06a2c', '#f6f1e4']
const [EDGE, SHELL, SHINE, UPPER, LOWER, EYE] = WALKER_COLORS
export const WALKER_SIZE = 96

type Cell = readonly [number, number]
/** The colour of a spot of the picture that looks right. */
type Paint = (x: number, y: number) => string | null
interface Part { name: string; parent: string | null; pivot: Cell; paint: Paint }

/** A thick line with a dark edge. */
const stick = (from: Cell, to: Cell, thick: number, color: string): Paint => {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]]
  return (x, y) => {
    const along = Math.max(0, Math.min(1, ((x - from[0]) * dx + (y - from[1]) * dy) / (dx * dx + dy * dy)))
    const off = Math.hypot(x - from[0] - dx * along, y - from[1] - dy * along)
    return off > thick ? null : off > thick - 1 ? EDGE : color
  }
}

/** A shell with an eye on each side that is seen. */
const shell = (y0: number, eyes: number[]): Paint => (x, y) => {
  const far = Math.hypot((x - 47) / 19, (y - y0) / 11)
  if (far > 1) return null
  if (eyes.some((eye) => Math.abs(y - y0 - eye) < 1) && Math.abs(x - 59.5) < 1) return EYE
  return far > 0.88 ? EDGE : y < y0 - 3 && far < 0.7 ? SHINE : SHELL
}

/** Back to front, looking right. Four legs, each of an upper and a lower part; the joints are the pivots. */
function parts(camera: Camera): Part[] {
  const body = camera === 'top-down' ? 47 : 40
  const pairs = [['front', 57, 1], ['hind', 37, -1]] as const
  const sides = [['left', -1], ['right', 1]] as const
  const leg = (place: string, x: number, ahead: number, side: string, down: number): Part[] => {
    const [hip, knee, foot]: Cell[] = camera === 'top-down' ? [[x, 47 + down * 7], [x + ahead * 6, 47 + down * 22], [x + ahead * 14, 47 + down * 38]]
      // Standing: from the side on one line, at a slant the far feet higher up.
      : camera === 'side' ? [[x + down * 2, 47], [x + down * 2 + ahead * 9, 60], [x + down * 3 + ahead * 5, 78]]
        : [[x, 42 + down * 5], [x + ahead * 9, 56 + down * 6], [x + ahead * 9, 71 + down * 7]]
    return [
      { name: `lower_${place}_${side}`, parent: `upper_${place}_${side}`, pivot: knee, paint: stick(knee, foot, 2, LOWER) },
      { name: `upper_${place}_${side}`, parent: 'shell', pivot: hip, paint: stick(hip, knee, 3, UPPER) }
    ]
  }
  const legs = pairs.flatMap(([place, x, ahead]) => sides.map(([side, down]) => ({ down, parts: leg(place, x, ahead, side, down) })))
  const trunk: Part = { name: 'shell', parent: null, pivot: [47, body], paint: shell(body, camera === 'top-down' ? [-4.5, 4.5] : [2]) }
  if (camera === 'top-down') return [...legs.flatMap((one) => one.parts), trunk]
  return [...legs.filter(({ down }) => down < 0).flatMap((one) => one.parts), trunk, ...legs.filter(({ down }) => down > 0).flatMap((one) => one.parts)]
}

/** The body of a quarter view leans half as far as its way goes down the screen. */
const drawn = (camera: Camera) => facing(camera, WALKER_SIZE, Math.atan(0.5) / 2)
const cells = (camera: Camera, paint: Paint): [Cell, string][] => {
  const { from } = drawn(camera)
  return Array.from({ length: WALKER_SIZE ** 2 }, (_, i): Cell => [i % WALKER_SIZE, Math.floor(i / WALKER_SIZE)]).flatMap((at): [Cell, string][] => {
    const color = paint(...from(at))
    return color ? [[at, color]] : []
  })
}

export function walkerPicture(camera: Camera = 'top-down'): Rgba {
  const image = blankImage(WALKER_SIZE, WALKER_SIZE)
  for (const { paint } of parts(camera)) for (const [[x, y], color] of cells(camera, paint)) setPixel(image, x, y, color)
  return image
}

/** Confirms the walker's parts in 06, joints and all. */
async function confirmParts(asset: AssetHandle, camera: Camera): Promise<void> {
  const all = parts(camera)
  const { to } = drawn(camera)
  const rig: RigFolderJson = {
    version: 1, char: 'walker', body: 'custom', canvas: [WALKER_SIZE, WALKER_SIZE], ground_y: WALKER_SIZE - 1, height: WALKER_SIZE - 4,
    bones: all.toSorted((a, b) => (a.parent === null ? 0 : a.parent === 'shell' ? 1 : 2) - (b.parent === null ? 0 : b.parent === 'shell' ? 1 : 2))
      .map(({ name, parent, pivot }) => ({ name, parent, pivot: to(pivot), radius: 3, part: name })), ik: {},
    slots: all.map(({ name }) => ({ name, bone: name, part: name, bones: [name] })),
    tips: {}, rest: null, edits: [], symbols: { '.': null, ...Object.fromEntries(WALKER_COLORS.map((color, i) => [i + 1, color])) }, base: 'base.png'
  }
  const rows = Object.fromEntries(all.map(({ name, paint }) => {
    const own = cells(camera, paint)
    const [xs, ys] = [own.map(([[x]]) => x), own.map(([[, y]]) => y)]
    const at: [number, number] = [Math.min(...xs), Math.min(...ys)]
    const grid = Array.from({ length: Math.max(...ys) - at[1] + 1 }, () => Array<string>(Math.max(...xs) - at[0] + 1).fill('.'))
    for (const [[x, y], color] of own) grid[y - at[1]][x - at[0]] = String(WALKER_COLORS.indexOf(color) + 1)
    return [name, { at, rows: grid.map((row) => row.join('')) }]
  }))
  const { layer } = await readRigFolder({ rig, parts: rows }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const stage = new StageStore<PixelDocument>(asset, '06-parts')
  await stage.createDraft({ ...pixelDocument(WALKER_SIZE, WALKER_SIZE, [...WALKER_COLORS]), layers: [layer] }, 'human', { inputs: [], startedFrom: null })
  await stage.commitVersion('human')
}

/** W222: a character on four legs, with its picture and its 06 confirmed. */
export async function walkerCharacter(lib: Library, camera: Camera = 'top-down'): Promise<AssetHandle> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'garden.json'), {
    schemaVersion: 1, gameId: 'garden', name: '정원', version: 1, view: camera === 'side' ? 'side' : 'top', camera, referenceHeight: 32,
    tileSize: { width: 16, height: 16 }, palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name: '보라딱지', request: '네 다리로 걷는 딱지 벌레', gameId: 'garden' })
  const document = pixelDocument(WALKER_SIZE, WALKER_SIZE, [...WALKER_COLORS], await asset.blobs.put(encodePng(walkerPicture(camera)), 'png'))
  for (const stageId of ['02-pixel', '04-touch']) {
    const stage = new StageStore<PixelDocument>(asset, stageId)
    await stage.createDraft(document, 'human', { inputs: [], startedFrom: null })
    await stage.commitVersion('human')
  }
  await confirmParts(asset, camera)
  return openAsset(await openLibrary(lib.root), asset.meta.assetId)
}
