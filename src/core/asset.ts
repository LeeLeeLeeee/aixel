import { readCharacterComposition, readInitialPose, type CharacterComposition, type InitialPose } from '../shared/initialPose'
import { pendingBlocks, recoverBlocksInLock } from './blockRecovery'
import { randomUUID } from 'node:crypto'
import { copyLibraryCheckDefaults } from './checkSettings'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { finishOn, parseFinishSettings, type FinishSettings } from '../shared/finish'
import type { MigrationHold } from '../shared/migration'
import { DIRECTIONS, type Direction, type DirectionSetName } from '../shared/rig'
import type { RigBody } from '../shared/stageSetup'
import { isAssetViewpoint, type AssetViewpoint } from '../shared/mannequin'
import type { CharacterGoal } from '../shared/characterTasks'
import { isPlannedAs, type PlannedAs } from '../shared/openRequest'
import { HELD_ARMS, type HeldArm } from '../shared/heldArm'
import { BlobStore, isBlobRef, type BlobRef } from './blobs'
import { readJson, writeJsonAtomic } from './fsx'
import { asArray, asBool, asInt, asRecord, asString } from '../shared/json'
import { libraryPaths, type Library } from './library'
import { withMetaLock, withStageLock, withStageLocks } from './stageLock'
import { parseMigrationHold, refuseHeld } from './migrationHold'

export const ASSET_KINDS = ['character', 'item', 'prop', 'material', 'tileset', 'wall', 'door', 'effect', 'background', 'ui'] as const
export type AssetKind = (typeof ASSET_KINDS)[number]

/** `assets/<assetId>/meta.json`: what the app base knows about an asset. Nothing about layers or palettes. */
export interface AssetMeta {
  schemaVersion: 1
  assetId: string
  kind: AssetKind
  /** Drawing method id (`pixel`, later `painting`, `3d`). */
  method: string
  /** Omitted on older assets, which keep their darkest-colour outline checks. */
  outline?: boolean
  /** M14b 「마무리」: drawn over every picture sent to the game. Omitted (older assets): no finishing. */
  finish?: FinishSettings
  name: string
  createdAt: string
  profile: { gameId: string; version: number } | null
  /** Viewpoint chosen at creation. Older assets leave it absent. */
  viewpoint?: AssetViewpoint
  /** New backgrounds that begin at the 2D design stage. */
  backgroundDesign?: true
  /** New tile assets use the native-grid drawing workflow. */
  nativeTiles?: true
  /** Motion name → fixed motionId. Renaming a motion keeps its id. */
  motions: Record<string, string>
  lastExportVersion: number
  variantOf?: { assetId: string; version: number }
  /** W208: the piece of a game plan this asset was made for (「aixel에서 만들기」 in game-planner). */
  plannedAs?: PlannedAs
  /**
   * Make fields of a motion that the editor does not edit yet (`keyPoses`, `hand`, `frameIntents`…), carried from
   * a migrated game asset and written back into the bundle's `asset.json` as they are. Motion name → fields.
   */
  motionFields?: Record<string, Record<string, unknown>>
  /**
   * The rig summary of a migrated game character whose part rig is still in the game (moved in M5). Until the
   * document has rig parts of its own, the bundle's `export.json.rig` gives this, so the game keeps showing it.
   */
  rigInGame?: { body: 'biped' | 'quadruped' | 'custom' | null; weaponPart: boolean; hasPartRig: boolean }
  /** The body kind that enables stages 05 and 06 for a pixel character. */
  partRig?: RigBody
  /**
   * M12c: the part rig came later, by 「부위 리그 더하기」 on a character drawn without one. Until its first 06 is confirmed
   * the bundle keeps going out from 04 (`bundleStage`), so adding the rig changes nothing the game gets.
   */
  partRigAdded?: true
  /** M10a: the character has the 모형 stage (a 3D model fitted to 04). Chosen when it is made or added later. */
  mannequin?: true
  /** M51 「들고 있는 팔」: the arm the basic motions leave as drawn. Omitted: the app's guess from the request (`heldArmOf`). */
  heldArm?: HeldArm
  goal?: CharacterGoal
  initialPose?: InitialPose
  composition?: CharacterComposition
  /**
   * M11b: the body plan (몸 틀) of a `custom` part character, with the version it was made on (design v4 2-9): its
   * 모형 starts from this version, so a later version of the plan never changes it. 사람형 and 네발 keep `partRig`.
   */
  bodyPlan?: { id: string; version: number }
  /** The direction set the character is drawn in (07 방향 is in its stages only then; game-workbench spec `directions`). */
  directionSet?: DirectionSetName
  /** M10f: the drawn directions of the last confirmed 07 of a character with a 모형; each has an `08-parts-<dir>` stage. */
  directionParts?: Direction[]
  /** Top-level make fields of a migrated game `asset.json` the editor does not edit yet (`directions`), written back as they are. */
  assetFields?: Record<string, unknown>
  /** Files a carried field points at (a motion's `keyPoses.file`): bundle path → blob, written into the bundle as they are. */
  carriedFiles?: Record<string, BlobRef>
  /**
   * For a migrated motion whose game `asset.json` left `durations` or `loop` out: the values the document took in
   * their place. While the document still holds them the export leaves the field out, so the game keeps its own
   * FPS and repeat. Motion name → values.
   */
  omittedLayout?: Record<string, { durations?: number[]; loop?: boolean }>
  /**
   * M7a: the asset is being migrated from a game copy (docs/contracts/m7a-migrate.md). Only the migration entry points
   * write it (`writeHold`); `saveAssetMeta` keeps whatever is on disk.
   */
  migration?: MigrationHold
  rigConfigurations?: { active: number; revision: number; saved: Record<string, RigConfigurationFields> }
}

const rigConfigurationKeys = [
  'partRig', 'bodyPlan', 'initialPose', 'composition', 'mannequin', 'partRigAdded', 'directionSet', 'directionParts',
  'motions', 'heldArm', 'rigInGame', 'motionFields', 'assetFields', 'carriedFiles', 'omittedLayout'
] as const satisfies readonly (keyof AssetMeta)[]

export type RigConfigurationFields = Pick<AssetMeta, (typeof rigConfigurationKeys)[number]>

export function rigConfigurationFields(meta: AssetMeta): RigConfigurationFields {
  return Object.fromEntries(rigConfigurationKeys.map(key => [key, meta[key]])) as RigConfigurationFields
}

export function withRigConfiguration(meta: AssetMeta, fields: RigConfigurationFields): AssetMeta {
  const next = { ...meta }
  for (const key of rigConfigurationKeys) Reflect.deleteProperty(next, key)
  return { ...next, ...fields }
}

export function rigConfigurationNumber(meta: AssetMeta): number {
  return meta.rigConfigurations?.active ?? 1
}

export function rigConfigurationRevision(meta: AssetMeta): number {
  return meta.rigConfigurations?.revision ?? 0
}

export function configurationRoot(asset: Pick<AssetHandle, 'dir' | 'meta'>, number = rigConfigurationNumber(asset.meta)): string {
  return number === 1 ? asset.dir : join(asset.dir, 'rig-configurations', String(number))
}

export function configurationNumbers(meta: AssetMeta): number[] {
  return [rigConfigurationNumber(meta), ...Object.keys(meta.rigConfigurations?.saved ?? {}).map(Number)]
}

export async function assertCurrentRigConfiguration(asset: AssetHandle): Promise<void> {
  if (asset.meta.kind !== 'character' || asset.meta.method !== 'pixel') return
  const disk = asRecord(await readJson(assetPaths.meta(asset.dir)), 'meta.json')
  const configurations = disk.rigConfigurations as AssetMeta['rigConfigurations']
  if ((configurations?.active ?? 1) !== rigConfigurationNumber(asset.meta) ||
      (configurations?.revision ?? 0) !== rigConfigurationRevision(asset.meta)) {
    throw new Error('몸 설정이 바뀌었습니다. 화면을 다시 열어 주세요.')
  }
}

/** The drawn pictures' outline check: off for 「외곽선 선택」, and when 「마무리」 draws the outline (M14b). */
export function outlineRule(meta: Pick<AssetMeta, 'outline' | 'finish'>): 'darkest' | null {
  return meta.outline === false || (finishOn(meta.finish) && meta.finish.outline !== false) ? null : 'darkest'
}

export function supportsOutline(meta: AssetMeta): boolean {
  return meta.method === 'pixel' && ['character', 'item', 'prop', 'effect'].includes(meta.kind)
}

export function isAssetKind(value: unknown): value is AssetKind {
  return typeof value === 'string' && (ASSET_KINDS as readonly string[]).includes(value)
}

export const assetPaths = {
  meta: (dir: string) => join(dir, 'meta.json'),
  blobs: (dir: string) => join(dir, 'blobs'),
  stage: (dir: string, stageId: string) => join(dir, 'stages', stageId)
}

export interface AssetHandle {
  lib: Library
  dir: string
  meta: AssetMeta
  blobs: BlobStore
}

export function parseAssetMeta(value: unknown): AssetMeta {
  const raw = asRecord(value, 'meta.json')
  if (raw.schemaVersion !== 1) throw new Error(`meta.json: 모르는 형식 판 ${String(raw.schemaVersion)}`)
  if (!isAssetKind(raw.kind)) throw new Error(`meta.json: 모르는 종류 ${String(raw.kind)}`)
  const profile = raw.profile === null ? null : asRecord(raw.profile, 'meta.json profile')
  const motions = asRecord(raw.motions, 'meta.json motions')
  const initialPose = readInitialPose(raw.initialPose)
  const composition = readCharacterComposition(raw.composition)
  return {
    schemaVersion: 1,
    assetId: asString(raw.assetId, 'meta.json assetId'),
    kind: raw.kind,
    method: asString(raw.method, 'meta.json method'),
    name: asString(raw.name, 'meta.json name'),
    createdAt: asString(raw.createdAt, 'meta.json createdAt'),
    profile: profile === null ? null : { gameId: asString(profile.gameId, 'profile.gameId'), version: asInt(profile.version, 'profile.version', 1) },
    motions: Object.fromEntries(Object.entries(motions).map(([name, id]) => [name, asString(id, `motions.${name}`)])),
    lastExportVersion: asInt(raw.lastExportVersion, 'meta.json lastExportVersion', 0),
    ...(raw.variantOf === undefined ? {} : { variantOf: parseVariantOf(raw.variantOf) }),
    ...(isPlannedAs(raw.plannedAs) ? { plannedAs: raw.plannedAs } : {}),
    ...(raw.outline === undefined ? {} : { outline: asBool(raw.outline, 'meta.json outline') }),
    ...(raw.finish === undefined ? {} : { finish: parseFinishSettings(raw.finish, 'meta.json finish') }),
    ...(raw.motionFields === undefined ? {} : { motionFields: parseMotionFields(raw.motionFields) }),
    ...(raw.partRig === undefined ? {} : { partRig: parsePartRig(raw.partRig) }),
    ...(raw.viewpoint === undefined ? {} : { viewpoint: parseAssetViewpoint(raw.viewpoint) }),
    ...(raw.nativeTiles === true ? { nativeTiles: true as const } : {}),
    ...(raw.backgroundDesign === true ? { backgroundDesign: true as const } : {}),
    ...(raw.directionSet === undefined ? {} : { directionSet: parseDirectionSet(raw.directionSet) }),
    ...(raw.mannequin === true ? { mannequin: true as const } : {}),
    ...(initialPose && { initialPose }),
    ...(composition && { composition }),
    ...(raw.goal === 'stand' || raw.goal === 'move' ? { goal: raw.goal } : {}),
    ...((HELD_ARMS as readonly unknown[]).includes(raw.heldArm) ? { heldArm: raw.heldArm as HeldArm } : {}),
    ...(raw.partRigAdded === true ? { partRigAdded: true as const } : {}),
    ...(raw.bodyPlan === undefined ? {} : { bodyPlan: parseBodyPlanRef(raw.bodyPlan) }),
    ...(raw.directionParts === undefined ? {} : { directionParts: parseDirectionParts(raw.directionParts) }),
    ...(raw.rigInGame === undefined ? {} : { rigInGame: parseRigSummary(raw.rigInGame) }),
    ...(raw.assetFields === undefined ? {} : { assetFields: asRecord(raw.assetFields, 'meta.json assetFields') }),
    ...(raw.carriedFiles === undefined ? {} : { carriedFiles: parseCarriedFiles(raw.carriedFiles) }),
    ...(raw.omittedLayout === undefined ? {} : { omittedLayout: parseOmittedLayout(raw.omittedLayout) }),
    ...(raw.migration === undefined ? {} : { migration: parseMigrationHold(raw.migration) }),
    ...(raw.rigConfigurations === undefined ? {} : { rigConfigurations: parseRigConfigurations(raw, raw.rigConfigurations) })
  }
}

function parseRigConfigurations(asset: Record<string, unknown>, value: unknown): NonNullable<AssetMeta['rigConfigurations']> {
  const raw = asRecord(value, '몸 설정')
  const active = asInt(raw.active, '현재 몸 설정', 1)
  const saved = Object.fromEntries(Object.entries(asRecord(raw.saved, '이전 몸 설정')).map(([id, fields]) => {
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) === active) {
      throw new Error('이전 몸 설정의 번호를 읽을 수 없습니다.')
    }
    const record = asRecord(fields, '이전 몸 설정')
    const merged = { ...asset, ...Object.fromEntries(rigConfigurationKeys.map(key => [key, record[key]])), rigConfigurations: undefined }
    return [id, rigConfigurationFields(parseAssetMeta(merged))]
  }))
  return { active, revision: raw.revision === undefined ? 0 : asInt(raw.revision, '몸 설정 변경 순서', 0), saved }
}

function parseVariantOf(value: unknown): NonNullable<AssetMeta['variantOf']> {
  const raw = asRecord(value, 'meta.json variantOf')
  return { assetId: asString(raw.assetId, 'variantOf.assetId'), version: asInt(raw.version, 'variantOf.version', 1) }
}

function parseBodyPlanRef(value: unknown): NonNullable<AssetMeta['bodyPlan']> {
  const raw = asRecord(value, 'meta.json bodyPlan')
  return { id: asString(raw.id, 'meta.json bodyPlan.id'), version: asInt(raw.version, 'meta.json bodyPlan.version', 1) }
}

function parsePartRig(value: unknown): NonNullable<AssetMeta['partRig']> {
  if (value === 'biped' || value === 'quadruped' || value === 'custom') return value
  throw new Error(`meta.json partRig: 모르는 몸 종류 ${String(value)}`)
}

function parseDirectionParts(value: unknown): Direction[] {
  if (Array.isArray(value) && value.every((item) => (DIRECTIONS as readonly unknown[]).includes(item))) return [...new Set(value as Direction[])]
  throw new Error('meta.json directionParts: 방향 이름 목록이 아닙니다')
}

function parseAssetViewpoint(value: unknown): AssetViewpoint {
  if (!isAssetViewpoint(value)) throw new Error(`알 수 없는 에셋 시점 ${String(value)}`)
  return value
}

export function parseDirectionSet(value: unknown): DirectionSetName {
  if (value === 'top-down' || value === 'quarter') return value
  throw new Error(`meta.json directionSet: 모르는 방향 세트 ${String(value)}`)
}

function parseRigSummary(value: unknown): NonNullable<AssetMeta['rigInGame']> {
  const raw = asRecord(value, 'meta.json rigInGame')
  const body = raw.body
  if (body !== null && body !== 'biped' && body !== 'quadruped' && body !== 'custom') throw new Error(`meta.json rigInGame.body: 모르는 몸 종류 ${String(body)}`)
  return { body, weaponPart: asBool(raw.weaponPart, 'rigInGame.weaponPart'), hasPartRig: asBool(raw.hasPartRig, 'rigInGame.hasPartRig') }
}

function parseCarriedFiles(value: unknown): Record<string, BlobRef> {
  const raw = asRecord(value, 'meta.json carriedFiles')
  return Object.fromEntries(Object.entries(raw).map(([path, ref]) => {
    if (!isBlobRef(ref)) throw new Error(`meta.json carriedFiles.${path}: 저장 파일 참조가 아닙니다`)
    return [path, ref]
  }))
}

function parseOmittedLayout(value: unknown): NonNullable<AssetMeta['omittedLayout']> {
  const raw = asRecord(value, 'meta.json omittedLayout')
  return Object.fromEntries(Object.entries(raw).map(([name, fields]) => {
    const entry = asRecord(fields, `omittedLayout.${name}`)
    if (entry.loop !== undefined && typeof entry.loop !== 'boolean') throw new Error(`meta.json omittedLayout.${name}.loop: 참/거짓이 아닙니다`)
    return [name, {
      ...(entry.durations === undefined ? {} : { durations: asArray(entry.durations, `omittedLayout.${name}.durations`).map((d, i) => asInt(d, `omittedLayout.${name}.durations[${i}]`, 1)) }),
      ...(entry.loop === undefined ? {} : { loop: entry.loop })
    }]
  }))
}

function parseMotionFields(value: unknown): Record<string, Record<string, unknown>> {
  const raw = asRecord(value, 'meta.json motionFields')
  return Object.fromEntries(Object.entries(raw).map(([name, fields]) => [name, asRecord(fields, `motionFields.${name}`)]))
}

/** M7a: the plan's reserved ID, hold and files staged before the asset appears. */
export interface ReservedAsset {
  assetId: string
  migration: MigrationHold
  beforePublish?: (assetDir: string) => Promise<void>
}

const metaBaselines = new WeakMap<AssetMeta, AssetMeta>()

export async function createAsset(
  lib: Library,
  input: { kind: AssetKind; method: string; name: string; profile?: AssetMeta['profile']; viewpoint?: AssetViewpoint; backgroundDesign?: boolean; nativeTiles?: boolean; partRig?: AssetMeta['partRig']; directionSet?: DirectionSetName; mannequin?: boolean; goal?: CharacterGoal; initialPose?: InitialPose; composition?: CharacterComposition; bodyPlan?: AssetMeta['bodyPlan']; variantOf?: AssetMeta['variantOf']; plannedAs?: PlannedAs },
  initialize?: (asset: AssetHandle) => Promise<void>,
  reserved?: ReservedAsset
): Promise<AssetHandle> {
  const assetId = reserved?.assetId ?? randomUUID()
  const dir = libraryPaths.asset(lib.root, assetId)
  const meta: AssetMeta = {
    schemaVersion: 1,
    assetId,
    kind: input.kind,
    method: input.method,
    name: input.name,
    createdAt: new Date().toISOString(),
    profile: input.profile ?? null,
    motions: {},
    lastExportVersion: 0,
    ...(input.variantOf === undefined ? {} : { variantOf: parseVariantOf(input.variantOf) }),
    ...(input.plannedAs && { plannedAs: input.plannedAs }),
    ...(input.partRig === undefined ? {} : { partRig: parsePartRig(input.partRig) }),
    ...(input.viewpoint === undefined ? {} : { viewpoint: parseAssetViewpoint(input.viewpoint) }),
    ...(input.nativeTiles ? { nativeTiles: true as const } : {}),
    ...(input.backgroundDesign ? { backgroundDesign: true as const } : {}),
    ...(input.directionSet === undefined ? {} : { directionSet: parseDirectionSet(input.directionSet) }),
    ...(input.initialPose && { initialPose: input.initialPose }),
    ...(input.composition && { composition: input.composition }),
    ...(input.goal && { goal: input.goal }),
    ...(input.mannequin ? { mannequin: true as const } : {}),
    ...(input.bodyPlan ? { bodyPlan: parseBodyPlanRef(input.bodyPlan) } : {})
  }
  const asset = { lib, dir, meta, blobs: new BlobStore(assetPaths.blobs(dir)) }
  metaBaselines.set(meta, structuredClone(meta))
  if (!initialize) {
    await mkdir(assetPaths.blobs(dir), { recursive: true })
    await writeJsonAtomic(assetPaths.meta(dir), meta)
    await copyLibraryCheckDefaults(lib.root, dir)
    return asset
  }

  const assets = libraryPaths.assets(lib.root)
  await mkdir(assets, { recursive: true })
  // Hidden directories are excluded from library listings.
  const staged = join(assets, `.asset-${assetId}`)
  await mkdir(staged)
  try {
    await mkdir(assetPaths.blobs(staged))
    await writeJsonAtomic(assetPaths.meta(staged), meta)
    // M19: a migrated asset (reserved) keeps every check on, as it was in the game.
    if (!reserved) await copyLibraryCheckDefaults(lib.root, staged)
    await initialize({ ...asset, dir: staged, blobs: new BlobStore(assetPaths.blobs(staged)) })
    // The hold goes in last, so the migration's own stage writes above are not refused.
    if (reserved) {
      // The reserved export version is taken now, so no other export can use it before the comparison bundle is published.
      const staging = await readJson(assetPaths.meta(staged)) as Record<string, unknown>
      const lastExportVersion = Math.max(typeof staging.lastExportVersion === 'number' ? staging.lastExportVersion : 0, reserved.migration.exportVersion)
      await writeJsonAtomic(assetPaths.meta(staged), { ...staging, lastExportVersion, migration: reserved.migration })
      await reserved.beforePublish?.(staged)
      asset.meta.lastExportVersion = lastExportVersion
      asset.meta.migration = reserved.migration
    }
    await rename(staged, dir)
    return asset
  } catch (error) {
    await rm(staged, { recursive: true, force: true })
    throw error
  }
}

export async function openAsset(lib: Library, assetId: string): Promise<AssetHandle> {
  const dir = libraryPaths.asset(lib.root, assetId)
  const meta = parseAssetMeta(await readJson(assetPaths.meta(dir)))
  if (meta.assetId !== assetId) throw new Error(`meta.json의 assetId(${meta.assetId})가 폴더 이름(${assetId})과 다릅니다`)
  const asset = { lib, dir, meta, blobs: new BlobStore(assetPaths.blobs(dir)) }
  metaBaselines.set(meta, structuredClone(meta))
  const root = configurationRoot(asset)
  if (meta.kind === 'character' && await pendingBlocks(root)) {
    await withStageLock(join(dir, '.stage-graph-lock'), async () => {
      if (await pendingBlocks(root)) await withStageLocks(root, () => recoverBlocksInLock(root))
    })
  }
  return asset
}

// Only saveAssetGoal and writeHold change these two fields. An export or a graph edit
// can still have a handle from before the choice in another window.
export async function saveAssetMeta(asset: AssetHandle): Promise<void> {
  await withMetaLock(asset.dir, async () => {
    const path = assetPaths.meta(asset.dir)
    const disk = parseAssetMeta(await readJson(path))
    if (rigConfigurationNumber(disk) !== rigConfigurationNumber(asset.meta) ||
        rigConfigurationRevision(disk) !== rigConfigurationRevision(asset.meta)) {
      throw new Error('몸 설정이 바뀌었습니다. 화면을 다시 열어 주세요.')
    }
    const baseline = metaBaselines.get(asset.meta)
    const merge = baseline && disk.kind === 'character' && disk.method === 'pixel'
    const next = { ...(merge ? disk : asset.meta) }
    if (merge) {
      // Graph edits and publishing hold different locks. Keep disk changes that this handle never edited.
      const keys = new Set([...Object.keys(baseline), ...Object.keys(asset.meta)] as (keyof AssetMeta)[])
      for (const key of keys) {
        if (key === 'motions' || JSON.stringify(baseline[key]) === JSON.stringify(asset.meta[key])) continue
        if (Object.hasOwn(asset.meta, key)) Object.assign(next, { [key]: asset.meta[key] })
        else Reflect.deleteProperty(next, key)
      }
      next.motions = { ...disk.motions }
      for (const name of new Set([...Object.keys(baseline.motions), ...Object.keys(asset.meta.motions)])) {
        if (baseline.motions[name] === asset.meta.motions[name]) continue
        if (!Object.hasOwn(asset.meta.motions, name)) delete next.motions[name]
        else if (Object.hasOwn(baseline.motions, name) || !Object.hasOwn(disk.motions, name)) {
          next.motions[name] = asset.meta.motions[name]
        }
      }
    }
    const { migration, goal, rigConfigurations, lastExportVersion } = disk
    if (rigConfigurations) next.rigConfigurations = rigConfigurations
    // Keep pixel character exports monotonic across body configurations and stale handles.
    // Door sets restore their previous number when a publish rolls back.
    if (disk.kind === 'character' && disk.method === 'pixel') {
      next.lastExportVersion = Math.max(next.lastExportVersion, lastExportVersion)
    }
    if (migration) next.migration = migration
    else delete next.migration
    if (goal) next.goal = goal
    else delete next.goal
    await writeJsonAtomic(path, next)
    for (const key of Object.keys(asset.meta)) {
      if (!Object.hasOwn(next, key)) Reflect.deleteProperty(asset.meta, key)
    }
    Object.assign(asset.meta, next)
    metaBaselines.set(asset.meta, structuredClone(asset.meta))
  })
}

export async function saveAssetGoal(dir: string, goal: CharacterGoal): Promise<void> {
  await withMetaLock(dir, async () => {
    await refuseHeld(dir, 'edit')
    const path = assetPaths.meta(dir)
    const meta = asRecord(await readJson(path), 'meta.json')
    await writeJsonAtomic(path, { ...meta, goal })
  })
}

/** Returns the fixed motionId for a motion name, giving the motion a new id the first time. Caller saves meta. */
export function motionIdFor(meta: AssetMeta, motion: string): string {
  if (Object.hasOwn(meta.motions, motion)) return meta.motions[motion]
  const prior = Object.values(meta.rigConfigurations?.saved ?? {}).find(fields => Object.hasOwn(fields.motions, motion))?.motions[motion]
  const id = prior && !Object.values(meta.motions).includes(prior) ? prior : randomUUID()
  meta.motions[motion] = id
  return id
}
