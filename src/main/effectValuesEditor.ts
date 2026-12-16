import { handleErrorIpc } from './errorJournal'
import { ipcMain } from 'electron'
import { openAsset } from '../core/asset'
import { openLibrary } from '../core/library'
import { effectPalettesFor } from '../core/methods/effectValues'
import { effectCheckProfile, inspectEffectValues } from '../core/methods/effectValues/export'
import { prepareValueTouchSheets } from '../core/methods/effectValues/touchBake'
import { pngUrl } from '../core/stages/pictures'
import { editValueTouch, readValueTouchReference, readValueTouchSample } from '../core/methods/effectValues/touchEdits'
import { valueTimeline, valueTouchStatuses } from '../core/methods/effectValues/touches'
import { documentHash, StageStore } from '../core/stage'
import type { EditorTarget } from '../shared/editor'
import { EFFECT_EDITOR_IPC, EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE, type AixelEffectEditorApi, type EffectEditorAction, type EffectEditorView } from '../shared/effects/editor'
import type { EffectFile } from '../shared/effects/types'
import { notifyStageChanged } from './stages'

async function store(target: EditorTarget): Promise<StageStore<EffectFile>> {
  if (target.stageId !== EFFECT_VALUES_STAGE) throw new Error('값 맞추기 단계를 열어 주세요.')
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  if (asset.meta.method !== EFFECT_VALUES_METHOD) throw new Error('값 이펙트를 열어 주세요.')
  return new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
}

async function view(stage: StageStore<EffectFile>): Promise<EffectEditorView> {
  const [{ document, history }, versions, palettes] = await Promise.all([
    stage.readDraft(), stage.listVersions(), effectPalettesFor(stage.asset)
  ])
  const hash = documentHash(document)
  const latest = versions.at(-1)
  const saved = latest === undefined ? null : await stage.readVersion(latest)
  return {
    document, hash, dirty: saved?.documentHash !== hash, versions, palettes,
    timelines: document.layers.map((layer) => valueTimeline(document, layer)), touchStatuses: valueTouchStatuses(document, palettes),
    blockers: await stage.method.commitBlockers?.(document, { blobs: stage.asset.blobs, stage: { asset: stage.asset, id: stage.stageId } }) ?? [],
    undoId: history.done.at(-1) ?? null, redoId: history.undone.at(-1) ?? null, profile: stage.asset.meta.profile
  }
}

async function reply<T>(operation: () => Promise<T>) {
  try {
    return { ok: true as const, value: await operation() }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
  }
}

async function seenDocument(stage: StageStore<EffectFile>, hash: string): Promise<EffectFile> {
  const { document } = await stage.readDraft()
  if (documentHash(document) !== hash) throw new Error('작업본이 바뀌었습니다. 새로 열어 주세요.')
  return document
}

const touchReason = {
  'write-touch': '표본 컷 손질', 'discard-touch': '손질 버리기', 'reattach-touch': '손질 다시 붙이기',
  'set-sampling': '표본 설정 바꾸기', 'map-touch-color': '팔레트 밖 색 바꾸기'
} as const

export function registerEffectEditorIpc(): void {
  handleErrorIpc(EFFECT_EDITOR_IPC.open, '값 편집 열기', 'read-failed', (_event, target: EditorTarget) => reply(async () => view(await store(target))))
  handleErrorIpc(EFFECT_EDITOR_IPC.version, '값 편집 열기', 'read-failed', (_event, target: EditorTarget, version: number) => reply(async () => {
    return (await (await store(target)).readVersion(version)).document
  }))
  ipcMain.handle(EFFECT_EDITOR_IPC.sample, (_event, ...[target, input]: Parameters<AixelEffectEditorApi['sample']>) => reply(async () => {
    const stage = await store(target)
    const [document, palettes, profile] = await Promise.all([
      seenDocument(stage, input.hash), effectPalettesFor(stage.asset),
      input.gameId === undefined ? null : effectCheckProfile(stage.asset, input.gameId)
    ])
    return readValueTouchSample(document, palettes, input, profile?.colors ?? palettes.game ?? [])
  }))
  ipcMain.handle(EFFECT_EDITOR_IPC.checks, (_event, ...[target, { hash, gameId }]: Parameters<AixelEffectEditorApi['checks']>) => reply(async () => {
    const stage = await store(target)
    return (await inspectEffectValues(await seenDocument(stage, hash), stage.asset, gameId)).issues
  }))
  ipcMain.handle(EFFECT_EDITOR_IPC.touchPreview, (_event, ...[target, hash]: Parameters<AixelEffectEditorApi['touchPreview']>) => reply(async () => {
    const stage = await store(target)
    const [document, palettes] = await Promise.all([seenDocument(stage, hash), effectPalettesFor(stage.asset)])
    const { sheets } = prepareValueTouchSheets(document, palettes, true)
    return [...sheets].flatMap(([layerId, { layer, bytes }]) => bytes ? [{ layerId, layer, picture: pngUrl(bytes) }] : [])
  }))
  ipcMain.handle(EFFECT_EDITOR_IPC.touchReference, (_event, ...[target, input]: Parameters<AixelEffectEditorApi['touchReference']>) => reply(async () => {
    const stage = await store(target)
    return readValueTouchReference(await seenDocument(stage, input.hash), stage.asset.blobs, input)
  }))
  handleErrorIpc(EFFECT_EDITOR_IPC.act, '값 편집 저장', 'ipc-rejected', (_event, target: EditorTarget, action: EffectEditorAction) => reply(async () => {
    const stage = await store(target)
    switch (action.type) {
      case 'edit': {
        const before = await seenDocument(stage, action.hash)
        const after = { ...action.document, touches: before.touches, sampling: before.sampling }
        const recorded = { type: 'effect-values', before, after }
        await stage.applyEdit({ author: 'human', reason: action.reason, baseHash: action.hash, changes: [recorded] })
        break
      }
      case 'undo': {
        const { author } = await stage.readEdit(action.id)
        await stage.undoEdit({ id: action.id, baseHash: action.hash, author })
        break
      }
      case 'redo': await stage.redo({ id: action.id, baseHash: action.hash }); break
      case 'save': await stage.commitVersion('human', undefined, action.hash); break
      case 'write-touch': case 'discard-touch': case 'reattach-touch': case 'set-sampling': case 'map-touch-color': {
        const [before, palettes, profile] = await Promise.all([
          seenDocument(stage, action.hash), effectPalettesFor(stage.asset),
          action.type === 'map-touch-color' && action.gameId !== undefined ? effectCheckProfile(stage.asset, action.gameId) : null
        ])
        const after = await editValueTouch(before, palettes, stage.asset.blobs, action, profile?.colors ?? palettes.game)
        const recorded = { type: 'effect-values', before, after }
        await stage.applyEdit({ author: 'human', reason: touchReason[action.type], baseHash: action.hash, changes: [recorded] })
        break
      }
      default: throw new Error('알 수 없는 이펙트 작업입니다.')
    }
    notifyStageChanged(target)
    return view(stage)
  }))
}
