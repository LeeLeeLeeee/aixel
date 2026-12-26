import { writeFile } from 'node:fs/promises'
import { dialog, ipcMain } from 'electron'
import type { EditorTarget } from '../shared/editor'
import { bodyPlanFor } from '../shared/bodyPlan'
import { characterViewpoint, defaultView, MANNEQUIN_STAGE, poseValueProblem } from '../shared/mannequin'
import { MANNEQUIN_IPC, type MannequinEditorAction, type MannequinEditorView, type MannequinPngRequest } from '../shared/mannequinEditor'
import { openAsset } from '../core/asset'
import { openLibrary, readCharacterElevation } from '../core/library'
import type { PixelDocument } from '../core/methods/pixel/document'
import { mannequinCheckLabel, drawPoseEdits, guidePng, mannequinChanges, mannequinChecks, mannequinLayer, modelEditReason } from '../core/methods/pixel/mannequin'
import { encodePng } from '../core/png'
import { documentHash, StageStore } from '../core/stage'
import { body, pngUrl } from '../core/stages/pictures'
import { referenceHead } from '../core/stages/referenceHead'
import { modelChin } from '../core/stages/poseSheet'
import { directionDefaults, TOUCH } from '../core/stages/character'
import { notifyStageChanged } from './stages'
import { copyPlanForCharacter, planView, setPartCurl, takeNewerPlan } from '../core/bodyPlanCharacter'


async function store(target: EditorTarget): Promise<StageStore<PixelDocument>> {
  if (target.stageId !== MANNEQUIN_STAGE) throw new Error('모형 편집기는 모형 단계에서 엽니다.')
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  if (asset.meta.method !== 'pixel' || !asset.meta.mannequin) throw new Error('모형 단계가 있는 픽셀 캐릭터를 열어 주세요.')
  const stage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  if (!(await stage.hasDraft())) throw new Error('모형 작업본이 아직 없습니다. 손질을 확정한 뒤 단계 화면에서 모형을 열어 주세요.')
  return stage
}

async function draftModel(stage: StageStore<PixelDocument>, hash?: string) {
  const draft = await stage.readDraft()
  const doc = draft.document
  if (hash !== undefined && documentHash(doc) !== hash) throw new Error('그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.')
  const found = mannequinLayer(doc)
  if (!found) throw new Error('이 작업본에는 모형이 없습니다.')
  return { draft, doc, fit: found.layer.mannequin }
}

async function view(stage: StageStore<PixelDocument>): Promise<MannequinEditorView> {
  const { draft, doc, fit } = await draftModel(stage)
  const picture = await body(stage.asset, doc)
  const undoId = draft.history.done.at(-1) ?? null
  const last = undoId ? await stage.readEdit(undoId) : null
  const gameId = stage.asset.meta.profile?.gameId
  // M12c: a quarter or top-down game picks the height angle on the 모형 before the character has its direction set.
  const point = characterViewpoint(await directionDefaults(stage.asset), stage.asset.meta)
  const directionSet = stage.asset.meta.directionSet ?? (point.singleOnly ? null : point.camera)
  const source = draft.origin?.inputs.find(({ stageId }) => stageId === TOUCH)
  const reference = source && await referenceHead(stage.asset, source, picture)
  const chin = reference && reference.part ? { ...reference.part.box, row: reference.part.box.bottom - 1 } : modelChin(fit, picture)
  return {
    ...(chin && { chin }),
    name: stage.asset.meta.name, fit, canvas: { width: picture.width, height: picture.height },
    picture: pngUrl(encodePng(picture)),
    checks: mannequinChecks(fit, picture).map(({ id, level, ok, text }) => ({ id, label: mannequinCheckLabel(id, fit), level: level === 'block' ? 'block' : 'notice', ok, text })),
    hash: documentHash(doc), version: (await stage.listVersions()).at(-1) ?? null,
    undoId, redoId: draft.history.undone.at(-1) ?? null,
    lastEdit: last && { reason: modelEditReason(fit, last), author: last.author },
    directionSet,
    partRig: !!stage.asset.meta.partRig,
    defaultElevation: (gameId && point.camera !== 'side' ? await readCharacterElevation(stage.asset.lib, gameId) : null) ?? defaultView(directionSet ?? point.camera, point.base).elevation,
    plan: await planView(stage.asset, fit)
  }
}

async function act(target: EditorTarget, action: MannequinEditorAction): Promise<MannequinEditorView> {
  const stage = await store(target)
  let note: string | undefined
  switch (action.type) {
    case 'edit': {
      const { doc } = await draftModel(stage, action.hash)
      await stage.applyEdit({ author: 'human', reason: action.reason, baseHash: action.hash, changes: mannequinChanges(doc, action.edits) })
      break
    }
    case 'undo': {
      const { author } = await stage.readEdit(action.id)
      await stage.undoEdit({ id: action.id, baseHash: action.hash, author })
      break
    }
    case 'redo': await stage.redo({ id: action.id, baseHash: action.hash }); break
    case 'takePlan': await takeNewerPlan(stage, action.hash); break
    case 'copyPlan': await copyPlanForCharacter(stage, action.hash); break
    case 'curl': note = await setPartCurl(stage, action.hash, action.part, action.on); break
    case 'drawPose': {
      const { doc, fit } = await draftModel(stage, action.hash)
      const edits = drawPoseEdits(fit, await body(stage.asset, doc))
      if (edits.length) await stage.applyEdit({ author: 'human', reason: '그리기 자세에서 다시', baseHash: action.hash, changes: mannequinChanges(doc, edits) })
      break
    }
  }
  notifyStageChanged(target)
  return { ...await view(stage), ...(note && { note }) }
}

async function savePng(target: EditorTarget, request: MannequinPngRequest): Promise<string | null> {
  const stage = await store(target)
  const { doc, fit } = await draftModel(stage, request.hash)
  const template = bodyPlanFor(fit)
  for (const [key, value] of Object.entries(request.pose)) {
    const problem = poseValueProblem(template, key, value)
    if (problem) throw new Error(problem)
  }
  if (request.zoom !== 1 && request.zoom !== 4) throw new Error('배율은 1배나 4배입니다.')
  const picture = await body(stage.asset, doc)
  const png = guidePng(fit, request.pose, picture.width, picture.height, { joints: true, zoom: request.zoom, ...(request.overPicture ? { under: picture } : {}) })
  const name = `${stage.asset.meta.name}-모형${request.overPicture ? '-04겹침' : ''}-${request.zoom}x.png`
  const chosen = await dialog.showSaveDialog({ defaultPath: name, filters: [{ name: 'PNG', extensions: ['png'] }] })
  if (chosen.canceled || !chosen.filePath) return null
  await writeFile(chosen.filePath, png)
  return chosen.filePath
}

async function reply<T>(operation: () => Promise<T>) {
  try {
    return { ok: true as const, value: await operation() }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
  }
}

export function registerMannequinEditorIpc(): void {
  ipcMain.handle(MANNEQUIN_IPC.open, (_event, target: EditorTarget) => reply(async () => view(await store(target))))
  ipcMain.handle(MANNEQUIN_IPC.act, (_event, target: EditorTarget, action: MannequinEditorAction) => reply(() => act(target, action)))
  ipcMain.handle(MANNEQUIN_IPC.savePng, (_event, target: EditorTarget, request: MannequinPngRequest) => reply(() => savePng(target, request)))
}
