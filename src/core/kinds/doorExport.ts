/**
 * W96 문틀 벌 (docs/contracts/w96-box-door.md): one send publishes every cell of the door set's atlas as its own prop
 * bundle in `exports/<cell id>/`, the same files a W95 door frame prop has. The door set itself has no bundle folder.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PropJson } from '../../shared/kinds'
import { DOOR_SIDE_LABELS, DOOR_SIDES, DOOR_STATE_LABELS, DOOR_STATES, type DoorSide, type DoorState, type TileKindSettings } from '../../shared/tileKinds'
import { saveAssetMeta, type AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { sha256 } from '../hash'
import { libraryPaths, type Library } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, encodePng, paste, type Rgba } from '../png'
import { StageStore, type VersionFile } from '../stage'
import { finishedKindPicture } from '../stages/pictures'

/** The fixed UUID v5 namespace of every cell id. Never changed: gw finds a cell's earlier imports by its id. */
export const DOOR_BUNDLE_NAMESPACE = '652e61a6-c5f4-4e86-a1fb-d171a5bf4350'

/** RFC 4122 UUID v5 of `<door set assetId, lower case>:<side>:<state>` in `DOOR_BUNDLE_NAMESPACE`. */
export function doorCellId(assetId: string, side: DoorSide, state: DoorState): string {
  const hash = createHash('sha1').update(Buffer.from(DOOR_BUNDLE_NAMESPACE.replaceAll('-', ''), 'hex'))
    .update(`${assetId.toLowerCase()}:${side}:${state}`).digest()
  hash[6] = (hash[6] & 0x0f) | 0x50
  hash[8] = (hash[8] & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Every cell id a door set can have, in any of its versions (each side, each state). */
export const doorCellIds = (assetId: string) => DOOR_SIDES.flatMap((side) => DOOR_STATES.map((state) => doorCellId(assetId, side, state)))

async function readExportVersion(dir: string): Promise<number> {
  const path = join(dir, 'export.json')
  if (!(await exists(path))) return 0
  const { exportVersion } = await readJson(path) as { exportVersion?: unknown }
  return Number.isSafeInteger(exportVersion) ? Number(exportVersion) : 0
}

function crop(image: Rgba, x: number, y: number, size: number): Rgba {
  const cell = blankImage(size, size)
  paste(cell, image, -x, -y)
  return cell
}

const json = (value: object) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`)

/**
 * Publishes the cells of `version` (the door set's confirmed 05) under one export version, then removes the bundles of
 * cells this version no longer has (잠김 left out on a later send). Marks the version sent like any other send.
 * `publish` is exportBundle's (passed in so this module does not import it back).
 */
export async function publishDoorSet(lib: Library, asset: AssetHandle, stage: StageStore, version: VersionFile<PixelDocument>,
  settings: Extract<TileKindSettings, { kind: 'door' }>, publish: (tmpDir: string, finalDir: string) => Promise<void>) {
  const doc = version.document
  const { tileSize: size, states, exitSet } = settings.door
  if (doc.finish?.kind !== 'door') throw new Error('문틀 벌의 마무리를 먼저 실행해 주세요.')
  if (doc.width !== states.length * size || doc.height !== DOOR_SIDES.length * size) throw new Error('문틀 그림 크기가 설정과 다릅니다.')
  if (doc.palette.length < 2) throw new Error('그림에 쓴 색이 한 가지라 게임이 이 묶음을 받지 않습니다.')
  const atlas = await finishedKindPicture(asset, doc)
  const ids = doorCellIds(asset.meta.assetId)
  const exportVersion = Math.max(asset.meta.lastExportVersion, ...await Promise.all(ids.map((id) => readExportVersion(libraryPaths.export(lib.root, id))))) + 1
  const exportedAt = new Date().toISOString()
  const published: { dir: string; exportJson: Record<string, unknown> }[] = []
  for (const [row, side] of DOOR_SIDES.entries()) {
    for (const [column, state] of states.entries()) {
      const assetId = doorCellId(asset.meta.assetId, side, state)
      const prop: PropJson = {
        footprint: [1, 1], tileSize: size, anchor: [Math.floor(size / 2), size],
        collision: { x: 0, y: size - Math.max(1, size / 8), width: size, height: Math.max(1, size / 8) },
        exitFrame: true, exitSide: side, exitState: state, exitSet, exitLayer: 'floor'
      }
      const files: Record<string, Buffer> = {
        'asset.json': json({ version: 1, kind: 'prop', palette: { file: null, colors: doc.palette } }),
        'prop.png': encodePng(crop(atlas, column * size, row * size, size)),
        'prop.json': json(prop)
      }
      const exportJson = {
        version: 2, libraryId: lib.info.libraryId, assetId, exportVersion, exportedAt, kind: 'prop',
        name: `${asset.meta.name} · ${DOOR_SIDE_LABELS[side]} ${DOOR_STATE_LABELS[state]}`, motions: {},
        files: Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, sha256(bytes)])),
        profile: asset.meta.profile,
        rig: { body: null, weaponPart: false, hasPartRig: false },
        doorSet: { assetId: asset.meta.assetId.toLowerCase(), side, state }
      }
      const tmp = join(libraryPaths.exports(lib.root), `.tmp-${assetId}-${randomBytes(4).toString('hex')}`)
      try {
        await mkdir(tmp, { recursive: true })
        for (const [path, bytes] of Object.entries(files)) await writeFile(join(tmp, path), bytes)
        await writeFile(join(tmp, 'export.json'), json(exportJson))
        await publish(tmp, libraryPaths.export(lib.root, assetId))
      } catch (error) {
        await rm(tmp, { recursive: true, force: true })
        throw error
      }
      published.push({ dir: libraryPaths.export(lib.root, assetId), exportJson })
    }
  }
  // 조건 1: a cell this version does not have leaves no bundle behind, so gw sees it 빠짐.
  const kept = new Set(published.map(({ exportJson }) => exportJson.assetId))
  const present = new Set(await readdir(libraryPaths.exports(lib.root)).catch(() => [] as string[]))
  for (const id of ids) if (!kept.has(id) && present.has(id)) await rm(libraryPaths.export(lib.root, id), { recursive: true, force: true })
  asset.meta.lastExportVersion = exportVersion
  await saveAssetMeta(asset)
  await writeJsonAtomic(join(stage.dir, 'exported', `v${version.version}.json`), { exportVersion, documentHash: version.documentHash })
  return { ...published[0], cells: published.length }
}
