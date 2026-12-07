import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type AixelApi, type LibraryResult } from '../shared/api'

const api: AixelApi = {
  currentLibrary: () => ipcRenderer.invoke(IPC.currentLibrary) as Promise<LibraryResult>,
  openLibrary: () => ipcRenderer.invoke(IPC.openLibrary) as Promise<LibraryResult>
}

contextBridge.exposeInMainWorld('aixel', api)

// Pixel editor (M1).
import { EDITOR_IPC, type AixelEditorApi } from '../shared/api'
import type { EditorResult } from '../shared/editor'

const editorApi: AixelEditorApi = {
  openEditor: (target) => ipcRenderer.invoke(EDITOR_IPC.open, target) as Promise<EditorResult>,
  editorAct: (target, action) => ipcRenderer.invoke(EDITOR_IPC.act, target, action) as Promise<EditorResult>,
  editorUndo: (target) => ipcRenderer.invoke(EDITOR_IPC.undo, target) as Promise<EditorResult>,
  editorRedo: (target) => ipcRenderer.invoke(EDITOR_IPC.redo, target) as Promise<EditorResult>,
  editorAddReference: (target) => ipcRenderer.invoke(EDITOR_IPC.addReference, target) as Promise<EditorResult>,
  editorCommit: (target, docHash) => ipcRenderer.invoke(EDITOR_IPC.commit, target, docHash) as Promise<EditorResult>,
  editorClose: () => ipcRenderer.invoke(EDITOR_IPC.close) as Promise<void>,
  onEditorChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, result: EditorResult): void => listener(result)
    ipcRenderer.on(EDITOR_IPC.changed, handler)
    return () => ipcRenderer.removeListener(EDITOR_IPC.changed, handler)
  }
}

contextBridge.exposeInMainWorld('aixelEditor', editorApi)

// Character stages (M2).
import { STAGE_IPC, type AixelStagesApi, type StageView } from '../shared/stages'
import { STAGE_SETUP_IPC, type AixelStageSetupApi } from '../shared/stageSetup'

const stagesApi: AixelStagesApi = {
  listStages: (target) => ipcRenderer.invoke(STAGE_IPC.list, target),
  openStage: (target) => ipcRenderer.invoke(STAGE_IPC.open, target),
  pickCandidate: (target, id) => ipcRenderer.invoke(STAGE_IPC.pickCandidate, target, id),
  confirmStage: (target, hash) => ipcRenderer.invoke(STAGE_IPC.confirm, target, hash),
  chooseUpstream: (target, id, choice) => ipcRenderer.invoke(STAGE_IPC.chooseUpstream, target, id, choice),
  onStageChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, stage: StageView): void => listener(stage)
    ipcRenderer.on(STAGE_IPC.changed, handler)
    return () => ipcRenderer.removeListener(STAGE_IPC.changed, handler)
  }
}

const stageSetupApi: AixelStageSetupApi = {
  createCharacter: (input) => ipcRenderer.invoke(STAGE_SETUP_IPC.createCharacter, input),
  listProfiles: (root) => ipcRenderer.invoke(STAGE_SETUP_IPC.listProfiles, root),
  getSettings: () => ipcRenderer.invoke(STAGE_SETUP_IPC.settings),
  setSettings: (settings) => ipcRenderer.invoke(STAGE_SETUP_IPC.saveSettings, settings),
  checkPython: () => ipcRenderer.invoke(STAGE_SETUP_IPC.python)
}

contextBridge.exposeInMainWorld('aixelStages', stagesApi)
contextBridge.exposeInMainWorld('aixelStageSetup', stageSetupApi)
