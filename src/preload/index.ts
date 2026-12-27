import type { EditorFindResult } from '../shared/editor'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { resolve } from 'node:path'
import { readRuleFile } from '../core/ruleFile'
import { IPC, type AixelApi, type LibraryResult } from '../shared/api'
import { errorRaw, redactError } from '../shared/errorRedaction'

let libraryRequest = 0
const api: AixelApi = {
  currentLibrary: async (onChecking) => {
    if (!onChecking) return ipcRenderer.invoke(IPC.currentLibrary) as Promise<LibraryResult>
    const request = ++libraryRequest
    const handler = (_event: Electron.IpcRendererEvent, seq: number, ids: string[]): void => {
      if (seq === request) onChecking(ids)
    }
    ipcRenderer.on(IPC.libraryChecking, handler)
    try {
      return await ipcRenderer.invoke(IPC.currentLibrary, request) as LibraryResult
    } finally {
      ipcRenderer.removeListener(IPC.libraryChecking, handler)
    }
  },
  openLibrary: () => ipcRenderer.invoke(IPC.openLibrary) as Promise<LibraryResult>
}

contextBridge.exposeInMainWorld('aixel', api)

import { EDITOR_IPC, type AixelEditorApi } from '../shared/api'
import type { EditorChanged, EditorResult, EditorTurnResult } from '../shared/editor'

const editorApi: AixelEditorApi = {
  openEditor: (target) => ipcRenderer.invoke(EDITOR_IPC.open, target) as Promise<EditorResult>,
  editorAct: (target, action) => ipcRenderer.invoke(EDITOR_IPC.act, target, action) as Promise<EditorResult>,
  editorUndo: (target) => ipcRenderer.invoke(EDITOR_IPC.undo, target) as Promise<EditorResult>,
  editorRedo: (target) => ipcRenderer.invoke(EDITOR_IPC.redo, target) as Promise<EditorResult>,
  editorRestoreVersion: (target, version, draftHash) => ipcRenderer.invoke(EDITOR_IPC.restoreVersion, target, version, draftHash),
  editorInputRecords: (target, version) => ipcRenderer.invoke(EDITOR_IPC.inputRecords, target, version),
  editorAddReference: (target) => ipcRenderer.invoke(EDITOR_IPC.addReference, target) as Promise<EditorResult>,
  editorCommit: (target, docHash, reason) => ipcRenderer.invoke(EDITOR_IPC.commit, target, docHash, reason) as Promise<EditorResult>,
  editorClose: () => ipcRenderer.invoke(EDITOR_IPC.close) as Promise<void>,
  editorParts: (target) => ipcRenderer.invoke(EDITOR_IPC.parts, target),
  editorSavePart: (target, layerIds, name) => ipcRenderer.invoke(EDITOR_IPC.savePart, target, layerIds, name),
  editorRemovePart: (target, partId) => ipcRenderer.invoke(EDITOR_IPC.removePart, target, partId),
  editorFindShape: (target, layerId, frameId, cells, frameIds) => ipcRenderer.invoke(EDITOR_IPC.findShape, target, layerId, frameId, cells, frameIds) as Promise<EditorFindResult>,
  editorTurnPreview: (target, partId) => ipcRenderer.invoke(EDITOR_IPC.turnPreview, target, partId) as Promise<EditorTurnResult>,
  openLayerPaint: (target, seenHash, layerId, part) => ipcRenderer.invoke(EDITOR_IPC.openLayerPaint, target, seenHash, layerId, part),
  keepLayerPaint: (target, waiting) => ipcRenderer.invoke(EDITOR_IPC.keepLayerPaint, target, waiting),
  discardLayerPaint: (target) => ipcRenderer.invoke(EDITOR_IPC.discardLayerPaint, target),
  applyLayerPaint: (target, retryHash) => ipcRenderer.invoke(EDITOR_IPC.applyLayerPaint, target, retryHash),
  onEditorChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, change: EditorChanged): void => listener(change)
    ipcRenderer.on(EDITOR_IPC.changed, handler)
    return () => ipcRenderer.removeListener(EDITOR_IPC.changed, handler)
  }
}

contextBridge.exposeInMainWorld('aixelEditor', editorApi)

import { isBodySketchTarget, RUN_IPC, type AixelRunsApi, type AnyRunView, type RunAcceptResult, type RunActResult, type RunLog, type RunQueueView, type RunResult, type RunView } from '../shared/runs'
import { BODY_SKETCH_IPC, type AixelBodySketchApi, type BodySketchRunView } from '../shared/bodySketchRuns'

const runsApi: AixelRunsApi = {
  startRun: (request) => ipcRenderer.invoke(RUN_IPC.start, request) as Promise<RunActResult>,
  retryRun: (runId) => ipcRenderer.invoke(RUN_IPC.retry, runId) as Promise<RunActResult<AnyRunView>>,
  cancelRun: (runId) => ipcRenderer.invoke(RUN_IPC.cancel, runId) as Promise<RunActResult<AnyRunView>>,
  runResult: (runId, cleanupHistory) => ipcRenderer.invoke(RUN_IPC.result, runId, cleanupHistory) as Promise<{ ok: true; result: RunResult | null } | { ok: false; error: string }>,
  repairTile: (request) => ipcRenderer.invoke(RUN_IPC.tileRepair, request),
  previewCleanup: (request) => ipcRenderer.invoke(RUN_IPC.cleanupPreview, request),
  acceptRun: (request) => ipcRenderer.invoke(RUN_IPC.accept, request) as Promise<RunAcceptResult>,
  discardRun: (runId) => ipcRenderer.invoke(RUN_IPC.discard, runId) as Promise<RunActResult>,
  runQueue: (root) => ipcRenderer.invoke(RUN_IPC.queue, root) as Promise<RunQueueView>,
  assetRuns: (root, assetId) => ipcRenderer.invoke(RUN_IPC.assetRuns, root, assetId) as Promise<RunView[]>,
  redoFitWarnings: (target, draftHash) => ipcRenderer.invoke(RUN_IPC.redoFitWarnings, target, draftHash) as Promise<string[]>,
  batchRuns: (root, runIds) => ipcRenderer.invoke(RUN_IPC.batchRuns, root, runIds),
  runLog: (runId) => ipcRenderer.invoke(RUN_IPC.log, runId) as Promise<RunLog | null>,
  onRunChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, run: AnyRunView): void => listener(run)
    ipcRenderer.on(RUN_IPC.changed, handler)
    return () => ipcRenderer.removeListener(RUN_IPC.changed, handler)
  }
}

const blocksApi: import('../shared/blocks').BlockApi = {
  pending: target => ipcRenderer.invoke('blocks:pending', target),
  keep: (target, line) => ipcRenderer.invoke('blocks:keep', target, line),
  open: target => ipcRenderer.invoke('blocks:open', target),
  save: async (target, req) => {
    try {
      return await ipcRenderer.invoke('blocks:save', target, req)
    } catch (error) {
      const message = errorRaw(redactError(error instanceof Error ? error.message : String(error)))
      ipcRenderer.send('blocks:save-failed', target, message)
      throw new Error(message)
    }
  },
  request: (target, req) => ipcRenderer.invoke('blocks:request', target, req),
  transfer: (target, req) => ipcRenderer.invoke('blocks:transfer', target, req),
  accept: (target, req) => ipcRenderer.invoke('blocks:accept', target, req),
  discard: (target, req) => ipcRenderer.invoke('blocks:discard', target, req)
}
contextBridge.exposeInMainWorld('aixelBlocks', blocksApi)
contextBridge.exposeInMainWorld('aixelRuns', runsApi)

// 그림으로 새 몸 틀 (M28): library body sketch runs on the same queue.
const bodySketchApi: AixelBodySketchApi = {
  start: (request) => ipcRenderer.invoke(BODY_SKETCH_IPC.start, request),
  rerun: (request) => ipcRenderer.invoke(BODY_SKETCH_IPC.rerun, request),
  cancel: (runId) => ipcRenderer.invoke(RUN_IPC.cancel, runId),
  candidates: (root, sketchId) => ipcRenderer.invoke(BODY_SKETCH_IPC.candidates, root, sketchId),
  list: (root) => ipcRenderer.invoke(BODY_SKETCH_IPC.list, root),
  draft: (root, sketchId, candidateId) => ipcRenderer.invoke(BODY_SKETCH_IPC.draft, root, sketchId, candidateId),
  onRunChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, run: AnyRunView): void => {
      if (isBodySketchTarget(run.target)) listener(run as BodySketchRunView)
    }
    ipcRenderer.on(RUN_IPC.changed, handler)
    return () => ipcRenderer.removeListener(RUN_IPC.changed, handler)
  }
}

contextBridge.exposeInMainWorld('aixelBodySketch', bodySketchApi)

import { ADD_DIRECTIONS_IPC, ADD_MANNEQUIN_IPC, ADD_PART_RIG_IPC, PASS_RIG_LOOK_IPC, RIG_WEAPON_IPC, SWAP_REFERENCE_LIMBS_IPC, STAGE_IPC, DESIGN_REDRAW_IPC, type AixelDesignRedrawApi, type AixelStagesApi, type StageView } from '../shared/stages'
import { CHARACTER_TASK_IPC } from '../shared/characterTasks'
import { RIG_CONFIGURATIONS_IPC, STAGE_SETUP_IPC, type AixelStageSetupApi } from '../shared/stageSetup'
import { RIG_CHAIN_IPC } from '../shared/rigChain'

const stagesApi: AixelStagesApi = {
  passRigLook: (target, request) => ipcRenderer.invoke(PASS_RIG_LOOK_IPC, target, request),
  rigChainBehind: (target) => ipcRenderer.invoke(RIG_CHAIN_IPC.behind, target),
  runRigChain: (request) => ipcRenderer.invoke(RIG_CHAIN_IPC.run, request),
  swapReferenceLimbs: (target, request) => ipcRenderer.invoke(SWAP_REFERENCE_LIMBS_IPC, target, request),
  setRigWeapon: (target, request) => ipcRenderer.invoke(RIG_WEAPON_IPC, target, request),
  addDirections: (target, set) => ipcRenderer.invoke(ADD_DIRECTIONS_IPC, target, set),
  addMannequin: (target, body) => ipcRenderer.invoke(ADD_MANNEQUIN_IPC, target, body),
  addPartRig: (target) => ipcRenderer.invoke(ADD_PART_RIG_IPC, target),
  characterTodos: (target) => ipcRenderer.invoke(STAGE_IPC.characterTodos, target),
  rebuildTileset: (target, allowed, palette) => ipcRenderer.invoke(STAGE_IPC.rebuildTileset, target, allowed, palette),
  resizePropCanvas: (target, size, side, hash, allowCut) => ipcRenderer.invoke(STAGE_IPC.resizePropCanvas, target, size, side, hash, allowCut),
  onCharacterTodosChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, target: Parameters<typeof listener>[0]) => listener(target)
    ipcRenderer.on(STAGE_IPC.characterTodosChanged, handler)
    return () => ipcRenderer.removeListener(STAGE_IPC.characterTodosChanged, handler)
  },
  setOutline: (target, required) => ipcRenderer.invoke(STAGE_IPC.outline, target, required),
  setAssetFinish: (target, settings) => ipcRenderer.invoke(STAGE_IPC.finish, target, settings),
  readCharacterTasks: (target) => ipcRenderer.invoke(CHARACTER_TASK_IPC.read, target),
  unpickCandidate: (target, candidateId) => ipcRenderer.invoke(CHARACTER_TASK_IPC.unpickCandidate, target, candidateId),
  restoreVersionAsDraft: (target, request) => ipcRenderer.invoke(CHARACTER_TASK_IPC.restoreVersionAsDraft, target, request),
  pixelTaskAction: (target, action) => ipcRenderer.invoke(CHARACTER_TASK_IPC.pixelAction, target, action),
  requestCleanupAdvice: (target, request) => ipcRenderer.invoke(CHARACTER_TASK_IPC.requestCleanupAdvice, target, request),
  confirmTask: (target, request) => ipcRenderer.invoke(CHARACTER_TASK_IPC.confirmTask, target, request),
  previewPoseKeep: (target, sourceHash) => ipcRenderer.invoke(CHARACTER_TASK_IPC.previewPoseKeep, target, sourceHash),
  preparePose: (target, request) => ipcRenderer.invoke(CHARACTER_TASK_IPC.preparePose, target, request),
  cancelPoseCut: (target) => ipcRenderer.invoke(CHARACTER_TASK_IPC.cancelPoseCut, target),
  listStages: (target) => ipcRenderer.invoke(STAGE_IPC.list, target),
  readDesignReference: (target) => ipcRenderer.invoke(STAGE_IPC.designReference, target),
  onDesignReferenceChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, target: Pick<StageTarget, 'root' | 'assetId'>) => listener(target)
    ipcRenderer.on(STAGE_IPC.designReferenceChanged, handler)
    return () => ipcRenderer.removeListener(STAGE_IPC.designReferenceChanged, handler)
  },
  readStage: (target) => ipcRenderer.invoke(STAGE_IPC.read, target),
  openStage: (target) => ipcRenderer.invoke(STAGE_IPC.open, target),
  addDesignRender: (target, version, pick) => ipcRenderer.invoke(STAGE_IPC.addDesignRender, target, version, pick),
  addErasedCandidate: (target, fromId, seenBlob, erased) => ipcRenderer.invoke(STAGE_IPC.addErasedCandidate, target, fromId, seenBlob, erased),
  pickCandidate: (target, id, automatic) => ipcRenderer.invoke(STAGE_IPC.pickCandidate, target, id, automatic),
  confirmStage: (target, hash, note, pixelization, testMapRevision) => ipcRenderer.invoke(STAGE_IPC.confirm, target, hash, note, pixelization, testMapRevision),
  skipClean: (target) => ipcRenderer.invoke(STAGE_IPC.skipClean, target),
  chooseUpstream: (target, id, choice, pick) => ipcRenderer.invoke(STAGE_IPC.chooseUpstream, target, id, choice, pick),
  addTileVariant: (target, side, hash) => ipcRenderer.invoke(STAGE_IPC.addTileVariant, target, side, hash),
  removeTileVariant: (target, side, cut, hash) => ipcRenderer.invoke(STAGE_IPC.removeTileVariant, target, side, cut, hash),
  previewTilePalette: (target, version, size, additions) => ipcRenderer.invoke(STAGE_IPC.previewTilePalette, target, version, size, additions),
  previewTileTransform: (target, transform, hash) => ipcRenderer.invoke(STAGE_IPC.previewTileTransform, target, transform, hash),
  transformTile: (target, transform, hash) => ipcRenderer.invoke(STAGE_IPC.transformTile, target, transform, hash),
  readPendingTiles: (target) => ipcRenderer.invoke(STAGE_IPC.readPendingTiles, target),
  savePendingTiles: (target, previous, next) => ipcRenderer.invoke(STAGE_IPC.savePendingTiles, target, previous, next),
  readTileWorkspace: (target) => ipcRenderer.invoke(STAGE_IPC.readTileWorkspace, target),
  editTileWorkspace: (target, hash, edit) => ipcRenderer.invoke(STAGE_IPC.editTileWorkspace, target, hash, edit),
  confirmPendingClose: (names, stored) => ipcRenderer.invoke(STAGE_IPC.confirmPendingClose, names, stored),
  readTestMap: (target) => ipcRenderer.invoke(STAGE_IPC.readTestMap, target),
  readTestMapAreaReview: (target) => ipcRenderer.invoke(STAGE_IPC.readTestMapAreaReview, target),
  putTestMapAreaPng: (target, url) => ipcRenderer.invoke(STAGE_IPC.putTestMapAreaPng, target, url),
  readTestMapAreaPngs: (target, refs) => ipcRenderer.invoke(STAGE_IPC.readTestMapAreaPngs, target, refs),
  saveTestMap: (target, map, base) => ipcRenderer.invoke(STAGE_IPC.saveTestMap, target, map, base),
  listTestMapUnderlays: (target) => ipcRenderer.invoke(STAGE_IPC.listTestMapUnderlays, target),
  readEdgeShape: (target) => ipcRenderer.invoke(STAGE_IPC.readEdgeShape, target),
  saveEdgeShape: (target, file, remove, base) => ipcRenderer.invoke(STAGE_IPC.saveEdgeShape, target, file, remove, base),
  readEdgeAsk: (target) => ipcRenderer.invoke(STAGE_IPC.readEdgeAsk, target),
  saveEdgePrep: (target, band, text) => ipcRenderer.invoke(STAGE_IPC.saveEdgePrep, target, band, text),
  askEdge: (target, band, text) => ipcRenderer.invoke(STAGE_IPC.askEdge, target, band, text),
  takeEdgeAppShape: (target) => ipcRenderer.invoke(STAGE_IPC.takeEdgeAppShape, target),
  dropEdgeResult: (target, candidateId) => ipcRenderer.invoke(STAGE_IPC.dropEdgeResult, target, candidateId),
  checkEdgeResult: (target, candidateId) => ipcRenderer.invoke(STAGE_IPC.checkEdgeResult, target, candidateId),
  fixEdgeResult: (target, candidateId, fix) => ipcRenderer.invoke(STAGE_IPC.fixEdgeResult, target, candidateId, fix),
  restoreEdgeResult: (target, back, made) => ipcRenderer.invoke(STAGE_IPC.restoreEdgeResult, target, back, made),
  acceptEdgeResult: (target, candidateId) => ipcRenderer.invoke(STAGE_IPC.acceptEdgeResult, target, candidateId),
  readEdgeReceived: (target) => ipcRenderer.invoke(STAGE_IPC.readEdgeReceived, target),
  readBaseMap: (target) => ipcRenderer.invoke(STAGE_IPC.readBaseMap, target),
  saveBaseMap: (target, map, base) => ipcRenderer.invoke(STAGE_IPC.saveBaseMap, target, map, base),
  importBaseDeco: (target) => ipcRenderer.invoke(STAGE_IPC.importBaseDeco, target),
  layerPictureHistory: (target) => ipcRenderer.invoke(STAGE_IPC.layerPictureHistory, target),
  cancelLayerPictures: (runId) => ipcRenderer.invoke(STAGE_IPC.cancelLayerPictures, runId),
  requestLayerPictures: (target, hash, request) => ipcRenderer.invoke(STAGE_IPC.requestLayerPictures, target, hash, request),
  resizeLayerPicture: (target, hash, layerId, resize) => ipcRenderer.invoke(STAGE_IPC.resizeLayerPicture, target, hash, layerId, resize),
  putLayerImage: (target, hash, layerId, png) => ipcRenderer.invoke(STAGE_IPC.putLayerImage, target, hash, layerId, png),
  stopHoldingItem: (target, hash) => ipcRenderer.invoke(STAGE_IPC.stopHoldingItem, target, hash),
  setFinish: (target, finish, hash) => ipcRenderer.invoke(STAGE_IPC.setFinish, target, finish, hash),
  setTileMotion: (target, hash, motion, reason) => ipcRenderer.invoke(STAGE_IPC.setTileMotion, target, hash, motion, reason),
  takeTileMotionMaterial: (target, hash) => ipcRenderer.invoke(STAGE_IPC.takeTileMotionMaterial, target, hash),
  putTileMotionPattern: (target, hash, png) => ipcRenderer.invoke(STAGE_IPC.putTileMotionPattern, target, hash, png),
  requestTileMotionPattern: (target, hash, prompt) => ipcRenderer.invoke(STAGE_IPC.requestTileMotionPattern, target, hash, prompt),
  readTilesetQuarterSides: (target) => ipcRenderer.invoke(STAGE_IPC.readTilesetQuarterSides, target),
  setTilesetQuarterSides: (target, value) => ipcRenderer.invoke(STAGE_IPC.setTilesetQuarterSides, target, value),
  setTilesetMotion: (target, on) => ipcRenderer.invoke(STAGE_IPC.setTilesetMotion, target, on),
  itemForProp: (target) => ipcRenderer.invoke(STAGE_IPC.itemForProp, target),
  propFromItem: (target, choice) => ipcRenderer.invoke(STAGE_IPC.propFromItem, target, choice),
  effectRoleLayers: (target, choice) => ipcRenderer.invoke(STAGE_IPC.effectRoleLayers, target, choice),
  setPropState: (target, state, picture, seenHash) => ipcRenderer.invoke(STAGE_IPC.setPropState, target, state, picture, seenHash),
  editLayerHistory: (target, action) => ipcRenderer.invoke(STAGE_IPC.editLayerHistory, target, action),
  editUi: (target, action) => ipcRenderer.invoke(STAGE_IPC.editUi, target, action),
  setLayered: (target, seenHash, next, reason) => ipcRenderer.invoke(STAGE_IPC.setLayered, target, seenHash, next, reason),
  undoFinish: (target, hash) => ipcRenderer.invoke(STAGE_IPC.undoFinish, target, hash),
  prepareEffectWorkspace: (target) => ipcRenderer.invoke(STAGE_IPC.prepareEffectWorkspace, target),
  setEffectCutMark: (target, frameId, mark, on, hash) => ipcRenderer.invoke(STAGE_IPC.setEffectCutMark, target, frameId, mark, on, hash),
  turnEffectCut: (target, frameId, hash) => ipcRenderer.invoke(STAGE_IPC.turnEffectCut, target, frameId, hash),
  shrinkEffectCuts: (target, count, hash) => ipcRenderer.invoke(STAGE_IPC.shrinkEffectCuts, target, count, hash),
  setCutDurations: (target, durations, hash) => ipcRenderer.invoke(STAGE_IPC.setCutDurations, target, durations, hash),
  checkSettings: (target) => ipcRenderer.invoke(STAGE_IPC.checkSettings, target),
  setCheckSettings: (target, off) => ipcRenderer.invoke(STAGE_IPC.setCheckSettings, target, off),
  libraryCheckDefaults: (root) => ipcRenderer.invoke(STAGE_IPC.libraryCheckDefaults, root),
  setLibraryCheckDefaults: (root, off) => ipcRenderer.invoke(STAGE_IPC.setLibraryCheckDefaults, root, off),
  onStageChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, stage: StageView): void => listener(stage)
    ipcRenderer.on(STAGE_IPC.changed, handler)
    return () => ipcRenderer.removeListener(STAGE_IPC.changed, handler)
  },
  onStageListChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, target: Parameters<typeof listener>[0]): void => listener(target)
    ipcRenderer.on(STAGE_IPC.listChanged, handler)
    return () => ipcRenderer.removeListener(STAGE_IPC.listChanged, handler)
  }
}

const stageSetupApi: AixelStageSetupApi = {
  listRigConfigurations: (target) => ipcRenderer.invoke(RIG_CONFIGURATIONS_IPC.list, target),
  switchRigConfiguration: (target, change) => ipcRenderer.invoke(RIG_CONFIGURATIONS_IPC.switch, target, change),
  createCharacter: (input) => ipcRenderer.invoke(STAGE_SETUP_IPC.createCharacter, input),
  mannequinReference: (target, enabled) => ipcRenderer.invoke(STAGE_SETUP_IPC.mannequinReference, target, enabled),
  createAsset: (input) => ipcRenderer.invoke(STAGE_SETUP_IPC.createAsset, input),
  designPreview: (root, ref, cut) => ipcRenderer.invoke(STAGE_SETUP_IPC.designPreview, root, ref, cut),
  wallMaterialPattern: (root, ref, wall) => ipcRenderer.invoke(STAGE_SETUP_IPC.wallMaterialPattern, root, ref, wall),
  cancelTileJourney: (root, assetId) => ipcRenderer.invoke(STAGE_SETUP_IPC.cancelTileJourney, root, assetId),
  listAssetOutputs: (root) => ipcRenderer.invoke(STAGE_SETUP_IPC.listAssetOutputs, root),
  listLibraryDesigns: (root) => ipcRenderer.invoke(STAGE_SETUP_IPC.listLibraryDesigns, root),
  libraryDesignPreview: (root, pick) => ipcRenderer.invoke(STAGE_SETUP_IPC.libraryDesignPreview, root, pick),
  remakeWithCurrentProfile: (root, assetId) => ipcRenderer.invoke(STAGE_SETUP_IPC.remakeWithCurrentProfile, root, assetId),
  choosePictureSet: (folder) => ipcRenderer.invoke(STAGE_SETUP_IPC.choosePictureSet, folder),
  droppedPath: (file) => webUtils.getPathForFile(file),
  importPictureSet: (input) => ipcRenderer.invoke(STAGE_SETUP_IPC.importPictureSet, input),
  watchProfiles: (root) => ipcRenderer.send(STAGE_SETUP_IPC.watchProfiles, root),
  onProfilesChanged: (callback) => {
    const listener = (_event: unknown, root: string) => callback(root)
    ipcRenderer.on(STAGE_SETUP_IPC.profilesChanged, listener)
    return () => ipcRenderer.removeListener(STAGE_SETUP_IPC.profilesChanged, listener)
  },
  holderMotion: (...args) => ipcRenderer.invoke(STAGE_SETUP_IPC.holderMotion, ...args),
  prepareItemCanvas: (...args) => ipcRenderer.invoke(STAGE_SETUP_IPC.prepareItemCanvas, ...args),
  gameScene: (root, gameId, change) => ipcRenderer.invoke(STAGE_SETUP_IPC.gameScene, root, gameId, change),
  listProfiles: (root) => ipcRenderer.invoke(STAGE_SETUP_IPC.listProfiles, root),
  getSettings: () => ipcRenderer.invoke(STAGE_SETUP_IPC.settings),
  setSettings: (settings) => ipcRenderer.invoke(STAGE_SETUP_IPC.saveSettings, settings),
  checkPython: () => ipcRenderer.invoke(STAGE_SETUP_IPC.python)
}

contextBridge.exposeInMainWorld('aixelStages', stagesApi)

const designRedrawApi: AixelDesignRedrawApi = {
  read: (target) => ipcRenderer.invoke(DESIGN_REDRAW_IPC.read, target),
  act: (target, action) => ipcRenderer.invoke(DESIGN_REDRAW_IPC.act, target, action)
}
contextBridge.exposeInMainWorld('aixelDesignRedraw', designRedrawApi)
contextBridge.exposeInMainWorld('aixelStageSetup', stageSetupApi)

import { EXPORT_IPC, type AixelExportApi } from '../shared/api'

const exportApi: AixelExportApi = {
  aiRecordGames: () => ipcRenderer.invoke(EXPORT_IPC.aiRecordGames),
  aiAssetRecords: (root, gameId) => ipcRenderer.invoke(EXPORT_IPC.aiAssetRecords, root, gameId),
  saveAiAssetRecords: (rows) => ipcRenderer.invoke(EXPORT_IPC.saveAiAssetRecords, rows),
  colorVariant: (target, action) => ipcRenderer.invoke(EXPORT_IPC.colorVariant, target, action),
  previewMotionGif: (source) => ipcRenderer.invoke(EXPORT_IPC.motionGifPreview, source),
  saveMotionGif: (source, frameIds, scale) => ipcRenderer.invoke(EXPORT_IPC.motionGifSave, source, frameIds, scale),
  savePng: (target, version) => ipcRenderer.invoke(EXPORT_IPC.png, target, version),
  saveWeaponFills: (target, hash, changes) => ipcRenderer.invoke(EXPORT_IPC.saveWeaponFills, target, hash, changes),
  sendToGame: (target, version, gameId, expectedVersions, allowOmittedPriorMotions, expectedParts) => ipcRenderer.invoke(EXPORT_IPC.send, target, version, gameId, expectedVersions, allowOmittedPriorMotions, expectedParts),
  openWorkbench: (target, exportVersion) => ipcRenderer.invoke(EXPORT_IPC.workbench, target, exportVersion),
  characterPaletteFix: (target, action) => ipcRenderer.invoke(EXPORT_IPC.characterPaletteFix, target, action),
  inspectSendParts: (target, version) => ipcRenderer.invoke(EXPORT_IPC.inspectSendParts, target, version),
  inspectCharacterSend: (target) => ipcRenderer.invoke(EXPORT_IPC.inspectCharacterSend, target),
  inspectLayeredProp: (target, version, gameId) => ipcRenderer.invoke(EXPORT_IPC.inspectLayeredProp, target, version, gameId),
  inspectEffects: (root, entries, gameId) => ipcRenderer.invoke(EXPORT_IPC.inspectEffects, root, entries, gameId),
  sendEffectSet: (root, setId, entries, gameId) => ipcRenderer.invoke(EXPORT_IPC.sendEffectSet, root, setId, entries, gameId),
  sendEffect: (root, entry, gameId) => ipcRenderer.invoke(EXPORT_IPC.sendEffect, root, entry, gameId),
  gameInfo: (target) => ipcRenderer.invoke(EXPORT_IPC.info, target),
  openFolder: (target) => ipcRenderer.invoke(EXPORT_IPC.open, target)
}

contextBridge.exposeInMainWorld('aixelExport', exportApi)

import { TRAIL_IPC, type AixelTrailApi } from '../shared/trail'

const trailApi: AixelTrailApi = {
  open: (target) => ipcRenderer.invoke(TRAIL_IPC.open, target),
  act: (target, action) => ipcRenderer.invoke(TRAIL_IPC.act, target, action)
}
contextBridge.exposeInMainWorld('aixelTrail', trailApi)

import { FACE_IPC, type AixelFacesApi } from '../shared/faceApi'

const facesApi: AixelFacesApi = {
  act: (target, action) => ipcRenderer.invoke(FACE_IPC.act, target, action),
  saveGif: (target, ask) => ipcRenderer.invoke(FACE_IPC.gif, target, ask)
}

contextBridge.exposeInMainWorld('aixelFaces', facesApi)

import { MOTIONS_IPC, type AixelMotionsApi } from '../shared/motions'
import type { StageTarget } from '../shared/stages'

const motionsApi: AixelMotionsApi = {
  redoRules: readRuleFile(resolve(__dirname, '../..'), 'motionRedoReason.json', '다시 요청 분류 규칙'),
  planRules: readRuleFile(resolve(__dirname, '../..'), 'motionPlan.json', '동작 계획 규칙'),
  cutLayers: (target, action) => ipcRenderer.invoke(MOTIONS_IPC.cutLayers, target, action),
  editPlan: (target, cuts) => ipcRenderer.invoke(MOTIONS_IPC.editPlan, target, cuts),
  saveStrides: (target, hash, cuts) => ipcRenderer.invoke(MOTIONS_IPC.saveStrides, target, hash, cuts),
  widenPlan: (target, room) => ipcRenderer.invoke(MOTIONS_IPC.widenPlan, target, room),
  actions: (root) => ipcRenderer.invoke(MOTIONS_IPC.actions, root),
  onActionsChanged: (listener) => {
    ipcRenderer.on(MOTIONS_IPC.actionsChanged, listener)
    return () => ipcRenderer.removeListener(MOTIONS_IPC.actionsChanged, listener)
  },
  importSources: (target) => ipcRenderer.invoke(MOTIONS_IPC.importSources, target),
  importPreview: (target, input) => ipcRenderer.invoke(MOTIONS_IPC.importPreview, target, input),
  importFrames: (target, request) => ipcRenderer.invoke(MOTIONS_IPC.importFrames, target, request),
  list: (target) => ipcRenderer.invoke(MOTIONS_IPC.list, target),
  open: (target) => ipcRenderer.invoke(MOTIONS_IPC.open, target),
  rebase: (target) => ipcRenderer.invoke(MOTIONS_IPC.rebase, target),
  keep: (target) => ipcRenderer.invoke(MOTIONS_IPC.keep, target),
  group: target => ipcRenderer.invoke(MOTIONS_IPC.group, target),
  reviewGroup: (target, hash, worker) => ipcRenderer.invoke(MOTIONS_IPC.reviewGroup, target, hash, worker),
  confirmGroup: (target, hash, leaveIssues, reason) => ipcRenderer.invoke(MOTIONS_IPC.confirmGroup, target, hash, leaveIssues, reason),
  fixPalette: (target, hash) => ipcRenderer.invoke(MOTIONS_IPC.fixPalette, target, hash),
  keepCut: (target, id, hash, stamp) => ipcRenderer.invoke(MOTIONS_IPC.keepCut, target, id, hash, stamp),
  confirm: (target, hash, leavePictureIssues, reason) => ipcRenderer.invoke(MOTIONS_IPC.confirm, target, hash, leavePictureIssues, reason),
  pose: (target, action) => ipcRenderer.invoke(MOTIONS_IPC.pose, target, action),
  sketch: (target, action) => ipcRenderer.invoke(MOTIONS_IPC.sketch, target, action),
  buildPastReview: async (target, runId, seenDraftHash, skipCutCleanup, onProgress) => {
    const channel = MOTIONS_IPC.buildPastReviewProgress
    const handler = (_event: Electron.IpcRendererEvent, stage: StageTarget, reviewedRunId: string, phase: string): void => {
      if (reviewedRunId === runId && stage.root === target.root && stage.assetId === target.assetId && stage.stageId === target.stageId) onProgress?.(phase)
    }
    ipcRenderer.on(channel, handler)
    try {
      return await ipcRenderer.invoke(MOTIONS_IPC.buildPastReview, target, runId, seenDraftHash, skipCutCleanup)
    } finally {
      ipcRenderer.removeListener(channel, handler)
    }
  },
  resumePick: (target, name, worker, replan) => ipcRenderer.invoke(MOTIONS_IPC.resumePick, target, name, worker, replan),
  discardDraft: (target) => ipcRenderer.invoke(MOTIONS_IPC.discardDraft, target),
  readRedoDrafts: (target) => ipcRenderer.invoke(MOTIONS_IPC.readRedoDrafts, target),
  saveRedoDraft: (target, key, draft, base, by) => ipcRenderer.invoke(MOTIONS_IPC.saveRedoDraft, target, key, draft, base, by),
  stopPick: (target, name) => ipcRenderer.invoke(MOTIONS_IPC.stopPick, target, name),
  setGoal: (target, goal) => ipcRenderer.invoke(MOTIONS_IPC.setGoal, target, goal),
  heldArm: (target, arm) => ipcRenderer.invoke(MOTIONS_IPC.heldArm, target, arm),
  chooseHand: (target, keep) => ipcRenderer.invoke(MOTIONS_IPC.chooseHand, target, keep)
}

contextBridge.exposeInMainWorld('aixelMotions', motionsApi)

import { SEQUENCE_IPC, type AixelSequenceApi } from '../shared/sequence'

const sequenceApi: AixelSequenceApi = {
  motions: (target, only) => ipcRenderer.invoke(SEQUENCE_IPC.motions, target, only),
  game: (target) => ipcRenderer.invoke(SEQUENCE_IPC.game, target)
}
contextBridge.exposeInMainWorld('aixelSequence', sequenceApi)

import { PAINT_EDITOR_IPC, type AixelPaintEditorApi } from '../shared/paintEditor'

const paintEditorApi: AixelPaintEditorApi = {
  open: (target) => ipcRenderer.invoke(PAINT_EDITOR_IPC.open, target),
  readTiles: (target, hash, refs) => ipcRenderer.invoke(PAINT_EDITOR_IPC.readTiles, target, hash, refs),
  putTiles: (request) => ipcRenderer.invoke(PAINT_EDITOR_IPC.putTiles, request),
  act: (target, action) => ipcRenderer.invoke(PAINT_EDITOR_IPC.act, target, action),
  compare: (target, hash) => ipcRenderer.invoke(PAINT_EDITOR_IPC.compare, target, hash)
}

contextBridge.exposeInMainWorld('aixelPaintEditor', paintEditorApi)

import { EFFECT_EDITOR_IPC, type AixelEffectEditorApi } from '../shared/effects/editor'

const effectEditorApi: AixelEffectEditorApi = {
  open: (target) => ipcRenderer.invoke(EFFECT_EDITOR_IPC.open, target),
  act: (target, action) => ipcRenderer.invoke(EFFECT_EDITOR_IPC.act, target, action),
  version: (target, n) => ipcRenderer.invoke(EFFECT_EDITOR_IPC.version, target, n),
  sample: (target, input) => ipcRenderer.invoke(EFFECT_EDITOR_IPC.sample, target, input),
  checks: (target, input) => ipcRenderer.invoke(EFFECT_EDITOR_IPC.checks, target, input),
  touchPreview: (target, hash) => ipcRenderer.invoke(EFFECT_EDITOR_IPC.touchPreview, target, hash),
  touchReference: (target, input) => ipcRenderer.invoke(EFFECT_EDITOR_IPC.touchReference, target, input)
}
contextBridge.exposeInMainWorld('aixelEffectEditor', effectEditorApi)

import { SCENE_IPC, type AixelSceneApi } from '../shared/sceneEditor'

const sceneApi: AixelSceneApi = {
  open: (target) => ipcRenderer.invoke(SCENE_IPC.open, target),
  model: (target, hash) => ipcRenderer.invoke(SCENE_IPC.model, target, hash),
  act: (target, action) => ipcRenderer.invoke(SCENE_IPC.act, target, action),
  chooseGlb: () => ipcRenderer.invoke(SCENE_IPC.chooseGlb),
  replaceModel: (target, file, hash) => ipcRenderer.invoke(SCENE_IPC.replaceModel, target, file, hash),
  importGlb: (input) => ipcRenderer.invoke(SCENE_IPC.importGlb, input),
  previewState: (target) => ipcRenderer.invoke(SCENE_IPC.previewState, target),
  // M9-tools registers this channel; until it does, the screen shows the refusal as the preview's failure.
  preview: async (target, hash) => {
    try {
      return await ipcRenderer.invoke(SCENE_IPC.preview, target, hash)
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      return { ok: false, error: text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
    }
  },
  renderSet: (target, version) => ipcRenderer.invoke(SCENE_IPC.renderSet, target, version),
  renderInputs: (target) => ipcRenderer.invoke(SCENE_IPC.renderInputs, target)
}

contextBridge.exposeInMainWorld('aixelScene', sceneApi)

import { MANNEQUIN_IPC, type AixelMannequinApi } from '../shared/mannequinEditor'

const mannequinApi: AixelMannequinApi = {
  open: (target) => ipcRenderer.invoke(MANNEQUIN_IPC.open, target),
  act: (target, action) => ipcRenderer.invoke(MANNEQUIN_IPC.act, target, action),
  savePng: (target, request) => ipcRenderer.invoke(MANNEQUIN_IPC.savePng, target, request)
}

contextBridge.exposeInMainWorld('aixelMannequin', mannequinApi)

import { MANNEQUIN_LIBRARY_IPC, type AixelMannequinLibraryApi } from '../shared/mannequinLibrary'

const mannequinLibraryApi: AixelMannequinLibraryApi = {
  list: (root, withRemoval) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.list, root, withRemoval),
  startMotion: (root, defaultId, viewpoint) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.startMotion, root, defaultId, viewpoint),
  setViewpoints: (root, id, viewpoints) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.setViewpoints, root, id, viewpoints),
  startPoseSet: (root, plan) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.startPoseSet, root, plan),
  startBasic: (root, plan, id, viewpoint) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.startBasic, root, plan, id, viewpoint),
  copyMotion: (root, id, name) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.copyMotion, root, id, name),
  remove: (root, kind, id) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.remove, root, kind, id),
  open: (root, kind, id) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.open, root, kind, id),
  act: (root, kind, id, action) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.act, root, kind, id, action),
  previews: (root) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.previews, root),
  saveSheet: (root, id, request) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.saveSheet, root, id, request),
  bodies: (root) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.bodies, root),
  startBody: (root, source, label) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.startBody, root, source, label),
  openBody: (root, id) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.openBody, root, id),
  bodySketchSource: (root, id) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.bodySketchSource, root, id),
  actBody: (root, id, action) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.actBody, root, id, action),
  useBody: (root, id) => ipcRenderer.invoke(MANNEQUIN_LIBRARY_IPC.useBody, root, id)
}

contextBridge.exposeInMainWorld('aixelMannequinLibrary', mannequinLibraryApi)
import { CLEANUP_IPC, type AixelCleanupApi } from '../shared/cleanup'

const cleanupApi: AixelCleanupApi = {
  preview: (root, olderThanDays) => ipcRenderer.invoke(CLEANUP_IPC.preview, root, olderThanDays),
  apply: (request) => ipcRenderer.invoke(CLEANUP_IPC.apply, request)
}

contextBridge.exposeInMainWorld('aixelCleanup', cleanupApi)

import { PALETTE_IPC, type AixelPalettesApi } from '../shared/palettes'

const palettesApi: AixelPalettesApi = {
  picture: (root, assetId) => ipcRenderer.invoke(PALETTE_IPC.picture, root, assetId),
  list: (root) => ipcRenderer.invoke(PALETTE_IPC.list, root),
  read: (root, paletteId, version) => ipcRenderer.invoke(PALETTE_IPC.read, root, paletteId, version),
  usage: (root, paletteId) => ipcRenderer.invoke(PALETTE_IPC.usage, root, paletteId),
  create: (root, name, source) => ipcRenderer.invoke(PALETTE_IPC.create, root, name, source),
  importFile: (root) => ipcRenderer.invoke(PALETTE_IPC.importFile, root),
  previewSave: (root, paletteId, edit) => ipcRenderer.invoke(PALETTE_IPC.previewSave, root, paletteId, edit),
  save: (root, paletteId, edit) => ipcRenderer.invoke(PALETTE_IPC.save, root, paletteId, edit),
  exportGpl: (root, paletteId) => ipcRenderer.invoke(PALETTE_IPC.exportGpl, root, paletteId),
  remove: (root, paletteId) => ipcRenderer.invoke(PALETTE_IPC.remove, root, paletteId)
}

contextBridge.exposeInMainWorld('aixelPalettes', palettesApi)

import { STYLE_IPC, type AixelStylesApi, type DesignJob, type PixelizationDisplay } from '../shared/styles'

const stylesApi: AixelStylesApi = {
  list: (...args) => ipcRenderer.invoke(STYLE_IPC.list, ...args),
  read: (...args) => ipcRenderer.invoke(STYLE_IPC.read, ...args),
  usage: (...args) => ipcRenderer.invoke(STYLE_IPC.usage, ...args),
  save: (...args) => ipcRenderer.invoke(STYLE_IPC.save, ...args),
  duplicate: (...args) => ipcRenderer.invoke(STYLE_IPC.duplicate, ...args),
  remove: (...args) => ipcRenderer.invoke(STYLE_IPC.remove, ...args),
  createDraft: (...args) => ipcRenderer.invoke(STYLE_IPC.createDraft, ...args),
  listDrafts: (...args) => ipcRenderer.invoke(STYLE_IPC.listDrafts, ...args),
  saveDraft: (...args) => ipcRenderer.invoke(STYLE_IPC.saveDraft, ...args),
  publishDraft: (...args) => ipcRenderer.invoke(STYLE_IPC.publishDraft, ...args),
  discardDraft: (...args) => ipcRenderer.invoke(STYLE_IPC.discardDraft, ...args),
  tests: (...args) => ipcRenderer.invoke(STYLE_IPC.tests, ...args),
  removeTest: (...args) => ipcRenderer.invoke(STYLE_IPC.removeTest, ...args),
  readImage: (...args) => ipcRenderer.invoke(STYLE_IPC.readImage, ...args),
  pickImages: (...args) => ipcRenderer.invoke(STYLE_IPC.pickImages, ...args),
  pasteImage: (...args) => ipcRenderer.invoke(STYLE_IPC.pasteImage, ...args),
  assetImages: (...args) => ipcRenderer.invoke(STYLE_IPC.assetImages, ...args),
  copyAssetImage: (...args) => ipcRenderer.invoke(STYLE_IPC.copyAssetImage, ...args),
  gameStyle: (...args) => ipcRenderer.invoke(STYLE_IPC.gameStyle, ...args),
  infer: (...args) => ipcRenderer.invoke(STYLE_IPC.infer, ...args),
  cancelInfer: (...args) => ipcRenderer.invoke(STYLE_IPC.cancelInfer, ...args),
  test: (...args) => ipcRenderer.invoke(STYLE_IPC.test, ...args),
  suggestFeatures: (...args) => ipcRenderer.invoke(STYLE_IPC.suggestFeatures, ...args),
  redraw: (...args) => ipcRenderer.invoke(STYLE_IPC.redraw, ...args),
  cancelRedraw: (...args) => ipcRenderer.invoke(STYLE_IPC.cancelRedraw, ...args),
  designJobs: () => ipcRenderer.invoke(STYLE_IPC.designJobs),
  onDesignJobs(listener) {
    const handler = (_event: Electron.IpcRendererEvent, jobs: DesignJob[]): void => listener(jobs)
    ipcRenderer.on(STYLE_IPC.onDesignJobs, handler)
    return () => ipcRenderer.removeListener(STYLE_IPC.onDesignJobs, handler)
  },
  async pixelize(input, progress) {
    const handler = (_event: Electron.IpcRendererEvent, runId: string, display: PixelizationDisplay) => {
      if (runId === input.runId) progress?.(display)
    }
    ipcRenderer.on(STYLE_IPC.pixelizeProgress, handler)
    try {
      return await ipcRenderer.invoke(STYLE_IPC.pixelize, input)
    } finally {
      ipcRenderer.removeListener(STYLE_IPC.pixelizeProgress, handler)
    }
  },
  cancelPixelize: (...args) => ipcRenderer.invoke(STYLE_IPC.cancelPixelize, ...args),
}

contextBridge.exposeInMainWorld('aixelStyles', stylesApi)

import { OPTION_LAB_IPC, type AixelOptionLabApi } from '../shared/optionLab'

const optionLabApi: AixelOptionLabApi = {
  request: (...args) => ipcRenderer.invoke(OPTION_LAB_IPC.request, ...args),
  pixels: (...args) => ipcRenderer.invoke(OPTION_LAB_IPC.pixels, ...args),
  kind: (...args) => ipcRenderer.invoke(OPTION_LAB_IPC.kind, ...args),
  pose: (...args) => ipcRenderer.invoke(OPTION_LAB_IPC.pose, ...args)
}
contextBridge.exposeInMainWorld('aixelOptionLab', optionLabApi)

import { EFFECT_SETS_IPC, type AixelEffectSetsApi } from '../shared/effectSets'
import { START_SHAPES_IPC, type AixelStartShapesApi } from '../shared/startShapes'
import { PROP_TEMPLATES_IPC, type AixelPropTemplatesApi } from '../shared/propTemplates'
import { EFFECT_TEMPLATES_IPC, type AixelEffectTemplatesApi } from '../shared/effectLayerTemplates'
import { VALUE_CANDIDATES_IPC, type AixelValueCandidatesApi, type ValueRequestRunView } from '../shared/valueCandidates'
import { isValueRequestTarget } from '../shared/runs'

const effectSetsApi: AixelEffectSetsApi = {
  list: (root) => ipcRenderer.invoke(EFFECT_SETS_IPC.list, root),
  read: (root, setId) => ipcRenderer.invoke(EFFECT_SETS_IPC.read, root, setId),
  create: (root, input) => ipcRenderer.invoke(EFFECT_SETS_IPC.create, root, input),
  setPhase: (root, setId, phase, assetId) => ipcRenderer.invoke(EFFECT_SETS_IPC.setPhase, root, setId, phase, assetId),
  upgrade: (root, setId, phase) => ipcRenderer.invoke(EFFECT_SETS_IPC.upgrade, root, setId, phase),
  setTravelPath: (root, setId, path) => ipcRenderer.invoke(EFFECT_SETS_IPC.setTravelPath, root, setId, path),
  savePreview: (root, setId, preview) => ipcRenderer.invoke(EFFECT_SETS_IPC.savePreview, root, setId, preview),
  saveVersion: (root, setId) => ipcRenderer.invoke(EFFECT_SETS_IPC.saveVersion, root, setId),
  undo: (root, setId) => ipcRenderer.invoke(EFFECT_SETS_IPC.undo, root, setId),
  redo: (root, setId) => ipcRenderer.invoke(EFFECT_SETS_IPC.redo, root, setId),
  newPhaseEffect: (root, setId, phase, startShapeId) => ipcRenderer.invoke(EFFECT_SETS_IPC.newPhaseEffect, root, setId, phase, startShapeId),
  choices: (root) => ipcRenderer.invoke(EFFECT_SETS_IPC.choices, root),
  phaseEffect: (root, assetId, version) => ipcRenderer.invoke(EFFECT_SETS_IPC.phaseEffect, root, assetId, version),
  makeVariant: (root, setId, input) => ipcRenderer.invoke(EFFECT_SETS_IPC.makeVariant, root, setId, input),
  makeEffectVariant: (root, assetId, input) => ipcRenderer.invoke(EFFECT_SETS_IPC.makeEffectVariant, root, assetId, input)
}

contextBridge.exposeInMainWorld('aixelEffectSets', effectSetsApi)

const startShapesApi: AixelStartShapesApi = {
  list: (root) => ipcRenderer.invoke(START_SHAPES_IPC.list, root),
  saveFrom: (root, input) => ipcRenderer.invoke(START_SHAPES_IPC.saveFrom, root, input),
  rename: (root, id, name) => ipcRenderer.invoke(START_SHAPES_IPC.rename, root, id, name),
  move: (root, id, by) => ipcRenderer.invoke(START_SHAPES_IPC.move, root, id, by),
  duplicate: (root, id) => ipcRenderer.invoke(START_SHAPES_IPC.duplicate, root, id),
  remove: (root, id) => ipcRenderer.invoke(START_SHAPES_IPC.remove, root, id)
}

contextBridge.exposeInMainWorld('aixelStartShapes', startShapesApi)

const propTemplatesApi: AixelPropTemplatesApi = {
  list: (root) => ipcRenderer.invoke(PROP_TEMPLATES_IPC.list, root),
  saveFrom: (root, input) => ipcRenderer.invoke(PROP_TEMPLATES_IPC.saveFrom, root, input),
  rename: (root, id, name) => ipcRenderer.invoke(PROP_TEMPLATES_IPC.rename, root, id, name),
  move: (root, id, by) => ipcRenderer.invoke(PROP_TEMPLATES_IPC.move, root, id, by),
  remove: (root, id) => ipcRenderer.invoke(PROP_TEMPLATES_IPC.remove, root, id),
  restoreDefaults: (root) => ipcRenderer.invoke(PROP_TEMPLATES_IPC.restoreDefaults, root)
}

contextBridge.exposeInMainWorld('aixelPropTemplates', propTemplatesApi)

const effectTemplatesApi: AixelEffectTemplatesApi = {
  list: (root) => ipcRenderer.invoke(EFFECT_TEMPLATES_IPC.list, root),
  saveFrom: (root, input) => ipcRenderer.invoke(EFFECT_TEMPLATES_IPC.saveFrom, root, input),
  rename: (root, id, name) => ipcRenderer.invoke(EFFECT_TEMPLATES_IPC.rename, root, id, name),
  move: (root, id, by) => ipcRenderer.invoke(EFFECT_TEMPLATES_IPC.move, root, id, by),
  remove: (root, id) => ipcRenderer.invoke(EFFECT_TEMPLATES_IPC.remove, root, id)
}

contextBridge.exposeInMainWorld('aixelEffectTemplates', effectTemplatesApi)

const valueCandidatesApi: AixelValueCandidatesApi = {
  start: (request) => ipcRenderer.invoke(VALUE_CANDIDATES_IPC.start, request),
  rerun: (request) => ipcRenderer.invoke(VALUE_CANDIDATES_IPC.rerun, request),
  cancel: (runId) => ipcRenderer.invoke(RUN_IPC.cancel, runId),
  latest: (root, assetId) => ipcRenderer.invoke(VALUE_CANDIDATES_IPC.latest, root, assetId),
  onRunChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, run: AnyRunView): void => {
      if (isValueRequestTarget(run.target)) listener(run as ValueRequestRunView)
    }
    ipcRenderer.on(RUN_IPC.changed, handler)
    return () => ipcRenderer.removeListener(RUN_IPC.changed, handler)
  }
}

contextBridge.exposeInMainWorld('aixelValueCandidates', valueCandidatesApi)
import { EFFECT_STAGE_IPC, type AixelEffectStageApi } from '../shared/effectStage'

const effectStageApi: AixelEffectStageApi = {
  readPreview: (root, assetId) => ipcRenderer.invoke(EFFECT_STAGE_IPC.readPreview, root, assetId),
  savePreview: (root, assetId, preview) => ipcRenderer.invoke(EFFECT_STAGE_IPC.savePreview, root, assetId, preview),
  scene: (root, assetId) => ipcRenderer.invoke(EFFECT_STAGE_IPC.scene, root, assetId),
  motion: (root, assetId, stageId) => ipcRenderer.invoke(EFFECT_STAGE_IPC.motion, root, assetId, stageId)
}

contextBridge.exposeInMainWorld('aixelEffectStage', effectStageApi)

import { EFFECT_PATH_IPC, type AixelEffectPathApi } from '../shared/effectPaths'

const effectPathApi: AixelEffectPathApi = {
  list: (root) => ipcRenderer.invoke(EFFECT_PATH_IPC.list, root),
  get: (root, ref) => ipcRenderer.invoke(EFFECT_PATH_IPC.get, root, ref),
  revisions: (root, pathId) => ipcRenderer.invoke(EFFECT_PATH_IPC.revisions, root, pathId),
  save: (root, base, draft) => ipcRenderer.invoke(EFFECT_PATH_IPC.save, root, base, draft),
  remove: (root, ref) => ipcRenderer.invoke(EFFECT_PATH_IPC.remove, root, ref),
  tipTrack: (root, assetId, motion, facing, startCut) => ipcRenderer.invoke(EFFECT_PATH_IPC.tipTrack, root, assetId, motion, facing, startCut),
  attach: (root, ref, target) => ipcRenderer.invoke(EFFECT_PATH_IPC.attach, root, ref, target)
}

contextBridge.exposeInMainWorld('aixelEffectPath', effectPathApi)

import { OPEN_IPC, type AixelOpenApi } from '../shared/openRequest'

const openApi: AixelOpenApi = {
  takeOpenRequest: () => ipcRenderer.invoke(OPEN_IPC.take),
  useLibrary: (root) => ipcRenderer.invoke(OPEN_IPC.useLibrary, root),
  onOpenRequest: (listener) => {
    const handler = (): void => listener()
    ipcRenderer.on(OPEN_IPC.waiting, handler)
    return () => ipcRenderer.removeListener(OPEN_IPC.waiting, handler)
  }
}

contextBridge.exposeInMainWorld('aixelOpen', openApi)

import { ERROR_IPC, type AixelErrorsApi } from '../shared/errors'

const errorsApi: AixelErrorsApi = {
  list: (root) => ipcRenderer.invoke(ERROR_IPC.list, root),
  group: (root, key) => ipcRenderer.invoke(ERROR_IPC.group, root, key),
  detail: (root, id) => ipcRenderer.invoke(ERROR_IPC.detail, root, id),
  crop: (root, id) => ipcRenderer.invoke(ERROR_IPC.crop, root, id),
  acknowledge: (root, ids) => ipcRenderer.invoke(ERROR_IPC.acknowledge, root, ids),
  retry: (root, id) => ipcRenderer.invoke(ERROR_IPC.retry, root, id),
  onChanged: (listener) => {
    const handler = (): void => listener()
    ipcRenderer.on(ERROR_IPC.changed, handler)
    return () => ipcRenderer.removeListener(ERROR_IPC.changed, handler)
  }
}

contextBridge.exposeInMainWorld('aixelErrors', errorsApi)
