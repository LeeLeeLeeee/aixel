import type { KindId } from './kinds'
import type { AssetInputChoice, AssetOutputChoice } from './assetInputs'
import type { DirectionSetName } from './rig'
import type { RunChoice } from './runs'
import type { StageDefaults } from './stages'
import type { KindAssetRequest } from './kinds'
import type { PaletteRef } from './palettes'

export interface CharacterSize {
  width: number
  height: number
  characterHeight: number
}

export const ACCOUNT_TOOLS = ['claude', 'codex'] as const
export type AccountTool = (typeof ACCOUNT_TOOLS)[number]
export type RunDefaults = Pick<RunChoice, 'account' | 'model'>
export type RigBody = 'biped' | 'quadruped' | 'custom'

export interface StageSettings {
  pythonPath: string
  agyDraw: boolean
  runDefaults: Record<AccountTool, RunDefaults>
}

export interface StageSettingsView extends StageSettings {
  accounts: Record<AccountTool, { name: string; home: string }[]>
}

export type StagePythonStatus = { ok: true; version: string } | { ok: false; error: string }

/** M32: what a first-time user is told when the set Python lacks the picture tools (the notice and failed scripts). */
export const PYTHON_TOOLS_NEEDED = '그림 도구(Pillow, NumPy)가 있는 Python이 필요합니다'
export const PYTHON_TOOLS_NEXT = '「설정」에서 Pillow와 NumPy가 있는 Python 3.10 이상의 경로를 고르거나, 쓰는 Python에 설치해 주세요(pip install pillow numpy). 앱이 대신 설치하지는 않습니다.'

export interface AixelStageSetupApi {
  /**
   * `size`: the canvas and character height the person typed; null or left out uses the profile or the defaults.
   * `profileVersion`: the profile version shown; a different one in the library refuses the request.
   */
  createCharacter(input: { root: string; name: string; request: string; gameId: string | null; size?: CharacterSize | null; profileVersion?: number; palette?: PaletteRef | null; partRig?: RigBody; bodyPlan?: { id: string; version: number }; directionSet?: DirectionSetName; mannequin?: boolean; assetInputs?: AssetInputChoice[] }): Promise<
    { ok: true; assetId: string; defaults: StageDefaults } | { ok: false; error: string }
  >
  /** M6a. An item, prop or effect; the settings of its kind come with it (docs/contracts/m6a-kinds.md 1절). */
  createAsset(input: KindAssetRequest): Promise<{ ok: true; assetId: string; defaults: StageDefaults } | { ok: false; error: string }>
  listAssetOutputs(root: string): Promise<{ ok: true; outputs: AssetOutputChoice[] } | { ok: false; error: string }>
  choosePictureSet(folder: boolean): Promise<string | null>
  importPictureSet(input: { root: string; path: string; name: string; kind: KindId; assetId?: string }): Promise<{ ok: true; assetId: string } | { ok: false; error: string }>
  watchProfiles(root: string | null): void
  onProfilesChanged(callback: (root: string) => void): () => void
  listProfiles(root: string): Promise<{ ok: true; profiles: StageDefaults[] } | { ok: false; error: string }>
  getSettings(): Promise<StageSettingsView>
  setSettings(settings: StageSettings): Promise<StageSettingsView>
  checkPython(): Promise<StagePythonStatus>
}

export const STAGE_SETUP_IPC = {
  createCharacter: 'stage-setup:create-character',
  createAsset: 'stage-setup:create-asset',
  listProfiles: 'stage-setup:list-profiles',
  watchProfiles: 'stage-setup:watch-profiles',
  profilesChanged: 'stage-setup:profiles-changed',
  listAssetOutputs: 'stage-setup:list-asset-outputs',
  choosePictureSet: 'stage-setup:choose-picture-set',
  importPictureSet: 'stage-setup:import-picture-set',
  settings: 'stage-setup:settings',
  saveSettings: 'stage-setup:save-settings',
  python: 'stage-setup:python'
} as const
