import { readdir, readFile, realpath } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import type { MotionPlan } from '../shared/motions'
import type { RigMotionPlan } from '../shared/rig'
import { createAsset, motionIdFor, saveAssetMeta, type AssetHandle, type ReservedAsset } from './asset'
import { writeExportBundle } from './exportBundle'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { sha256 } from './hash'
import type { Library } from './library'
import { parseAsepriteForComparison } from './methods/pixel/aseprite'
import { PIXEL_SCHEMA_VERSION, type Frame, type PixelDocument } from './methods/pixel/document'
import { partrigMotionPlan, partrigSetup } from './methods/pixel/partrigPose'
import type { PartrigMotionJson, RigFolderJson, RigFolderPart, RigPosesJson } from './methods/pixel/rigFolder'
import { poseFromJson, readPartrig, readRigFolder, type PartrigFolder } from './methods/pixel/rigFolderIo'
import { PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { confirmMigrationStage, countDifferentCells, MigrationDeferred, migrationProfile, type MigrationDifference } from './migrateShared'
import { readPaletteFile } from './palette'
import { encodePng } from './png'
import { StageStore } from './stage'
import { JOINTS, PARTS, TOUCH, defaultsFor, writeCharacterSpec } from './stages/character'
import { motionStageId, settingsPath, type MotionSettings } from './stages/motions'
import { rigFileName } from './stages/rigPython'
import { versionRef } from './stages/state'

async function json<T>(path: string): Promise<T> {
  return await readJson(path) as T
}

async function dataPath(root: string, path: string): Promise<string> {
  const full = await realpath(resolve(root, path))
  const rel = relative(root, full)
  if (rel === '..' || rel.startsWith('..' + sep)) throw new Error(`partrig 데이터 폴더 밖의 경로입니다: ${path}`)
  return full
}

async function records<T>(folder: string, skip?: string): Promise<T[]> {
  const names = (await readdir(folder, { withFileTypes: true })).filter((file) => file.isFile() && file.name !== skip && file.name.endsWith('.json'))
  return Promise.all(names.map(({ name }) => json<T>(join(folder, name))))
}

/**
 * The variant files parts.json lists, in its layer order (as partrig reads them): `parts/<part>.<variant>.json`.
 * Other JSON files in parts/ (a saved tool answer, say) are not variants. A file may leave out `part` and `variant`.
 */
async function partrigVariants(partsDir: string, parts: PartrigFolder['parts']): Promise<PartrigFolder['variants']> {
  return Promise.all(parts.layers.flatMap((layer) => layer.variants.map(async (variant) => {
    const file = join(partsDir, `${layer.part}.${variant}.json`)
    if (!(await exists(file))) throw new Error(`parts.json에 적힌 모양 파일이 없습니다: parts/${layer.part}.${variant}.json`)
    return { ...await json<PartrigFolder['variants'][number]>(file), part: layer.part, variant }
  })))
}

async function readSetup(folder: string, supplied: string | undefined) {
  const path = supplied ? resolve(supplied) : join(folder, 'rig.json')
  if (!(await exists(path))) {
    if (supplied) throw new Error(`기준 리그가 없습니다: ${path}`)
    return null
  }
  const rig = await json<RigFolderJson>(path)
  const parts: Record<string, RigFolderPart> = {}
  for (const { part } of rig.slots) {
    if (part === null) continue
    const id = rigFileName(part)
    parts[id] = await json<RigFolderPart>(resolve(path, '..', 'parts', `${id}.json`))
  }
  return { rig, parts }
}

type LegacyPlan = Omit<RigPosesJson, 'poses'> & { poses: (Partial<RigPosesJson['poses'][number]> & { frame: number })[] }

function motionPlan(motion: PartrigMotionJson, frames: Frame[], data: LegacyPlan | null, loop: boolean): MotionPlan {
  const plan: MotionPlan = {
    kind: 'rig',
    rows: motion.frames.map((frame) => ({ pose: frame.note || frame.label, durationMs: frame.ms, x: 0, y: 0 }))
  }
  if (!Array.isArray(data?.poses) || data.poses.length !== frames.length || data.poses.some((pose, i) => pose.frame !== i + 1)) return plan
  const hit = data.hit && frames[data.hit.frame - 1]
  const rig: RigMotionPlan = {
    poses: data.poses.map((entry) => {
      const pose = poseFromJson(entry)
      // Legacy plans can place an IK target between cells; editable rig targets use whole cells.
      for (const point of [...Object.values(pose.ik), ...Object.values(pose.move)]) {
        point.x = Math.round(point.x)
        point.y = Math.round(point.y)
      }
      return pose
    }),
    // Older plans recorded deliberate front/back changes in `order` without a `turn` flag.
    cuts: data.poses.map(({ air, turn, hand, order }) => ({ air, turn: turn ?? Object.values(order ?? {}).some((z) => z !== 0), hand })),
    loop, ground: data.ground ?? 'floor', travel: data.travel ?? 0,
    hit: data.hit && hit ? { cutId: hit.id, chain: data.hit.chain } : null
  }
  plan.rig = rig
  return plan
}

async function compareMotion(
  asset: AssetHandle, against: string, expected: PixelDocument, actual: PixelDocument, motion: string, onlyMotion: boolean
): Promise<MigrationDifference[]> {
  const tag = expected.tags.find(({ name }) => name === motion)
  const index = (id: string) => expected.frames.findIndex((frame) => frame.id === id)
  const a = tag ? expected.frames.slice(index(tag.from), index(tag.to) + 1) : onlyMotion && !expected.tags.length ? expected.frames : []
  const differences: MigrationDifference[] = []
  if (a.length !== actual.frames.length) {
    return [{ motion, frame: null, against, text: `컷 수가 다릅니다(partrig ${actual.frames.length}컷, 손수정본 ${a.length}컷)` }]
  }
  for (const [i, frame] of actual.frames.entries()) {
    const [one, two] = await Promise.all([
      renderFrame(actual, asset, frame.id, PREVIEW_KINDS), renderFrame(expected, asset, a[i].id, PREVIEW_KINDS)
    ])
    const cells = countDifferentCells(one, two)
    const add = (text: string) => differences.push({ motion, frame: i + 1, against, text })
    if (cells) add(cells < 0 ? '캔버스 크기가 다릅니다' : `${cells}칸이 다릅니다`)
    if (frame.durationMs !== a[i].durationMs) add(`시간이 다릅니다(partrig ${frame.durationMs}ms, 손수정본 ${a[i].durationMs}ms)`)
  }
  return differences
}

/** A standalone partrig project belongs to the library. It has no registration in a game to lock. */
export async function migratePartrig(lib: Library, dataDir: string, name: string, rigPath?: string, gameId?: string) {
  const root = await realpath(resolve(dataDir))
  const folder = await dataPath(root, rigFileName(name))
  const { asset, against, motions } = await buildPartrig(lib, { root, folder, name, against: `${basename(folder)}.aseprite`, rigPath, gameId })
  // The asset is moved and confirmed by now; a failed bundle must not read as a failed move (a second run would
  // make a second asset), so it is reported and can be written again later.
  const exported = await writeExportBundle(lib, asset.meta.assetId).then(
    ({ exportJson }) => ({ exportVersion: exportJson.exportVersion, exportError: null }),
    (error: unknown) => ({ exportVersion: null, exportError: error instanceof Error ? error.message : String(error) })
  )
  return { assetId: asset.meta.assetId, ...exported, against, motions }
}

export interface PartrigSource {
  /** The data root the paths in parts.json are read against. */
  root: string
  /** The partrig folder (parts/, motions/, the hand-edited Aseprite file). */
  folder: string
  name: string
  /** The hand-edited Aseprite file name in `folder`. */
  against: string
  rigPath?: string
  gameId?: string
}

/** Every file of a partrig folder the migration reads, root-relative → SHA-256. */
export async function partrigFiles(source: PartrigSource): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const add = async (path: string) => { out[relative(source.root, path).split(sep).join('/')] = sha256(await readFile(path)) }
  for (const sub of ['parts', 'motions', 'plans']) {
    const dir = join(source.folder, sub)
    if (!(await exists(dir))) continue
    for (const file of await readdir(dir, { withFileTypes: true })) if (file.isFile() && file.name.endsWith('.json')) await add(join(dir, file.name))
  }
  for (const file of [source.against, 'rig.json']) if (await exists(join(source.folder, file))) await add(join(source.folder, file))
  const parts = await json<PartrigFolder['parts']>(join(source.folder, 'parts', 'parts.json'))
  if (parts.palette) await add(await dataPath(source.root, parts.palette))
  if (parts.colors) await add(await dataPath(source.root, parts.colors))
  return out
}

/** Each confirmed motion of the library asset against the hand-edited Aseprite file, pixels and times. Writes nothing. */
export async function comparePartrig(asset: AssetHandle, source: PartrigSource): Promise<MigrationDifference[]> {
  const expected = parseAsepriteForComparison(await readFile(join(source.folder, source.against)))
  const motions = await records<PartrigMotionJson>(join(source.folder, 'motions'))
  const out: MigrationDifference[] = []
  for (const motion of motions) {
    const motionId = asset.meta.motions[motion.tag]
    const latest = motionId ? await new StageStore<PixelDocument>(asset, motionStageId(motionId)).latestVersion() : null
    if (!latest) {
      out.push({ motion: motion.tag, frame: null, against: source.against, text: '확정한 동작이 없습니다' })
      continue
    }
    out.push(...await compareMotion(asset, source.against, expected.document, latest.document, motion.tag, motions.length === 1))
  }
  return out
}

/** Makes the library asset from a partrig folder. With `reserved` (M7a) it gets the plan's ID and hold. */
export async function buildPartrig(lib: Library, source: PartrigSource, reserved?: ReservedAsset) {
  const { root, folder, name, against, rigPath, gameId } = source
  const partsDir = join(folder, 'parts')
  const parts = await json<PartrigFolder['parts']>(join(partsDir, 'parts.json'))
  if (!parts.palette || !parts.palette.toLowerCase().endsWith('.gpl')) throw new Error('partrig parts.json에 .gpl 팔레트 경로가 없습니다')
  const [palette, colors, variants, motions, setup, profile] = await Promise.all([
    dataPath(root, parts.palette).then(readPaletteFile),
    parts.colors ? dataPath(root, parts.colors).then(json<PartrigFolder['colors']>) : Promise.resolve(null),
    partrigVariants(partsDir, parts),
    records<PartrigMotionJson>(join(folder, 'motions')),
    readSetup(folder, rigPath),
    migrationProfile(lib, gameId)
  ])
  if (!motions.length || motions.some((motion) => !motion.frames.length) || new Set(motions.map(({ tag }) => tag)).size !== motions.length) {
    throw new Error('partrig 동작 이름은 겹치지 않고 동작마다 컷이 있어야 합니다')
  }
  const expected = parseAsepriteForComparison(await readFile(join(folder, against)))
  const created = await createAsset(lib, { name, kind: 'character', method: 'pixel', partRig: setup?.rig.body ?? 'custom',
    profile: profile && { gameId: profile.gameId, version: profile.version } }, async (asset) => {
    if (profile) await writeCharacterSpec(asset, { request: name, profile, defaults: defaultsFor(profile), references: [] })
    let cut = 0
    const decoded = await readPartrig({ parts, colors, variants, motions }, asset, { layerId: 'rig', newFrameId: () => `cut-${++cut}` })
    const declared = new Set(palette)
    const unknown = [...new Set([...decoded.colors, ...decoded.ramps.flatMap((ramp) => ramp.colors), ...(colors ? [colors.outline] : [])])]
      .filter((color) => !declared.has(color.toLowerCase()))
    if (unknown.length) throw new Error(`.gpl 팔레트에 없는 색: ${unknown.join(', ')}`)
    for (const bytes of expected.images.values()) await asset.blobs.put(bytes, 'png')
    const [width, height] = parts.canvas
    const doc: PixelDocument = {
      schemaVersion: PIXEL_SCHEMA_VERSION, width, height, palette, ramps: decoded.ramps,
      frames: decoded.frames, tags: decoded.tags, layers: [decoded.layer]
    }
    const baseFrame = { id: 'setup', durationMs: 100 }
    const restored = setup ? null : partrigSetup(decoded.layer, parts, baseFrame.id)
    const base = setup ? (await readRigFolder(setup, asset, { layerId: 'rig', frameId: baseFrame.id })).layer : restored!
    const entries = []
    const differences = []
    for (const motion of motions) {
      const tag = doc.tags.find(({ name }) => name === motion.tag)!
      const frames = doc.frames.slice(doc.frames.findIndex(({ id }) => id === tag.from), doc.frames.findIndex(({ id }) => id === tag.to) + 1)
      const layer = { ...decoded.layer, frames: Object.fromEntries(frames.map(({ id }) => [id, decoded.layer.frames[id]])) }
      const path = join(folder, 'plans', `${rigFileName(motion.tag)}.json`)
      const legacy = await exists(path) ? await json<LegacyPlan>(path) : null
      const plannedLoop = typeof legacy?.loop === 'boolean' ? legacy.loop : null
      const loop = plannedLoop ?? motion.repeat !== 1
      const motionDoc = { ...doc, frames, tags: [plannedLoop === null ? tag : { ...tag, repeat: loop ? 0 : 1 }], layers: [layer] }
      differences.push(...await compareMotion(asset, against, expected.document, motionDoc, motion.tag, motions.length === 1))
      const plan = motionPlan(motion, frames, setup ? legacy : null, loop)
      if (restored) {
        const setupParts = new Map(restored.parts.map((part) => [part.id, part]))
        layer.parts = layer.parts.map((part) => setupParts.get(part.id)!)
        plan.rig = partrigMotionPlan(loop, layer, restored.skeleton)
      }
      entries.push({ motion, motionDoc, layer, plan, loop })
    }
    if (differences.length) throw new MigrationDeferred(differences, [])
    const baseDoc: PixelDocument = { ...doc, frames: [baseFrame], tags: [], layers: [base] }
    const flat = await renderFrame(baseDoc, asset, baseFrame.id, PREVIEW_KINDS)
    if (restored) {
      const rowSize = flat.width * 4
      const top = Math.floor(flat.data.findIndex((value, i) => i % 4 === 3 && value !== 0) / rowSize)
      restored.skeleton.height = top < 0 ? 1 : Math.max(1, parts.ground_y - top + 1)
    }
    const image = await asset.blobs.put(encodePng(flat), 'png')
    const picture = { id: 'body', kind: 'pixel' as const, name: '기준 그림', visible: true, cels: { [baseFrame.id]: { image, x: 0, y: 0, z: 0 } } }
    const touch = await confirmMigrationStage(asset, TOUCH, { ...baseDoc, layers: [picture] })
    const joints = await confirmMigrationStage(asset, JOINTS, {
      ...baseDoc, layers: base.skeleton ? [picture, { ...base, parts: [], shapes: [], frames: {} }] : [picture]
    }, [versionRef(asset, touch)])
    const version = await confirmMigrationStage(asset, PARTS, baseDoc, [versionRef(asset, joints)])
    const source = versionRef(asset, version)
    for (const { motion, motionDoc, layer, plan, loop } of entries) {
      if (plan.rig) {
        layer.skeleton = base.skeleton
        layer.poses = Object.fromEntries(motionDoc.frames.map(({ id }, i) => [id, plan.rig!.poses[i]]))
      }
      if (base.skeleton?.slots) {
        layer.parts = layer.parts.map((part) => {
          const slot = base.skeleton?.slots?.find(({ id }) => id === part.id)
          return slot ? { ...part, joint: slot.bone, bones: slot.bones } : part
        })
      }
      const stageId = motionStageId(motionIdFor(asset.meta, motion.tag))
      const request = { name: motion.tag, description: `${motion.tag} · partrig`, frameCount: motionDoc.frames.length, loop }
      const stage = new StageStore<PixelDocument>(asset, stageId)
      await writeJsonAtomic(settingsPath(stage), { request, plan, source } satisfies MotionSettings)
      await confirmMigrationStage(asset, stageId, motionDoc, [source])
    }
    await saveAssetMeta(asset)
  }, reserved)
  return { asset: created, against, motions: motions.map(({ tag, frames }) => ({ name: tag, frames: frames.length })) }
}
