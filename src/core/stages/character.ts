import { configurationRoot } from '../asset'
import { DIRECTIONS_MODEL_WHY } from '../../shared/characterTasks'
import { takesFaces } from '../../shared/face'
import { isArmPose, isPortrait, readCharacterComposition, readInitialPose } from '../../shared/initialPose'
import { readFile, realpath } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { createAsset, openAsset, parseDirectionSet, saveAssetMeta, type AssetHandle, type AssetMeta } from '../asset'
import type { BlobRef } from '../blobs'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { useBodyExample } from '../bodyPlanLibrary'
import { loadLibraryBodyPlans } from '../bodyPlanStore'
import { drawPoseGuidePng } from '../methods/pixel/mannequin'
import { characterView } from '../partsToBody'
import { StageStore } from '../stage'
import { libraryPaths, openLibrary, readProfile, type Library } from '../library'
import { decodePng, encodePng, isHexColor } from '../png'
import type { PixelDocument } from '../methods/pixel/document'
import { type GameProfile } from '../profile'
import { wordJosa } from '../../shared/korean'
import { readKindRequest, readTileRequest, stageGraph } from './kinds'
import { DIRECTION_SETS, DIRECTIONS_STAGE, directionPartsLabel, directionPartsStage, directionCameraWhy, directionSetWhy, partsStageDirection, RIG_STAGES, RIG_STAGE_LABELS, type Direction, type DirectionSetName, type RigStageId } from '../../shared/rig'
import { boardForHeight, characterSizeProblem, type CharacterSize, type LibraryDesignPick } from '../../shared/stageSetup'
import { readLibraryDesign } from './libraryDesigns'
import type { AssetInputChoice } from '../../shared/assetInputs'
import { TILE_KIND_STAGE_IDS, type TileKindStageId } from '../../shared/tileKinds'
import { finishedKindPicture } from './pictures'
import { readAssetInputVersion, writeAssetInputs } from './assetInputs'
import { KIND_STAGE_IDS, type KindStageId } from '../../shared/kinds'
import { LAYERS_STAGE } from '../../shared/characterLayers'
import { assetViewpoint, characterViewpoint, MANNEQUIN_STAGE, MANNEQUIN_STAGE_LABEL } from '../../shared/mannequin'
import { assetBodyPlan, bodyPlan, bodyPlanFor, characterPlanProblem, modelPlanProblem, rigForPlan } from '../../shared/bodyPlan'
import { bodySizeCells, gameSizeProblem } from '../../shared/bodySize'
import type { MannequinTemplate } from '../../shared/mannequin'
import type { AssetPaletteSnapshot, PaletteRef } from '../../shared/palettes'
import { chosenPalette, withPalette } from './paletteChoice'
import { pinAssetStyle, withStyleLock } from '../styles'
import { appendCandidates, graphLock, pickStartingCandidate } from './state'
import type { AssetStyleSelection, StyleRef } from '../../shared/styles'
import { gameLabel, NO_PROFILE_DEFAULTS, PIXEL_CHARACTER_BASE, type PixelCharacterBaseStage, type StageDefaults, type StageDef, type StageGraph, type StageTarget, type InputVersionRef } from '../../shared/stages'

export const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE
export const [JOINTS, PARTS] = RIG_STAGES

const stages: StageDef[] = [
  { id: DESIGN, label: '디자인', branch: 'base', runner: 'ai', inputs: [], candidates: true, editable: false, autoNext: null },
  { id: PIXEL, label: '픽셀', branch: 'base', runner: 'script', inputs: [DESIGN], candidates: false, editable: false, autoNext: CLEAN },
  { id: CLEAN, label: '정리', branch: 'base', runner: 'script', inputs: [PIXEL], candidates: false, editable: false, autoNext: null },
  { id: TOUCH, label: '손질', branch: 'base', runner: 'human', inputs: [CLEAN], candidates: false, editable: true, autoNext: null }
]

export function characterGraph(asset: AssetHandle): StageGraph {
  const { kind, method, partRig, directionSet } = asset.meta
  if (kind !== 'character' || method !== 'pixel') return { kind, method, stages: [] }
  const graph = structuredClone(stages)
  if (isPortrait(asset.meta.composition)) return { kind, method, stages: graph, directionSet: null, pngOnly: true, ...(takesFaces(asset.meta.composition) && { faces: true as const }) }
  // W233: a choice beside the other stages, made from 04 alone; no stage is made from it.
  graph.push({ id: LAYERS_STAGE, label: '레이어', branch: 'base', runner: 'ai', inputs: [TOUCH], candidates: false, editable: true, autoNext: null })
  // M10a: the 모형 stage sits between 04 and 05 for a part character with a body plan that chose it (M11b: any plan,
  // `custom` with `meta.bodyPlan` too). M10c: 05 takes [04, 모형] and fills its joints from the model; 04 stays first,
  // so 06 and the export find it as before (design 6-1).
  const mannequin = !!asset.meta.mannequin && !!assetBodyPlan(asset.meta)
  if (mannequin) graph.push(
    { id: MANNEQUIN_STAGE, label: MANNEQUIN_STAGE_LABEL, branch: 'rig', runner: 'human', inputs: [TOUCH], candidates: false, editable: true, autoNext: null }
  )
  if (partRig) graph.push(
    { id: JOINTS, label: RIG_STAGE_LABELS[JOINTS], branch: 'rig', runner: 'script', inputs: mannequin ? [TOUCH, MANNEQUIN_STAGE] : [TOUCH], candidates: false, editable: true, autoNext: null },
    { id: PARTS, label: RIG_STAGE_LABELS[PARTS], branch: 'rig', runner: 'script', inputs: [JOINTS], candidates: false, editable: true, autoNext: null }
  )
  // 07 only for a character asked with a direction set (game-workbench status.py); otherwise 04 (or 06) is the last stage.
  if (directionSet) graph.push({ id: DIRECTIONS_STAGE, label: RIG_STAGE_LABELS[DIRECTIONS_STAGE], branch: 'directions', runner: 'ai',
    inputs: [partRig ? PARTS : TOUCH], candidates: false, editable: true, autoNext: null })
  // M10f (design 7-4): each direction the confirmed 07 drew has its own rig, cut from that picture with joints from the
  // model turned to it. The base direction is 06.
  if (directionSet && mannequin && partRig) {
    for (const direction of asset.meta.directionParts ?? []) graph.push({
      id: directionPartsStage(direction), label: directionPartsLabel(direction), branch: 'directions', runner: 'script',
      inputs: [DIRECTIONS_STAGE, MANNEQUIN_STAGE], candidates: false, editable: true, autoNext: null
    })
  }
  return { kind, method, stages: graph, directionSet: directionSet ?? null }
}

/** Why the asset can take no direction set at all, whatever the set, or null. */
function directionAssetProblem(meta: DirectionMeta): string | null {
  if (meta.kind !== 'character' || meta.method !== 'pixel') return '픽셀 캐릭터만 방향 그림을 더할 수 있습니다'
  if (isPortrait(meta.composition)) return '상반신과 얼굴만 그린 캐릭터는 방향 그림을 만들 수 없습니다'
  if (meta.directionSet) return '이미 방향 세트가 있습니다'
  if (meta.assetFields?.directions !== undefined) return '게임에서 옮겨 온 방향 그림이 이미 있습니다'
  return null
}

/**
 * Why the asset cannot take this direction set (game-workbench `directionAttachmentProblem`): the set is the game's
 * view (`camera`), and a quarter view needs a model. `defaults` are the request's.
 */
export function directionSetProblem(meta: DirectionMeta, defaults: DirectionDefaults, set: DirectionSetName): string | null {
  const hasModel = !!meta.mannequin && !!assetBodyPlan(meta)
  return directionAssetProblem(meta) ?? directionSetWhy(defaults, !!meta.partRig, set, hasModel)
    ?? (set === 'quarter' && !hasModel ? '쿼터뷰는 모형 단계가 있어야 방향 세트를 붙일 수 있습니다' : null)
}

/**
 * 「방향 그림 더하기」 choices: the sets it may add, and the others with why (a side view blocks both). Both empty
 * when the asset takes none (not a pixel character, already has a set): there is nothing to offer.
 */
export function directionChoices(meta: DirectionMeta, defaults: DirectionDefaults): { sets: DirectionSetName[]; blocked: { set: DirectionSetName; why: string }[] } {
  if (directionAssetProblem(meta)) return { sets: [], blocked: [] }
  const sets = DIRECTION_SET_NAMES.filter((set) => directionSetProblem(meta, defaults, set) === null)
  const blocked = DIRECTION_SET_NAMES.flatMap((set) => {
    const why = directionSetProblem(meta, defaults, set)
    return why === null ? [] : [{ set, why }]
  })
  return { sets, blocked }
}

/**
 * The view an asset's direction set follows: its request's defaults, and for one made before profiles carried
 * `camera`, the camera of the game's profile as it is now.
 */
export async function directionDefaults(asset: AssetHandle, spec?: CharacterSpec): Promise<DirectionDefaults> {
  if (asset.meta.viewpoint) return withViewpoint(NO_PROFILE_DEFAULTS, asset.meta.viewpoint)
  const { defaults, profile } = spec ?? await readCharacterSpec(asset)
  if (defaults.camera !== undefined) return defaults
  if (profile?.camera) return { view: defaults.view, camera: profile.camera }
  const gameId = defaults.gameId ?? asset.meta.profile?.gameId ?? null
  if (gameId === null) return defaults
  const camera = await readProfile(asset.lib, gameId).then((profile) => profile.camera, () => undefined)
  return camera === undefined ? defaults : { view: defaults.view, camera }
}

/** The facing of the 04 picture used for the model, its rig, and part guides. */
export async function bodyBaseDirection(asset: AssetHandle, touch?: PixelDocument, confirmedDirections?: PixelDocument | null): Promise<Direction> {
  const base = touch?.directions?.base
  if (base) return base
  const directions = confirmedDirections === undefined
    ? (await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion())?.document
    : confirmedDirections
  return directions?.directions?.base ?? characterViewpoint(await directionDefaults(asset), asset.meta).base
}

/**
 * M10f (design 6-6): a part character with a 모형 draws 07 from the confirmed 모형, even when an older 06 is there
 * (「모형 단계 더하기」 keeps 05 and 06). The stage screen and the run share this answer.
 */
export async function directionsModelWhy(ctx: StageContext): Promise<string | null> {
  const { meta } = ctx.asset
  if (ctx.id !== DIRECTIONS_STAGE || !meta.mannequin || (!meta.partRig && meta.directionSet !== 'quarter')) return null
  return await new StageStore(ctx.asset, MANNEQUIN_STAGE).latestVersion() ? null : DIRECTIONS_MODEL_WHY
}

/** 「방향 그림 더하기」: gives the asset a direction set, so 07 joins its stages after 04 (or 06). */
export async function addDirections(target: StageAssetTarget, set: DirectionSetName): Promise<void> {
  const asset = await stageAsset(target)
  const problem = directionSetProblem(asset.meta, await directionDefaults(asset), parseDirectionSet(set))
  if (problem) throw new Error(problem)
  asset.meta.directionSet = set
  await saveAssetMeta(asset)
}

/** Why the asset cannot take the 모형 stage now, or null (M10a: a biped or quadruped pixel character without it; M12c: one without a part rig too). */
export function mannequinProblem(meta: Pick<AssetMeta, 'kind' | 'method' | 'partRig' | 'mannequin' | 'bodyPlan' | 'composition'>): string | null {
  if (meta.kind !== 'character' || meta.method !== 'pixel') return '픽셀 캐릭터만 모형 단계를 넣습니다'
  if (isPortrait(meta.composition)) return '상반신과 얼굴만 그린 캐릭터는 모형을 만들 수 없습니다'
  if (meta.mannequin) return '이미 모형 단계가 있습니다'
  if (meta.partRig && !assetBodyPlan(meta)) return '몸 틀을 고르지 않은 직접 구성 리그는 모형 틀이 없습니다'
  return null
}

/**
 * 「모형 단계 더하기」: the 모형 stage joins after 04. 05 and 06 stay as they are (M10c fills them from the model).
 * M12c: a character without a part rig names the body plan here (`body`); it goes to `meta.bodyPlan` and nothing else
 * changes, so 04, its motions and its export stay as they are.
 */
export async function addMannequin(target: StageAssetTarget, body?: { id: string; version: number }): Promise<void> {
  const asset = await stageAsset(target)
  const problem = mannequinProblem(asset.meta)
  if (problem) throw new Error(problem)
  if (!asset.meta.partRig) {
    if (!body) throw new Error('모형의 몸 틀을 골라 주세요')
    const why = modelPlanProblem(body)
    if (why) throw new Error(why)
    asset.meta.bodyPlan = { id: body.id, version: body.version }
  } else if (body) throw new Error('부위 리그가 있는 캐릭터는 리그의 몸 틀로 모형을 만듭니다')
  asset.meta.mannequin = true
  await saveAssetMeta(asset)
}

/** M12c: why the asset cannot take a part rig (05, 06) now, or null: a pixel character without one whose 모형 named its body, or (M12d) without a 모형. */
export function partRigProblem(meta: Pick<AssetMeta, 'kind' | 'method' | 'partRig' | 'mannequin' | 'bodyPlan' | 'composition'>): string | null {
  if (meta.kind !== 'character' || meta.method !== 'pixel') return '픽셀 캐릭터만 부위 리그를 넣습니다'
  if (isPortrait(meta.composition)) return '상반신과 얼굴만 그린 캐릭터는 부위 리그를 만들 수 없습니다'
  if (meta.partRig) return '이미 부위 리그가 있습니다'
  // M12d 이어서: without a 모형 the rig is 직접 구성 (a body the app has no plan of, 게), its 05 jointed by AI.
  if (meta.mannequin && !meta.bodyPlan) return '모형 단계에서 몸 틀을 먼저 고르면 부위 리그를 더할 수 있습니다'
  return null
}

/**
 * 「부위 리그 더하기」 (M12c): 05 and 06 join after the 모형, on the 모형's body as a new character takes it (사람형 두발,
 * 네발, else 직접 구성 with the plan); without a 모형, 직접 구성 with no plan (M12d 이어서, 게). The motions drawn from 04 keep 04 (each motion reads the source of its own plan
 * kind); new motions are built from 06, and the bundle goes out from 04 until the first 06 is confirmed (`bundleStage`).
 */
export async function addPartRig(target: StageAssetTarget): Promise<void> {
  const asset = await stageAsset(target)
  const problem = partRigProblem(asset.meta)
  if (problem) throw new Error(problem)
  const plan = asset.meta.bodyPlan
  const rig = plan ? rigForPlan(plan.id) : 'custom'
  asset.meta.partRig = rig
  asset.meta.partRigAdded = true
  if (rig !== 'custom') delete asset.meta.bodyPlan
  await saveAssetMeta(asset)
}

type DirectionMeta = Pick<AssetMeta, 'kind' | 'method' | 'partRig' | 'directionSet' | 'assetFields' | 'mannequin' | 'bodyPlan' | 'composition'>
type DirectionDefaults = Pick<StageDefaults, 'view' | 'camera'>
const DIRECTION_SET_NAMES = Object.keys(DIRECTION_SETS).filter((name): name is DirectionSetName => name in DIRECTION_SETS)

export interface StageContext {
  asset: AssetHandle
  def: StageDef
  id: PixelCharacterBaseStage | RigStageId | typeof DIRECTIONS_STAGE | typeof MANNEQUIN_STAGE | typeof LAYERS_STAGE | KindStageId | TileKindStageId | DirectionPartsStageId
}

export type DirectionPartsStageId = `08-parts-${string}`
export const isDirectionParts = (id: string): id is DirectionPartsStageId => partsStageDirection(id) !== null
/** 06 or a direction's 08: a rig-part document cut from one picture (the same editor, checks and tools). */
export const isPartsStage = (id: string): boolean => id === PARTS || isDirectionParts(id)

type StageAssetTarget = Pick<StageTarget, 'root' | 'assetId'>

export async function stageAsset(target: StageAssetTarget): Promise<AssetHandle> {
  if (!target.assetId || target.assetId.startsWith('.') || /[/\\]/.test(target.assetId)) throw new Error('에셋 ID가 올바르지 않습니다')
  return openAsset(await openLibrary(target.root), target.assetId)
}

export async function stageContext(target: StageTarget): Promise<StageContext> {
  const asset = await stageAsset(target)
  if (asset.meta.method !== 'pixel') throw new Error('이 방식은 자체 단계 연결을 사용합니다.')
  const def = (await stageGraph(asset)).stages.find(({ id }) => id === target.stageId)
  const ctx = def && stageContextOf(asset, def)
  if (!ctx) throw new Error('이 에셋에 해당 단계가 없습니다')
  return ctx
}

/** The context of one stage of a pixel asset's graph, or null for a stage this file does not run. */
export function stageContextOf(asset: AssetHandle, def: StageDef): StageContext | null {
  const id = ([...PIXEL_CHARACTER_BASE, ...RIG_STAGES, DIRECTIONS_STAGE, MANNEQUIN_STAGE, LAYERS_STAGE, ...KIND_STAGE_IDS, ...TILE_KIND_STAGE_IDS] as const).find((stage) => stage === def.id)
    ?? (isDirectionParts(def.id) ? def.id : undefined)
  return id ? { asset, def, id } : null
}

export interface CharacterRequest {
  scene?: import('../../shared/gameScene').SceneSnapshot
  viewpoint?: AssetMeta['viewpoint']
  goal?: AssetMeta['goal']
  plannedAs?: AssetMeta['plannedAs']
  initialPose?: AssetMeta['initialPose']
  composition?: AssetMeta['composition']
  assetInputs?: AssetInputChoice[]
  portraitReference?: InputVersionRef
  startingPng?: Uint8Array
  /** W90 토리 ③: another asset's 시안, copied with its hash checked. */
  startingDesign?: LibraryDesignPick
  /** W90 토리 ②: the start picture is picked before the asset shows in the library. */
  pickStart?: true
  name: string
  request: string
  gameId: string | null
  size?: CharacterSize | null
  partRig?: AssetMeta['partRig']
  /** Draw extra directions in this set (07 방향); left out for none. */
  directionSet?: DirectionSetName
  /** M10a: put the 모형 stage in (a part character with a body plan). */
  mannequin?: boolean
  mannequinReference?: boolean
  styleRef?: StyleRef | null
  /** M11b 몸 구조: a body plan other than 사람형 and 네발, with its version; the part rig is then `custom`. */
  bodyPlan?: { id: string; version: number }
  bodyExample?: string
  /** The profile version the request screen showed; a different one on disk stops before the asset is made. */
  profileVersion?: number
  /** M26: a library palette version, null for none (the design suggests one), or left out for the profile's own colours. */
  palette?: PaletteRef | null
  /** W75 size: the person-height multiple for a plan with a game size, instead of the plan's own (bodySize.ts). */
  sizeTimes?: number
}

export interface CharacterSpec extends Partial<AssetStyleSelection> {
  request: string
  profile: GameProfile | null
  defaults: StageDefaults & Pick<CharacterRequest, 'scene'>
  references: { name: string; blob: BlobRef }[]
  mannequinReference?: boolean
  /** Colours identified in the reference request as part of the character's identity. */
  keepColors?: string[]
  /** Reference items for armed motions, copied from the profile (absent in requests written before M3). */
  items?: { name: string; blob: BlobRef; grip: { x: number; y: number } }[]
  /** M26: the palette the asset was made with, as it was then (a library version, or the profile's own colours); absent for none. */
  palette?: AssetPaletteSnapshot
}

export function keepColorsFromRequest(items: unknown): string[] {
  if (!Array.isArray(items)) return []
  const colors = items.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null || !('color' in item)) return []
    return typeof item.color === 'string' && isHexColor(item.color) ? [item.color.toLowerCase()] : []
  })
  return [...new Set(colors)]
}

/** Requests can list exact colours on a line such as “꼭 남길 색: 눈 #e8c45a”. */
export function characterKeepColors(spec: CharacterSpec): string[] {
  const lines = spec.request.matchAll(/^[ \t]*(?:[-*][ \t]*)?꼭 (?:남길|보일) 색[ \t]*[:：]([^\r\n]*)/gm)
  const requested = Array.from(lines).flatMap(([, line]) => line.match(/#[0-9a-f]{6}(?![0-9a-f])/gi) ?? [])
  return [...new Set([...(spec.keepColors ?? []), ...requested].map((color) => color.toLowerCase()))]
}

export function withViewpoint<T extends StageDefaults>(defaults: T, camera: NonNullable<StageDefaults['camera']>): T {
  return { ...defaults, view: camera === 'side' ? 'side' : 'top', camera }
}

export function defaultsFor(profile: GameProfile | null): StageDefaults {
  if (!profile) return structuredClone(NO_PROFILE_DEFAULTS)
  const characterHeight = profile.referenceHeight ?? NO_PROFILE_DEFAULTS.characterHeight
  const side = Math.max(NO_PROFILE_DEFAULTS.canvas.width, Math.ceil((characterHeight + 2) / 8) * 8)
  const canvas = { width: side, height: side }
  const palette = profile.palette ? [...new Set(profile.palette.map((color) => color.toLowerCase()))] : null
  if (palette && (!palette.length || palette.some((color) => !isHexColor(color)))) {
    throw new Error('게임 프로필의 팔레트에는 #rrggbb 꼴의 색을 한 개 이상 적어 주세요')
  }
  return { source: 'profile', gameId: profile.gameId, view: profile.view, ...(profile.camera === undefined ? {} : { camera: profile.camera }),
    canvas, characterHeight, palette, maxColors: palette?.length ?? NO_PROFILE_DEFAULTS.maxColors }
}

/**
 * W75 size: a plan's game size (or the multiple typed for this character) taken into the defaults. 몸길이: fitted to
 * `cells` long, the person height kept for the words; 키: the character height becomes `cells`. No game size: as before.
 */
export function withBodySize(defaults: StageDefaults, plan: MannequinTemplate | null, times?: number, personHeight = defaults.characterHeight): StageDefaults {
  const gameSize = plan?.gameSize
  if (!gameSize) {
    if (times !== undefined) throw new Error('이 몸 틀은 사람 키의 배수를 고르지 않습니다. 키는 「이 캐릭터만 키 따로 정하기」로 정합니다')
    return defaults
  }
  const size = { measure: gameSize.measure, times: times ?? gameSize.times }
  const why = gameSizeProblem(size)
  if (why) throw new Error(why)
  const bodySize = { ...size, cells: bodySizeCells(personHeight, size.times), personHeight }
  if (size.measure === 'length') return { ...defaults, bodySize }
  return { ...defaults, bodySize, characterHeight: bodySize.cells, canvas: defaults.personSize ? defaults.canvas : boardForHeight(defaults, bodySize.cells) }
}

/** The size the person typed in the request replaces the profile's or the default one. */
export function withSize(defaults: StageDefaults, size: CharacterSize | null): StageDefaults {
  if (!size) return defaults
  const { width, height, characterHeight } = size
  const problem = characterSizeProblem(size)
  if (problem) throw new Error(problem)
  // W66 (U4): a height alone takes a board in the game's proportions, and the pixel stage may still widen it.
  if (width === undefined || height === undefined) return { ...defaults, canvas: boardForHeight(defaults, characterHeight), characterHeight }
  return { ...defaults, canvas: { width, height }, characterHeight, personSize: true }
}

function checkProfileVersion(profile: GameProfile, expected: number): void {
  if (profile.version === expected) return
  const name = gameLabel(profile)
  throw new Error(`게임 프로필 ${name}${wordJosa(name, '이', '가')} 화면에 보인 ${expected}판에서 ${profile.version}판으로 바뀌어 만들지 않았습니다. 바뀐 프로필을 보고 다시 만들어 주세요.`)
}

export async function createCharacter(root: string, input: CharacterRequest, inheritedSet?: DirectionSetName): Promise<{ asset: AssetHandle; defaults: StageDefaults }> {
  const name = input.name.trim()
  const request = input.request.trim()
  const startsFromPicture = input.assetInputs?.some(({ slot, pick }) => slot === 'design' && !!pick?.design)
  if (!name || (!request && !startsFromPicture && !input.startingPng && !input.startingDesign)) throw new Error('에셋 이름과 요청 글을 적어 주세요')
  if (input.gameId !== null && (!input.gameId || input.gameId.startsWith('.') || /[/\\]/.test(input.gameId))) {
    throw new Error('게임 프로필 ID가 올바르지 않습니다')
  }
  const lib = await openLibrary(root)
  const profile = input.gameId === null ? null : await readProfile(lib, input.gameId)
  if (profile && input.profileVersion !== undefined) checkProfileVersion(profile, input.profileVersion)
  const start = await startingPicture(root, input)
  const composition = readCharacterComposition(input.composition)
  const portrait = isPortrait(composition)
  const directionSet = portrait || input.directionSet === undefined
    ? undefined : parseDirectionSet(input.directionSet)
  const viewpoint = assetViewpoint(profile, { viewpoint: input.viewpoint, directionSet })
  const base = withViewpoint(defaultsFor(profile), viewpoint)
  const palette = await chosenPalette(lib, input.palette, base)
  const defaults = withSize(withPalette(base, palette), input.size ?? null)
  if (input.bodyPlan && input.bodyExample !== undefined) throw new Error('쓸 몸 틀을 하나만 골라 주세요')
  const pickedPlan = !portrait && (input.bodyPlan !== undefined || input.bodyExample !== undefined)
  if (pickedPlan && input.partRig !== undefined && input.partRig !== 'custom') throw new Error('몸 틀을 고른 캐릭터의 부위 리그는 직접 구성입니다')
  if (input.bodyPlan) {
    const why = characterPlanProblem(input.bodyPlan)
    if (why) throw new Error(why)
  }
  const partRig = portrait ? undefined : pickedPlan ? 'custom' as const : input.partRig
  const initialPose = portrait || start || startsFromPicture || input.mannequinReference ? undefined : readInitialPose(input.initialPose)
  if ((typeof initialPose === 'string' || isArmPose(initialPose)) && partRig !== 'biped') throw new Error('팔 자세는 사람형만 고를 수 있습니다.')
  const mannequin = !portrait && (input.goal ? input.goal === 'move' : input.mannequin === true) && (pickedPlan || assetBodyPlan({ partRig }) !== null)
  // An existing set can predate a rig added without a model. Only attaching a new set requires one.
  const problem = directionSet && (directionSet === inheritedSet
    ? directionCameraWhy(defaults, directionSet)
    : directionSetWhy(defaults, !!partRig, directionSet, mannequin))
  if (problem) throw new Error(problem)
  const plan = portrait ? undefined : input.bodyExample === undefined ? input.bodyPlan : await useBodyExample(lib, input.bodyExample)
  const body = { partRig, ...(plan ? { bodyPlan: { id: plan.id, version: plan.version } } : {}) }
  if (plan) await loadLibraryBodyPlans(lib)
  const template = plan ? bodyPlan(plan.id, plan.version) : null
  const sized: CharacterSpec['defaults'] = input.size && template?.gameSize?.measure === 'height' ? defaults
    : withBodySize(defaults, template, input.sizeTimes, base.characterHeight)
  if (input.scene) sized.scene = input.scene
  const styleRef = input.styleRef
  const create = () => createAsset(lib, { name, kind: 'character', method: 'pixel', plannedAs: input.plannedAs, ...body, viewpoint, directionSet, mannequin, goal: portrait ? undefined : input.goal, initialPose, composition, profile: profile && { gameId: profile.gameId, version: profile.version } }, async (staged) => {
    const style = styleRef ? await pinAssetStyle(staged, styleRef) : {}
    const references: CharacterSpec['references'] = []
    if (portrait && input.portraitReference) {
      const ref = input.portraitReference
      if (ref.stageId !== TOUCH) throw new Error('확정한 손질 그림을 골라 주세요.')
      const { source, version } = await readAssetInputVersion(lib, ref)
      if (source.meta.kind !== 'character' || source.meta.method !== 'pixel' || isPortrait(source.meta.composition)) throw new Error('전신 캐릭터를 골라 주세요.')
      const picture = await finishedKindPicture(source, version.document as PixelDocument)
      references.push({ name: `${source.meta.name} 전신 · ${ref.version}판 (얼굴과 색 참고)`, blob: await staged.blobs.put(encodePng(picture), 'png') })
    }
    for (const entry of profile?.characters ?? []) references.push({ name: entry.name, blob: await staged.blobs.put(await profilePicture(lib, entry), 'png') })
    const items: NonNullable<CharacterSpec['items']> = []
    for (const entry of profile?.items ?? []) items.push({ name: entry.name, blob: await staged.blobs.put(await profilePicture(lib, entry), 'png'), grip: entry.grip })
    await writeJsonAtomic(join(staged.dir, 'character-request.json'), {
      request, defaults: sized, profile, references, items, ...(palette ? { palette } : {}), ...style,
      ...(!portrait && input.mannequinReference === true ? { mannequinReference: true } : {})
    } satisfies CharacterSpec)
    if (!portrait && input.mannequinReference === true) await checkMannequinReference(staged)
    await writeAssetInputs(staged, input.assetInputs ?? [])
    await addStartingPicture(staged, start?.bytes, start?.note, input.pickStart)
    // A remake can spend time copying references and picking the design while the staged asset is still hidden.
    if (input.pickStart && profile) checkProfileVersion(await readProfile(lib, profile.gameId), profile.version)
  })
  const asset = await (styleRef ? withStyleLock(lib, create) : create())
  return { asset, defaults: sized }
}

export async function addStartingPicture(asset: AssetHandle, bytes?: Uint8Array, note = '붙여넣은 그림', pick?: true): Promise<void> {
  if (!bytes) return
  const def = (await stageGraph(asset)).stages.find(({ id }) => id === DESIGN)
  const ctx = def && stageContextOf(asset, def)
  if (!ctx) throw new Error('시작할 그림을 넣을 디자인 단계가 없습니다')
  const [added] = await appendCandidates(ctx, [{ bytes, tool: 'asset', note }])
  if (pick && added) await pickStartingCandidate(ctx, added.id)
}

/** The start picture asked for: pasted bytes, or another asset's 시안 read with its hash checked (W90 토리 ③). */
export async function startingPicture(root: string, input: { startingPng?: Uint8Array; startingDesign?: LibraryDesignPick }): Promise<{ bytes: Uint8Array; note?: string } | null> {
  if (input.startingPng && input.startingDesign) throw new Error('시작할 그림을 하나만 골라 주세요')
  if (input.startingDesign) return readLibraryDesign(root, input.startingDesign)
  return input.startingPng ? { bytes: input.startingPng } : null
}

/** Reads a profile's reference PNG; refuses files outside the profiles folder, links included. */
export async function profilePicture(lib: Library, entry: { name: string; file: string }): Promise<Buffer> {
  const dir = await realpath(libraryPaths.profiles(lib.root))
  const path = resolve(dir, entry.file)
  if (!path.startsWith(dir + sep)) throw new Error(`게임 프로필 폴더 밖의 참고 그림입니다: ${entry.name}`)
  const realPath = await realpath(path)
  if (!realPath.startsWith(dir + sep)) throw new Error(`게임 프로필 폴더 밖의 참고 그림입니다: ${entry.name}`)
  const bytes = await readFile(realPath)
  decodePng(bytes)
  return bytes
}

async function checkMannequinReference(asset: AssetHandle): Promise<void> {
  const plan = assetBodyPlan(asset.meta)
  if (!plan) throw new Error('자세를 그릴 몸 틀이 없습니다. 몸 틀을 고르거나 마네킹 자세 참고를 꺼 주세요.')
  try {
    drawPoseGuidePng(bodyPlanFor(plan), await characterView(asset))
  } catch (error) {
    throw new Error('마네킹 자세 그림을 만들 수 없습니다. 몸 틀을 확인하거나 마네킹 자세 참고를 꺼 주세요.', { cause: error })
  }
}

export async function characterMannequinReference(asset: AssetHandle, enabled?: boolean): Promise<boolean> {
  if (asset.meta.kind !== 'character' || asset.meta.method !== 'pixel') throw new Error('픽셀 캐릭터의 자세 참고만 바꿀 수 있습니다.')
  if (enabled === undefined) return (await readCharacterSpec(asset)).mannequinReference === true
  if (enabled) await checkMannequinReference(asset)
  // Canvas changes use the graph lock, and restyling uses the style lock.
  return graphLock(asset, () => withStyleLock(asset.lib, async () => {
    const spec = await readCharacterSpec(asset)
    await writeCharacterSpec(asset, { ...spec, mannequinReference: enabled })
    return enabled
  }))
}

export async function writeCharacterSpec(asset: AssetHandle, spec: CharacterSpec): Promise<void> {
  await writeJsonAtomic(join(configurationRoot(asset), 'character-request.json'), spec)
}

export async function readSavedCharacterSpec(asset: AssetHandle): Promise<CharacterSpec | null> {
  const kind = await readTileRequest(asset) ?? await readKindRequest(asset)
  if (kind) return { request: kind.request, profile: kind.profile, defaults: kind.defaults, references: kind.references }
  const path = join(configurationRoot(asset), 'character-request.json')
  return await exists(path) ? await readJson(path) as CharacterSpec : null
}

export async function readCharacterSpec(asset: AssetHandle): Promise<CharacterSpec> {
  const saved = await readSavedCharacterSpec(asset)
  if (saved) return asset.meta.viewpoint ? { ...saved, defaults: withViewpoint(saved.defaults, asset.meta.viewpoint) } : saved
  const profile = asset.meta.profile ? await readProfile(asset.lib, asset.meta.profile.gameId) : null
  const defaults = defaultsFor(profile)
  return { request: asset.meta.name, defaults: asset.meta.viewpoint ? withViewpoint(defaults, asset.meta.viewpoint) : defaults, profile, references: [] }
}
