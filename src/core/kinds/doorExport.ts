/**
 * W96 문틀 벌 (docs/contracts/w96-box-door.md): one send publishes every cell of the door set's atlas as its own prop
 * bundle in `exports/<cell id>/`, the same files a W95 door frame prop has. The door set itself has no bundle folder.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PropJson } from '../../shared/kinds'
import { DOOR_SIDE_LABELS, DOOR_STATE_LABELS, DOOR_STATES, doorCell, doorFrames, type DoorSettings, type DoorSide, type DoorState, type DoorWallHeight, type TileKindSettings } from '../../shared/tileKinds'
import { saveAssetMeta, type AssetHandle } from '../asset'
import { exists, readJson, writeFileAtomic, writeJsonAtomic } from '../fsx'
import { sha256 } from '../hash'
import { gameExportDir, publishedDir } from '../gameExport'
import { readProfile, type Library } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, encodePng, paste, type Rgba } from '../png'
import { StageStore, type VersionFile } from '../stage'
import { finishedKindPicture } from '../stages/pictures'
import { exitSetClash, libraryExitSets } from './exitSets'

/** The fixed UUID v5 namespace of every cell id. Never changed: gw finds a cell's earlier imports by its id. */
export const DOOR_BUNDLE_NAMESPACE = '652e61a6-c5f4-4e86-a1fb-d171a5bf4350'

/**
 * RFC 4122 UUID v5 of `<door set assetId, lower case>:<side>:<state>` in `DOOR_BUNDLE_NAMESPACE`. A quarter set's
 * low frames add `:low`; its high frames keep the top-down name (a set is one view or the other).
 */
export function doorCellId(assetId: string, side: DoorSide, state: DoorState, height?: DoorWallHeight): string {
  const hash = createHash('sha1').update(Buffer.from(DOOR_BUNDLE_NAMESPACE.replaceAll('-', ''), 'hex'))
    .update(`${assetId.toLowerCase()}:${side}:${state}${height === 'low' ? ':low' : ''}`).digest()
  hash[6] = (hash[6] & 0x0f) | 0x50
  hash[8] = (hash[8] & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Every cell id a door set of `view` can have, in any of its versions: each frame (a quarter set's low ones too), each state. */
export const doorCellIds = (assetId: string, view: DoorSettings['view'] = 'top-down') =>
  doorFrames({ view }).flatMap(({ side, height }) => DOOR_STATES.map((state) => doorCellId(assetId, side, state, height)))

async function readExportVersion(dir: string): Promise<number> {
  const path = join(dir, 'export.json')
  if (!(await exists(path))) return 0
  const { exportVersion } = await readJson(path) as { exportVersion?: unknown }
  return Number.isSafeInteger(exportVersion) ? Number(exportVersion) : 0
}

function crop(image: Rgba, x: number, y: number, width: number, height: number): Rgba {
  const cell = blankImage(width, height)
  paste(cell, image, -x, -y)
  return cell
}

const json = (value: object) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`)

/** Renames `from` to `to`; false (nothing moved) only when `from` is not there. Any other error is thrown. */
async function moveIfThere(from: string, to: string): Promise<boolean> {
  try {
    await rename(from, to)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** The collision row at the frame's foot: one eighth of a cell, in whole pixels (gw takes integers only). */
export const doorCollision = (size: number) => ({ x: 0, y: size - Math.max(1, Math.round(size / 8)), width: size, height: Math.max(1, Math.round(size / 8)) })

/**
 * A quarter frame's prop.json placement, the wall piece's (docs/contracts/w96-quarter-box-wall.md): a T × 2T picture
 * whose anchor is the floor diamond's centre [T/2, H + round(T/4)], H = 3T/2, and whose collision is that diamond's box.
 */
export function quarterDoorPlacement(size: number) {
  const high = (3 * size) / 2
  return { anchor: [size / 2, high + Math.floor((size + 2) / 4)] as [number, number], collision: { x: 0, y: high, width: size, height: size / 2 } }
}

/**
 * Publishes the cells of `version` (the door set's confirmed 05) under one export version and removes the bundles of
 * cells this version no longer has (잠김 left out on a later send), as one change: every cell is written to a temp
 * folder first; then the old bundles (the cells written and the cells dropped) are moved aside and the new ones moved in,
 * then writes the asset's export version and the stage's sent mark. The library proof is written last, so Workbench
 * can use the cell list only once the whole set is published. A failed send restores the previous bundles and marks.
 */
export async function publishDoorSet(lib: Library, asset: AssetHandle, stage: StageStore, version: VersionFile<PixelDocument>,
  settings: Extract<TileKindSettings, { kind: 'door' }>, targetProfile?: { gameId: string; version: number }) {
  const doc = version.document
  const { tileSize: size, states, exitSet } = settings.door
  const quarter = settings.door.view === 'quarter'
  const cell = doorCell(settings.door)
  const frames = doorFrames(settings.door)
  if (doc.finish?.kind !== 'door') throw new Error('문틀 벌의 마무리를 먼저 실행해 주세요.')
  if (doc.width !== states.length * cell.width || doc.height !== frames.length * cell.height) throw new Error('문틀 그림 크기가 설정과 다릅니다.')
  if (doc.palette.length < 2) throw new Error('그림에 쓴 색이 한 가지라 게임이 이 묶음을 받지 않습니다.')
  const clash = exitSetClash(await libraryExitSets(lib), exitSet, 'door', asset.meta.assetId)
  if (clash) throw new Error(clash)
  const atlas = await finishedKindPicture(asset, doc)
  const publishedIds = frames.flatMap(({ side, height }) => states.map((state) => doorCellId(asset.meta.assetId, side, state, height)))
  const ids = doorCellIds(asset.meta.assetId, settings.door.view)
  const destination = (id: string) => gameExportDir(lib.root, id, targetProfile?.gameId)
  // A send stopped in the middle of its moves left bundles aside: they go back first.
  for (const id of ids) {
    const left = await publishedDir(lib, id, 'prop', targetProfile?.gameId ?? null)
    if (left !== destination(id)) await rename(left, destination(id))
  }
  const exportVersion = Math.max(asset.meta.lastExportVersion, ...await Promise.all(ids.map((id) => readExportVersion(destination(id))))) + 1
  const exportedAt = new Date().toISOString()
  const root = dirname(destination(ids[0]))
  await mkdir(root, { recursive: true })
  const sentMark = doorSentMark(stage, version.version, targetProfile?.gameId)
  const previousMark = await readFile(sentMark).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  let wroteSentMark = false
  const run = randomBytes(4).toString('hex')
  const cells: { id: string; tmp: string; exportJson: Record<string, unknown> }[] = []
  const moved: { id: string; aside: string | null; placed: boolean }[] = []
  const lastExportVersion = asset.meta.lastExportVersion
  try {
    for (const [row, { side, height }] of frames.entries()) {
      for (const [column, state] of states.entries()) {
        const id = doorCellId(asset.meta.assetId, side, state, height)
        // A quarter frame stands like its wall piece and is told apart by its height; it neither lies flat nor flips.
        const prop: PropJson = quarter
          ? { footprint: [1, 1], tileSize: size, ...quarterDoorPlacement(size), exitFrame: true, exitSide: side, exitState: state, exitSet, exitWallHeight: height }
          : { footprint: [1, 1], tileSize: size, anchor: [Math.floor(size / 2), size], collision: doorCollision(size),
            exitFrame: true, exitSide: side, exitState: state, exitSet, exitLayer: 'floor' }
        const files: Record<string, Buffer> = {
          'asset.json': json({ version: 1, kind: 'prop', palette: { file: null, colors: doc.palette } }),
          'prop.png': encodePng(crop(atlas, column * cell.width, row * cell.height, cell.width, cell.height)),
          'prop.json': json(prop)
        }
        const exportJson = {
          version: 2, libraryId: lib.info.libraryId, assetId: id, exportVersion, exportedAt, kind: 'prop',
          name: `${asset.meta.name} · ${DOOR_SIDE_LABELS[side]}${height === 'low' ? ' 낮게' : ''} ${DOOR_STATE_LABELS[state]}`, motions: {},
          files: Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, sha256(bytes)])),
          profile: asset.meta.profile,
          ...(targetProfile && { targetProfile }),
          rig: { body: null, weaponPart: false, hasPartRig: false },
          doorSet: { assetId: asset.meta.assetId.toLowerCase(), side, state, ...(height && { height }), cells: publishedIds }
        }
        const tmp = join(root, `.tmp-${id}-${run}`)
        cells.push({ id, tmp, exportJson })
        await mkdir(tmp, { recursive: true })
        for (const [path, bytes] of Object.entries(files)) await writeFile(join(tmp, path), bytes)
        await writeFile(join(tmp, 'export.json'), json(exportJson))
      }
    }
    // Every cell is written: the old bundles go aside (조건 1: a cell this version does not have keeps none), the new come in.
    if (targetProfile && (await readProfile(lib, targetProfile.gameId)).version !== targetProfile.version) {
      throw new Error('받는 게임 프로필이 바뀌었습니다. 다시 보내 주세요.')
    }
    const written = new Map(cells.map((cell) => [cell.id, cell]))
    for (const id of ids) {
      const aside = join(root, `.old-${id}-${run}`)
      const entry = { id, aside: await moveIfThere(destination(id), aside) ? aside : null, placed: false }
      moved.push(entry)
      const cell = written.get(id)
      if (cell) {
        await rename(cell.tmp, destination(id))
        entry.placed = true
      }
    }
    asset.meta.lastExportVersion = exportVersion
    await saveAssetMeta(asset)
    await writeJsonAtomic(sentMark, { exportVersion, documentHash: version.documentHash })
    wroteSentMark = true
    const assetId = asset.meta.assetId.toLowerCase()
    await writeJsonAtomic(join(root, '.door-sets', assetId + '.json'), {
      version: 1, libraryId: lib.info.libraryId, assetId, exportVersion, cells: publishedIds
    })
  } catch (error) {
    // When even the undo fails, an earlier mark of this version would say it is sent: it goes, so the send can be tried again.
    try {
      await undoDoorMoves(destination, moved)
      if (wroteSentMark && previousMark) await writeFileAtomic(sentMark, previousMark)
      if (wroteSentMark && !previousMark) await rm(sentMark, { force: true })
    } catch {
      await rm(sentMark, { force: true }).catch(() => undefined)
    }
    await Promise.all(cells.map(({ tmp }) => rm(tmp, { recursive: true, force: true })))
    if (asset.meta.lastExportVersion !== lastExportVersion) {
      asset.meta.lastExportVersion = lastExportVersion
      await saveAssetMeta(asset).catch(() => undefined)
    }
    throw error
  }
  await Promise.all(moved.map(({ aside }) => aside ? rm(aside, { recursive: true, force: true }) : null))
  return { dir: destination(cells[0].id), exportJson: cells[0].exportJson, cells: cells.length }
}

/** Puts the library's bundles back as they were before a send that failed part way. */
async function undoDoorMoves(destination: (id: string) => string, moved: readonly { id: string; aside: string | null; placed: boolean }[]) {
  for (const { id, aside, placed } of [...moved].reverse()) {
    const dir = destination(id)
    if (placed) await rm(dir, { recursive: true, force: true })
    if (aside) await rename(aside, dir)
  }
}

export function doorSentMark(stage: StageStore, version: number, gameId?: string | null): string {
  const marks = join(stage.dir, 'exported')
  return join(gameId ? join(marks, gameId) : marks, `v${version}.json`)
}
