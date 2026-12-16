import { handleErrorIpc } from './errorJournal'
import { dialog, ipcMain } from 'electron'
import { SCENE_METHOD, SCENE_STAGES, type SceneDocument } from '../shared/scene'
import type { EditorTarget } from '../shared/editor'
import { SCENE_EDITOR_STAGES, SCENE_IPC, SCENE_STAGE_FIELDS, type SceneEditorAction, type SceneEditorView, type SceneImportInput, type SceneSetView } from '../shared/sceneEditor'
import { openAsset } from '../core/asset'
import { openLibrary } from '../core/library'
import { checkSceneDocument } from '../core/methods/scene/checks'
import { importScene, inspectSceneModel, replaceSceneModel } from '../core/methods/scene/import'
import { sceneFieldChange } from '../core/methods/scene/changes'
import { sceneSettingsHash } from '../core/methods/scene/document'
import { readScenePreview } from '../core/methods/scene/preview'
import { documentHash, StageStore } from '../core/stage'
import { pngUrl } from '../core/stages/pictures'
import { notifyStageChanged } from './stages'

async function store(target: EditorTarget): Promise<StageStore<SceneDocument>> {
  if (!target.stageId || !SCENE_EDITOR_STAGES.includes(target.stageId)) throw new Error('3D 편집기는 모델, 재질, 조명과 카메라에서 엽니다.')
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  if (asset.meta.method !== SCENE_METHOD) throw new Error('3D 에셋의 작업본을 열어 주세요.')
  const stage = new StageStore<SceneDocument>(asset, target.stageId)
  if (!(await stage.hasDraft())) throw new Error('이 단계의 작업본이 아직 없습니다. 단계 화면에서 작업을 시작해 주세요.')
  return stage
}

async function view(stage: StageStore<SceneDocument>): Promise<SceneEditorView> {
  const draft = await stage.readDraft()
  const doc = draft.document
  const ctx = { blobs: stage.asset.blobs, stage: { asset: stage.asset, id: stage.stageId } }
  const undoId = draft.history.done.at(-1) ?? null
  const last = undoId ? await stage.readEdit(undoId) : null
  let model: SceneEditorView['model'] = null
  let modelProblem: string | null = null
  try {
    const info = await inspectSceneModel(doc, stage.asset.blobs)
    model = { scenes: info.scenes, materials: info.materials, clips: info.clips }
  } catch (error) {
    modelProblem = error instanceof Error ? error.message : String(error)
  }
  return {
    name: stage.asset.meta.name, document: doc, hash: documentHash(doc),
    version: (await stage.listVersions()).at(-1) ?? null,
    undoId, redoId: draft.history.undone.at(-1) ?? null,
    lastEdit: last && { reason: last.reason, author: last.author },
    checks: await checkSceneDocument(doc, ctx),
    model, modelProblem, settingsHash: sceneSettingsHash(doc)
  }
}

async function act(target: EditorTarget, action: SceneEditorAction): Promise<SceneEditorView> {
  const stage = await store(target)
  switch (action.type) {
    case 'edit': {
      if (!SCENE_STAGE_FIELDS[stage.stageId]?.includes(action.field)) throw new Error('이 단계에서 고칠 수 없는 장면 값입니다.')
      const { document } = await stage.readDraft()
      if (documentHash(document) !== action.hash) throw new Error('그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.')
      await stage.applyEdit({ author: 'human', reason: action.reason, baseHash: action.hash, changes: [sceneFieldChange(document, action.field, action.after)] })
      break
    }
    case 'undo': {
      const { author } = await stage.readEdit(action.id)
      await stage.undoEdit({ id: action.id, baseHash: action.hash, author })
      break
    }
    case 'redo': await stage.redo({ id: action.id, baseHash: action.hash }); break
  }
  notifyStageChanged(target)
  return view(stage)
}

/** 04 and 05 hold the render script's sets; the stage screen only reads them. */
async function renderStage(target: EditorTarget): Promise<StageStore<SceneDocument>> {
  if (target.stageId !== SCENE_STAGES.render && target.stageId !== SCENE_STAGES.motion) throw new Error('렌더 세트는 렌더와 동작에 있습니다.')
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  if (asset.meta.method !== SCENE_METHOD) throw new Error('3D 에셋이 아닙니다.')
  return new StageStore<SceneDocument>(asset, target.stageId)
}

async function renderSet(target: EditorTarget, version: number | null): Promise<SceneSetView | null> {
  const stage = await renderStage(target)
  if (version === null && !(await stage.hasDraft())) return null
  const doc = version === null ? (await stage.readDraft()).document : (await stage.readVersion(version)).document
  if (!doc.render) return null
  const { pictureSet: set, takeId } = doc.render
  const checks = await checkSceneDocument(doc, { blobs: stage.asset.blobs, stage: { asset: stage.asset, id: stage.stageId } })
  return {
    takeId, canvas: set.canvas, anchor: set.anchor, baseDirection: set.baseDirection, loop: set.loop,
    directions: await Promise.all(set.directions.map(async ({ id, frames }) => ({
      // A PNG that cannot be read leaves its cut empty with the reason; the other cuts still play.
      id, frames: await Promise.all(frames.map(async ({ blob, durationMs, takenAtMs }) => {
        const read = await stage.asset.blobs.get(blob).then((bytes) => ({ png: pngUrl(bytes), problem: null }),
          (error: unknown) => ({ png: null, problem: `이 컷의 PNG를 읽지 못했습니다. ${error instanceof Error ? error.message : String(error)}` }))
        return { ...read, durationMs, takenAtMs }
      }))
    }))),
    cutChecks: Object.fromEntries(checks.flatMap(({ id, cut }) => cut ? [[id, cut]] : []))
  }
}

async function reply<T>(operation: () => Promise<T>) {
  try {
    return { ok: true as const, value: await operation() }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
  }
}

export function registerSceneEditorIpc(): void {
  handleErrorIpc(SCENE_IPC.open, '장면 불러오기', 'read-failed', (_event, target: EditorTarget) => reply(async () => view(await store(target))))
  handleErrorIpc(SCENE_IPC.model, '장면 불러오기', 'read-failed', (_event, target: EditorTarget, hash: string) => reply(async () => {
    const stage = await store(target)
    const { document } = await stage.readDraft()
    if (documentHash(document) !== hash) throw new Error('그사이 작업본이 바뀌었습니다. 다시 읽어 주세요.')
    return stage.asset.blobs.get(document.model.blob)
  }))
  handleErrorIpc(SCENE_IPC.act, '장면 저장', 'ipc-rejected', (_event, target: EditorTarget, action: SceneEditorAction) => reply(() => act(target, action)))
  ipcMain.handle(SCENE_IPC.previewState, (_event, target: EditorTarget) => reply(async () => {
    if (!target.stageId || !SCENE_EDITOR_STAGES.includes(target.stageId)) throw new Error('미리보기는 디자인, 픽셀, 정리 단계에서 그립니다.')
    const asset = await openAsset(await openLibrary(target.root), target.assetId)
    if (asset.meta.method !== SCENE_METHOD) throw new Error('3D 에셋이 아닙니다.')
    const stage = new StageStore<SceneDocument>(asset, target.stageId)
    const doc = await stage.hasDraft() ? (await stage.readDraft()).document : (await stage.latestVersion())?.document
    return doc ? { settingsHash: sceneSettingsHash(doc), stored: (await readScenePreview(doc, asset.blobs)) !== null } : null
  }))
  ipcMain.handle(SCENE_IPC.chooseGlb, async () => {
    const selected = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'GLB', extensions: ['glb'] }] })
    return selected.filePaths[0] ?? null
  })
  handleErrorIpc(SCENE_IPC.replaceModel, '장면 저장', 'ipc-rejected', (_event, target: EditorTarget, file: string, hash: string) => reply(async () => {
    if (target.stageId !== SCENE_STAGES.model) throw new Error('GLB는 모델에서 바꿉니다.')
    const stage = await store(target)
    const { removedMaterials, removedTakes } = await replaceSceneModel(stage.asset, { file, baseHash: hash })
    notifyStageChanged(target)
    return { view: await view(stage), removedMaterials, removedTakes }
  }))
  ipcMain.handle(SCENE_IPC.renderSet, (_event, target: EditorTarget, version: number | null) => reply(() => renderSet(target, version)))
  ipcMain.handle(SCENE_IPC.renderInputs, (_event, target: EditorTarget) => reply(async () => {
    const stage = await renderStage(target)
    const camera = new StageStore<SceneDocument>(stage.asset, SCENE_STAGES.camera)
    return Promise.all((await camera.listVersions()).map(async (n) => {
      const version = await camera.readVersion(n)
      const clips = await inspectSceneModel(version.document, stage.asset.blobs).then(({ clips }) => clips.map(({ name }) => ({ name })), () => [])
      return { version: n, hash: version.documentHash, takes: version.document.takes, clips }
    }))
  }))
  handleErrorIpc(SCENE_IPC.importGlb, '장면 저장', 'ipc-rejected', (_event, input: SceneImportInput) => reply(async () => {
    const asset = await importScene(await openLibrary(input.root), {
      file: input.file, name: input.name, ...(input.profileId ? { profileId: input.profileId } : {}),
      ...(input.view ? { view: input.view } : {}), ...(input.eightDirections ? { eightDirections: true } : {}),
      ...(input.baseDirection ? { baseDirection: input.baseDirection } : {})
    })
    return { assetId: asset.meta.assetId }
  }))
}
