import { portraitBounds, type FaceValues } from '../shared/face'
import { faceSnapshot, motionHash, readBook } from './stages/faceStore'
import { initialPoseBase, isPortrait } from '../shared/initialPose'
import { CodedError } from './errorCauses'
import { SendCheckError } from './sendCheckError'
import { DIRECTION_WORDS, DIRECTIONS_STAGE, directionPartsStage, mirroredMotionFrom, RIG_STAGE_LABELS, RIG_STAGES, type Direction } from '../shared/rig'
import { isGameMotionName } from '../shared/gameMotionNames'
import { wordJosa } from '../shared/korean'
import { randomBytes } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { copiedPerGame } from '../shared/kinds'
import { configurationNumbers, configurationRoot, rigConfigurationRevision, rigConfigurationNumber, motionIdFor, openAsset, saveAssetMeta, type AssetHandle, type AssetKind } from './asset'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { assetBodyTemplate, motionBodyNames } from '../shared/bodyWords'
import { opaqueBox } from '../shared/mannequinHandles'
import { exportRigFields, weaponTipOf } from './exportRig'
import { readFills, weaponlessMotion } from './weaponless'
import { hashJson, sha256 } from './hash'
import { asInt, asRecord, asString } from '../shared/json'
import { kindExporter } from './kinds/export'
import { doorCellId, publishDoorSet } from './kinds/doorExport'
import { pinnedAssetInputs } from './stages/assetInputs'
import { DOOR_WALL_SLOT } from '../shared/tileKinds'
import { checkedGameId, exportTargetId, gameExportDir, publishedDir, publishedGameDir } from './gameExport'
import { readCharacterSpec, readSavedCharacterSpec } from './stages/character'
import { libraryPaths, readProfile, type Library } from './library'
import { getMethod, type MethodExport } from './method'
import { BASE_PICTURE, motionFrames } from './methods/pixel'
import { parsePixelDocument, type PixelDocument, type RigPartLayer } from './methods/pixel/document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { modelGameMotions, type ModelPoseSend } from './modelGameExport'
import { blankImage, decodePng, encodePng, paste, pixelAt, type Rgba } from './png'
import { finishImage } from './methods/pixel/finishImage'
import { finishOn, sameFinish, type FinishSettings } from '../shared/finish'
import { exportStageOf, readTileRequest } from './stages/kinds'
import { motionReference, sameSource, sentMotions, type MotionSettings } from './stages/motions'
import { planGround, plannedGroundY } from './stages/plannedMotion'
import { drawnVersion } from './stages/drawnCuts'
import { heldArmOf, modelHeldArm } from './stages/heldArm'
import { poseHandFields } from './stages/poseHands'
import { strideFields } from './stages/strides'
import { StageStore, type InputRef, type VersionFile } from './stage'
import { body, changedCells } from './stages/pictures'
import { withStageLock } from './stageLock'
import { refuseHeld } from './migrationHold'
import { bundleTrail, trailBundleFiles, trailSendIssues } from './trail'
import { TRAIL_BUNDLE_VERSION, TRAIL_PARTS, TRAIL_STAGE, trailFile, trailPartName } from '../shared/trail'
import { modelSendNoBase } from '../shared/motionPose'
import { MANNEQUIN_STAGE } from '../shared/mannequin'
import { EXPORT_MARKS_RECOVERY_FAILED, EXPORT_PLAN_CHANGED, PALETTE_OUTSIDE, STAND_MISSING, type ExpectedExportVersions, type ExportHistoryEntry, type ExportPreviewExclusion, type ExportPreviewRow, type PaletteIssue } from '../shared/exportPreview'
import type { KindExportFields } from '../shared/kinds'
import type { TilesetExportFields } from '../shared/tileKinds'
import type { BodySize } from '../shared/bodySize'
import type { CharacterGoal } from '../shared/characterTasks'
import { GOAL_BODY_STAGES, goalOf, standsInGame } from '../shared/characterSteps'

export const EXPORT_BUNDLE_VERSION = 2
const PARTS = RIG_STAGES[1]

/** The stage a character's bundle is made from (06 부위 with a part rig). Kinds use `exportStageOf`, which calls this. */
export { bundleStage } from './stages/kinds'

/**
 * The confirmed 07 that goes into a bundle made from `source` (06), or null when there is none or it does not fit.
 * M10f fix: a 07 fits a 06 it was not drawn on when both 06 draw the same picture (a renamed layer keeps the
 * directions); what goes in the bundle hangs on this one answer: direction pictures, flips and direction motions.
 */
export async function bundleDirections(asset: AssetHandle, source: VersionFile<unknown>) {
  return (await directionsLink(asset, source)).directions
}

/** `directions`: the 07 to bundle. `stale`: why a confirmed 07 no longer fits `source` (its drawn directions named). */
export async function directionsLink(asset: AssetHandle, source: VersionFile<unknown>): Promise<{ directions: VersionFile<PixelDocument> | null; stale: string | null }> {
  const none = { directions: null, stale: null }
  if (asset.meta.method !== 'pixel') return none
  const latest = await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion()
  const input = latest?.inputs[0]
  if (!latest || !input) return none
  // M12c: a rig added later moves the bundle from 04 to 06; a 07 drawn on 04 is not silently left out of it.
  const used = await new StageStore<PixelDocument>(asset, input.stageId).readVersion(input.version).catch(() => null)
  const samePicture = async (): Promise<boolean> => {
    if (used?.documentHash !== input.hash) return false
    const [before, after] = await Promise.all([body(asset, used.document), body(asset, source.document as PixelDocument)])
    return before.width === after.width && before.height === after.height && !changedCells(before, after).length
  }
  if (input.stageId !== source.stageId) {
    // W126: parts cut from the very picture 07 was drawn on change nothing in it.
    if (await samePicture()) return { directions: latest, stale: null }
    const drawn = Object.keys(latest.document.directions?.drawn ?? {}).join(', ') || '없음'
    // 4-1: stage names, not numbers (only 손질 and 부위 feed the bundle).
    const word = (id: string): string => (RIG_STAGE_LABELS as Record<string, string>)[id] ?? (id === '04-touch' ? '손질' : id)
    const from = word(input.stageId)
    const to = word(source.stageId)
    return {
      directions: null,
      stale: `방향 ${latest.version}판은 ${from} ${input.version}판에서 그렸고, 묶음은 이제 ${to} ${source.version}판에서 나갑니다. ` +
        `방향 단계에서 그린 방향(${drawn})과 뒤집기, 방향별 동작이 빠지지 않게 방향 단계를 ${to}에서 다시 확정한 뒤 보내 주세요. 그때까지 게임에는 지난 묶음이 그대로 있습니다.`
    }
  }
  if (sameSource(input, { assetId: asset.meta.assetId, stageId: source.stageId, version: source.version, hash: source.documentHash })) return { directions: latest, stale: null }
  if (await samePicture()) return { directions: latest, stale: null }
  const drawn = Object.keys(latest.document.directions?.drawn ?? {}).join(', ') || '없음'
  return {
    directions: null,
    stale: `부위 ${source.version}판의 그림이 방향 ${latest.version}판이 쓴 부위 ${input.version}판과 달라, 방향 단계에서 그린 방향(${drawn})과 뒤집기가 맞지 않습니다. ` +
      '방향 단계를 새 부위 판에서 다시 확정한 뒤 보내 주세요. 그때까지 게임에는 지난 묶음이 그대로 있습니다.'
  }
}

/** `exports/<assetId>/export.json` (export bundle spec v1–v4). */
export interface ExportJson extends KindExportFields {
  rigConfiguration?: number
  version: 1 | 2 | 3 | 4
  libraryId: string
  assetId: string
  exportVersion: number
  exportedAt: string
  kind: AssetKind
  name: string
  motions: Record<string, { motionId: string; cutIds?: string[] }>
  /** Path inside the bundle → SHA-256 (lowercase hex). Every file but export.json. */
  files: Record<string, string>
  targetProfile?: { gameId: string; version: number }
  sourceCamera?: ExpectedExportVersions['sourceCamera']
  targetCamera?: ExpectedExportVersions['targetCamera']
  creationHeight?: number
  profile: { gameId: string; version: number } | null
  rig: MethodExport['rig']
  /** M14b: the 「마무리」 drawn over the pictures; absent when off. */
  finish?: FinishSettings
  /** M6b: a tileset's upper and lower materials (tileKinds.ts `TilesetExportFields`), from the kind's `exportFields`. */
  materials?: TilesetExportFields['materials']
  /**
   * W75 size 리뷰 1: a character fitted by its body plan's game size — which side measure, how many person heights —
   * so the game sizes it by that measure and not by its height. Absent for every other character, as before.
   */
  bodySize?: BodySize
  /**
   * B13: what the character is made for (`meta.goal`, else read as the 지도 reads it). game-workbench suggests the first
   * install's role from it. Not a setting of the bundle: changing it alone sends nothing new.
   */
  goal?: CharacterGoal
}

/** B13: a character's `goal`, as the 지도 reads one that was never saved (`goalOf`). */
async function bundleGoal(asset: AssetHandle, baseNames: readonly string[]): Promise<{ goal?: CharacterGoal }> {
  if (asset.meta.kind !== 'character') return {}
  if (asset.meta.goal) return { goal: asset.meta.goal }
  const confirmed = await Promise.all(GOAL_BODY_STAGES.map((id) => new StageStore(asset, id).latestVersion()))
  const motions = (await sentMotions(asset)).map(({ settings, latest }) =>
    ({ name: settings.request.name, confirmed: !!latest, ...(settings.of && { of: settings.of }) }))
  return { goal: goalOf({ bodyConfirmed: confirmed.some(Boolean), motions: [...motions, ...baseNames.map((name) => ({ name, confirmed: true }))] }) }
}

/** The old motions named on a 기준 그림 document (not 기준그림 itself), which the bundle sends as they are. */
const baseMotions = (doc: PixelDocument): string[] =>
  motionFrames(doc).filter(({ name, frames }) => name !== BASE_PICTURE && frames.length > 0).map(({ name }) => name)

/** B9: the old motions on the 기준 그림 document the next bundle is made from, which the 지도's goal counts too. */
export async function bundleBaseMotions(asset: AssetHandle): Promise<string[]> {
  if (asset.meta.kind !== 'character' || asset.meta.method !== 'pixel') return []
  const latest = await new StageStore(asset, await exportStageOf(asset)).latestVersion()
  return latest ? baseMotions(parsePixelDocument((await bundleBase(asset, latest)).document)) : []
}

/** The game size the character took when it was made (`StageDefaults.bodySize`), read from its request file. */
async function bundleBodySize(asset: AssetHandle): Promise<{ bodySize?: BodySize }> {
  if (asset.meta.kind !== 'character') return {}
  const path = join(configurationRoot(asset), 'character-request.json')
  if (!await exists(path)) return {}
  const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  const size = record(record(record(await readJson(path))?.defaults)?.bodySize)
  if (!size || (size.measure !== 'length' && size.measure !== 'height')) return {}
  const [times, cells, personHeight] = [size.times, size.cells, size.personHeight]
  if (typeof times !== 'number' || typeof cells !== 'number' || typeof personHeight !== 'number') return {}
  return { bodySize: { measure: size.measure, times, cells, personHeight } }
}

export interface ExportOptions {
  modelPose?: ModelPoseSend
  exportGameId?: string | null
  expectedVersions?: ExpectedExportVersions
  allowOmittedPriorMotions?: boolean
  resourceRoot?: string
  pythonPath?: string
  /** Test hooks around bundle publication. */
  beforePublish?: (tmpDir: string) => void | Promise<void>
  afterPublish?: () => void | Promise<void>
  /**
   * M7a comparison bundle: written to `dir` (absolute) at the reserved `exportVersion`, not published and not recorded
   * as exported. Publication later copies the bytes and calls `recordExported` (docs/contracts/m7a-migrate.md 3절).
   */
  migration?: { dir: string; exportVersion: number }
}

/** `stages/<export stage>/exported/pending.json`: the confirmed version a bundle is being written from. */
interface ExportedVersion {
  version: number
  documentHash: string
}

export interface PendingExport extends ExportedVersion {
  targetGameId?: string
  modelPose?: ModelPoseSend
  exportVersion: number
  motions?: Record<string, ExportedVersion>
}

const pendingPath = (stageDir: string): string => join(stageDir, 'exported', 'pending.json')

async function readPending(stageDir: string): Promise<PendingExport | null> {
  const path = pendingPath(stageDir)
  if (!(await exists(path))) return null
  const raw = asRecord(await readJson(path), 'pending.json')
  const model = raw.modelPose === undefined ? undefined : asRecord(raw.modelPose, 'pending.json modelPose')
  return {
    ...(model && { modelPose: { id: asString(model.id, 'modelPose id'), hash: asString(model.hash, 'modelPose hash') } }),
    ...(raw.targetGameId !== undefined && { targetGameId: checkedGameId(asString(raw.targetGameId, 'pending.json targetGameId')) }),
    version: asInt(raw.version, 'pending.json version', 1),
    exportVersion: asInt(raw.exportVersion, 'pending.json exportVersion', 1),
    documentHash: asString(raw.documentHash, 'pending.json documentHash'),
    ...(raw.motions !== undefined && { motions: Object.fromEntries(Object.entries(asRecord(raw.motions, 'pending.json motions')).map(([id, value]) => {
      if (id !== DIRECTIONS_STAGE && id !== MANNEQUIN_STAGE && id !== TRAIL_STAGE && !/^motion-[0-9a-f-]{36}$/.test(id)) throw new Error('pending.json 동작 ID가 맞지 않습니다')
      const motion = asRecord(value, 'pending.json motion')
      return [id, { version: asInt(motion.version, 'pending.json motion version', 1), documentHash: asString(motion.documentHash, 'pending.json motion documentHash') }]
    })) })
  }
}

/**
 * The confirmed version a bundle went out from when the app stopped after publishing and before writing
 * `exported/v<N>.json`: the pending note names it and the live or archived bundle confirms its export version and body setting.
 */
export async function pendingExport(asset: AssetHandle, stageDir: string): Promise<PendingExport | null> {
  const pending = await readPending(stageDir)
  if (!pending || pending.targetGameId) return null
  const published = await pendingPublication(asset, pending, rigConfigurationNumber(asset.meta))
  return published ? pending : null
}

async function pendingPublication(asset: AssetHandle, pending: PendingExport, number: number, published?: PublishedBundle | null): Promise<PublishedBundle | null> {
  const matches = (bundle: PublishedBundle | null) => bundle?.exportJson.exportVersion === pending.exportVersion &&
    (bundle.exportJson.rigConfiguration ?? 1) === number && bundle.exportJson.targetProfile?.gameId === pending.targetGameId
  const current = published === undefined ? await publishedFor(asset, pending.targetGameId ?? null) : published
  if (matches(current)) return current
  const archived = await archivedBundle(asset, pending.exportVersion)
  return matches(archived) ? archived : null
}

/**
 * Writes a confirmed version of the export stage as a bundle: `version`, or the newest one. Everything goes into
 * a hidden temp folder first, each file is read back and its hash checked, and only then is the folder renamed
 * to `exports/<assetId>/`. The app and the CLI both run this under the asset's export lock, so two writers never
 * take the same export version.
 */
export async function writeExportBundle(lib: Library, assetId: string, options?: ExportOptions, version?: number): Promise<ExportWritten> {
  const asset = await openAsset(lib, assetId)
  // W245: a portrait goes as a bundle once it has 표정; without one it is a PNG.
  if (isPortrait(asset.meta.composition) && !Object.keys(asset.meta.motions).length) throw new Error('상반신과 얼굴 그림은 PNG로 내보낼 수 있습니다')
  if (!options?.migration) await refuseHeld(asset.dir, 'export')
  return withStageLock(join(asset.dir, '.export-lock'), () => writeLocked(lib, assetId, options, version))
}

async function bundleBase(asset: AssetHandle, version: VersionFile<unknown>): Promise<VersionFile<unknown>> {
  if (version.stageId !== PARTS) return version
  const joints = version.inputs.find(({ stageId }) => stageId === RIG_STAGES[0])
  const jointVersion = joints && await new StageStore(asset, joints.stageId).readVersion(joints.version)
  const input = jointVersion?.inputs.find(({ stageId }) => stageId === getMethod(asset.meta.method).exportStage)
  if (!joints || jointVersion?.documentHash !== joints.hash || !input) throw new Error('부위 판이 사용한 손질 기준 그림을 찾을 수 없습니다')
  const base = await new StageStore(asset, input.stageId).readVersion(input.version)
  if (base.documentHash !== input.hash) throw new Error('부위 판이 사용한 손질 기준 그림의 해시가 다릅니다')
  return base
}

type SourceStatus = Pick<ExportPreviewRow, 'source' | 'latestSource' | 'olderSource'>

type BundleMotion = Awaited<ReturnType<typeof sentMotions>>[number] & SourceStatus & {
  hold?: number
  exclusion?: ExportPreviewExclusion
}

function motionLayoutSettings({ request: { loop }, dir, of }: MotionSettings) {
  return { loop, ...(dir && of && { of, dir }) }
}

async function portraitOf(asset: AssetHandle, motions: BundleMotion[], doc: PixelDocument, base: VersionFile<unknown>) {
  if (!isPortrait(asset.meta.composition)) return {}
  const { source, rest, expressions } = await readBook(asset)
  if (!rest) return {}
  if (source?.version !== base.version || source.stageId !== base.stageId || source.hash !== base.documentHash)
    return { note: '지금 손질 판에서 얼굴 자리를 읽지 않아 초상 위치와 멈출 컷은 보내지 않습니다.' }
  if (!rest.confirmed) return {}
  const frames: FaceValues[] = []
  for (const item of motions) {
    if (item.exclusion || !item.latest) continue
    const expression = expressions.find(e => e.name === item.settings.request.name)
    const motion = expression?.motion
    if (!motion || motion.confirmed?.version !== item.latest.version) continue
    const snapshot = motion.confirmed.snapshot ?? (expression?.peak && motion.confirmed.hash === motionHash(motion, expression.peak.file)
      ? faceSnapshot(motion) : undefined)
    if (!snapshot || snapshot.values.length !== item.latest.document.frames.length) continue
    item.hold = snapshot.hold
    frames.push(...snapshot.values)
  }
  return { portrait: portraitBounds(doc.width, doc.height, rest.values, frames) }
}

/** The pixel writer and the send screen pick their stages through the same read-only path. */
async function selectPixelBundle(asset: AssetHandle, version: VersionFile<unknown>, baseSource: VersionFile<unknown>, {
  requireStand = true, withTrail = true, target
}: { requireStand?: boolean; withTrail?: boolean; target?: string | null } = {}) {
  const doc = parsePixelDocument(baseSource.document)
  const tagged = motionFrames(doc)
  const rigDoc = version.stageId === PARTS ? parsePixelDocument(version.document) : null
  const baseId = rigDoc?.frames[0].id ?? tagged.find(({ name }) => name === BASE_PICTURE)?.frames[0]?.id ?? doc.frames[0].id
  const { directions, stale } = await directionsLink(asset, version)
  const cuts = new Map([[BASE_PICTURE, 1]])
  for (const { name, frames } of tagged) if (name !== BASE_PICTURE) cuts.set(name, frames.length)
  const foldedNames = new Set([...cuts.keys()].map((name) => name.toLowerCase()))
  const motions: BundleMotion[] = []
  const stages: ExpectedExportVersions['stages'] = {}
  if (directions) stages[directions.stageId] = directions.version
  const trail = withTrail ? await bundleTrail(asset) : null
  if (trail) stages[TRAIL_STAGE] = trail.version
  const latestByStage = new Map<string, VersionFile<unknown> | null>([[version.stageId, version]])
  const latestOf = async (stageId: string) => {
    if (!latestByStage.has(stageId)) latestByStage.set(stageId, await new StageStore(asset, stageId).latestVersion())
    return latestByStage.get(stageId) ?? null
  }
  const ref = ({ stageId, version, documentHash }: VersionFile<unknown>): InputRef =>
    ({ assetId: asset.meta.assetId, stageId, version, hash: documentHash })
  const olderInput = async (used: VersionFile<unknown>, seen = new Set<string>()): Promise<SourceStatus | undefined> => {
    const key = `${used.stageId}/${used.version}`
    if (seen.has(key)) return
    seen.add(key)
    for (const input of used.inputs) {
      if (input.assetId !== asset.meta.assetId || input.stageId === used.stageId) continue
      const current = await latestOf(input.stageId)
      if (!current) continue
      if (!sameSource(input, ref(current))) return { source: input, latestSource: ref(current), olderSource: true }
      const older = await olderInput(current, seen)
      if (older) return older
    }
  }
  const baseChange = await olderInput(version)
  const blockers = stale ? [stale] : []
  const trailNotes: string[] = []
  if (trail) {
    for (const issue of await trailSendIssues(asset, trail)) {
      if (issue.block) blockers.push(issue.text)
      else trailNotes.push(issue.text)
    }
  }
  const found = (await sentMotions(asset)).sort((a, b) => Number(!!a.settings.dir) - Number(!!b.settings.dir))
  for (const item of found) {
    const { stage, latest, settings } = item
    const { of, dir, request: { name } } = settings
    if (!latest) {
      motions.push({ ...item, exclusion: { kind: 'unconfirmed', reason: await stage.hasDraft() ? '그림을 아직 확정하지 않았습니다.'
        : settings.model || settings.aiPlan?.pose ? '자세만 정했고 그림이 아직 없습니다.' : '그림이 아직 없습니다.' } })
      continue
    }
    // A direction motion needs its original. Imported cuts carry their own direction art.
    if (of && !cuts.has(of)) {
      motions.push({ ...item, exclusion: { kind: 'missing-original', reason: `함께 보낼 원동작 「${of}」이 없습니다.` } })
      continue
    }
    if (dir && !settings.imported && !directions?.document.directions?.drawn[dir]) {
      motions.push({ ...item, exclusion: { kind: 'missing-direction', reason: '함께 보낼 방향 그림이 없습니다.' } })
      continue
    }
    const source = await motionReference(asset, settings) ?? version
    latestByStage.set(source.stageId, source)
    const direct = { source: latest.inputs[0], latestSource: ref(source), olderSource: !sameSource(latest.inputs[0], ref(source)) }
    if (foldedNames.has(name.toLowerCase())) blockers.push(`같은 이름의 동작이 있습니다: ${name}`)
    cuts.set(name, latest.document.frames.length)
    foldedNames.add(name.toLowerCase())
    stages[stage.stageId] = latest.version
    motions.push({ ...item, ...(direct.olderSource ? direct : await olderInput(latest) ?? direct) })
  }
  // W245: an expression starts and ends on the picture sent with it.
  if (isPortrait(asset.meta.composition)) for (const { settings, exclusion, olderSource } of motions) {
    if (!exclusion && olderSource) blockers.push(`「${settings.request.name}」 표정이 지금 손질과 다른 그림에서 시작합니다. 얼굴 자리를 다시 읽어 주세요`)
  }
  const set = directions?.document.directions
  for (const item of motions) {
    const { of, dir } = item.settings
    if (!set || !of || !dir || item.exclusion?.kind !== 'unconfirmed') continue
    const from = mirroredMotionFrom(dir, (side) => side === set.base ? cuts.has(of)
      : motions.some(({ settings, exclusion }) => !exclusion && settings.of === of && settings.dir === side))
    if (!from) continue
    const [side, source] = [DIRECTION_WORDS[dir], DIRECTION_WORDS[from]]
    item.exclusion = { kind: 'mirrored', reason: `${side}${wordJosa(side, '은', '는')} ${source}${wordJosa(source, '을', '를')} 뒤집어 씀` +
      (await item.stage.hasDraft() ? ' · 확정 전 그림 있음' : '') }
  }
  // B13: a character drawn from a T pose stands in the game in its T pose until a base-direction 대기 is confirmed. A
  // comparison bundle (migration) carries what the game already had, so it is not held back.
  const standing = standsInGame(found.map(({ latest, settings }) => ({ name: settings.request.name, confirmed: !!latest, direction: !!settings.dir })), baseMotions(doc))
  if (requireStand && initialPoseBase(asset.meta.initialPose) === 't' && !standing) blockers.push(STAND_MISSING)
  const stands = (dir: Direction): boolean => dir === set?.base ||
    motions.some(({ settings, exclusion }) => !exclusion && settings.dir === dir && isGameMotionName(settings.of ?? '', 'idle'))
  const armsOut = set && initialPoseBase(asset.meta.initialPose) === 't' && standing
    ? (Object.keys(set.drawn) as Direction[]).filter((dir) => !stands(dir) && !mirroredMotionFrom(dir, stands)) : []
  const standNote = armsOut.length ? `${armsOut.map((dir) => DIRECTION_WORDS[dir]).join(', ')} 방향은 「서 있기」 그림이 없어 게임에서 팔을 벌리고 섭니다.` : undefined
  // W56b: without a weapon part the grip falls back to the hand of the 「들고 있는 팔」.
  const rig = (rigDoc ?? doc).layers.find((layer): layer is RigPartLayer => layer.kind === 'rig-part')
  const held = rig ? asset.meta.heldArm ?? (await heldArmOf(asset, rig))?.arm ?? null : (await modelHeldArm(asset))?.arm ?? null
  const finish = finishOn(asset.meta.finish) ? asset.meta.finish : null
  const { portrait, note } = await portraitOf(asset, motions, doc, baseSource)
  const motionSettings = motions.filter(({ exclusion }) => !exclusion).map(({ stage, settings, latest, hold }) => [stage.stageId, { hold,
    name: settings.request.name, drawn: drawnVersion(settings, latest!.document), ...motionLayoutSettings(settings), ...(settings.strides && { strides: settings.strides })
  }])
  const omittedPriorMotions = asset.meta.rigConfigurations ? await previouslySentMotionsMissing(asset, new Set(cuts.keys()), target) : []
  const weapon = rig && weaponTipOf(rig)?.partId
  const weaponless: Awaited<ReturnType<typeof weaponlessMotion>>[] = []
  if (weapon) {
    const saved = await readFills(asset)
    weaponless.push(await weaponlessMotion(asset, BASE_PICTURE, rigDoc ?? doc, weapon, saved))
    for (const { stage, settings, latest, exclusion } of motions) {
      if (!latest || exclusion) continue
      weaponless.push(await weaponlessMotion(asset, settings.request.name, latest.document, weapon, saved, stage))
    }
  }
  const expectedVersions: ExpectedExportVersions = {
    baseStageId: version.stageId, stages,
    sources: Object.fromEntries([...latestByStage].filter(([id]) => id !== version.stageId)
      .map(([id, source]) => [id, source?.version ?? null])),
    settingsHash: hashJson({ ...(weapon && { weaponless: weaponless.map(m => m.sheets) }), ...(asset.meta.rigConfigurations && { rigConfiguration: rigConfigurationNumber(asset.meta), rigRevision: rigConfigurationRevision(asset.meta), omittedPriorMotions }), finish, held, portrait, motions: Object.fromEntries(motionSettings) })
  }
  return { version, cuts, weaponless, baseSource, doc, rigDoc, baseId, tagged, directions, trail, trailNotes, motions, portrait, expectedVersions, blockers, baseChange, held, omittedPriorMotions, standNote: note ?? standNote }
}

export async function selectExportPreview(asset: AssetHandle, version: VersionFile<unknown>, target?: string | null) {
  if (asset.meta.method !== 'pixel' || asset.meta.kind !== 'character') throw new Error('캐릭터의 보낼 판을 열어 주세요.')
  return selectPixelBundle(asset, version, await bundleBase(asset, version), { target })
}

export interface PublishedBundle {
  dir: string
  exportJson: ExportJson
  at: string
}

export async function readPublishedBundle(asset: AssetHandle, selected?: string | null): Promise<PublishedBundle | null> {
  return publishedFor(asset, await exportTargetId(asset, selected))
}

async function publishedFor(asset: AssetHandle, gameId: string | null): Promise<PublishedBundle | null> {
  const dir = asset.meta.kind === 'door'
    ? await publishedDir(asset.lib, doorCellId(asset.meta.assetId, 'up', 'closed'), 'prop', gameId)
    : await publishedGameDir(asset, gameId)
  const bundle = await readBundleAt(dir)
  if (bundle && (bundle.exportJson.targetProfile?.gameId ?? null) !== gameId) throw new Error('묶음의 받는 게임이 저장 위치와 다릅니다.')
  return bundle
}

function archivedBundle(asset: AssetHandle, version: number) {
  return readBundleAt(join(asset.dir, 'sent-bundles', String(version), 'bundle'))
}

async function readBundleAt(dir: string): Promise<PublishedBundle | null> {
  const path = join(dir, 'export.json')
  if (!(await exists(path))) return null
  const exportJson = await readJson(path) as PublishedBundle['exportJson']
  return { dir, exportJson, at: exportJson.exportedAt ?? (await stat(path)).mtime.toISOString() }
}

async function publishedModelLayouts(bundle: PublishedBundle) {
  if (bundle.exportJson.version !== 3) return {}
  const metadata = asRecord(JSON.parse((await publishedFile(bundle, 'asset.json')).toString()), 'asset.json')
  const layouts = asRecord(metadata.motions, 'asset.json motions')
  return Object.fromEntries(Object.entries(layouts).flatMap(([name, value]) => {
    const layout = asRecord(value, 'asset.json motion')
    return layout.pictureSource === 'model' ? [[name, layout]] : []
  }))
}

async function previousModelBundle(asset: AssetHandle, target: string): Promise<PublishedBundle | undefined> {
  const matches = ({ exportJson }: PublishedBundle) => exportJson.version === 3 &&
    exportJson.targetProfile?.gameId === target && (exportJson.rigConfiguration ?? 1) === rigConfigurationNumber(asset.meta)
  const published = await publishedFor(asset, target)
  if (published && matches(published)) return published
  const root = join(asset.dir, 'sent-bundles')
  if (!await exists(root)) return
  const versions = (await readdir(root)).filter(name => /^[1-9]\d*$/.test(name)).map(Number).sort((a, b) => b - a)
  for (const version of versions) {
    const archived = await archivedBundle(asset, version)
    if (archived && matches(archived)) return archived
  }
}

async function confirmedBundleMotions(bundle: PublishedBundle) {
  const models = await publishedModelLayouts(bundle)
  return Object.fromEntries(Object.entries(bundle.exportJson.motions).filter(([name]) => !Object.hasOwn(models, name)))
}

async function previouslySentMotionsMissing(asset: AssetHandle, names: ReadonlySet<string>, target?: string | null): Promise<string[]> {
  const gameId = await exportTargetId(asset, target)
  const published = await publishedFor(asset, gameId)
  const archives = join(asset.dir, 'sent-bundles')
  const files = await exists(archives) ? await readdir(archives) : []
  const forGame = (manifest: ExportJson) => gameId
    ? (manifest.targetProfile ?? manifest.profile)?.gameId === gameId
    : !manifest.targetProfile
  const legacy = gameId ? await publishedFor(asset, null) : null
  const bundleMotions = await Promise.all(files.filter(name => /^[1-9]\d*$/.test(name)).map(async name => {
    const bundle = await archivedBundle(asset, Number(name))
    return bundle && forGame(bundle.exportJson) ? confirmedBundleMotions(bundle) : undefined
  }))
  if (legacy && forGame(legacy.exportJson)) bundleMotions.push(await confirmedBundleMotions(legacy))
  const currentIds = new Set([...names].map(name => asset.meta.motions[name]).filter(Boolean))
  const missing = new Set<string>()
  for (const motions of [...bundleMotions, published && await confirmedBundleMotions(published)]) {
    for (const [name, { motionId }] of Object.entries(motions ?? {})) {
      if (!names.has(name) && !currentIds.has(motionId)) missing.add(name)
    }
  }
  return [...missing].sort((a, b) => a.localeCompare(b, 'ko'))
}

export async function publishedFile(published: PublishedBundle, path: string): Promise<Buffer> {
  const name = path.normalize('NFC')
  if (!Object.hasOwn(published.exportJson.files, name)) throw new Error('보낸 묶음에 파일 기록이 없습니다.')
  const bytes = await readFile(join(published.dir, name))
  if (sha256(bytes) !== published.exportJson.files[name]) throw new Error('보낸 묶음의 파일이 바뀌었습니다.')
  return bytes
}

function gameHistoryEntry(stageDir: string, pending: PendingExport, { at, exportJson }: PublishedBundle) {
  const marks = { ...pending.motions, [basename(stageDir)]: pending }
  return {
    exportVersion: pending.exportVersion, at, rigConfiguration: exportJson.rigConfiguration ?? 1,
    targetProfile: exportJson.targetProfile, bundleHash: hashJson(exportJson),
    stages: Object.entries(marks).map(([stageId, { version, documentHash }]) => ({ stageId, version, documentHash }))
  }
}

// A stopped send can belong to a different body configuration or predate the first parts board.
async function exportStages(asset: AssetHandle) {
  if (asset.meta.kind !== 'character' || asset.meta.method !== 'pixel') {
    return [{ number: rigConfigurationNumber(asset.meta), dir: new StageStore(asset, await exportStageOf(asset)).dir }]
  }
  const ids = [PARTS, getMethod(asset.meta.method).exportStage]
  return configurationNumbers(asset.meta).flatMap(number => ids.map(id => ({
    number, dir: join(configurationRoot(asset, number), 'stages', id)
  })))
}

async function gameHistory(asset: AssetHandle, gameId: string, published: PublishedBundle | null): Promise<ExportHistoryEntry[]> {
  const dir = join(asset.dir, 'sent-to-games', checkedGameId(gameId))
  const files = await exists(dir) ? await readdir(dir) : []
  const entries = await Promise.all(files.filter(file => /^v[0-9]+[.]json$/.test(file)).map(async file =>
    await readJson(join(dir, file)) as ExportHistoryEntry))
  for (const { number, dir: stageDir } of await exportStages(asset)) {
    const pending = await readPending(stageDir)
    if (pending?.targetGameId !== gameId || pending.modelPose || entries.some(row => row.exportVersion === pending.exportVersion)) continue
    const bundle = await pendingPublication(asset, pending, number, published)
    if (bundle) entries.push(gameHistoryEntry(stageDir, pending, bundle))
  }
  return entries.sort((a, b) => b.exportVersion - a.exportVersion)
}

/** Each stage version can retain just one mark. A published pending note supersedes older marks of the same versions. */
export async function bundleHistory(asset: AssetHandle, published: PublishedBundle | null, gameId = published?.exportJson.targetProfile?.gameId, configuration?: number): Promise<ExportHistoryEntry[]> {
  if (gameId) {
    const history = await gameHistory(asset, gameId, published)
    return configuration === undefined ? history : history.filter(row => (row.rigConfiguration ?? 1) === configuration)
  }
  const roots = await Promise.all((configuration === undefined ? configurationNumbers(asset.meta) : [configuration]).map(async number => {
    const root = join(configurationRoot(asset, number), 'stages')
    return { root, number, dirs: await exists(root) ? (await readdir(root, { withFileTypes: true })).filter(dir => dir.isDirectory()) : [] }
  }))
  const latest = published?.exportJson.exportVersion
  const marks = await Promise.all(roots.flatMap(({ root, number, dirs }) => dirs.map(async ({ name: stageId }) => {
    const stageDir = join(root, stageId)
    const dir = join(stageDir, 'exported')
    if (!(await exists(dir))) return []
    const files = await readdir(dir)
    const pending = latest !== undefined && (published?.exportJson.rigConfiguration ?? 1) === number ? await readPending(stageDir) : null
    const rows = await Promise.all(files.flatMap((file) => {
      const match = /^v([1-9][0-9]*)\.json$/.exec(file)
      if (!match) return []
      return [readJson(join(dir, file)).then((raw) => ({
        exportVersion: asInt(asRecord(raw, 'exported').exportVersion, 'exportVersion', 1), stageId, version: Number(match[1]), number
      }))]
    }))
    if (!pending || pending.targetGameId || pending.exportVersion !== latest) return rows
    const recovered = { ...pending.motions, [stageId]: pending }
    return [...rows, ...Object.entries(recovered).map(([id, { version }]) => ({ exportVersion: pending.exportVersion, stageId: id, version, number }))]
  })))
  const groups = new Map<number, ExportHistoryEntry>()
  const archives = join(asset.dir, 'sent-bundles')
  if (await exists(archives)) {
    for (const name of await readdir(archives)) {
      if (!/^[1-9]\d*$/.test(name)) continue
      if (configuration !== undefined) {
        const manifest = (await archivedBundle(asset, Number(name)))?.exportJson
        if (!manifest || (manifest.rigConfiguration ?? 1) !== configuration) continue
      }
      const path = join(archives, name, 'history.json')
      if (!await exists(path)) continue
      const entry = await readJson(path) as ExportHistoryEntry
      if (!entry.targetProfile) groups.set(entry.exportVersion, entry)
    }
  }
  if (published && (configuration === undefined || (published.exportJson.rigConfiguration ?? 1) === configuration)) groups.set(published.exportJson.exportVersion, { exportVersion: published.exportJson.exportVersion, at: published.at, stages: [] })
  const sent = new Map<string, { exportVersion: number; stageId: string; version: number }>()
  for (const mark of marks.flat()) {
    const key = `${mark.number}/${mark.stageId}/${mark.version}`
    if ((sent.get(key)?.exportVersion ?? 0) < mark.exportVersion) sent.set(key, mark)
  }
  for (const { exportVersion, stageId, version } of sent.values()) {
    const item = groups.get(exportVersion) ?? { exportVersion, at: null, stages: [] }
    if (!item.stages.some(stage => stage.stageId === stageId && stage.version === version)) item.stages.push({ stageId, version })
    groups.set(exportVersion, item)
  }
  for (const { stages } of groups.values()) stages.sort((a, b) => a.stageId.localeCompare(b.stageId) || a.version - b.version)
  return [...groups.values()].sort((a, b) => b.exportVersion - a.exportVersion)
}

async function archivePublishedBundle(asset: AssetHandle, target: string | null): Promise<void> {
  const published = await readPublishedBundle(asset, target)
  if (!published || (!asset.meta.rigConfigurations && published.exportJson.version !== 3)) return
  const root = join(asset.dir, 'sent-bundles')
  const version = published.exportJson.exportVersion
  const destination = join(root, String(version))
  if (await exists(destination)) return
  const history = (await bundleHistory(asset, published)).find(entry => entry.exportVersion === version)
  const temporary = join(root, `.tmp-${randomBytes(8).toString('hex')}`)
  await mkdir(temporary, { recursive: true })
  try {
    await cp(published.dir, join(temporary, 'bundle'), { recursive: true })
    if (history) await writeJsonAtomic(join(temporary, 'history.json'), history)
    await rename(temporary, destination)
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

function sameVersions(seen: Record<string, number>, actual: Record<string, number>): boolean {
  return Object.keys(seen).length === Object.keys(actual).length &&
    Object.entries(actual).every(([id, version]) => Object.hasOwn(seen, id) && seen[id] === version)
}

export async function samePublishedBundle(asset: AssetHandle, version: VersionFile<unknown>, selection: Awaited<ReturnType<typeof selectPixelBundle>>,
  published: PublishedBundle | null, history: ExportHistoryEntry[], rendered?: MethodExport): Promise<number | null> {
  if (!published || published.exportJson.version === 3 || (published.exportJson.rigConfiguration ?? 1) !== rigConfigurationNumber(asset.meta)) return null
  if (published.exportJson.targetProfile?.version !== selection.expectedVersions.targetProfile?.version) return null
  const { exportVersion, finish, files } = published.exportJson
  if (!sameFinish(finish, asset.meta.finish)) return null
  const current = { ...selection.expectedVersions.stages, [version.stageId]: version.version }
  const previous = history.find((item) => item.exportVersion === exportVersion)?.stages ?? []
  if (!sameVersions(current, Object.fromEntries(previous.map(({ stageId, version }) => [stageId, version])))) return null
  const motions = selection.motions.filter(({ exclusion }) => !exclusion)
  try {
    const out = rendered ?? await renderPixelExport(asset, selection, { blobs: asset.blobs })
    // The same confirmed art can be sent again if its direction grounding is missing or stale.
    const bytes = await publishedFile(published, 'asset.json')
    const metadata = asRecord(JSON.parse(bytes.toString()), 'asset.json')
    if (hashJson({ portrait: metadata.portrait }) !== hashJson({ portrait: out.assetJson.portrait })) return null
    if (selection.directions?.document.directions) {
      const directions = asRecord(metadata.directions, 'asset.json directions')
      const ground = asRecord(directions.groundY, 'asset.json directions groundY')
      const base = selection.directions.document.directions.base
      const rigGround = selection.rigDoc ? rigGroundY(selection.rigDoc) : undefined
      if (rigGround !== undefined && ground[base] !== rigGround) return null
    }
    const layout = asRecord(metadata.motions, 'asset.json motions')
    for (const [name, entry] of Object.entries(layout)) {
      const sheets = selection.weaponless.find(m => m.name === name)?.sheets
      const expected = sheets && { ...sheets, sheetSha256: files[name + '.png'] }
      if (hashJson({ value: asRecord(entry, 'motion').weaponless }) !== hashJson({ value: expected })) return null
    }
    for (const { stage, settings, latest, hold } of motions) {
      const { loop, dir, of, strides, grounded, hold: sentHold } = asRecord(layout[settings.request.name], 'asset.json motion')
      const expected = motionLayoutSettings(settings)
      if (hold !== sentHold || loop !== expected.loop || dir !== expected.dir || of !== expected.of) return null
      // W201: distances corrected on the same art go out again.
      if (hashJson({ strides, grounded }) !== hashJson(await strideFields(asset, stage, settings, latest!))) return null
    }
    // The confirmed versions can match even when the renderer now produces different sheets.
    const pictures = out.files.filter(({ path }) => path.endsWith('.png'))
    if (pictures.length !== Object.keys(files).filter((path) => path.endsWith('.png')).length ||
        pictures.some(({ path, bytes }) => files[path.normalize('NFC')] !== sha256(bytes))) return null
    return exportVersion
  } catch {
    return null
  }
}

export const alreadySent = (version: number, sent: number): string => `${version}판은 이미 게임에 보냈습니다 (${sent}번째 보냄).`

function baseRigLayer(doc: PixelDocument): RigPartLayer | undefined {
  return doc.layers.find((layer): layer is RigPartLayer => layer.kind === 'rig-part' && layer.parts.length > 0)
}

function rigGroundY(doc: PixelDocument): number | undefined {
  const y = baseRigLayer(doc)?.skeleton?.groundY
  return y !== undefined && Number.isInteger(y) && y >= 0 && y < doc.height ? y : undefined
}

/**
 * B13: a motion drawn from the 모형 (B7a) keeps its direction's part layer hidden and without cuts, with that layer's
 * ground row. Without that row: the ground row of the direction's own confirmed parts (06, or 08 for a direction
 * motion), the same camera and pelvis origin the motion was projected with.
 */
async function modelGroundY(asset: AssetHandle, settings: MotionSettings, document: PixelDocument, rigDoc: PixelDocument | null): Promise<number | undefined> {
  const layer = document.layers.find((l): l is RigPartLayer => l.kind === 'rig-part')
  if (!layer) return undefined
  const own = layer.skeleton?.groundY
  if (own !== undefined && Number.isInteger(own) && own >= 0 && own < document.height) return own
  const parts = settings.dir ? await new StageStore(asset, directionPartsStage(settings.dir)).latestVersion() : null
  const source = settings.dir ? parts && parsePixelDocument(parts.document) : rigDoc
  const y = source ? rigGroundY(source) : undefined
  return y !== undefined && y < document.height ? y : undefined
}

/**
 * W190: the 기준 그림's foot row, by the rule its motions' rows follow, so the character stands and moves on one floor.
 * Undefined when the bundle has the row already (its parts' `partRig.groundY`, the direction list's `groundY`), and for
 * a character without a 모형 stage: one brought in from a game or a file stands where the game put it.
 */
async function baseGroundY(asset: AssetHandle, { doc, rigDoc }: Awaited<ReturnType<typeof selectPixelBundle>>, out: MethodExport): Promise<number | undefined> {
  if (rigDoc || out.assetJson.directions || !asset.meta.mannequin) return undefined
  return (await planGround(asset, doc))?.row
}

async function useRigPicture(asset: AssetHandle, out: MethodExport, doc: PixelDocument) {
  const layer = baseRigLayer(doc)
  if (!layer) throw new Error('확정한 부위 판에 부위 리그가 없습니다')
  const baseFile = out.files.find(({ path }) => path === `${BASE_PICTURE}.png`)
  if (!baseFile) throw new Error('내보낼 기준 그림을 찾을 수 없습니다')
  const picture = await renderFrame(doc, { blobs: asset.blobs }, doc.frames[0].id, BODY_KINDS)
  if (!picture.data.some((v, i) => i % 4 === 3 && v !== 0)) throw new Error('부위를 합친 기준 그림이 비어 있습니다')
  baseFile.bytes = encodePng(finished(asset, doc, picture))
  out.rig = {
    body: layer.skeleton?.body ?? asset.meta.partRig ?? null,
    weaponPart: layer.parts.some(({ id, name, role }) => role !== 'fx' &&
      /weapon|sword|blade|dagger|axe|spear|staff|bow|club|hammer|mace|gun|rifle|shield|무기/i.test(`${id} ${name}`)),
    hasPartRig: true
  }
  return picture
}

async function writeDirections(asset: AssetHandle, out: MethodExport, doc: PixelDocument, basePicture: Rgba, rigGround?: number): Promise<void> {
  if (!doc.directions) return
  const { set, base, drawn, flip, placements } = doc.directions
  const groundY: Record<string, number> = {}
  const baseGround = rigGround ?? opaqueBox(basePicture)?.bottom
  if (baseGround !== undefined) groundY[base] = baseGround
  out.assetJson.directions = { set, base, drawn: [base, ...Object.keys(drawn)], flip, groundY }
  const ctx = { blobs: asset.blobs }
  for (const [name, frameId] of Object.entries(drawn)) {
    const path = `${BASE_PICTURE}-${name}.png`
    const previous = out.files.findIndex((file) => file.path === path)
    const picture = await renderFrame(doc, ctx, frameId, BODY_KINDS)
    // A rigged 07 pins the floor used by 08. Older or unrigged pictures still use their painted foot row.
    const placement = placements?.[name as Direction]
    const floor = placement?.fit ? placement.target.bottom - 1 : opaqueBox(picture)?.bottom
    if (floor !== undefined) groundY[name] = floor
    const file = { path, bytes: encodePng(finished(asset, doc, picture)) }
    if (previous < 0) out.files.push(file)
    else out.files[previous] = file
  }
}

/** M14b: a picture (or a sheet of `frame`-sized cuts) as it goes to the game, finished with the asset's setting. */
function finished(asset: AssetHandle, doc: PixelDocument, image: Rgba, frame?: { width: number; height: number }): Rgba {
  return finishImage(image, doc.palette, asset.meta.finish, frame) as Rgba
}

export interface ExportWritten {
  dir: string
  exportJson: ExportJson
  olderSourceMotions: string[]
  /** A comparison bundle only: what `recordExported` writes once it is published. */
  unrecorded?: { stageDir: string; pending: PendingExport }
}

type RenderContext = Parameters<typeof renderFrame>[1]

/** Render every cut in the motion sheet, then apply the finishing settings. */
async function motionSheet(asset: AssetHandle, document: PixelDocument, ctx: RenderContext, imported?: MotionSettings['imported']): Promise<Rgba> {
  const sheet = blankImage(document.width * document.frames.length, document.height)
  for (const [i, frame] of document.frames.entries()) paste(sheet, await renderFrame(document, ctx, frame.id, PREVIEW_KINDS, imported?.smooth), i * document.width, 0, undefined, imported?.smooth)
  return imported ? sheet : finished(asset, document, sheet, document)
}

export interface PalettePictureSource {
  stageId: string
  version: number
  doc: PixelDocument
  frameIds: string[]
  motion: boolean
  imported?: MotionSettings['imported']
}

export function palettePictureSources(selection: Awaited<ReturnType<typeof selectPixelBundle>>): Map<string, PalettePictureSource> {
  const { version, baseSource, doc, rigDoc, baseId, tagged, directions, motions } = selection
  const sources = new Map<string, PalettePictureSource>()
  const base = rigDoc ? version : baseSource
  sources.set(BASE_PICTURE + '.png', { stageId: base.stageId, version: base.version, doc: rigDoc ?? doc, frameIds: [baseId], motion: false })
  for (const { name, frames } of tagged) {
    if (name !== BASE_PICTURE) sources.set(name + '.png', { stageId: baseSource.stageId, version: baseSource.version, doc,
      frameIds: frames.map(({ id }) => id), motion: true })
  }
  if (directions?.document.directions) for (const [name, id] of Object.entries(directions.document.directions.drawn)) {
    sources.set(`${BASE_PICTURE}-${name}.png`, { stageId: directions.stageId, version: directions.version,
      doc: directions.document, frameIds: [id], motion: false })
  }
  for (const { settings, latest, exclusion } of motions) {
    if (latest && !exclusion) sources.set(settings.request.name + '.png', {
      stageId: latest.stageId, version: latest.version, doc: latest.document,
      frameIds: latest.document.frames.map(({ id }) => id), motion: true, imported: settings.imported
    })
  }
  return sources
}

export async function renderPaletteCut(asset: AssetHandle, source: PalettePictureSource, frameId: string): Promise<Rgba> {
  const picture = await renderFrame(source.doc, { blobs: asset.blobs }, frameId,
    source.motion ? PREVIEW_KINDS : BODY_KINDS, source.imported?.smooth)
  if (source.motion) {
    const cut = blankImage(source.doc.width, source.doc.height)
    paste(cut, picture, 0, 0, undefined, source.imported?.smooth)
    return source.imported ? cut : finished(asset, source.doc, cut)
  }
  return finished(asset, source.doc, picture)
}

export async function renderPixelExport(asset: AssetHandle, selection: Awaited<ReturnType<typeof selectPixelBundle>>, ctx: RenderContext): Promise<MethodExport> {
  const { doc, baseId, rigDoc, directions, trail, motions } = selection
  const out = await getMethod('pixel').exportFiles(doc, ctx, asset.meta)
  const rigPicture = rigDoc ? await useRigPicture(asset, out, rigDoc) : null
  if (directions?.document.directions) {
    const basePicture = rigPicture ?? await renderFrame(doc, ctx, baseId, BODY_KINDS)
    await writeDirections(asset, out, directions.document, basePicture, rigDoc ? rigGroundY(rigDoc) : undefined)
  }
  const importedDirections = motions.find(({ settings, latest, exclusion }) => latest && !exclusion && settings.imported?.directions)?.settings.imported?.directions
  if (!out.assetJson.directions && importedDirections) {
    const { set, base } = importedDirections
    out.assetJson.directions = { set, base, drawn: [base], flip: {} }
  }
  for (const { settings, latest, exclusion } of motions) {
    if (!latest || exclusion) continue
    out.files.push({ path: `${settings.request.name}.png`, bytes: encodePng(await motionSheet(asset, latest.document, ctx, settings.imported)) })
  }
  if (selection.portrait) {
    const { width, height } = doc
    let bottom = height - 1
    const sheets = new Set([BASE_PICTURE, ...selection.motions.filter(m => m.hold !== undefined).map(m => m.settings.request.name)])
    for (const file of out.files) {
      if (!file.path.endsWith('.png') || !sheets.has(file.path.slice(0, -4))) continue
      const sheet = decodePng(file.bytes)
      for (let x = 0; x < sheet.width; x += width) {
        let y = height - 1
        while (y >= 0 && !sheet.data.subarray((y * sheet.width + x) * 4, (y * sheet.width + x + width) * 4)
          .some((value, i) => i % 4 === 3 && value > 0)) y--
        if (y >= 0) bottom = Math.min(bottom, y)
      }
    }
    out.assetJson.portrait = { ...selection.portrait, bottom }
  }
  if (trail) {
    const made = await trailBundleFiles(asset, trail)
    out.assetJson.trail = made.trail
    out.files.push(...made.files)
  }
  return out
}

/** Preview and publish check the same finished sheets, including motions and direction pictures. */
export async function checkGameTarget(asset: AssetHandle, selection: Awaited<ReturnType<typeof selectPixelBundle>>, gameId: string, rendered?: MethodExport): Promise<{ viewpointNote?: string; scaleNote?: string; paletteIssues?: PaletteIssue[] }> {
  const profile = await readProfile(asset.lib, checkedGameId(gameId))
  if (profile.gameId !== gameId) throw new Error('받는 게임의 프로필 ID가 다릅니다.')
  selection.expectedVersions.targetProfile = { gameId, version: profile.version }
  const saved = await readSavedCharacterSpec(asset)
  const spec = saved ?? await readCharacterSpec(asset)
  const { bodySize } = await bundleBodySize(asset)
  const original = spec.profile
  const creationProfile = original && original.gameId === asset.meta.profile?.gameId &&
    original.version === asset.meta.profile.version ? original : null
  const creationHeight = bodySize?.personHeight ?? creationProfile?.referenceHeight
  if (creationHeight) selection.expectedVersions.creationHeight = creationHeight
  // Imported assets without a request can only use the exact profile edition recorded at creation.
  const source = saved ?? creationProfile
  const set = selection.directions?.document.directions?.set ?? asset.meta.directionSet
  const camera = asset.meta.viewpoint ?? set ?? (source && (spec.defaults.camera ?? original?.camera ?? (spec.defaults.view === 'side' ? 'side' : null)))
  if (!camera || (!profile.camera && profile.view === 'top')) {
    selection.blockers.push('시점 미확인 · 캐릭터의 방향이나 받는 게임의 프로필에서 탑뷰와 쿼터뷰를 구분한 뒤 보내 주세요.')
    return {}
  }
  const target = profile.camera ?? 'side'
  selection.expectedVersions.sourceCamera = camera
  selection.expectedVersions.targetCamera = target
  const viewpointNote = camera === target ? undefined : `캐릭터와 받는 게임의 시점이 다릅니다 (${camera} → ${target}).`
  const out = rendered ?? await renderPixelExport(asset, selection, { blobs: asset.blobs })
  const palette = new Set(profile.palette?.map(color => color.toLowerCase().slice(0, 7)))
  const outside = new Set<string>()
  const issues: PaletteIssue[] = []
  const sources = profile.palette === null ? new Map<string, PalettePictureSource>() : palettePictureSources(selection)
  let box: ReturnType<typeof opaqueBox> = null
  for (const file of out.files) {
    if (!file.path.endsWith('.png')) continue
    const picture = decodePng(file.bytes)
    if (file.path === BASE_PICTURE + '.png') box = opaqueBox(picture)
    if (profile.palette === null) continue
    const source = sources.get(file.path)
    const width = source?.doc.width ?? picture.width
    const counts = new Map<string, Map<number, number>>()
    for (let y = 0; y < picture.height; y++) for (let x = 0; x < picture.width; x++) {
      const color = pixelAt(picture, x, y)?.slice(0, 7)
      if (!color || palette.has(color)) continue
      outside.add(color)
      let cuts = counts.get(color)
      if (!cuts) counts.set(color, cuts = new Map())
      const number = Math.floor(x / width) + 1
      cuts.set(number, (cuts.get(number) ?? 0) + 1)
    }
    const name = file.path.slice(0, -4)
    const motion = selection.motions.find(({ settings }) => settings.request.name === name)?.settings
    const dir = name.startsWith(BASE_PICTURE + '-') ? name.slice(BASE_PICTURE.length + 1) as Direction : null
    const part = selection.trail && TRAIL_PARTS.find((id) => trailFile(id) === file.path)
    const label = name === BASE_PICTURE ? '기준 그림' : part ? trailPartName(selection.trail!.document.kind, part) : dir && DIRECTION_WORDS[dir] ? '방향 그림 · ' + DIRECTION_WORDS[dir]
      : motion?.of && motion.dir ? motion.of + ' · ' + DIRECTION_WORDS[motion.dir] : name
    for (const [color, cuts] of counts) {
      issues.push({ path: file.path, label, color, canEdit: !!source, pixels: [...cuts.values()].reduce((a, b) => a + b, 0),
        cuts: [...cuts].sort(([a], [b]) => a - b).map(([number, pixels]) => ({ number, pixels })) })
    }
  }
  if (outside.size) selection.blockers.push(PALETTE_OUTSIDE + ' ' + outside.size + '개 (' + [...outside].slice(0, 4).join(', ') + '). 그림에서 이 색을 바꿔 주세요.')
  // The base comes last: once it has a new version, every motion asks about its old base before its colour can be changed.
  issues.sort((a, b) => Number(a.path === BASE_PICTURE + '.png') - Number(b.path === BASE_PICTURE + '.png'))
  const notes = { viewpointNote, ...(issues.length && { paletteIssues: issues }) }
  if (!box || !profile.referenceHeight) return notes
  const height = box.bottom - box.top + 1
  const measured = bodySize?.measure === 'length' ? Math.max(height, box.right - box.left + 1) : height
  const ratio = bodySize?.times ?? (out.rig.body === 'quadruped' ? 0.5 : 1)
  // game-workbench takes a walking character made to move as the hero, at the whole step nearest the game's height.
  const baseNames = baseMotions(selection.doc)
  const walks = baseNames.some((name) => isGameMotionName(name, 'walk')) || selection.motions.some(({ settings, exclusion }) =>
    !exclusion && [settings.request.name, settings.of ?? ''].some((name) => isGameMotionName(name, 'walk')))
  const hero = walks && out.rig.body !== 'quadruped' && bodySize?.measure !== 'length' && (await bundleGoal(asset, baseNames)).goal === 'move'
  const scale = hero ? Math.max(1, Math.round(profile.referenceHeight / height))
    : creationHeight ? profile.referenceHeight / creationHeight : profile.referenceHeight * ratio / measured
  const scaleNote = '처음 가져올 때 표시 배율 제안 ' + Number(scale.toFixed(4)) + '배' +
    (Number.isInteger(scale) ? '' : ' · 정수배가 아니어서 픽셀이 고르지 않게 보일 수 있습니다.')
  return { ...notes, scaleNote }
}

/** First cut of the same finished picture that would be written to the bundle. */
export async function renderExportPreviewCut(asset: AssetHandle, document: PixelDocument, frameId: string, motion: boolean): Promise<Rgba> {
  const ctx = { blobs: asset.blobs }
  return finished(asset, document, await renderFrame(document, ctx, frameId, motion ? PREVIEW_KINDS : BODY_KINDS))
}

async function writeLocked(lib: Library, assetId: string, options: ExportOptions | undefined, only: number | undefined): Promise<ExportWritten> {
  const asset = await openAsset(lib, assetId)
  const method = getMethod(asset.meta.method)
  const stage = new StageStore(asset, await exportStageOf(asset))
  const expected = options?.expectedVersions
  if (expected && expected.baseStageId !== stage.stageId) {
    throw new Error(`${EXPORT_PLAN_CHANGED}기준 그림 단계가 바뀌었습니다. 화면을 보고 다시 보내 주세요.`)
  }
  for (const { number, dir } of await exportStages(asset)) await finishPending(asset, dir, number)
  const version = only === undefined ? await stage.latestVersion() : await stage.readVersion(only)
  if (!version && options?.modelPose) throw new Error(modelSendNoBase)
  if (!version) throw new Error(`확정한 판이 없어 내보낼 수 없습니다(${stage.stageId} 단계). 먼저 확정해 주세요`)
  if (options?.modelPose && (asset.meta.kind !== 'character' || method.id !== 'pixel' || !options.exportGameId || options.migration)) {
    throw new Error('모형을 받을 게임을 고르고 캐릭터의 자세에서 보내 주세요.')
  }
  if (asset.meta.kind === 'door') {
    // W96: a door set goes out as one prop bundle per cell (kinds/doorExport.ts), not as its own bundle.
    const settings = (await readTileRequest(asset))?.settings
    if (settings?.kind !== 'door') throw new Error('문틀 벌 설정을 읽을 수 없습니다.')
    const target = await exportTargetId(asset, options?.exportGameId)
    const targetProfile = target ? await readProfile(lib, target).then(({ gameId, version }) => ({ gameId, version })) : undefined
    if (target) {
      const pin = (await pinnedAssetInputs(asset, version)).find(({ slot }) => slot === DOOR_WALL_SLOT)
      if (!pin || pin.assetId !== settings.door.wall) throw new Error('문틀이 사용한 벽 세트의 확정 판을 찾을 수 없습니다.')
      const wall = await openAsset(lib, pin.assetId)
      if (wall.meta.kind !== 'wall') throw new Error('문틀에 연결된 벽 세트를 확인해 주세요.')
      const published = await readPublishedBundle(wall, target)
        ?? (!wall.meta.profile ? await readPublishedBundle(wall) : null)
      const receiver = published?.exportJson.targetProfile ?? published?.exportJson.profile
      if (!published || (receiver && receiver.gameId !== target)) {
        await writeExportBundle(lib, pin.assetId, { resourceRoot: options?.resourceRoot, pythonPath: options?.pythonPath, exportGameId: target }, pin.version)
      }
    }
    const { dir, exportJson } = await publishDoorSet(lib, asset, stage, version as VersionFile<PixelDocument>, settings, targetProfile)
    return { dir, exportJson: exportJson as unknown as ExportJson, olderSourceMotions: [] }
  }
  const ctx = { blobs: asset.blobs, stage: { asset, id: stage.stageId }, exportGameId: options?.exportGameId }
  const isRig = stage.stageId === PARTS
  const baseSource = await bundleBase(asset, version)
  const exportKind = method.id === 'pixel' ? kindExporter(asset, options) : undefined
  const kindOut = exportKind && await exportKind(asset, version as VersionFile<PixelDocument>).catch((error: unknown) => {
    if (!(error instanceof SendCheckError)) throw error
    const { details } = error
    const versionId = String(version.version)
    const stageId = stage.stageId
    throw new SendCheckError(error.message, {
      ...details,
      target: { ...details.target, assetId, stageId, versionId },
      location: { ...details.location, place: { assetId, stageId, versionId, layerId: details.location?.spot?.layerId } }
    })
  })
  const pixelBundle = !kindOut && method.id === 'pixel'
  const target = !options?.migration ? await exportTargetId(asset, options?.exportGameId) : null
  const selection = pixelBundle ? await selectPixelBundle(asset, version, baseSource, {
    requireStand: !options?.migration && !options?.modelPose, withTrail: !options?.migration && !options?.modelPose, target
  }) : null
  // Only a character is drawn for a height and viewpoint the receiving game has to match.
  const matched = asset.meta.kind === 'character'
  const checked = matched && target && selection && !selection.blockers.length ? await renderPixelExport(asset, selection, ctx) : null
  const checks = target && selection && checked ? await checkGameTarget(asset, selection, target, checked) : null
  const targetProfile = target && !matched ? await readProfile(lib, target).then(({ gameId, version }) => ({ gameId, version })) : selection?.expectedVersions.targetProfile
  if (expected && (!selection || hashJson(expected) !== hashJson(selection.expectedVersions))) {
    throw new Error(`${EXPORT_PLAN_CHANGED}보낼 판, 기준 판 또는 설정이 바뀌었습니다. 화면을 보고 다시 보내 주세요.`)
  }
  if (selection?.blockers.length) throw new Error(selection.blockers[0])
  if (options?.modelPose && checks?.viewpointNote) throw new Error(checks.viewpointNote)
  if (selection?.omittedPriorMotions.length && !options?.migration &&
      (!expected || options?.allowOmittedPriorMotions !== true)) {
    throw new Error('이전에 보낸 동작이 빠집니다. 캐릭터의 보내기 화면에서 빠진 동작을 확인해 주세요.')
  }
  const out = selection ? checked ?? await renderPixelExport(asset, selection, ctx)
    : kindOut ?? await method.exportFiles(baseSource.document, ctx, asset.meta)
  const receivingGame = target ?? asset.meta.profile?.gameId
  if (asset.meta.kind === 'ui' && receivingGame && out.files.some(({ path }) => path === 'bubble.png' || path === 'pointer.png')
    && !(await readProfile(lib, receivingGame).catch(() => null))?.uiExtras) {
    throw new Error('받는 게임이 말풍선과 고른 단추 표시를 읽을 수 있는지 확인하지 못했습니다. 최신 게임 앱에서 이 게임을 열어 프로필을 갱신한 뒤 다시 보내세요.')
  }
  if (!options?.modelPose && (expected || target) && selection) {
    const published = await readPublishedBundle(asset, target)
    const sent = await samePublishedBundle(asset, version, selection, published, await bundleHistory(asset, published), out)
    if (sent !== null) throw new Error(alreadySent(version.version, sent))
  }
  const rigDoc = selection ? selection.rigDoc : isRig ? parsePixelDocument(version.document) : null
  if (rigDoc && !selection) await useRigPicture(asset, out, rigDoc)
  const directions = selection?.directions

  // Motion ids must survive a crash after publishing, so they are saved before anything is published.
  const motions: ExportJson['motions'] = {}
  const motionVersions: NonNullable<PendingExport['motions']> = {}
  if (directions) motionVersions[DIRECTIONS_STAGE] = { version: directions.version, documentHash: directions.documentHash }
  const trail = selection?.trail
  if (trail) motionVersions[TRAIL_STAGE] = { version: trail.version, documentHash: trail.documentHash }
  if (kindOut && 'itemAnimation' in kindOut && kindOut.itemAnimation) {
    const { stageId, version, documentHash } = kindOut.itemAnimation
    motionVersions[stageId] = { version, documentHash }
  }
  const olderSourceMotions: string[] = []
  if (selection) {
    const { doc, tagged, baseId, held } = selection
    const partNames = motionBodyNames(assetBodyTemplate(asset.meta))
    const layout = asRecord(out.assetJson.motions, 'asset.json motions')
    if (rigDoc) {
      const base = asRecord(layout[BASE_PICTURE], 'asset.json motion')
      Object.assign(base, { frameWidth: rigDoc.width, frameHeight: rigDoc.height })
    }
    for (const { name, frames } of tagged) {
      motions[name] = { motionId: motionIdFor(asset.meta, name), cutIds: name === BASE_PICTURE ? [baseId] : frames.map(({ id }) => id) }
    }
    motions[BASE_PICTURE] ??= { motionId: motionIdFor(asset.meta, BASE_PICTURE), cutIds: [baseId] }
    for (const [name, { cutIds }] of Object.entries(motions)) {
      const picture = name === BASE_PICTURE && rigDoc ? rigDoc : doc
      const fields = asRecord(layout[name], 'asset.json motion')
      const { hand, partRig } = await exportRigFields(picture, cutIds ?? [], asset.blobs, held, false, partNames)
      if (partRig) fields.partRig = partRig
      if (hand && !Object.hasOwn(fields, 'hand')) fields.hand = hand
    }
    const baseRow = await baseGroundY(asset, selection, out)
    if (baseRow !== undefined) asRecord(layout[BASE_PICTURE], 'asset.json motion').directionGroundY = baseRow
    for (const { stage, settings, latest, exclusion, olderSource, hold } of selection.motions) {
      if (!latest || exclusion) continue
      const { name } = settings.request
      if (olderSource) olderSourceMotions.push(name)
      const { document } = latest
      const cutIds = document.frames.map(({ id }) => id)
      const rigFields = settings.aiPlan?.pose ? await poseHandFields(asset, stage, settings, latest, held ?? asset.meta.heldArm)
        : await exportRigFields(document, cutIds, asset.blobs, held, drawnVersion(settings, document), partNames)
      // The game reads partRig.groundY first; a motion without one takes its plan's or its 모형's ground row.
      const groundY = settings.imported?.anchor.y ?? await plannedGroundY(asset, settings, latest) ?? (rigFields.partRig ? undefined : await modelGroundY(asset, settings, document, rigDoc))
      layout[name] = {
        ...rigFields,
        ...(hold !== undefined && { hold }),
        ...(groundY !== undefined && { directionGroundY: groundY }),
        frameWidth: document.width, frameHeight: document.height,
        frameCount: document.frames.length, durations: document.frames.map(({ durationMs }) => durationMs),
        ...await strideFields(asset, stage, settings, latest),
        // M10f (design 10): the game picks this sheet for `of` when the character faces `dir`.
        ...motionLayoutSettings(settings)
      }
      motions[name] = { motionId: stage.stageId.slice('motion-'.length), cutIds }
      motionVersions[stage.stageId] = { version: latest.version, documentHash: latest.documentHash }
    }
    for (const { name, sheets } of selection.weaponless) {
      if (!sheets) continue
      const file = out.files.find(f => f.path === name + '.png')
      if (file) asRecord(layout[name], 'motion').weaponless = { ...sheets, sheetSha256: sha256(file.bytes) }
    }
  } else if (!kindOut) {
    for (const name of out.motions.map((name) => name.normalize('NFC'))) {
      motions[name] = { motionId: motionIdFor(asset.meta, name) }
    }
  }
  await saveAssetMeta(asset)
  // A motion's own stage says its id already.
  const staged = new Set(selection?.motions.map(({ settings }) => settings.request.name))
  for (const [name, motion] of Object.entries(motions)) if (!staged.has(name)) motion.motionId = asset.meta.motions[name]

  if (options?.modelPose) {
    const layout = asRecord(out.assetJson.motions, 'asset.json motions')
    const drawn = new Set(Object.keys(directions?.document.directions?.drawn ?? {}))
    const models = await modelGameMotions(asset, options.modelPose, drawn, new Set(Object.keys(layout)))
    const chosen = new Set(models.map(({ name, layout }) => layout.of ?? name))
    for (const model of models) {
      layout[model.name] = model.layout
      motions[model.name] = model.motion
      out.files.push({ path: `${model.name}.png`, bytes: model.bytes })
    }
    const previous = target && await previousModelBundle(asset, target)
    if (previous) {
      const prior = await publishedModelLayouts(previous)
      for (const [name, fields] of Object.entries(prior)) {
        const root = typeof fields.of === 'string' ? fields.of : name
        if (Object.hasOwn(layout, name) || chosen.has(root) || (root !== name && (!Object.hasOwn(prior, root) ||
          !fields.dir || typeof fields.dir !== 'string' || !drawn.has(fields.dir)))) continue
        const motion = previous.exportJson.motions[name]
        if (!motion) throw new Error(`전에 보낸 모형 동작의 ID가 없습니다: ${name}`)
        const path = `${name}.png`
        out.files.push({ path, bytes: await publishedFile(previous, path) })
        layout[name] = fields
        motions[name] = motion
      }
    }
  }

  const migration = options?.migration
  const finalDir = migration?.dir ?? gameExportDir(lib.root, assetId, target)
  if (target) await mkdir(dirname(finalDir), { recursive: true })
  const exportVersion = migration?.exportVersion ?? (await lastPublishedVersion(asset)) + 1
  const files = [{ path: 'asset.json', bytes: Buffer.from(`${JSON.stringify(out.assetJson, null, 2)}\n`) }, ...out.files]

  const tmpDir = join(libraryPaths.exports(lib.root), `.tmp-${assetId}-${randomBytes(4).toString('hex')}`)
  let published = false
  try {
    const hashes: Record<string, string> = {}
    for (const file of files) {
      const path = file.path.normalize('NFC')
      if (Object.hasOwn(hashes, path) || path === 'export.json' || path.includes('..') || path.startsWith('/')) throw new Error(`묶음에 넣을 수 없는 경로: ${path}`)
      const target = join(tmpDir, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, file.bytes)
      hashes[path] = sha256(file.bytes)
    }
    for (const [path, hash] of Object.entries(hashes)) {
      if (sha256(await readFile(join(tmpDir, path))) !== hash) throw new Error(`다시 읽은 파일의 해시가 다릅니다: ${path}`)
    }
    // Older v2 readers accept only asset.json and background.png in files.
    if (asset.meta.kind === 'background') {
      for (const path of Object.keys(hashes)) if (path.startsWith('layer-')) delete hashes[path]
    }
    const exportJson: ExportJson = {
      version: options?.modelPose ? 3 : trail ? TRAIL_BUNDLE_VERSION : ('bundleVersion' in out ? out.bundleVersion : undefined) ?? (asset.meta.method === 'pixel' ? EXPORT_BUNDLE_VERSION : 1),
      libraryId: lib.info.libraryId,
      assetId: asset.meta.assetId.toLowerCase(),
      exportVersion,
      ...(asset.meta.rigConfigurations && { rigConfiguration: rigConfigurationNumber(asset.meta) }),
      exportedAt: new Date().toISOString(),
      kind: asset.meta.kind,
      name: asset.meta.name,
      motions,
      files: hashes,
      profile: asset.meta.profile,
      ...(target && { targetProfile, sourceCamera: selection?.expectedVersions.sourceCamera, targetCamera: selection?.expectedVersions.targetCamera }),
      ...(selection?.expectedVersions.creationHeight && { creationHeight: selection.expectedVersions.creationHeight }),
      // M14b: the 「마무리」 the pictures went out with; absent when off (as every bundle before it).
      ...(finishOn(asset.meta.finish) && { finish: asset.meta.finish }),
      ...await bundleBodySize(asset),
      ...await bundleGoal(asset, selection ? baseMotions(selection.doc) : []),
      ...kindOut?.exportFields,
      // Old migrations can still carry game-owned rig metadata without local rig files.
      rig: asset.meta.rigInGame && !out.rig.hasPartRig ? asset.meta.rigInGame : out.rig
    }
    await writeFile(join(tmpDir, 'export.json'), `${JSON.stringify(exportJson, null, 2)}\n`)
    await options?.beforePublish?.(tmpDir)
    if (target && (await readProfile(lib, target)).version !== exportJson.targetProfile?.version) {
      throw new Error(EXPORT_PLAN_CHANGED + '받는 게임의 설정이 바뀌었습니다. 다시 확인해 주세요.')
    }
    const pending: PendingExport = {
      ...(target && { targetGameId: target }),
      ...(options?.modelPose && { modelPose: options.modelPose }),
      version: version.version, exportVersion, documentHash: version.documentHash,
      ...(Object.keys(motionVersions).length > 0 && { motions: motionVersions })
    }
    if (migration) {
      await mkdir(dirname(finalDir), { recursive: true })
      await publish(tmpDir, finalDir)
      return { dir: finalDir, exportJson, olderSourceMotions, unrecorded: { stageDir: stage.dir, pending } }
    }
    await archivePublishedBundle(asset, target)
    await writeJsonAtomic(pendingPath(stage.dir), pending)
    await publish(tmpDir, finalDir)
    published = true
    await options?.afterPublish?.()
    try {
      await markExported(asset, stage.dir, pending)
    } catch (error) {
      if (!expected) throw error
      await finishPending(asset, stage.dir).catch((cause: unknown) => {
        throw new CodedError(EXPORT_MARKS_RECOVERY_FAILED, 'send-state', { cause })
      })
    }
    return { dir: finalDir, exportJson, olderSourceMotions }
  } catch (error) {
    await rm(tmpDir, { recursive: true, force: true })
    // Once published, the pending note is how the next run knows which version went out.
    if (!published) await rm(pendingPath(stage.dir), { force: true })
    throw error
  }
}

/** After a comparison bundle is published byte for byte: the same records a normal export leaves. */
export async function recordExported(asset: AssetHandle, stageDir: string, pending: PendingExport): Promise<void> {
  await markExported(asset, stageDir, pending)
}

async function markExported(asset: AssetHandle, stageDir: string, pending: PendingExport, recovered?: PublishedBundle): Promise<void> {
  asset.meta.lastExportVersion = Math.max(asset.meta.lastExportVersion, pending.exportVersion)
  await saveAssetMeta(asset)
  if (pending.targetGameId) {
    const published = recovered ?? await readPublishedBundle(asset, pending.targetGameId)
    if (published?.exportJson.exportVersion !== pending.exportVersion) throw new Error('보낸 게임의 묶음 번호가 다릅니다.')
    const file = 'v' + pending.exportVersion + '.json'
    if (pending.modelPose) {
      await writeJsonAtomic(join(asset.dir, 'model-sends', pending.targetGameId, file), {
        ...pending.modelPose, exportVersion: pending.exportVersion, at: published.at,
        rigConfiguration: published.exportJson.rigConfiguration ?? 1
      })
    } else {
      await writeJsonAtomic(join(asset.dir, 'sent-to-games', pending.targetGameId, file), gameHistoryEntry(stageDir, pending, published))
    }
    await rm(pendingPath(stageDir), { force: true })
    return
  }
  await writeJsonAtomic(join(stageDir, 'exported', `v${pending.version}.json`), { exportVersion: pending.exportVersion, documentHash: pending.documentHash })
  for (const [stageId, { version, documentHash }] of Object.entries(pending.motions ?? {})) {
    await writeJsonAtomic(join(dirname(stageDir), stageId, 'exported', `v${version}.json`), { exportVersion: pending.exportVersion, documentHash })
  }
  await rm(pendingPath(stageDir), { force: true })
}

/** Writes the marks a stopped export left out, or drops a note whose bundle was never published. */
async function finishPending(asset: AssetHandle, stageDir: string, number = rigConfigurationNumber(asset.meta)): Promise<void> {
  const note = await readPending(stageDir)
  if (!note) return
  const current = await publishedGameDir(asset, note.targetGameId ?? null)
  const final = gameExportDir(asset.lib.root, asset.meta.assetId, note.targetGameId)
  if (current !== final) await rename(current, final)
  const published = await pendingPublication(asset, note, number)
  if (published) return markExported(asset, stageDir, note, published)
  await rm(pendingPath(stageDir), { force: true })
}

// The published folders survive even if the local pending note was lost.
async function lastPublishedVersion(asset: AssetHandle): Promise<number> {
  const latest = await latestPublication(asset)
  return Math.max(asset.meta.lastExportVersion, latest?.exportVersion ?? 0)
}

export async function gameFolders(asset: AssetHandle): Promise<string[]> {
  const root = join(asset.lib.root, 'exports-by-game')
  if ((asset.meta.kind !== 'character' && !copiedPerGame(asset.meta.kind)) || !await exists(root)) return []
  return (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(({ name }) => name)
}

export async function latestPublication(asset: AssetHandle): Promise<{ exportVersion: number; at: string } | null> {
  const targets = [null, ...await gameFolders(asset)]
  const bundles = await Promise.all(targets.map(id => publishedFor(asset, id)))
  let latest = null
  for (const bundle of bundles) {
    if (!bundle) continue
    const exportVersion = asInt(bundle.exportJson.exportVersion, 'export.json exportVersion', 1)
    if (!latest || exportVersion > latest.exportVersion) latest = { exportVersion, at: bundle.at }
  }
  return latest
}

export async function publishedVersion(dir: string): Promise<number> {
  const path = join(dir, 'export.json')
  if (!(await exists(path))) return 0
  return asInt(asRecord(await readJson(path), 'export.json').exportVersion, 'export.json exportVersion', 1)
}

/** Swaps the finished temp folder in. The old bundle is moved aside first and put back if the swap fails. */
export async function publish(tmpDir: string, finalDir: string): Promise<void> {
  if (!(await exists(finalDir))) {
    await rename(tmpDir, finalDir)
    return
  }
  const oldDir = `${dirname(finalDir)}/.old-${randomBytes(4).toString('hex')}`
  await rename(finalDir, oldDir)
  try {
    await rename(tmpDir, finalDir)
  } catch (error) {
    await rename(oldDir, finalDir)
    throw error
  }
  await rm(oldDir, { recursive: true, force: true })
}
