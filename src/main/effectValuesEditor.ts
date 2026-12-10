import { ipcMain } from 'electron'
import { openAsset } from '../core/asset'
import { openLibrary } from '../core/library'
import { effectPalettesFor } from '../core/methods/effectValues'
import { documentHash, StageStore } from '../core/stage'
import type { EditorTarget } from '../shared/editor'
import { EFFECT_EDITOR_IPC, EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE, type EffectEditorAction, type EffectEditorView } from '../shared/effects/editor'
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

export function registerEffectEditorIpc(): void {
  ipcMain.handle(EFFECT_EDITOR_IPC.open, (_event, target: EditorTarget) => reply(async () => view(await store(target))))
  ipcMain.handle(EFFECT_EDITOR_IPC.version, (_event, target: EditorTarget, version: number) => reply(async () => {
    return (await (await store(target)).readVersion(version)).document
  }))
  ipcMain.handle(EFFECT_EDITOR_IPC.act, (_event, target: EditorTarget, action: EffectEditorAction) => reply(async () => {
    const stage = await store(target)
    switch (action.type) {
      case 'edit': {
        const { document: before } = await stage.readDraft()
        const recorded = { type: 'effect-values', before, after: action.document }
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
      default: throw new Error('알 수 없는 이펙트 작업입니다.')
    }
    notifyStageChanged(target)
    return view(stage)
  }))
}
