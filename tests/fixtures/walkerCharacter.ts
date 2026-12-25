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

export const WALKER_COLORS = ['#2a1d3a', '#7d4bb0', '#b98ae0', '#e8b04a', '#c06a2c', '#f6f1e4']
const [EDGE, SHELL, SHINE, UPPER, LOWER, EYE] = WALKER_COLORS
export const WALKER_SIZE = 96

type Cell = readonly [number, number]
type Paint = Map<string, string>
interface Part { name: string; parent: string | null; pivot: Cell; paint: Paint }

/** A thick line with a dark edge. */
function stick(from: Cell, to: Cell, thick: number, color: string): Paint {
  const paint: Paint = new Map()
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]]
  for (let y = 0; y < WALKER_SIZE; y++) for (let x = 0; x < WALKER_SIZE; x++) {
    const along = Math.max(0, Math.min(1, ((x - from[0]) * dx + (y - from[1]) * dy) / (dx * dx + dy * dy)))
    const off = Math.hypot(x - from[0] - dx * along, y - from[1] - dy * along)
    if (off <= thick) paint.set(`${x},${y}`, off > thick - 1 ? EDGE : color)
  }
  return paint
}

/** Looking right: a shell with two eyes. */
function shell(): Paint {
  const paint: Paint = new Map()
  for (let y = 0; y < WALKER_SIZE; y++) for (let x = 0; x < WALKER_SIZE; x++) {
    const far = Math.hypot((x - 47) / 19, (y - 47) / 11)
    if (far <= 1) paint.set(`${x},${y}`, far > 0.88 ? EDGE : y < 44 && far < 0.7 ? SHINE : SHELL)
  }
  for (const y of [42, 43, 51, 52]) for (const x of [59, 60]) paint.set(`${x},${y}`, EYE)
  return paint
}

/** Back to front, looking right. Four legs, each of an upper and a lower part; the joints are the pivots. */
function parts(): Part[] {
  const legs = ([['front', 57, 1], ['hind', 37, -1]] as const).flatMap(([place, x, ahead]) => ([['left', -1], ['right', 1]] as const).flatMap(([side, down]): Part[] => {
    const [hip, knee, foot]: Cell[] = [[x, 47 + down * 7], [x + ahead * 6, 47 + down * 22], [x + ahead * 14, 47 + down * 38]]
    return [
      { name: `lower_${place}_${side}`, parent: `upper_${place}_${side}`, pivot: knee, paint: stick(knee, foot, 2, LOWER) },
      { name: `upper_${place}_${side}`, parent: 'shell', pivot: hip, paint: stick(hip, knee, 3, UPPER) }
    ]
  }))
  return [...legs, { name: 'shell', parent: null, pivot: [47, 47], paint: shell() }]
}

/** Turned to look down, as a character's own picture does. */
const down = ([x, y]: Cell): [number, number] => [WALKER_SIZE - 1 - y, x]
const cells = (paint: Paint): [Cell, string][] => [...paint].map(([at, color]) => [down(at.split(',').map(Number) as [number, number]), color])

export function walkerPicture(): Rgba {
  const image = blankImage(WALKER_SIZE, WALKER_SIZE)
  for (const { paint } of parts()) for (const [[x, y], color] of cells(paint)) setPixel(image, x, y, color)
  return image
}

/** Confirms the walker's parts in 06, joints and all. */
async function confirmParts(asset: AssetHandle): Promise<void> {
  const all = parts()
  const rig: RigFolderJson = {
    version: 1, char: 'walker', body: 'custom', canvas: [WALKER_SIZE, WALKER_SIZE], ground_y: WALKER_SIZE - 1, height: WALKER_SIZE - 4,
    bones: all.toSorted((a, b) => (a.parent === null ? 0 : a.parent === 'shell' ? 1 : 2) - (b.parent === null ? 0 : b.parent === 'shell' ? 1 : 2))
      .map(({ name, parent, pivot }) => ({ name, parent, pivot: down(pivot), radius: 3, part: name })), ik: {},
    slots: all.map(({ name }) => ({ name, bone: name, part: name, bones: [name] })),
    tips: {}, rest: null, edits: [], symbols: { '.': null, ...Object.fromEntries(WALKER_COLORS.map((color, i) => [i + 1, color])) }, base: 'base.png'
  }
  const drawn = Object.fromEntries(all.map(({ name, paint }) => {
    const own = cells(paint)
    const [xs, ys] = [own.map(([[x]]) => x), own.map(([[, y]]) => y)]
    const at: [number, number] = [Math.min(...xs), Math.min(...ys)]
    const rows = Array.from({ length: Math.max(...ys) - at[1] + 1 }, () => Array<string>(Math.max(...xs) - at[0] + 1).fill('.'))
    for (const [[x, y], color] of own) rows[y - at[1]][x - at[0]] = String(WALKER_COLORS.indexOf(color) + 1)
    return [name, { at, rows: rows.map((row) => row.join('')) }]
  }))
  const { layer } = await readRigFolder({ rig, parts: drawn }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const stage = new StageStore<PixelDocument>(asset, '06-parts')
  await stage.createDraft({ ...pixelDocument(WALKER_SIZE, WALKER_SIZE, [...WALKER_COLORS]), layers: [layer] }, 'human', { inputs: [], startedFrom: null })
  await stage.commitVersion('human')
}

/** W222: a top-view character on four legs, with its picture and its 06 confirmed. */
export async function walkerCharacter(lib: Library): Promise<AssetHandle> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'garden.json'), {
    schemaVersion: 1, gameId: 'garden', name: '정원', version: 1, view: 'top', camera: 'top-down', referenceHeight: 32,
    tileSize: { width: 16, height: 16 }, palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name: '보라딱지', request: '네 다리로 걷는 딱지 벌레', gameId: 'garden' })
  const document = pixelDocument(WALKER_SIZE, WALKER_SIZE, [...WALKER_COLORS], await asset.blobs.put(encodePng(walkerPicture()), 'png'))
  for (const stageId of ['02-pixel', '04-touch']) {
    const stage = new StageStore<PixelDocument>(asset, stageId)
    await stage.createDraft(document, 'human', { inputs: [], startedFrom: null })
    await stage.commitVersion('human')
  }
  await confirmParts(asset)
  return openAsset(await openLibrary(lib.root), asset.meta.assetId)
}
