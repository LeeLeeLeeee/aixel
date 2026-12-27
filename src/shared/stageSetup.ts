import type { AssetViewpoint } from './mannequin'
import type { CharacterGoal } from './characterTasks'
import type { CharacterComposition, InitialPose } from './initialPose'
import type { KindId } from './kinds'
import type { AssetInputChoice, AssetOutputChoice, PictureSetPick } from './assetInputs'
import type { DirectionSetName } from './rig'
import type { StartBody } from './bodyPlan'
import type { RunChoice, RunTool } from './runs'
import type { InputVersionRef, StageDefaults } from './stages'
import type { BoxWallSettings } from './tileKinds'
import type { GameScene, SceneSnapshot, SceneChoice } from './gameScene'
import type { KindAssetRequest } from './kinds'
import type { PaletteRef } from './palettes'
import type { StyleRef } from './styles'
import type { PlannedAs } from './openRequest'

/**
 * The size typed for one character (W66 U4): its height alone, or with the drawing board (canvas) too. Only a typed board
 * keeps the pixel stage from widening the board for a long body.
 */
export interface CharacterSize {
  characterHeight: number
  width?: number
  height?: number
}

/**
 * W66 (U4): the board for a character `characterHeight` px tall, in the game's proportions: the game's board scaled by the
 * height, in 8px steps, at least 2px above the head.
 */
export function boardForHeight(base: { canvas: { width: number; height: number }; characterHeight: number }, characterHeight: number): { width: number; height: number } {
  const scale = characterHeight / base.characterHeight
  const step = (n: number): number => Math.max(8, Math.ceil(n / 8) * 8)
  return { width: step(base.canvas.width * scale), height: Math.max(step(base.canvas.height * scale), step(characterHeight + 2)) }
}

/**
 * W66 (U4, U5): why a typed character size cannot be used, naming the one value to change, in px; null when it can.
 * The new-asset form and `withSize` (the request) use the same words.
 */
export function characterSizeProblem({ width, height, characterHeight }: CharacterSize): string | null {
  const board = width !== undefined || height !== undefined
  if (board && (width === undefined || height === undefined)) return '그림판은 가로와 세로를 모두 적거나 모두 비워 주세요.'
  if (![characterHeight, ...(board ? [width, height] : [])].every((n) => Number.isInteger(n) && n! > 0 && n! <= 512)) {
    return board ? '캐릭터 키와 그림판 크기는 1–512px의 정수로 적어 주세요.' : '캐릭터 키는 1–512px의 정수로 적어 주세요.'
  }
  if (!board) return null
  if (height! < characterHeight + 2) return `그림판 세로는 캐릭터 키보다 2px 이상 커야 합니다. 캐릭터 키 ${characterHeight}px이면 그림판 세로를 ${characterHeight + 2}px 이상으로 적어 주세요.`
  if (width! < 3) return '그림판 가로는 3px 이상 적어 주세요.'
  return null
}

export const ACCOUNT_TOOLS = ['claude', 'codex'] as const
export type AccountTool = (typeof ACCOUNT_TOOLS)[number]
export type RunDefaults = Pick<RunChoice, 'account' | 'model'>
export type RigBody = 'biped' | 'quadruped' | 'custom'

export const RIG_CONFIGURATIONS_IPC = { list: 'stage:rig-configurations', switch: 'stage:switch-rig-configuration' } as const
type RigConfigurationTarget = { root: string; assetId: string }
export type RigConfigurationChange = { expected: number; expectedRevision?: number } & (
  { restore: number } |
  { body: { partRig: RigBody; bodyPlan?: { id: string; version: number } }; initialPose: InitialPose; reuseBasis: boolean }
)
export interface RigConfigurationView {
  active: number
  revision: number
  camera: import('./mannequin').CharacterCamera
  basis: import('./rig').Direction | null
  configurations: { number: number; partRig?: RigBody; bodyPlan?: { id: string; version: number }; initialPose?: InitialPose }[]
}

export interface StageSettings {
  pythonPath: string
  pythonAutomatic?: boolean
  agyDraw: boolean
  defaultTool?: RunTool
  runDefaults: Record<AccountTool, RunDefaults> & { agy?: Pick<RunDefaults, 'model'> }
}

export interface StageSettingsView extends StageSettings {
  accounts: Record<AccountTool, { name: string; home: string }[]>
}

export type StagePythonModule = 'Pillow' | 'NumPy'
export interface StagePythonImportFailure { module: StagePythonModule; reason: string }
export type StagePythonStatus =
  | { ok: true; version: string; automatic?: boolean }
  | { ok: false; error: string; missing?: StagePythonModule[]; failedImports?: StagePythonImportFailure[]; installCommand?: string }

export function pythonModuleProblems(missing: StagePythonModule[] = [], failedImports: StagePythonImportFailure[] = []): string[] {
  return [...missing.map((module) => `${module} 없음`), ...failedImports.map(({ module, reason }) => `${module} 불러오기 실패 (${reason})`)]
}

/** M32: what a first-time user is told when the set Python lacks the picture tools (the notice and failed scripts). */
export const PYTHON_TOOLS_NEEDED = '그림 도구(Pillow, NumPy)가 있는 Python이 필요합니다'
export const PYTHON_TOOLS_NEXT = '「설정」에서 Pillow와 NumPy가 있는 Python 3.10 이상의 경로를 고르거나, 쓰는 Python에 설치해 주세요(pip install pillow numpy). 앱이 대신 설치하지는 않습니다.'

/** W90 토리 ③: a 시안 of another asset in the library, with the hash of its picture (checked again when it is copied). */
export interface LibraryDesignPick {
  assetId: string
  candidateId: string
  blob: string
}

/** An asset's 시안 for 「시작할 그림」, confirmed or not. */
export interface LibraryDesign {
  assetId: string
  name: string
  kind: string
  /** The game profile version it was made on (null: none), to tell two assets of one name apart. */
  profileVersion: number | null
  candidates: { candidateId: string; number: number; blob: string }[]
  /** W91 ④: a character's body kind and direction set, the new character's defaults when one of its 시안 is picked. */
  body?: StartBody
}

export interface AixelStageSetupApi {
  listRigConfigurations(target: RigConfigurationTarget): Promise<{ ok: true; view: RigConfigurationView } | { ok: false; error: string }>
  switchRigConfiguration(target: RigConfigurationTarget, change: RigConfigurationChange): Promise<{ ok: true; stageId: string } | { ok: false; error: string }>
  /**
   * `size`: the canvas and character height the person typed; null or left out uses the profile or the defaults.
   * `profileVersion`: the profile version shown; a different one in the library refuses the request.
   */
  createCharacter(input: { portraitReference?: InputVersionRef; scene?: SceneSnapshot; plannedAs?: PlannedAs; viewpoint?: AssetViewpoint; goal?: CharacterGoal; initialPose?: InitialPose; composition?: CharacterComposition; root: string; name: string; request: string; gameId: string | null; size?: CharacterSize | null; profileVersion?: number; palette?: PaletteRef | null; styleRef?: StyleRef | null; partRig?: RigBody; bodyPlan?: { id: string; version: number }; bodyExample?: string; directionSet?: DirectionSetName; mannequin?: boolean; mannequinReference?: boolean; assetInputs?: AssetInputChoice[]; startingPng?: Uint8Array; startingDesign?: LibraryDesignPick; sizeTimes?: number }): Promise<
    { ok: true; assetId: string; defaults: StageDefaults } | { ok: false; error: string }
  >
  mannequinReference(target: { root: string; assetId: string }, enabled?: boolean): Promise<{ ok: true; enabled: boolean } | { ok: false; error: string }>
  /** M6a. An item, prop or effect; the settings of its kind come with it (docs/contracts/m6a-kinds.md 1절). */
  createAsset(input: KindAssetRequest): Promise<{ ok: true; assetId: string; defaults: StageDefaults; note?: string } | { ok: false; error: string }>
  designPreview(root: string, ref: InputVersionRef, cut: PictureSetPick['design']): Promise<string | null>
  wallMaterialPattern(root: string, ref: InputVersionRef, wall: Pick<BoxWallSettings, 'view' | 'tileSize' | 'variants'>): Promise<{ ok: true; dense: boolean } | { ok: false; error: string }>
  cancelTileJourney(root: string, assetId: string): Promise<{ ok: true } | { ok: false; error: string }>
  listAssetOutputs(root: string): Promise<{ ok: true; outputs: AssetOutputChoice[] } | { ok: false; error: string }>
  /** W90 토리 ③: the library's 시안 by asset, and one 시안's picture (null when it changed or is gone). */
  listLibraryDesigns(root: string): Promise<{ ok: true; designs: LibraryDesign[] } | { ok: false; error: string }>
  libraryDesignPreview(root: string, pick: LibraryDesignPick): Promise<string | null>
  /** W90 토리 ②: a new character on the profile as it is now, from the old one's picked 시안. */
  remakeWithCurrentProfile(root: string, assetId: string): Promise<{ ok: true; assetId: string; note: string } | { ok: false; error: string }>
  choosePictureSet(folder: boolean): Promise<string | null>
  /** 창에 끌어 놓은 파일이나 폴더의 경로. 디스크에 없는 파일이면 빈 글입니다. */
  droppedPath(file: File): string
  importPictureSet(input: { root: string; path: string; name: string; kind: KindId; assetId?: string; plannedAs?: PlannedAs }): Promise<{ ok: true; assetId: string } | { ok: false; error: string }>
  watchProfiles(root: string | null): void
  onProfilesChanged(callback: (root: string) => void): () => void
  holderMotion(root: string, assetId: string, name: string): Promise<{ ok: true; cuts: import('./kinds').HolderPicture[] } | { ok: false; error: string }>
  prepareItemCanvas(target: import('./stages').StageTarget, candidateId: string, runId: string, item: import('./kinds').ItemSettings, version?: number): Promise<{ ok: true } | { ok: false; error: string }>
  gameScene(root: string, gameId: string, change?: Partial<SceneChoice>): Promise<{ ok: true; scene: GameScene } | { ok: false; error: string }>
  listProfiles(root: string): Promise<{ ok: true; profiles: StageDefaults[] } | { ok: false; error: string }>
  getSettings(): Promise<StageSettingsView>
  setSettings(settings: StageSettings): Promise<StageSettingsView>
  checkPython(): Promise<StagePythonStatus>
}

export const STAGE_SETUP_IPC = {
  createCharacter: 'stage-setup:create-character',
  mannequinReference: 'stage-setup:mannequin-reference',
  createAsset: 'stage-setup:create-asset',
  holderMotion: 'stage-setup:holder-motion',
  prepareItemCanvas: 'stage-setup:prepare-item-canvas',
  gameScene: 'stage-setup:game-scene',
  listProfiles: 'stage-setup:list-profiles',
  watchProfiles: 'stage-setup:watch-profiles',
  profilesChanged: 'stage-setup:profiles-changed',
  cancelTileJourney: 'stage-setup:cancel-tile-journey',
  listAssetOutputs: 'stage-setup:list-asset-outputs',
  wallMaterialPattern: 'stage-setup:wall-material-pattern',
  designPreview: 'stage-setup:design-preview',
  listLibraryDesigns: 'stage-setup:list-library-designs',
  libraryDesignPreview: 'stage-setup:library-design-preview',
  remakeWithCurrentProfile: 'stage-setup:remake-with-current-profile',
  choosePictureSet: 'stage-setup:choose-picture-set',
  importPictureSet: 'stage-setup:import-picture-set',
  settings: 'stage-setup:settings',
  saveSettings: 'stage-setup:save-settings',
  python: 'stage-setup:python'
} as const
