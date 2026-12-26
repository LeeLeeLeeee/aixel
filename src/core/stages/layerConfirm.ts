/** W233: 레이어 is confirmed together with the 손질 version its joined picture makes, or neither is. */
import { LAYERS_STAGE } from '../../shared/characterLayers'
import type { LayersView } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import type { PixelDocument, PixelLayer } from '../methods/pixel/document'
import { lockedLayerWhy } from '../methods/pixel/layerChanges'
import { encodePng, type Rgba } from '../png'
import { documentHash, StageStore, type DraftFile, type DraftOrigin, type InputRef, type VersionFile } from '../stage'
import { stageContext, TOUCH, type StageContext } from './character'
import { readSplitFailure } from './layerSplit'
import { body, changedCells } from './pictures'
import { readDraft, stageChecks, versionRef, viewStage } from './state'
import { commitTaskVersions, type CommitHooks } from './taskCommit'

const TOUCH_UNCONFIRMED = '손질에 확정하지 않은 수정이 있습니다. 손질을 먼저 확정하거나 되돌려 주세요.'
const TOUCH_MOVED = '손질에 새 판이 있습니다. 레이어를 새 손질 그림에서 다시 나눠 주세요.'

/** The 손질 document with its first cut drawn as one layer, `picture`. Its other cuts, effects and references stay. */
async function joinedTouch(asset: AssetHandle, touch: PixelDocument, picture: Rgba, palette: string[]): Promise<PixelDocument> {
  const frameId = touch.frames[0].id
  const shown = touch.layers.filter((layer): layer is PixelLayer => layer.kind === 'pixel' && layer.visible)
  if (!shown.length) throw new Error('손질에 그림 레이어가 없습니다.')
  const image = await asset.blobs.put(encodePng(picture), 'png')
  const layers = touch.layers.flatMap((layer) => {
    if (layer.kind !== 'pixel' || !layer.visible) return [layer]
    if (layer === shown[0]) return [{ ...layer, cels: { ...layer.cels, [frameId]: { image, x: 0, y: 0, z: 0 } } }]
    const { [frameId]: _joined, ...cels } = layer.cels
    return Object.keys(cels).length ? [{ ...layer, cels }] : []
  })
  return { ...touch, palette, layers }
}

/** The newest 손질 the layers were split from, and whether their joined picture now differs from it. */
async function against(asset: AssetHandle, draft: DraftFile<PixelDocument>) {
  const used = draft.origin?.inputs.find(({ stageId }) => stageId === TOUCH)
  const touch = await new StageStore<PixelDocument>(asset, TOUCH).latestVersion()
  if (!used || !touch || touch.version !== used.version || touch.documentHash !== used.hash) return null
  const picture = await body(asset, draft.document)
  return { touch, picture, changed: changedCells(await body(asset, touch.document), picture).length > 0 }
}

async function touchDraftWhy(asset: AssetHandle, touch: VersionFile<PixelDocument>): Promise<string | null> {
  const stage = new StageStore<PixelDocument>(asset, TOUCH)
  if (!await stage.hasDraft()) return null
  const draft = await stage.readDraft()
  return draft.origin?.pending || documentHash(draft.document) !== touch.documentHash ? TOUCH_UNCONFIRMED : null
}

export async function layersView(ctx: StageContext, draft: DraftFile<PixelDocument> | null): Promise<LayersView> {
  const failure = await readSplitFailure(ctx.asset)
  if (!draft) return { failure, nextTouch: null, confirmWhy: null }
  const state = await against(ctx.asset, draft)
  if (!state) return { failure, nextTouch: null, confirmWhy: TOUCH_MOVED }
  if (!state.changed) return { failure, nextTouch: null, confirmWhy: null }
  return { failure, nextTouch: state.touch.version + 1, confirmWhy: await touchDraftWhy(ctx.asset, state.touch) }
}

export async function confirmLayers(ctx: StageContext, seenHash: string, hooks?: CommitHooks): Promise<string | null> {
  const { asset } = ctx
  const { message } = await commitTaskVersions(asset, async () => {
    const draft = await readDraft(ctx)
    if (!draft || draft.origin?.pending || documentHash(draft.document) !== seenHash) {
      throw new Error('확정하려던 사이 작업본이 바뀌었습니다. 바뀐 작업본을 보고 다시 확정해 주세요.')
    }
    const state = await against(asset, draft)
    if (!state) throw new Error(TOUCH_MOVED)
    const { confirmWhy } = await viewStage(ctx)
    if (confirmWhy) throw new Error(confirmWhy)
    const { touch, picture, changed } = state
    const touchRef = versionRef(asset, touch)
    if (!changed) return [{ stageId: LAYERS_STAGE, draft, inputs: () => [touchRef] }]

    const touchCtx = await stageContext({ root: asset.lib.root, assetId: asset.meta.assetId, stageId: TOUCH })
    const touchDraft = await readDraft(touchCtx)
    const document = await joinedTouch(asset, touch.document, picture, draft.document.palette)
    const locked = lockedLayerWhy(touch.document, document)
    if (locked) throw new Error(`손질의 ${locked}`)
    const { checks } = await stageChecks(touchCtx, document, touch.inputs)
    const blocked = checks.find(({ level, ok }) => level === 'block' && !ok)
    if (blocked) throw new Error(`합친 그림이 손질 검사에 걸렸습니다. ${blocked.label} · ${blocked.text}`)
    const base: DraftFile<PixelDocument> = touchDraft ?? {
      schemaVersion: 1, method: 'pixel', stageId: TOUCH, createdAt: new Date().toISOString(), createdBy: 'human', document: touch.document, history: { done: [], undone: [] }
    }
    const joined = (refs: readonly InputRef[]): InputRef[] => refs.filter(({ stageId }) => stageId === TOUCH)
    return [
      { stageId: TOUCH, draft: { ...base, document, origin: { inputs: touch.inputs, startedFrom: touchRef } }, inputs: () => touch.inputs,
        ...(touchDraft && { step: { draft: touchDraft, reason: '레이어에서 고친 그림' } }) },
      { stageId: LAYERS_STAGE, draft, inputs: joined, align: { draft, origin: (refs): DraftOrigin => ({ ...draft.origin!, inputs: joined(refs) }) } }
    ]
  }, hooks)
  return message
}
