import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve, sep } from 'node:path'
import { createAsset, openAsset, saveAssetMeta, type AssetHandle, type AssetMeta, type ReservedAsset } from './asset'
import { BlobStore } from './blobs'
import { writeExportBundle, type ExportJson } from './exportBundle'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { sha256 } from './hash'
import { asArray, asInt, asRecord } from './json'
import { listProfiles, readProfile, type Library } from './library'
import { BASE_PICTURE, PIXEL_EXPORT_STAGE } from './methods/pixel'
import { parseAsepriteForComparison } from './methods/pixel/aseprite'
import { PIXEL_SCHEMA_VERSION, type Frame, type FrameTag, type PixelDocument } from './methods/pixel/document'
import { applyFit, readRigFolder, skeletonFromJson, type RigFolderFiles, type SkeletonJson } from './methods/pixel/rigFolderIo'
import type { RigFitJson, RigFolderPart } from './methods/pixel/rigFolder'
import { PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { blankImage, decodePng, encodePng, paste, pixelAt, type Rgba } from './png'
import { JOINTS, PARTS, defaultsFor, keepColorsFromRequest, writeCharacterSpec } from './stages/character'
import { reference } from './stages/pictures'
import { rigFileName } from './stages/rigPython'
import { versionRef } from './stages/state'
import { StageStore, type InputRef, type VersionFile } from './stage'

/** The lock file a migration leaves in the game's `art/make/<name>/`. Only `aixel migrate` writes it. */
export const LOCK_FILE = 'aixel-managed.json'

export interface AixelLock {
  version: 1
  managedBy: 'aixel'
  libraryId: string
  assetId: string
  /** Make name: the folder under `art/make/`. */
  name: string
  /** The game's registered folder, relative to the game, `/`-separated. */
  registeredDir: string
  migratedAt: string
  /** The bundle version published by the migration, with the same pictures as the game had. */
  exportVersion: number
  /** Game motion name → the bundle's motionId. */
  motions: Record<string, string>
  /** Files in `registeredDir` at migration time (hidden files left out) → SHA-256. */
  gameFiles: Record<string, string>
  /** The files of the bundle the migration published (`export.json.files`, path → SHA-256). The bundle re-encodes the
   * game's PNGs, so the import compares a later bundle with these to tell which files aixel changed since. */
  bundleFiles: Record<string, string>
}

/** One difference between the migrated asset and the game's last hand-edited pictures. Any one defers the migration. */
export interface MigrationDifference {
  motion: string
  /** 1-based; null when the whole motion differs (size, count). */
  frame: number | null
  /** Which picture the migrated frame was compared with. */
  against: string
  text: string
}

export interface MigrationResult {
  assetId: string
  version: number
  stageId: string
  exportVersion: number
  lockPath: string
  lock: AixelLock
  motions: { name: string; frames: number; checkedAgainst: string[] }[]
  notes: string[]
}

export class MigrationDeferred extends Error {
  constructor(readonly differences: MigrationDifference[], readonly notes: string[]) {
    super(`옮긴 결과가 게임의 마지막 손수정본과 달라 이전을 미뤘습니다(차이 ${differences.length}곳). 게임 사본과 라이브러리는 바꾸지 않았습니다.\n` +
      differences.slice(0, 20).map((d) => `- ${d.motion}${d.frame === null ? '' : ` ${d.frame}번째 컷`} · ${d.against}: ${d.text}`).join('\n') +
      (differences.length > 20 ? `\n- 외 ${differences.length - 20}곳` : ''))
  }
}

export class MissingMigrationProfile extends Error {
  constructor(gameId: string) {
    super(`게임 프로필이 라이브러리에 없습니다: ${gameId}`)
  }
}

export async function migrationProfile(lib: Library, gameId?: string) {
  if (gameId !== undefined) {
    if (!gameId || gameId.startsWith('.') || /[/\\]/.test(gameId)) throw new Error('게임 프로필 ID가 올바르지 않습니다')
    const profile = await readProfile(lib, gameId).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new MissingMigrationProfile(gameId)
      throw error
    })
    if (profile.gameId !== gameId) throw new Error(`게임 프로필 ID가 파일 이름과 다릅니다: ${gameId}`)
    return profile
  }
  const profiles = await listProfiles(lib)
  if (profiles.length > 1) throw new Error(`게임 프로필이 여러 개입니다. --profile로 고르세요 (${profiles.map(({ gameId }) => gameId).join(', ')})`)
  return profiles[0] ?? null
}

/** Fields of a game motion the document itself holds; everything else is carried as it is. */
const LAYOUT_FIELDS = new Set(['frameWidth', 'frameHeight', 'frameCount', 'durations', 'loop'])
/** The base picture's export writes only its size, so its game `durations` and `loop` are carried as they are. */
const BASE_LAYOUT_FIELDS = new Set(['frameWidth', 'frameHeight', 'frameCount'])
/** The game plays a motion without `durations` at 12 FPS unless the person saved another FPS. */
const DEFAULT_DURATION_MS = Math.round(1000 / 12)

export interface GameMotion {
  name: string
  width: number
  height: number
  count: number
  durations: number[] | null
  loop: boolean | null
  extra: Record<string, unknown>
  /** Frames cut from the game PNG. */
  frames: Rgba[]
  /** The hand edit's times, used by the document when the game leaves `durations` out. */
  editDurations?: number[]
  /** M7a: the hand edit the person picked over the registered sheet (`recheck.lastEdit`); `frames` are its cuts. */
  source?: string
}

interface HandEdit {
  label: string
  frames: Rgba[]
  durations: number[]
}

/**
 * Brings one character registered in a game (a copy of the game) into the library: its base picture and motions
 * as one pixel document, confirmed as a version and published as a bundle with the same pictures. Every frame is
 * compared with the game's pictures and its last hand-edited Aseprite files, pixels and times. If anything differs
 * nothing is written anywhere ({@link MigrationDeferred}); otherwise the game copy gets the lock file last.
 */
export async function migrateRegistered(lib: Library, gameFolder: string, name: string, options?: { beforeLock?: () => Promise<void>; gameId?: string }): Promise<MigrationResult> {
  const game = await realpath(resolve(gameFolder))
  if (!(await exists(join(game, 'project.godot')))) throw new Error(`Godot 게임 폴더가 아닙니다(project.godot 없음): ${game}`)
  if (!name || name.startsWith('.') || /[/\\]/.test(name)) throw new Error(`등록 에셋 이름이 올바르지 않습니다: ${name}`)
  const lockPath = join(game, 'art', 'make', name, LOCK_FILE)
  if (await exists(lockPath)) {
    const lock = asRecord(await readJson(lockPath), LOCK_FILE)
    throw new Error(`이미 aixel로 옮긴 에셋입니다(assetId ${String(lock.assetId)}, ${String(lock.migratedAt)})`)
  }
  const read = await readGameCharacter({ kind: 'registered', game, name, registeredDir: await findRegisteredDir(game, join(game, 'art', 'make', name), name) })
  if (read.differences.length) throw new MigrationDeferred(read.differences, read.notes)
  const { asset, version } = await buildGameCharacter(lib, read, { gameId: options?.gameId })
  const { dir: bundleDir, exportJson } = await writeExportBundle(lib, asset.meta.assetId)
  const bundleDifferences = await compareCharacterBundle(read, bundleDir, exportJson)
  const noLock = `라이브러리 에셋 ${asset.meta.assetId}는 만들어졌지만 게임 사본에 잠금 파일을 쓰지 않았습니다`
  if (bundleDifferences.length) throw new MigrationDeferred(bundleDifferences, [...read.notes, noLock])

  const lock: AixelLock = {
    version: 1,
    managedBy: 'aixel',
    libraryId: lib.info.libraryId,
    assetId: asset.meta.assetId.toLowerCase(),
    name,
    registeredDir: read.registeredDir ?? '',
    migratedAt: new Date().toISOString(),
    exportVersion: exportJson.exportVersion,
    motions: Object.fromEntries(Object.entries(exportJson.motions).map(([motion, { motionId }]) => [motion, motionId])),
    gameFiles: read.gameFiles,
    bundleFiles: exportJson.files
  }
  await options?.beforeLock?.()
  // A game file saved while the migration ran would make the lock's base differ from the bundle it published.
  const changed = await changedSince(read)
  if (changed.length) {
    throw new MigrationDeferred(changed.map((path) => ({ motion: basename(path), frame: null, against: path, text: '이전하는 동안 게임 파일이 바뀌었습니다' })), [...read.notes, noLock])
  }
  await writeJsonAtomic(lockPath, lock)
  return {
    assetId: lock.assetId,
    version: version.version,
    stageId: version.stageId,
    exportVersion: exportJson.exportVersion,
    lockPath,
    lock,
    motions: read.motions.map((m) => ({ name: m.name, frames: m.count, checkedAgainst: read.checked.get(m.name) ?? [] })),
    notes: read.notes
  }
}

/** Where a character's pictures come from: a registered folder, or (M7a) an unregistered make folder's 04 picture. */
export type GameCharacterSource =
  | { kind: 'registered'; game: string; name: string; registeredDir: string }
  | { kind: 'draft'; game: string; name: string }

/** Everything read from the game copy for one character, before anything is written. */
export interface GameCharacterRead {
  game: string
  name: string
  makeDir: string
  /** Game-relative registered folder; null for a draft. */
  registeredDir: string | null
  motions: GameMotion[]
  notes: string[]
  /** Motion → what it was compared with. */
  checked: Map<string, string[]>
  /** The game against its last hand edits. Any one defers the migration. */
  differences: MigrationDifference[]
  /** Registered folder files (hidden ones left out) → SHA-256: the lock's base. Empty for a draft. */
  gameFiles: Record<string, string>
  /** Every file this read used, game-relative → SHA-256 of the bytes read. */
  files: Record<string, string>
  build: {
    width: number
    height: number
    doc: { document: PixelDocument; images: Buffer[] }
    carried: Map<string, Buffer>
    assetFields: Record<string, unknown> | null
    omittedLayout: NonNullable<AssetMeta['omittedLayout']>
    motionFields: Record<string, Record<string, unknown>>
    rigInGame: AssetMeta['rigInGame'] | null
    rig: MigrationRig | null
    keepColors: string[]
  }
}

/** Reads a character from the game copy and compares it with its last hand edits. Writes nothing. */
export async function readGameCharacter(source: GameCharacterSource, options: { lastEdit?: string } = {}): Promise<GameCharacterRead> {
  const { game, name } = source
  const makeDir = join(game, 'art', 'make', name)
  // Registered folder path → SHA-256 of the bytes this read used: the lock's base for the files the bundle uses.
  const seen = new Map<string, string>()
  const originals = new Map<string, string>()
  const notes: string[] = []
  const registeredDir = source.kind === 'registered' ? source.registeredDir : null
  const dir = registeredDir === null ? join(makeDir, '04-touch') : join(game, registeredDir)
  let layout: Record<string, unknown>
  let motions: GameMotion[]
  if (registeredDir === null) {
    const image = decodePng(await readOriginal(join(dir, 'base.png'), originals))
    layout = { motions: { [BASE_PICTURE]: { frameWidth: image.width, frameHeight: image.height, frameCount: 1 } } }
    motions = [{ name: BASE_PICTURE, width: image.width, height: image.height, count: 1, durations: null, loop: null, extra: {}, frames: [image] }]
  } else {
    layout = asRecord(JSON.parse((await readGameFile(dir, 'asset.json', seen)).toString('utf8')), `${registeredDir}/asset.json`)
    if (layout.kind !== undefined && layout.kind !== 'character') throw new Error(`캐릭터만 옮깁니다(이 에셋: ${String(layout.kind)})`)
    motions = await readGameMotions(dir, registeredDir, layout, seen)
  }
  // A game whose characters have no base picture (Pixel Knights): the export draws the first cut as the base picture.
  const base = motions.find((m) => m.name === BASE_PICTURE)
  const sized = base ?? motions[0]
  if (!sized) throw new Error(`${registeredDir ?? name}에 동작이 없습니다`)
  if (!base) notes.push(`게임에 기준그림 동작이 없어 ${sized.name} 첫 컷을 기준 그림으로 내보냅니다. 게임의 동작은 그대로입니다`)
  const { width, height } = sized
  const odd = motions.filter((m) => m.width !== width || m.height !== height)
  if (odd.length) throw new Error(`동작마다 프레임 크기가 다른 캐릭터는 아직 옮기지 않습니다: ${odd.map((m) => `${m.name} ${m.width}×${m.height}`).join(', ')} (${sized.name} ${width}×${height})`)

  const differences: MigrationDifference[] = []
  const checked = new Map<string, string[]>()
  for (const motion of motions) {
    const edit = await readHandEdit(game, makeDir, dir, motion, seen, originals)
    checked.set(motion.name, [registeredDir === null ? relative(game, join(dir, 'base.png')).split(sep).join('/') : `${registeredDir}/${motion.name}.png`])
    if (!edit) {
      notes.push(`${motion.name}: 손수정 Aseprite 파일이 없어 게임 PNG와만 비교했습니다`)
      continue
    }
    motion.editDurations = edit.durations
    const found = compareHandEdit(motion, edit)
    const sheet = checked.get(motion.name)?.[0]
    // The person's pick on 「다시 조사」: the registered sheet over a stale hand edit, or the hand edit over the sheet.
    if (found.length && options.lastEdit === sheet) {
      notes.push(`${motion.name}: ${sheet}을 마지막 손질본으로 골라 ${edit.label}와 견주지 않았습니다`)
      continue
    }
    checked.get(motion.name)?.push(edit.label)
    if (found.length && options.lastEdit === edit.label && edit.frames.every((f) => f.width === motion.width && f.height === motion.height)) {
      notes.push(`${motion.name}: ${edit.label}을 마지막 손질본으로 골라 그 컷 ${edit.frames.length}장으로 옮겼습니다. 게임의 ${sheet}과는 다릅니다`)
      motion.frames = edit.frames
      motion.count = edit.frames.length
      if (motion.durations) motion.durations = edit.durations
      motion.source = edit.label
      continue
    }
    differences.push(...found)
  }

  const carried = registeredDir === null ? new Map<string, Buffer>() : await readCarriedFiles(dir, registeredDir, motions, seen)
  const assetFields = layout.directions === undefined ? null : { directions: layout.directions }
  const palette = paletteFor(layout, motions, notes)
  const doc = await buildDocument(motions, width, height, palette)
  const omittedLayout = omittedLayoutOf(motions, doc.document)
  const motionFields = Object.fromEntries(motions.filter((m) => Object.keys(m.extra).length).map((m) => [m.name, m.extra]))
  const displayName = typeof layout.displayName === 'string' && layout.displayName.trim() ? layout.displayName.trim() : name
  if (displayName !== name) notes.push(`게임에 표시하는 이름은 「${displayName}」입니다. 제작 이름은 「${name}」으로 옮겼습니다`)

  const rigInGame = registeredDir === null ? null : await readGameRig(dir, seen)
  const rig = await readMigrationRig(makeDir, dir, name, originals)
  if (rig) checked.get(BASE_PICTURE)?.push(relative(game, rig.asepritePath).split(sep).join('/'))
  const specPath = join(makeDir, 'spec.json')
  const legacySpec = rig && await exists(specPath)
    ? JSON.parse((await readOriginal(specPath, originals)).toString('utf8')) as { criteria?: { mustKeep?: unknown } } | null
    : null
  const keepColors = keepColorsFromRequest(legacySpec?.criteria?.mustKeep)
  const gameFiles = registeredDir === null ? {} : await hashFolder(dir)
  // A name `asset.json` spells in another case than the disk (case-insensitive file systems) keeps the disk spelling.
  const spelled = new Map(Object.keys(gameFiles).map((path) => [path.toLowerCase(), path]))
  for (const [path, hash] of seen) gameFiles[spelled.get(path.toLowerCase()) ?? path] = hash
  const where = relative(game, dir).split(sep).join('/')
  const files: Record<string, string> = Object.fromEntries(Object.entries(gameFiles).map(([path, hash]) => [`${where}/${path}`, hash]))
  for (const [path, hash] of seen) files[`${where}/${path}`] ??= hash
  for (const [path, hash] of originals) files[relative(game, path).split(sep).join('/')] = hash
  return {
    game, name, makeDir, registeredDir, motions, notes, checked, differences, gameFiles, files,
    build: { width, height, doc, carried, assetFields, omittedLayout, motionFields, rigInGame, rig, keepColors }
  }
}

/** Game-relative files whose bytes are no longer what `read` used (or that were added to the registered folder). */
export async function changedSince(read: GameCharacterRead): Promise<string[]> {
  const changed = new Set<string>()
  if (read.registeredDir !== null) {
    const now = await hashFolder(join(read.game, read.registeredDir))
    for (const path of Object.keys({ ...read.gameFiles, ...now })) if (read.gameFiles[path] !== now[path]) changed.add(`${read.registeredDir}/${path}`)
  }
  for (const [path, hash] of Object.entries(read.files)) {
    const full = join(read.game, path)
    if (!(await exists(full)) || sha256(await readFile(full)) !== hash) changed.add(path)
  }
  return [...changed].sort()
}

/**
 * Makes the library asset from a read: 04 기준 그림 and, with a part rig in the make folder, 05 관절 and 06 부위, all
 * confirmed. With `reserved` (M7a) the asset gets the plan's ID and its migration hold just before it appears.
 */
export async function buildGameCharacter(
  lib: Library, read: GameCharacterRead, options: { gameId?: string; reserved?: ReservedAsset }
): Promise<{ asset: AssetHandle; version: VersionFile<PixelDocument> }> {
  const { doc, carried, assetFields, omittedLayout, motionFields, rigInGame, rig, keepColors } = read.build
  const base = read.motions.find((m) => m.name === BASE_PICTURE) ?? read.motions[0]
  const profile = await migrationProfile(lib, options.gameId)
  const notes = read.notes
  let version: VersionFile<PixelDocument> | undefined
  const created = await createAsset(lib, { kind: 'character', method: 'pixel', name: read.name, partRig: rig?.files.rig.body ?? undefined,
    profile: profile && { gameId: profile.gameId, version: profile.version } }, async (staged) => {
    for (const cel of doc.images) await staged.blobs.put(cel, 'png')
    if (Object.keys(motionFields).length) staged.meta.motionFields = motionFields
    if (rigInGame) staged.meta.rigInGame = rigInGame
    if (assetFields) staged.meta.assetFields = assetFields
    if (Object.keys(omittedLayout).length) staged.meta.omittedLayout = omittedLayout
    if (carried.size) {
      staged.meta.carriedFiles = {}
      for (const [path, bytes] of carried) staged.meta.carriedFiles[path] = await staged.blobs.put(bytes, 'png')
    }
    await saveAssetMeta(staged)
    if (profile || keepColors.length) {
      await writeCharacterSpec(staged, { request: read.name, profile, defaults: defaultsFor(profile), references: [], keepColors })
    }
    const touch = await confirmMigrationStage(staged, PIXEL_EXPORT_STAGE, doc.document)
    version = touch
    if (rig) version = await migrateRigStages(staged, read.game, touch, base, rig, notes)
  }, options.reserved)
  if (!version) throw new Error('이전한 판을 찾을 수 없습니다')
  return { asset: await openAsset(lib, created.meta.assetId), version }
}

/** The bundle read back against the game: every motion's pixels and times, and the carried files and fields. */
export async function compareCharacterBundle(read: GameCharacterRead, bundleDir: string, exportJson: ExportJson): Promise<MigrationDifference[]> {
  return [...await compareBundle(bundleDir, exportJson, read.motions), ...await compareCarried(bundleDir, exportJson, read.build.carried, read.build.assetFields)]
}

/** Reads the lock file of a make folder, or null when the asset is not managed by aixel. */
export async function readLock(game: string, name: string): Promise<AixelLock | null> {
  const path = join(game, 'art', 'make', name, LOCK_FILE)
  if (!(await exists(path))) return null
  const raw = asRecord(await readJson(path), LOCK_FILE)
  if (raw.version !== 1 || raw.managedBy !== 'aixel') throw new Error(`${LOCK_FILE}: 모르는 형식입니다`)
  return raw as unknown as AixelLock // shape written by migrateRegistered above
}

export async function findRegisteredDir(game: string, makeDir: string, name: string): Promise<string> {
  for (const record of ['registered-v2.json', 'registered.json']) {
    const path = join(makeDir, record)
    if (!(await exists(path))) continue
    const dir = asRecord(await readJson(path), record).dir
    if (typeof dir !== 'string') throw new Error(`${record}에 등록 폴더(dir)가 없습니다`)
    return insideGame(game, dir)
  }
  const fallback = `assets/characters/${name}`
  if (await exists(join(game, fallback, 'asset.json'))) return fallback
  throw new Error(`등록된 캐릭터를 찾지 못했습니다: art/make/${name}/registered.json도, ${fallback}/asset.json도 없습니다`)
}

function insideGame(game: string, dir: string): string {
  const full = resolve(game, dir)
  const rel = relative(game, full)
  if (!rel || rel.startsWith('..') || rel.includes(`..${sep}`)) throw new Error(`게임 밖의 등록 폴더입니다: ${dir}`)
  return rel.split(sep).join('/')
}

async function readGameMotions(dir: string, registeredDir: string, layout: Record<string, unknown>, seen: Map<string, string>): Promise<GameMotion[]> {
  const raw = asRecord(layout.motions, `${registeredDir}/asset.json motions`)
  const names = Object.keys(raw).map((n) => n.normalize('NFC'))
  // The base picture goes first: it is the document's first frame.
  names.sort((a, b) => Number(b === BASE_PICTURE) - Number(a === BASE_PICTURE))
  const motions: GameMotion[] = []
  for (const name of names) {
    const entry = asRecord(raw[name] ?? raw[name.normalize('NFD')], `motions.${name}`)
    const width = asInt(entry.frameWidth, `motions.${name}.frameWidth`, 1)
    const height = asInt(entry.frameHeight, `motions.${name}.frameHeight`, 1)
    const count = asInt(entry.frameCount, `motions.${name}.frameCount`, 1)
    const durations = entry.durations === undefined ? null : asArray(entry.durations, `motions.${name}.durations`).map((d, i) => asInt(d, `motions.${name}.durations[${i}]`, 1))
    if (durations && durations.length !== count) throw new Error(`motions.${name}: durations ${durations.length}개, 프레임 ${count}개`)
    if (entry.loop !== undefined && typeof entry.loop !== 'boolean') throw new Error(`motions.${name}.loop: 참/거짓이 아닙니다`)
    const held = name === BASE_PICTURE ? BASE_LAYOUT_FIELDS : LAYOUT_FIELDS
    const extra = Object.fromEntries(Object.entries(entry).filter(([key]) => !held.has(key)))
    if (!(await exists(join(dir, `${name}.png`)))) throw new Error(`동작 그림이 없습니다: ${registeredDir}/${name}.png`)
    const sheet = decodePng(await readGameFile(dir, `${name}.png`, seen))
    if (sheet.width !== width * count || sheet.height !== height) {
      throw new Error(`${registeredDir}/${name}.png 크기 ${sheet.width}×${sheet.height}가 asset.json(${width}×${height}, ${count}컷 가로 한 줄)과 다릅니다`)
    }
    const frames = Array.from({ length: count }, (_, i) => crop(sheet, i * width, 0, width, height))
    motions.push({ name, width, height, count, durations, loop: entry.loop === undefined ? null : entry.loop, extra, frames })
  }
  return motions
}

/**
 * The last hand-edited Aseprite file of a motion: the game's `<motion>.aseprite` next to the PNG, for the base
 * picture the 04 touch-up `art/make/<name>/04-touch/base.aseprite`, and for a direction picture (`of`, `dir`) the
 * registered `07-directions/<dir>.aseprite`. Rendered the way the export would draw it.
 */
async function readHandEdit(game: string, makeDir: string, dir: string, motion: GameMotion, seen: Map<string, string>, originals: Map<string, string>): Promise<HandEdit | null> {
  const direction = motion.extra.dir
  const candidates = motion.name === BASE_PICTURE
    ? [join(makeDir, '04-touch', 'base.aseprite'), join(dir, `${BASE_PICTURE}.aseprite`)]
    : [join(dir, `${motion.name}.aseprite`)]
  if (typeof motion.extra.of === 'string' && typeof direction === 'string' && /^[^./\\][^/\\]*$/.test(direction)) {
    candidates.unshift(join(dir, '07-directions', `${direction}.aseprite`))
  }
  const found = []
  for (const path of candidates) if (await exists(path)) found.push(path)
  if (!found.length) return null
  const path = found[0]
  const inRegistered = relative(dir, path)
  const bytes = inRegistered.startsWith('..') ? await readOriginal(path, originals) : await readGameFile(dir, inRegistered.split(sep).join('/'), seen)
  const { document, images } = parseAsepriteForComparison(bytes)
  const scratch = await mkdtemp(join(tmpdir(), 'aixel-migrate-'))
  try {
    const blobs = new BlobStore(scratch)
    for (const bytes of images.values()) await blobs.put(bytes, 'png')
    const frames: Rgba[] = []
    for (const frame of document.frames) frames.push(await renderFrame(document, { blobs }, frame.id, PREVIEW_KINDS))
    return { label: relative(game, path).split(sep).join('/'), frames, durations: document.frames.map((f) => f.durationMs) }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

function compareHandEdit(motion: GameMotion, edit: HandEdit): MigrationDifference[] {
  const out: MigrationDifference[] = []
  if (edit.frames.length !== motion.count) {
    return [{ motion: motion.name, frame: null, against: edit.label, text: `컷 수가 다릅니다(게임 ${motion.count}컷, 손수정본 ${edit.frames.length}컷)` }]
  }
  for (const [i, frame] of motion.frames.entries()) {
    const cells = countDifferentCells(frame, edit.frames[i])
    if (cells !== 0) out.push({ motion: motion.name, frame: i + 1, against: edit.label, text: cells < 0 ? `크기가 다릅니다(${edit.frames[i].width}×${edit.frames[i].height})` : `${cells}칸이 다릅니다` })
    const time = motion.durations?.[i]
    if (time !== undefined && time !== edit.durations[i]) {
      out.push({ motion: motion.name, frame: i + 1, against: edit.label, text: `시간이 다릅니다(게임 ${time}ms, 손수정본 ${edit.durations[i]}ms)` })
    }
  }
  return out
}

/** Cells whose colour (or transparency) differ; -1 when the sizes differ. */
export function countDifferentCells(a: Rgba, b: Rgba): number {
  if (a.width !== b.width || a.height !== b.height) return -1
  let cells = 0
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) if (pixelAt(a, x, y) !== pixelAt(b, x, y)) cells++
  return cells
}

function paletteFor(layout: Record<string, unknown>, motions: GameMotion[], notes: string[]): string[] {
  const used = new Set<string>()
  let partial = 0
  for (const motion of motions) {
    for (const frame of motion.frames) {
      for (let y = 0; y < frame.height; y++) {
        for (let x = 0; x < frame.width; x++) {
          const color = pixelAt(frame, x, y)
          if (color === null) continue
          if (color.length !== 7) partial++
          else used.add(color)
        }
      }
    }
  }
  if (partial) throw new Error(`반투명 칸이 ${partial}개 있어 옮기지 않습니다. 픽셀 그림은 완전 투명이나 불투명만 씁니다`)
  const declared = layout.palette === undefined ? [] : asArray(asRecord(layout.palette, 'asset.json palette').colors, 'asset.json palette.colors')
    .map((c) => String(c).toLowerCase())
  const palette = [...new Set(declared)]
  const extra = [...used].filter((c) => !palette.includes(c)).sort()
  if (!palette.length) return [...used].sort()
  if (extra.length) notes.push(`게임 팔레트에 없는 색 ${extra.length}개를 팔레트 끝에 더했습니다: ${extra.join(', ')}`)
  const all = [...palette, ...extra]
  if (all.length > 256) throw new Error(`색이 너무 많습니다(${all.length}색, 256색까지)`)
  return all
}

async function buildDocument(motions: GameMotion[], width: number, height: number, palette: string[]): Promise<{ document: PixelDocument; images: Buffer[] }> {
  const frames: Frame[] = []
  const tags: FrameTag[] = []
  const cels: Record<string, { image: { hash: string; ext: string }; x: number; y: number; z: number }> = {}
  const images: Buffer[] = []
  for (const [m, motion] of motions.entries()) {
    const ids = motion.frames.map((_, i) => `m${m + 1}f${i + 1}`)
    for (const [i, image] of motion.frames.entries()) {
      frames.push({ id: ids[i], durationMs: motion.durations?.[i] ?? motion.editDurations?.[i] ?? DEFAULT_DURATION_MS })
      if (!image.data.some((v, k) => k % 4 === 3 && v !== 0)) continue
      const bytes = encodePng(image)
      images.push(bytes)
      cels[ids[i]] = { image: { hash: sha256(bytes), ext: 'png' }, x: 0, y: 0, z: 0 }
    }
    // The game repeats a motion unless `loop` is false; the base picture is a still.
    const repeats = motion.name === BASE_PICTURE ? motion.loop === true : motion.loop !== false
    tags.push({ name: motion.name, from: ids[0], to: ids.at(-1) ?? ids[0], direction: 'forward', repeat: repeats ? 0 : 1 })
  }
  const document: PixelDocument = {
    schemaVersion: PIXEL_SCHEMA_VERSION,
    width,
    height,
    palette,
    frames,
    tags,
    layers: [{ id: 'body', name: '몸', visible: true, kind: 'pixel', cels }]
  }
  return { document, images }
}

/** Reads the published bundle back and checks every motion against the game, pixels and times. */
async function compareBundle(bundleDir: string, exportJson: ExportJson, motions: GameMotion[]): Promise<MigrationDifference[]> {
  const out: MigrationDifference[] = []
  const assetJson = asRecord(await readJson(join(bundleDir, 'asset.json')), '묶음 asset.json')
  const layout = asRecord(assetJson.motions, '묶음 asset.json motions')
  for (const motion of motions) {
    const against = `묶음 v${exportJson.exportVersion} ${motion.name}.png`
    if (!exportJson.files[`${motion.name}.png`]) {
      out.push({ motion: motion.name, frame: null, against, text: '묶음에 그림이 없습니다' })
      continue
    }
    const sheet = decodePng(await readFile(join(bundleDir, `${motion.name}.png`)))
    if (sheet.width !== motion.width * motion.count || sheet.height !== motion.height) {
      out.push({ motion: motion.name, frame: null, against, text: `크기가 다릅니다(${sheet.width}×${sheet.height})` })
      continue
    }
    const entry = asRecord(layout[motion.name], `묶음 motions.${motion.name}`)
    for (const [i, frame] of motion.frames.entries()) {
      const cells = countDifferentCells(frame, crop(sheet, i * motion.width, 0, motion.width, motion.height))
      if (cells) out.push({ motion: motion.name, frame: i + 1, against, text: `${cells}칸이 다릅니다` })
    }
    // A field the game leaves out stays out: the game keeps its own FPS and repeat.
    if (JSON.stringify(entry.durations) !== JSON.stringify(motion.durations ?? undefined)) {
      out.push({ motion: motion.name, frame: null, against, text: `시간이 다릅니다(${JSON.stringify(entry.durations) ?? '없음'})` })
    }
    if (entry.loop !== (motion.loop ?? undefined)) out.push({ motion: motion.name, frame: null, against, text: `반복 여부가 다릅니다(${String(entry.loop)})` })
  }
  return out
}

/**
 * The pictures a motion's `keyPoses.file` points at, read from the registered folder (even under `references/`) so
 * the bundle carries them. The shape is checked with the game's rules: the import refuses a `keyPoses` it cannot read.
 */
async function readCarriedFiles(dir: string, registeredDir: string, motions: GameMotion[], seen: Map<string, string>): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>()
  const sheets = new Set(['asset.json', ...motions.map((m) => `${m.name}.png`.toLowerCase())])
  for (const motion of motions) {
    const value = motion.extra.keyPoses
    if (value === undefined) continue
    const where = `${registeredDir}/asset.json motions.${motion.name}.keyPoses`
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where}: 게임 형식(file, columns, frames)과 다릅니다`)
    const poses = value as Record<string, unknown> // checked just above: a plain object
    const file = typeof poses.file === 'string' ? poses.file.normalize('NFC') : ''
    const frames = Array.isArray(poses.frames) ? poses.frames : []
    const ascending = frames.every((f: unknown, i) => typeof f === 'number' && Number.isInteger(f) && f >= 1 && f <= motion.count && (i === 0 || f > Number(frames[i - 1])))
    if (!importablePath(file) || sheets.has(file.toLowerCase())) throw new Error(`${where}.file: 묶음에 넣을 수 없는 경로입니다(${String(poses.file)})`)
    if (!Number.isInteger(poses.columns) || Number(poses.columns) < 1 || !frames.length || Number(poses.columns) > frames.length || !ascending) {
      throw new Error(`${where}: 게임 형식(file, columns, frames)과 다릅니다`)
    }
    // The import looks the picture up by the name `asset.json` gives: the same NFC name as the bundle file.
    motion.extra.keyPoses = { ...poses, file }
    if (out.has(file)) continue
    if (!(await exists(join(dir, ...file.split('/'))))) throw new Error(`${where}.file이 가리키는 그림이 없습니다: ${registeredDir}/${file}`)
    const bytes = await readGameFile(dir, file, seen)
    decodePng(bytes)
    out.set(file, bytes)
  }
  return out
}

/**
 * The game import's rule for a key pose picture in a bundle: `/`-separated parts that are not empty, `.`, `..`, the
 * app's own names or hold `\`, `:` or control characters; a `.png` (any case, as the game layout reads it) that is
 * not a `_n`/`_albedo` map.
 */
function importablePath(file: string): boolean {
  const parts = file.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\\:\u0000-\u001f]/.test(part))) return false
  if (parts.some((part) => RESERVED_NAMES.has(part.toLowerCase()))) return false
  return file.toLowerCase().endsWith('.png') && !/_(n|albedo)\.png$/i.test(file)
}

const RESERVED_NAMES = new Set(['.workbench-registration', '.workbench'])

/**
 * The times and repeat the document holds for a motion whose game `asset.json` left `durations` or `loop` out. The
 * export leaves the field out while the document still holds these, so the game keeps its FPS and repeat.
 */
function omittedLayoutOf(motions: GameMotion[], doc: PixelDocument): NonNullable<AssetMeta['omittedLayout']> {
  const out: NonNullable<AssetMeta['omittedLayout']> = {}
  let start = 0
  for (const motion of motions) {
    const frames = doc.frames.slice(start, start + motion.count)
    start += motion.count
    if (motion.name === BASE_PICTURE) continue
    const omitted = {
      ...(motion.durations === null ? { durations: frames.map((f) => f.durationMs) } : {}),
      ...(motion.loop === null ? { loop: true } : {})
    }
    if (Object.keys(omitted).length) out[motion.name] = omitted
  }
  return out
}

/** The carried pictures and top-level fields must reach the bundle unchanged. */
async function compareCarried(bundleDir: string, exportJson: ExportJson, carried: Map<string, Buffer>, assetFields: Record<string, unknown> | null): Promise<MigrationDifference[]> {
  const out: MigrationDifference[] = []
  for (const [path, bytes] of carried) {
    if (exportJson.files[path] !== sha256(bytes)) out.push({ motion: path, frame: null, against: `묶음 v${exportJson.exportVersion} ${path}`, text: '자세 그림이 게임과 다릅니다' })
  }
  if (!assetFields) return out
  const assetJson = asRecord(await readJson(join(bundleDir, 'asset.json')), '묶음 asset.json')
  for (const [key, value] of Object.entries(assetFields)) {
    if (JSON.stringify(assetJson[key]) !== JSON.stringify(value)) out.push({ motion: key, frame: null, against: `묶음 v${exportJson.exportVersion} asset.json`, text: `${key} 값이 게임과 다릅니다` })
  }
  return out
}

const WEAPON = /(^|[_.-])(weapon|sword|blade|dagger|axe|spear|staff|bow|club|hammer|mace|gun|rifle|shield)([_.-]|$)/i

/**
 * The rig summary the game reads for this registration today, from its `06-parts/rig.json` (same rules as the game's
 * asset list: body kind, a slot naming a weapon, any slot with a part). Null when the registration has no rig file.
 */
async function readGameRig(dir: string, seen: Map<string, string>): Promise<AssetMeta['rigInGame'] | null> {
  if (!(await exists(join(dir, '06-parts', 'rig.json')))) return null
  const rig = asRecord(JSON.parse((await readGameFile(dir, '06-parts/rig.json', seen)).toString('utf8')), '06-parts/rig.json')
  const slots = Array.isArray(rig.slots) ? rig.slots.filter((s): s is Record<string, unknown> => s !== null && typeof s === 'object' && !Array.isArray(s)) : []
  const body = rig.body === 'biped' || rig.body === 'quadruped' || rig.body === 'custom' ? rig.body : null
  const weaponPart = slots.some((s) => typeof s.name === 'string' && typeof s.part === 'string' && !!s.part && !s.fx &&
    [s.name, s.bone, s.part].some((n) => typeof n === 'string' && WEAPON.test(n)))
  return { body, weaponPart, hasPartRig: slots.some((s) => typeof s.part === 'string') }
}

export function crop(src: Rgba, x0: number, y0: number, width: number, height: number): Rgba {
  const out = blankImage(width, height)
  for (let y = 0; y < height; y++) {
    const from = ((y0 + y) * src.width + x0) * 4
    out.data.set(src.data.subarray(from, from + width * 4), y * width * 4)
  }
  return out
}

/** Reads a file of the registered folder and remembers the hash of the bytes the migration used. */
async function readGameFile(dir: string, rel: string, seen: Map<string, string>): Promise<Buffer> {
  const bytes = await readFile(join(dir, ...rel.split('/')))
  seen.set(rel.normalize('NFC'), sha256(bytes))
  return bytes
}

/** Every file under `dir` but hidden ones, relative and `/`-separated → SHA-256. */
async function hashFolder(dir: string, prefix = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const entries = (await readdir(join(dir, prefix), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(out, await hashFolder(dir, rel))
    else if (entry.isFile()) out[rel.normalize('NFC')] = sha256(await readFile(join(dir, rel)))
  }
  return out
}

async function readOriginal(path: string, originals: Map<string, string>): Promise<Buffer> {
  const bytes = await readFile(path)
  originals.set(path, sha256(bytes))
  return bytes
}

export async function confirmMigrationStage(asset: AssetHandle, stageId: string, doc: PixelDocument, inputs: InputRef[] = []) {
  const stage = new StageStore<PixelDocument>(asset, stageId)
  await stage.createDraft(doc, 'tool:migrate', { inputs, startedFrom: null })
  return stage.commitVersion('human')
}

export interface MigrationRig {
  files: RigFolderFiles
  skeleton: ReturnType<typeof skeletonFromJson>
  asepritePath: string
  aseprite: Buffer
}

async function readMigrationRig(makeDir: string, registered: string, name: string, originals: Map<string, string>): Promise<MigrationRig | null> {
  const makeParts = join(makeDir, PARTS)
  const registeredParts = join(registered, PARTS)
  const folder = await exists(join(makeParts, 'rig.json')) ? makeParts : registeredParts
  if (!(await exists(join(folder, 'rig.json')))) return null
  const json = async <T>(path: string): Promise<T> => JSON.parse((await readOriginal(path, originals)).toString('utf8')) as T
  const rig = await json<RigFolderFiles['rig']>(join(folder, 'rig.json'))
  // Older registrations can have a summary with slots but no canvas or layer data.
  if (!Array.isArray(rig.canvas) || !rig.slots.some((slot) => slot.part !== null)) return null
  if (rig.body !== 'biped' && rig.body !== 'quadruped' && rig.body !== 'custom') throw new Error('06 rig.json의 몸 종류가 올바르지 않습니다')
  const parts: RigFolderFiles['parts'] = {}
  for (const slot of rig.slots) {
    if (slot.part === null) continue
    const id = rigFileName(slot.part)
    parts[id] = await json<RigFolderPart>(join(folder, 'parts', `${id}.json`))
  }
  const skeletonPath = join(makeDir, 'skeleton.json')
  const fitPath = join(makeDir, JOINTS, 'fit.json')
  let skeleton = skeletonFromJson(rig)
  if (await exists(skeletonPath) && await exists(fitPath)) {
    const source = await json<SkeletonJson>(skeletonPath)
    if (source.body !== rig.body) throw new Error('05 뼈대와 06 리그의 몸 종류가 다릅니다')
    skeleton = applyFit(skeletonFromJson({ ...source, slots: source.slots ?? rig.slots }), await json<RigFitJson>(fitPath))
  }
  const asepritePath = join(folder, `${name}.aseprite`)
  return { files: { rig, parts }, skeleton, asepritePath, aseprite: await readOriginal(asepritePath, originals) }
}

async function migrateRigStages(
  asset: AssetHandle, game: string, touch: VersionFile<PixelDocument>, base: GameMotion, source: MigrationRig, notes: string[]
): Promise<VersionFile<PixelDocument>> {
  const frame = touch.document.frames.find((f) => f.id === touch.document.tags.find((t) => t.name === BASE_PICTURE)?.from)
  if (!frame || base.count !== 1) throw new Error('06 부위의 기준 그림은 한 컷이어야 합니다')
  const { layer, colors, moves } = await readRigFolder(source.files, asset, { layerId: 'rig', frameId: frame.id })
  layer.moves = moves
  const palette = [...new Set([...touch.document.palette, ...colors])]
  const baseImage = await asset.blobs.put(encodePng(base.frames[0]), 'png')
  const { width, height } = touch.document
  const doc: PixelDocument = {
    schemaVersion: PIXEL_SCHEMA_VERSION, width, height, palette, frames: [frame], tags: [],
    layers: [reference('base-reference', '04 기준 그림', baseImage, false), layer]
  }
  const expected = parseAsepriteForComparison(source.aseprite)
  for (const bytes of expected.images.values()) await asset.blobs.put(bytes, 'png')
  const against = relative(game, source.asepritePath).split(sep).join('/')
  const differences: MigrationDifference[] = []
  const compare = (motion: string, a: Rgba, b: Rgba) => {
    const cells = countDifferentCells(a, b)
    if (cells) differences.push({ motion, against, frame: 1, text: cells < 0 ? '캔버스 크기가 다릅니다' : `${cells}칸이 다릅니다` })
  }
  if (expected.document.frames.length !== 1) {
    differences.push({ motion: '06 합성', against, frame: null, text: '손수정본이 한 컷이 아닙니다' })
  } else {
    const expectedFrame = expected.document.frames[0].id
    const composite = await renderFrame(doc, asset, frame.id, PREVIEW_KINDS)
    compare('06 기준그림', base.frames[0], composite)
    compare('06 합성', composite, await renderFrame(expected.document, asset, expectedFrame, PREVIEW_KINDS))
    const oldLayers = expected.document.layers.filter((l) => l.kind === 'pixel' || l.kind === 'fx')
    const found = new Set<string>()
    for (const placement of layer.frames[frame.id]) {
      const old = oldLayers.find((l) => l.name === placement.partId || l.name === `${placement.partId}.base`)
      const oldCel = old?.cels[expectedFrame]
      const shape = layer.shapes.find((s) => s.id === placement.shapeId)
      if (!old || !oldCel || !shape) {
        differences.push({ motion: placement.partId, against, frame: 1, text: '부위 레이어나 그림이 없습니다' })
        continue
      }
      found.add(old.id)
      const a = blankImage(width, height), b = blankImage(width, height)
      paste(a, decodePng(await asset.blobs.get(shape.image)), placement.x, placement.y)
      paste(b, decodePng(await asset.blobs.get(oldCel.image)), oldCel.x, oldCel.y)
      compare(placement.partId, a, b)
    }
    for (const old of oldLayers) {
      if (old.visible && old.cels[expectedFrame] && !found.has(old.id)) {
        differences.push({ motion: old.name, against, frame: 1, text: '리그 JSON에 없는 손수정 레이어입니다' })
      }
    }
  }
  if (differences.length) throw new MigrationDeferred(differences, notes)

  const joints = await confirmMigrationStage(asset, JOINTS, {
    ...doc, layers: [
      { id: 'body', kind: 'pixel', name: '04 기준 그림', visible: true, cels: { [frame.id]: { image: baseImage, x: 0, y: 0, z: 0 } } },
      { ...layer, skeleton: source.skeleton, parts: [], shapes: [], frames: {}, moves: [] }
    ]
  }, [versionRef(asset, touch)])
  return confirmMigrationStage(asset, PARTS, doc, [versionRef(asset, joints)])
}
