import type { StageDefaults } from './stages'

export interface StageSettings {
  pythonPath: string
  agyDesign: boolean
}

export type StagePythonStatus = { ok: true; version: string } | { ok: false; error: string }

export interface AixelStageSetupApi {
  createCharacter(input: { root: string; name: string; request: string; gameId: string | null }): Promise<
    { ok: true; assetId: string; defaults: StageDefaults } | { ok: false; error: string }
  >
  listProfiles(root: string): Promise<{ ok: true; profiles: StageDefaults[] } | { ok: false; error: string }>
  getSettings(): Promise<StageSettings>
  setSettings(settings: StageSettings): Promise<StageSettings>
  checkPython(): Promise<StagePythonStatus>
}

export const STAGE_SETUP_IPC = {
  createCharacter: 'stage-setup:create-character',
  listProfiles: 'stage-setup:list-profiles',
  settings: 'stage-setup:settings',
  saveSettings: 'stage-setup:save-settings',
  python: 'stage-setup:python'
} as const
