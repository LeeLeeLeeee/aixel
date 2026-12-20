import { CodedError } from './errorCauses'
import { SendCheckError } from './sendCheckError'
import { DIRECTIONS_STAGE, directionPartsStage, RIG_STAGE_LABELS, RIG_STAGES } from '../shared/rig'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { motionIdFor, openAsset, saveAssetMeta, type AssetHandle, type AssetKind } from './asset'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { assetBodyTemplate, motionBodyNames } from '../shared/bodyWords'
import { opaqueBox } from '../shared/mannequinHandles'
import { exportRigFields } from './exportRig'
import { hashJson, sha256 } from './hash'
import { asInt, asRecord, asString } from './json'
import { kindExporter } from './kinds/export'
import { publishDoorSet } from './kinds/doorExport'
import { libraryPaths, type Library } from './library'
import { getMethod, type MethodExport } from './method'
import { BASE_PICTURE, motionFrames } from './methods/pixel'
import { parsePixelDocument, type FxLayer, type Layer, type PixelDocument, type RigPartLayer } from './methods/pixel/document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { blankImage, decodePng, encodePng, paste, type Rgba } from './png'
import { finishImage } from './methods/pixel/finishImage'
import { finishOn, sameFinish, type FinishSettings } from '../shared/finish'
import { exportStageOf, readTileRequest } from './stages/kinds'
import { findMotions, motionReference, sameSource, type MotionSettings } from './stages/motions'
import { plannedGroundY } from './stages/plannedMotion'
import { heldArmOf } from './stages/heldArm'
import { StageStore, type InputRef, type VersionFile } from './stage'
import { body, changedCells } from './stages/pictures'
import { withStageLock } from './stageLock'
import { refuseHeld } from './migrationHold'
import { motionShadow, SHADOW, shadowEllipse } from './stages/motionLayers'
import { draftBody, MOTION_DRAFT_NO_MODEL } from './stages/motionDraft'
import { directionDefaults } from './stages/character'
import { BlobStore, blobFileName, type BlobRef } from './blobs'
import { characterViewpoint, defaultView, fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../shared/mannequin'
import { EXPORT_MARKS_RECOVERY_FAILED, EXPORT_PLAN_CHANGED, SHADOW_MISSING, STAND_MISSING, type ExpectedExportVersions, type ExportHistoryEntry, type ExportPreviewExclusion, type ExportPreviewRow } from '../shared/exportPreview'
import type { KindExportFields } from '../shared/kinds'
import type { TilesetExportFields } from '../shared/tileKinds'
import type { BodySize } from '../shared/bodySize'
import type { CharacterGoal } from '../shared/characterTasks'
import { GOAL_BODY_STAGES, goalOf, standsInGame } from '../shared/characterSteps'

export const EXPORT_BUNDLE_VERSION = 2
const PARTS = RIG_STAGES[1]

/**
 * B13 바닥 그림자 (B7a's `SHADOW` layer): every picture of the bundle leaves it out, or, when the asset sends it
 * (`meta.sendShadow`), bakes it under the finished picture: every motion sheet, 기준그림 and 기준그림-<방향>, without
 * exception (`export.json.shadow: "baked"` promises the game all of them). Its visibility in the editor decides neither.
 * A picture with its own layer (a polished motion, which the person may have edited) bakes that; any other is given one
 * made the way B7a makes it (`motionShadow`), only for the bundle.
 */
const isGroundShadow = (layer: Layer): layer is FxLayer => layer.kind === 'fx' && layer.name === SHADOW

/**
 * What `motionShadow` needs: the character's 모형 at the game camera's base view, as the 동작 자세 session has it, and
 * the 모형 version it came from (a bundle that bakes a shadow made from it goes out again when that version changes).
 */
interface ShadowFit { fit: MannequinFit; base: string; model: InputRef }

async function shadowFit(asset: AssetHandle): Promise<ShadowFit | null> {
  const body = await draftBody(asset).catch((error: unknown) => {
    if (error instanceof Error && error.message === MOTION_DRAFT_NO_MODEL) return null
    throw error
  })
  if (!body) return null
  const { camera, base } = characterViewpoint(await directionDefaults(asset), asset.meta)
  return { fit: { ...body.fit, view: defaultView(camera, base) }, base, model: body.model }
}

/**
 * A picture of the bundle the 바닥 그림자 goes under: its cuts and facing, and for a 기준그림-<방향> the row its feet
 * stand on in the game (`directionGround`), where a made shadow is put.
 */
interface ShadedPicture { name: string; doc: PixelDocument; frameIds: readonly string[]; dir?: string; groundRow?: number }

/** The row a 기준그림-<방향>'s feet stand on in the game: its picture's lowest pixel, as `writeDirections` sends it. */
async function directionGround(blobs: BlobStore, doc: PixelDocument, frameId: string): Promise<number | undefined> {
  return opaqueBox(await renderFrame(doc, { blobs }, frameId, BODY_KINDS))?.bottom
}

const onlyShadow = (doc: PixelDocument): PixelDocument =>
  ({ ...doc, layers: doc.layers.map((layer) => ({ ...layer, visible: isGroundShadow(layer) })) })

/**
 * Why a picture's 바닥 그림자 cannot be baked, or null: each cut's shadow, its own or the one made for it, must draw a
 * pixel on the canvas. The 모형's ground point is a place on the 기준 그림's canvas, so a picture on another canvas has
 * no ground to make one at.
 */
async function shadowProblem(shading: Shading, picture: ShadedPicture, canvas: { width: number; height: number }): Promise<string | null> {
  const own = picture.doc.layers.some(isGroundShadow)
  if (!own && !shading.fit) return '모형이 없어 바닥 위치를 모름'
  if (!own && (picture.doc.width !== canvas.width || picture.doc.height !== canvas.height)) return '그림판 크기가 기준 그림과 달라 바닥 위치를 모름'
  // A shadow that cannot fit whole on the canvas is not made (its own layer, made while polishing, has no cuts either).
  const ellipse = shading.fit ? shadowEllipse(placedFit(shading.fit, picture), picture.doc.width, picture.doc.height) : null
  const unfit = ellipse && 'problem' in ellipse ? ellipse.problem : null
  if (unfit && !own) return unfit
  const shown = onlyShadow(await shadowSource(shading, picture))
  const empty: string[] = []
  for (const id of picture.frameIds) {
    if (!(await renderFrame(shown, { blobs: shading.blobs }, id, PREVIEW_KINDS)).data.some((value, i) => i % 4 === 3 && value !== 0)) empty.push(id)
  }
  if (!empty.length) return null
  if (own) return unfit && empty.length === picture.frameIds.length ? unfit : `그림자 층에 빈 컷 ${empty.join(', ')}`
  return '모형으로 만든 그림자가 비어 있음'
}

/** Pictures made while sending (a made 바닥 그림자) stay in memory; the library's own blobs are read as before. */
class SendBlobs extends BlobStore {
  private readonly made = new Map<string, Buffer>()
  constructor(private readonly library: BlobStore) { super(library.dir) }
  override async put(bytes: Uint8Array, ext: string): Promise<BlobRef> {
    const ref = { hash: sha256(bytes), ext }
    this.made.set(blobFileName(ref), Buffer.from(bytes))
    return ref
  }
  override async get(ref: BlobRef): Promise<Buffer> {
    return this.made.get(blobFileName(ref)) ?? this.library.get(ref)
  }
}

interface Shading { blobs: SendBlobs; fit: ShadowFit | null }

/**
 * The document to take a picture's 바닥 그림자 from: its own, or it with one made for the bundle (never saved), turned to
 * the picture's facing and, for a 기준그림-<방향>, put on the row its feet stand on.
 */
async function shadowSource({ blobs, fit }: Shading, picture: ShadedPicture): Promise<PixelDocument> {
  const { doc } = picture
  if (doc.layers.some(isGroundShadow)) return doc
  if (!fit) throw new Error(SHADOW_MISSING)
  return { ...doc, layers: [await motionShadow({ blobs }, doc, placedFit(fit, picture)), ...doc.layers] }
}

/** The 모형 a picture's shadow is made from: turned to its facing and, for a 기준그림-<방향>, on its foot row. */
function placedFit(fit: ShadowFit, { dir, groundRow }: ShadedPicture): MannequinFit {
  const facing = dir ? fitFacing(fit.fit, fit.base, dir) : fit.fit
  // The 모형's ground point lies on the bottom edge of its foot row (skeletonFromModel reads the row above it).
  return groundRow === undefined ? facing : { ...facing, ground: { ...facing.ground, y: groundRow + 1 } }
}
/**
 * W99 k4: the foot row of a picture baked with a 바닥 그림자 that has no ground row of its own: the row the shadow is made
 * under (the 모형's floor point lies on its bottom edge). Without it the game reads the picture's lowest pixel, which
 * is now the shadow's. Undefined when nothing is baked, or the row is off the picture.
 */
function shadowGroundY(shading: Shading | null, height: number): number | undefined {
  const floor = shading?.fit?.fit.ground.y
  if (floor === undefined) return undefined
  const row = Math.ceil(floor) - 1
  return row >= 0 && row < height ? row : undefined
}
const withoutShadow = (doc: PixelDocument): PixelDocument =>
  ({ ...doc, layers: doc.layers.map((layer) => isGroundShadow(layer) ? { ...layer, visible: false } : layer) })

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
  if (input.stageId !== source.stageId) {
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
  const used = await new StageStore<PixelDocument>(asset, input.stageId).readVersion(input.version).catch(() => null)
  if (used?.documentHash === input.hash) {
    const [before, after] = await Promise.all([body(asset, used.document), body(asset, source.document as PixelDocument)])
    if (before.width === after.width && before.height === after.height && !changedCells(before, after).length) return { directions: latest, stale: null }
  }
  const drawn = Object.keys(latest.document.directions?.drawn ?? {}).join(', ') || '없음'
  return {
    directions: null,
    stale: `부위 ${source.version}판의 그림이 방향 ${latest.version}판이 쓴 부위 ${input.version}판과 달라, 방향 단계에서 그린 방향(${drawn})과 뒤집기가 맞지 않습니다. ` +
      '방향 단계를 새 부위 판에서 다시 확정한 뒤 보내 주세요. 그때까지 게임에는 지난 묶음이 그대로 있습니다.'
  }
}

/** `exports/<assetId>/export.json` (export bundle spec v1–v2). */
export interface ExportJson extends KindExportFields {
  version: 1 | 2
  libraryId: string
  assetId: string
  exportVersion: number
  exportedAt: string
  kind: AssetKind
  name: string
  motions: Record<string, { motionId: string; cutIds?: string[] }>
  /** Path inside the bundle → SHA-256 (lowercase hex). Every file but export.json. */
  files: Record<string, string>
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
  /** B13: `"baked"` when a sent motion sheet has its 바닥 그림자 drawn in; absent otherwise. */
  shadow?: 'baked'
}

/** B13: a character's `goal`, as the 지도 reads one that was never saved (`goalOf`). */
async function bundleGoal(asset: AssetHandle, baseNames: readonly string[]): Promise<{ goal?: CharacterGoal }> {
  if (asset.meta.kind !== 'character') return {}
  if (asset.meta.goal) return { goal: asset.meta.goal }
  const confirmed = await Promise.all(GOAL_BODY_STAGES.map((id) => new StageStore(asset, id).latestVersion()))
  const motions = (await findMotions(asset)).map(({ settings, latest }) =>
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
  const path = join(asset.dir, 'character-request.json')
  if (!await exists(path)) return {}
  const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  const size = record(record(record(await readJson(path))?.defaults)?.bodySize)
  if (!size || (size.measure !== 'length' && size.measure !== 'height')) return {}
  const [times, cells, personHeight] = [size.times, size.cells, size.personHeight]
  if (typeof times !== 'number' || typeof cells !== 'number' || typeof personHeight !== 'number') return {}
  return { bodySize: { measure: size.measure, times, cells, personHeight } }
}

export interface ExportOptions {
  exportGameId?: string | null
  expectedVersions?: ExpectedExportVersions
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
  exportVersion: number
  motions?: Record<string, ExportedVersion>
}

const pendingPath = (stageDir: string): string => join(stageDir, 'exported', 'pending.json')

async function readPending(stageDir: string): Promise<PendingExport | null> {
  const path = pendingPath(stageDir)
  if (!(await exists(path))) return null
  const raw = asRecord(await readJson(path), 'pending.json')
  return {
    version: asInt(raw.version, 'pending.json version', 1),
    exportVersion: asInt(raw.exportVersion, 'pending.json exportVersion', 1),
    documentHash: asString(raw.documentHash, 'pending.json documentHash'),
    ...(raw.motions !== undefined && { motions: Object.fromEntries(Object.entries(asRecord(raw.motions, 'pending.json motions')).map(([id, value]) => {
      if (id !== DIRECTIONS_STAGE && id !== MANNEQUIN_STAGE && !/^motion-[0-9a-f-]{36}$/.test(id)) throw new Error('pending.json 동작 ID가 맞지 않습니다')
      const motion = asRecord(value, 'pending.json motion')
      return [id, { version: asInt(motion.version, 'pending.json motion version', 1), documentHash: asString(motion.documentHash, 'pending.json motion documentHash') }]
    })) })
  }
}

/**
 * The confirmed version a bundle went out from when the app stopped after publishing and before writing
 * `exported/v<N>.json`: the pending note names it and the published bundle carries its export version.
 */
export async function pendingExport(lib: Library, assetId: string, stageDir: string): Promise<PendingExport | null> {
  const pending = await readPending(stageDir)
  if (!pending) return null
  return (await publishedVersion(libraryPaths.export(lib.root, assetId))) === pending.exportVersion ? pending : null
}

/**
 * Writes a confirmed version of the export stage as a bundle: `version`, or the newest one. Everything goes into
 * a hidden temp folder first, each file is read back and its hash checked, and only then is the folder renamed
 * to `exports/<assetId>/`. The app and the CLI both run this under the asset's export lock, so two writers never
 * take the same export version.
 */
export async function writeExportBundle(lib: Library, assetId: string, options?: ExportOptions, version?: number): Promise<ExportWritten> {
  const asset = await openAsset(lib, assetId)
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

type BundleMotion = Awaited<ReturnType<typeof findMotions>>[number] & SourceStatus & {
  exclusion?: ExportPreviewExclusion
}

function motionLayoutSettings({ request: { loop }, dir, of }: MotionSettings) {
  return { loop, ...(dir && of && { of, dir }) }
}

/** The pixel writer and the send screen pick their stages through the same read-only path. */
async function selectPixelBundle(asset: AssetHandle, version: VersionFile<unknown>, baseSource: VersionFile<unknown>, { requireStand = true } = {}) {
  const doc = withoutShadow(parsePixelDocument(baseSource.document))
  const tagged = motionFrames(doc)
  const rigDoc = version.stageId === PARTS ? parsePixelDocument(version.document) : null
  const baseId = rigDoc?.frames[0].id ?? tagged.find(({ name }) => name === BASE_PICTURE)?.frames[0]?.id ?? doc.frames[0].id
  const { directions, stale } = await directionsLink(asset, version)
  const names = new Set([BASE_PICTURE, ...tagged.map(({ name }) => name)])
  const foldedNames = new Set([...names].map((name) => name.toLowerCase()))
  const motions: BundleMotion[] = []
  const stages: ExpectedExportVersions['stages'] = {}
  if (directions) stages[directions.stageId] = directions.version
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
  const found = (await findMotions(asset)).sort((a, b) => Number(!!a.settings.dir) - Number(!!b.settings.dir))
  for (const item of found) {
    const { stage, latest, settings } = item
    const { of, dir, request: { name } } = settings
    if (!latest) {
      motions.push({ ...item, exclusion: { kind: 'unconfirmed', reason: '확정한 동작 판이 없습니다.' } })
      continue
    }
    // A direction motion can go only with both its original motion and the direction drawing in 07.
    if (of && !names.has(of)) {
      motions.push({ ...item, exclusion: { kind: 'missing-original', reason: `함께 보낼 원동작 「${of}」이 없습니다.` } })
      continue
    }
    if (dir && !directions?.document.directions?.drawn[dir]) {
      motions.push({ ...item, exclusion: { kind: 'missing-direction', reason: '함께 보낼 방향 그림이 없습니다.' } })
      continue
    }
    const source = await motionReference(asset, settings) ?? version
    latestByStage.set(source.stageId, source)
    const direct = { source: latest.inputs[0], latestSource: ref(source), olderSource: !sameSource(latest.inputs[0], ref(source)) }
    if (foldedNames.has(name.toLowerCase())) blockers.push(`같은 이름의 동작이 있습니다: ${name}`)
    names.add(name)
    foldedNames.add(name.toLowerCase())
    stages[stage.stageId] = latest.version
    motions.push({ ...item, ...(direct.olderSource ? direct : await olderInput(latest) ?? direct) })
  }
  // B13: a character drawn from a T pose stands in the game in its T pose until a base-direction 대기 is confirmed. A
  // comparison bundle (migration) carries what the game already had, so it is not held back.
  const standing = standsInGame(found.map(({ latest, settings }) => ({ name: settings.request.name, confirmed: !!latest, direction: !!settings.dir })), baseMotions(doc))
  if (requireStand && asset.meta.initialPose === 't' && !standing) blockers.push(STAND_MISSING)
  const shadow = !!asset.meta.sendShadow
  const shading: Shading | null = shadow ? { blobs: new SendBlobs(asset.blobs), fit: await shadowFit(asset) } : null
  // The pictures already in the bundle the shadow is laid under; the motion sheets are shaded as they are drawn.
  const stills: ShadedPicture[] = []
  let shadowModel: InputRef | null = null
  if (shading) {
    const sides = directions?.document
    stills.push({ name: BASE_PICTURE, doc: rigDoc ?? doc, frameIds: [baseId] },
      ...tagged.filter(({ name }) => name !== BASE_PICTURE).map(({ name, frames }) => ({ name, doc, frameIds: frames.map(({ id }) => id) })))
    for (const [dir, id] of Object.entries(sides?.directions?.drawn ?? {})) {
      if (sides) stills.push({ name: `${BASE_PICTURE}-${dir}`, doc: sides, frameIds: [id], dir, groundRow: await directionGround(asset.blobs, sides, id) })
    }
    const pictures = [...stills, ...motions.flatMap(({ latest, exclusion, settings }): ShadedPicture[] => latest && !exclusion
      ? [{ name: settings.request.name, doc: latest.document, frameIds: latest.document.frames.map(({ id }) => id), ...(settings.dir && { dir: settings.dir }) }] : [])]
    const missing: string[] = []
    for (const picture of pictures) {
      const why = await shadowProblem(shading, picture, doc)
      if (why) missing.push(`${picture.name}(${why})`)
    }
    if (missing.length) blockers.push(SHADOW_MISSING + missing.join(', '))
    // A shadow made from the 모형 changes with it, so its version is part of what is sent (and of 「이미 보냄」).
    if (shading.fit && pictures.some(({ doc }) => !doc.layers.some(isGroundShadow))) {
      shadowModel = shading.fit.model
      stages[shadowModel.stageId] = shadowModel.version
    }
  }
  // W56b: without a weapon part the grip falls back to the hand of the 「들고 있는 팔」.
  const rig = (rigDoc ?? doc).layers.find((layer): layer is RigPartLayer => layer.kind === 'rig-part')
  const held = rig ? asset.meta.heldArm ?? (await heldArmOf(asset, rig))?.arm ?? null : null
  const finish = finishOn(asset.meta.finish) ? asset.meta.finish : null
  const motionSettings = motions.filter(({ exclusion }) => !exclusion).map(({ stage, settings }) => [stage.stageId, {
    name: settings.request.name, drawn: settings.picture === 'drawn', ...motionLayoutSettings(settings)
  }])
  const expectedVersions: ExpectedExportVersions = {
    baseStageId: version.stageId, stages,
    sources: Object.fromEntries([...latestByStage].filter(([id]) => id !== version.stageId)
      .map(([id, source]) => [id, source?.version ?? null])),
    settingsHash: hashJson({ finish, held, shadow, motions: Object.fromEntries(motionSettings) })
  }
  return { doc, rigDoc, baseId, tagged, directions, motions, expectedVersions, blockers, baseChange, held, shadow, shading, stills, shadowModel }
}

export async function selectExportPreview(asset: AssetHandle, version: VersionFile<unknown>) {
  if (asset.meta.method !== 'pixel' || asset.meta.kind !== 'character') throw new Error('캐릭터의 보낼 판을 열어 주세요.')
  return selectPixelBundle(asset, version, await bundleBase(asset, version))
}

export interface PublishedBundle {
  dir: string
  exportJson: ExportJson
  at: string
}

export async function readPublishedBundle(asset: AssetHandle): Promise<PublishedBundle | null> {
  const dir = libraryPaths.export(asset.lib.root, asset.meta.assetId)
  const path = join(dir, 'export.json')
  if (!(await exists(path))) return null
  const exportJson = await readJson(path) as ExportJson
  return { dir, exportJson, at: exportJson.exportedAt ?? (await stat(path)).mtime.toISOString() }
}

export async function publishedFile(published: PublishedBundle, path: string): Promise<Buffer> {
  const name = path.normalize('NFC')
  if (!Object.hasOwn(published.exportJson.files, name)) throw new Error('보낸 묶음에 파일 기록이 없습니다.')
  const bytes = await readFile(join(published.dir, name))
  if (sha256(bytes) !== published.exportJson.files[name]) throw new Error('보낸 묶음의 파일이 바뀌었습니다.')
  return bytes
}

/** Each stage version can retain just one mark. A published pending note supersedes older marks of the same versions. */
export async function bundleHistory(asset: AssetHandle, published: PublishedBundle | null): Promise<ExportHistoryEntry[]> {
  const root = join(asset.dir, 'stages')
  const dirs = await exists(root) ? (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()) : []
  const latest = published?.exportJson.exportVersion
  const marks = await Promise.all(dirs.map(async ({ name: stageId }) => {
    const stageDir = join(root, stageId)
    const dir = join(stageDir, 'exported')
    if (!(await exists(dir))) return []
    const files = await readdir(dir)
    const pending = latest !== undefined ? await readPending(stageDir) : null
    const rows = await Promise.all(files.flatMap((file) => {
      const match = /^v([1-9][0-9]*)\.json$/.exec(file)
      if (!match) return []
      return [readJson(join(dir, file)).then((raw) => ({
        exportVersion: asInt(asRecord(raw, 'exported').exportVersion, 'exportVersion', 1), stageId, version: Number(match[1])
      }))]
    }))
    if (!pending || pending.exportVersion !== latest) return rows
    const recovered = { ...pending.motions, [stageId]: pending }
    return [...rows, ...Object.entries(recovered).map(([id, { version }]) => ({ exportVersion: pending.exportVersion, stageId: id, version }))]
  }))
  const groups = new Map<number, ExportHistoryEntry>()
  if (published) groups.set(published.exportJson.exportVersion, { exportVersion: published.exportJson.exportVersion, at: published.at, stages: [] })
  // The pending version, when present, is greater than the older retained mark.
  const sent = new Map<string, { exportVersion: number; stageId: string; version: number }>()
  for (const mark of marks.flat()) {
    const key = `${mark.stageId}/${mark.version}`
    if ((sent.get(key)?.exportVersion ?? 0) < mark.exportVersion) sent.set(key, mark)
  }
  for (const { exportVersion, stageId, version } of sent.values()) {
    const item = groups.get(exportVersion) ?? { exportVersion, at: null, stages: [] }
    item.stages.push({ stageId, version })
    groups.set(exportVersion, item)
  }
  for (const { stages } of groups.values()) stages.sort((a, b) => a.stageId.localeCompare(b.stageId) || a.version - b.version)
  return [...groups.values()].sort((a, b) => b.exportVersion - a.exportVersion)
}

function sameVersions(seen: Record<string, number>, actual: Record<string, number>): boolean {
  return Object.keys(seen).length === Object.keys(actual).length &&
    Object.entries(actual).every(([id, version]) => Object.hasOwn(seen, id) && seen[id] === version)
}

export async function samePublishedBundle(asset: AssetHandle, version: VersionFile<unknown>, selection: Awaited<ReturnType<typeof selectPixelBundle>>,
  published: PublishedBundle | null, history: ExportHistoryEntry[]): Promise<number | null> {
  if (!published) return null
  const { exportVersion, finish, shadow } = published.exportJson
  if (!sameFinish(finish, asset.meta.finish) || (shadow === 'baked') !== selection.shadow) return null
  const current = { ...selection.expectedVersions.stages, [version.stageId]: version.version }
  const previous = history.find((item) => item.exportVersion === exportVersion)?.stages ?? []
  if (!sameVersions(current, Object.fromEntries(previous.map(({ stageId, version }) => [stageId, version])))) return null
  const motions = selection.motions.filter(({ exclusion }) => !exclusion)
  if (!motions.length && !selection.directions?.document.directions) return exportVersion
  try {
    const bytes = await publishedFile(published, 'asset.json')
    const metadata = asRecord(JSON.parse(bytes.toString()), 'asset.json')
    // The same confirmed art can be sent again if its direction grounding is missing or stale.
    if (selection.directions?.document.directions) {
      const directions = asRecord(metadata.directions, 'asset.json directions')
      const ground = asRecord(directions.groundY, 'asset.json directions groundY')
      const base = selection.directions.document.directions.base
      const rigGround = selection.rigDoc ? rigGroundY(selection.rigDoc) : undefined
      if (rigGround !== undefined && ground[base] !== rigGround) return null
    }
    const layout = asRecord(metadata.motions, 'asset.json motions')
    for (const { settings } of motions) {
      const { loop, dir, of } = asRecord(layout[settings.request.name], 'asset.json motion')
      const expected = motionLayoutSettings(settings)
      if (loop !== expected.loop || dir !== expected.dir || of !== expected.of) return null
    }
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
  const { set, base, drawn, flip } = doc.directions
  const groundY: Record<string, number> = {}
  const baseGround = rigGround ?? opaqueBox(basePicture)?.bottom
  if (baseGround !== undefined) groundY[base] = baseGround
  out.assetJson.directions = { set, base, drawn: [base, ...Object.keys(drawn)], flip, groundY }
  const ctx = { blobs: asset.blobs }
  for (const [name, frameId] of Object.entries(drawn)) {
    const path = `${BASE_PICTURE}-${name}.png`
    const previous = out.files.findIndex((file) => file.path === path)
    // The 07 picture's foot row is also what skeletonFromModel reads. Finishing can add pixels below it.
    const picture = await renderFrame(doc, ctx, frameId, BODY_KINDS)
    const box = opaqueBox(picture)
    if (box) groundY[name] = box.bottom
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

/** The 바닥 그림자 of the picture's cuts side by side, with the finished picture of the same cuts laid over it. */
async function underShadow(shading: Shading, picture: ShadedPicture, ctx: RenderContext, body: Rgba): Promise<Rgba> {
  const document = await shadowSource(shading, picture)
  ctx = { ...ctx, blobs: shading.blobs }
  const shown = onlyShadow(document)
  const sheet = blankImage(document.width * picture.frameIds.length, document.height)
  for (const [i, id] of picture.frameIds.entries()) paste(sheet, await renderFrame(shown, ctx, id, PREVIEW_KINDS), i * document.width, 0)
  paste(sheet, body, 0, 0)
  return sheet
}

/**
 * A motion's sheet as it goes to the game: every cut but the 바닥 그림자, finished; then, when the asset sends it, the
 * shadow laid under the finished cuts, so the finishing outline never runs around the shadow.
 */
async function motionSheet(asset: AssetHandle, document: PixelDocument, ctx: RenderContext, shading: Shading | null, dir?: string): Promise<Rgba> {
  const shown = withoutShadow(document)
  const sheet = blankImage(document.width * document.frames.length, document.height)
  for (const [i, frame] of document.frames.entries()) paste(sheet, await renderFrame(shown, ctx, frame.id, PREVIEW_KINDS), i * document.width, 0)
  const body = finished(asset, document, sheet, document)
  return shading ? underShadow(shading, { name: '', doc: document, frameIds: document.frames.map(({ id }) => id), ...(dir && { dir }) }, ctx, body) : body
}

/** First cut of the same finished picture that would be written to the bundle. */
export async function renderExportPreviewCut(asset: AssetHandle, selection: Awaited<ReturnType<typeof selectExportPreview>>,
  document: PixelDocument, frameId: string, motion: boolean, dir?: string): Promise<Rgba> {
  const ctx = { blobs: asset.blobs }
  const body = finished(asset, document, await renderFrame(withoutShadow(document), ctx, frameId, motion ? PREVIEW_KINDS : BODY_KINDS))
  const { shading, stills } = selection
  if (!shading) return body
  const still = stills.find(picture => picture.doc === document && picture.dir === dir && picture.frameIds.includes(frameId))
  const picture: ShadedPicture = { name: still?.name ?? '', doc: document, frameIds: [frameId], dir, groundRow: still?.groundRow }
  if (await shadowProblem(shading, picture, selection.doc)) return body
  return underShadow(shading, picture, ctx, body)
}

/** B13: lays the 바닥 그림자 under a picture the bundle already holds (`<name>.png`, finished, from its cuts). */
async function shadeFile(shading: Shading, out: MethodExport, picture: ShadedPicture, ctx: RenderContext): Promise<void> {
  const path = `${picture.name}.png`
  const file = out.files.find((item) => item.path === path)
  if (!file) throw new Error(`그림자를 구울 그림을 찾을 수 없습니다: ${path}`)
  file.bytes = encodePng(await underShadow(shading, picture, ctx, decodePng(file.bytes)))
}

async function writeLocked(lib: Library, assetId: string, options: ExportOptions | undefined, only: number | undefined): Promise<ExportWritten> {
  const asset = await openAsset(lib, assetId)
  const method = getMethod(asset.meta.method)
  const stage = new StageStore(asset, await exportStageOf(asset))
  const expected = options?.expectedVersions
  if (expected && expected.baseStageId !== stage.stageId) {
    throw new Error(`${EXPORT_PLAN_CHANGED}기준 그림 단계가 바뀌었습니다. 화면을 보고 다시 보내 주세요.`)
  }
  if (stage.stageId === PARTS) await finishPending(lib, asset, new StageStore(asset, method.exportStage).dir)
  await finishPending(lib, asset, stage.dir)
  const version = only === undefined ? await stage.latestVersion() : await stage.readVersion(only)
  if (!version) throw new Error(`확정한 판이 없어 내보낼 수 없습니다(${stage.stageId} 단계). 먼저 확정해 주세요`)
  if (asset.meta.kind === 'door') {
    // W96: a door set goes out as one prop bundle per cell (kinds/doorExport.ts), not as its own bundle.
    const settings = (await readTileRequest(asset))?.settings
    if (settings?.kind !== 'door') throw new Error('문틀 벌 설정을 읽을 수 없습니다.')
    const { dir, exportJson } = await publishDoorSet(lib, asset, stage, version as VersionFile<PixelDocument>, settings)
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
  const selection = !kindOut && method.id === 'pixel' ? await selectPixelBundle(asset, version, baseSource, { requireStand: !options?.migration }) : null
  if (expected) {
    if (!selection || hashJson(expected) !== hashJson(selection.expectedVersions)) {
      throw new Error(`${EXPORT_PLAN_CHANGED}보낼 판, 기준 판 또는 설정이 바뀌었습니다. 화면을 보고 다시 보내 주세요.`)
    }
    const published = await readPublishedBundle(asset)
    const sent = await samePublishedBundle(asset, version, selection, published, await bundleHistory(asset, published))
    if (sent !== null) throw new Error(alreadySent(version.version, sent))
  }
  if (selection?.blockers.length) throw new Error(selection.blockers[0])
  // The pixel character's pictures leave the 바닥 그림자 out (selection.doc); it is baked below when sent.
  const out = kindOut ?? await method.exportFiles(selection?.doc ?? baseSource.document, ctx, asset.meta)
  const rigDoc = selection?.rigDoc ?? (isRig ? parsePixelDocument(version.document) : null)
  const rigPicture = rigDoc ? await useRigPicture(asset, out, rigDoc) : null
  const directions = selection?.directions
  if (selection && directions?.document.directions) {
    const basePicture = rigPicture ?? await renderFrame(selection.doc, ctx, selection.baseId, BODY_KINDS)
    await writeDirections(asset, out, directions.document, basePicture, rigDoc ? rigGroundY(rigDoc) : undefined)
  }
  const shading = selection?.shading ?? null
  if (selection && shading) for (const picture of selection.stills) await shadeFile(shading, out, picture, ctx)

  // Motion ids must survive a crash after publishing, so they are saved before anything is published.
  const motions: ExportJson['motions'] = {}
  const motionVersions: NonNullable<PendingExport['motions']> = {}
  if (directions) motionVersions[DIRECTIONS_STAGE] = { version: directions.version, documentHash: directions.documentHash }
  // B13: the 모형 a baked shadow was made from is marked sent with the bundle, so changing it makes the bundle new again.
  const model = selection?.shadowModel
  if (model) motionVersions[model.stageId] = { version: model.version, documentHash: model.hash }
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
      const shadowRow = partRig?.groundY === undefined && fields.directionGroundY === undefined ? shadowGroundY(shading, picture.height) : undefined
      if (shadowRow !== undefined) fields.directionGroundY = shadowRow
    }
    for (const { stage, settings, latest, exclusion, olderSource } of selection.motions) {
      if (!latest || exclusion) continue
      const { name } = settings.request
      if (olderSource) olderSourceMotions.push(name)
      const { document } = latest
      out.files.push({ path: `${name}.png`, bytes: encodePng(await motionSheet(asset, document, ctx, shading, settings.dir)) })
      const cutIds = document.frames.map(({ id }) => id)
      const rigFields = await exportRigFields(document, cutIds, asset.blobs, held, settings.picture === 'drawn', partNames)
      // The game reads partRig.groundY first; a motion without one takes its plan's or its 모형's ground row, or the
      // row its baked shadow lies on.
      const groundY = await plannedGroundY(asset, settings, latest) ?? (rigFields.partRig ? undefined : await modelGroundY(asset, settings, document, rigDoc)) ??
        (rigFields.partRig?.groundY === undefined ? shadowGroundY(shading, document.height) : undefined)
      layout[name] = {
        ...rigFields,
        ...(groundY !== undefined && { directionGroundY: groundY }),
        frameWidth: document.width, frameHeight: document.height,
        frameCount: document.frames.length, durations: document.frames.map(({ durationMs }) => durationMs),
        // M10f (design 10): the game picks this sheet for `of` when the character faces `dir`.
        ...motionLayoutSettings(settings)
      }
      motions[name] = { motionId: asset.meta.motions[name], cutIds }
      motionVersions[stage.stageId] = { version: latest.version, documentHash: latest.documentHash }
    }
  } else if (!kindOut) {
    for (const name of out.motions.map((name) => name.normalize('NFC'))) {
      motions[name] = { motionId: motionIdFor(asset.meta, name) }
    }
  }
  await saveAssetMeta(asset)

  const migration = options?.migration
  const finalDir = migration?.dir ?? libraryPaths.export(lib.root, assetId)
  const exportVersion = migration?.exportVersion ?? Math.max(asset.meta.lastExportVersion, await publishedVersion(finalDir)) + 1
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
    const exportJson: ExportJson = {
      version: ('bundleVersion' in out ? out.bundleVersion : undefined) ?? (asset.meta.method === 'pixel' ? EXPORT_BUNDLE_VERSION : 1),
      libraryId: lib.info.libraryId,
      assetId: asset.meta.assetId.toLowerCase(),
      exportVersion,
      exportedAt: new Date().toISOString(),
      kind: asset.meta.kind,
      name: asset.meta.name,
      motions,
      files: hashes,
      profile: asset.meta.profile,
      // M14b: the 「마무리」 the pictures went out with; absent when off (as every bundle before it).
      ...(finishOn(asset.meta.finish) && { finish: asset.meta.finish }),
      ...await bundleBodySize(asset),
      ...await bundleGoal(asset, selection ? baseMotions(selection.doc) : []),
      ...(selection?.shadow && { shadow: 'baked' as const }),
      ...kindOut?.exportFields,
      // Old migrations can still carry game-owned rig metadata without local rig files.
      rig: asset.meta.rigInGame && !out.rig.hasPartRig ? asset.meta.rigInGame : out.rig
    }
    await writeFile(join(tmpDir, 'export.json'), `${JSON.stringify(exportJson, null, 2)}\n`)
    await options?.beforePublish?.(tmpDir)
    const pending: PendingExport = {
      version: version.version, exportVersion, documentHash: version.documentHash,
      ...(Object.keys(motionVersions).length > 0 && { motions: motionVersions })
    }
    if (migration) {
      await mkdir(dirname(finalDir), { recursive: true })
      await publish(tmpDir, finalDir)
      return { dir: finalDir, exportJson, olderSourceMotions, unrecorded: { stageDir: stage.dir, pending } }
    }
    await writeJsonAtomic(pendingPath(stage.dir), pending)
    await publish(tmpDir, finalDir)
    published = true
    await options?.afterPublish?.()
    try {
      await markExported(asset, stage.dir, pending)
    } catch (error) {
      if (!expected) throw error
      await finishPending(lib, asset, stage.dir).catch((cause: unknown) => {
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

async function markExported(asset: AssetHandle, stageDir: string, pending: PendingExport): Promise<void> {
  asset.meta.lastExportVersion = Math.max(asset.meta.lastExportVersion, pending.exportVersion)
  await saveAssetMeta(asset)
  await writeJsonAtomic(join(stageDir, 'exported', `v${pending.version}.json`), { exportVersion: pending.exportVersion, documentHash: pending.documentHash })
  for (const [stageId, { version, documentHash }] of Object.entries(pending.motions ?? {})) {
    const stage = new StageStore(asset, stageId)
    await writeJsonAtomic(join(stage.dir, 'exported', `v${version}.json`), { exportVersion: pending.exportVersion, documentHash })
  }
  await rm(pendingPath(stageDir), { force: true })
}

/** Writes the marks a stopped export left out, or drops a note whose bundle was never published. */
async function finishPending(lib: Library, asset: AssetHandle, stageDir: string): Promise<void> {
  if (!(await readPending(stageDir))) return
  const pending = await pendingExport(lib, asset.meta.assetId, stageDir)
  if (pending) return markExported(asset, stageDir, pending)
  await rm(pendingPath(stageDir), { force: true })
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
