/**
 * W214: 「성공 연출」, the cuts a one-picture prop plays once when a room's goal is met. Its own stage beside 05 마무리, on
 * the canvas of the confirmed 05 it names in `inputs`. The cuts are kept as drawn; the asset's 「마무리」 is applied on export.
 */
import { PROP_ANIMATION_MAX_SHEET, PROP_ANIMATION_STAGE, PROP_FINISH_STAGE } from '../../shared/kinds'
import type { AssetHandle } from '../asset'
import { finishImage } from '../methods/pixel/finishImage'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, encodePng, paste, type Rgba } from '../png'
import { documentHash, StageStore, type DraftFile, type InputRef, type VersionFile } from '../stage'
import { readKindRequest } from '../stages/kinds'
import { body, pixelDocument } from '../stages/pictures'
import { readPinned, versionRef } from '../stages/state'
import { propCanvasShift, resizedDocument } from './propCanvas'

type Version = VersionFile<PixelDocument>

export const PROP_ANIMATION_CUTS_WHY = '성공 연출은 컷이 두 개 이상 있어야 확정할 수 있습니다.'
export const PROP_ANIMATION_STALE = '마무리 그림이 바뀜 · 컷을 확인하고 다시 확정해 주세요'
export const PROP_ANIMATION_MOVED = '그사이 마무리 그림이 바뀌었습니다. 마무리에서 성공 연출을 다시 열어 주세요.'
export const propAnimationTooWide = (width: number): string => `이 그림판에서는 컷을 ${Math.floor(PROP_ANIMATION_MAX_SHEET / width)}개까지 쓸 수 있습니다.`

const samePicture = (a: Rgba, b: Rgba): boolean =>
  a.width === b.width && a.height === b.height && Buffer.from(a.data).equals(Buffer.from(b.data))

const finishPin = (inputs: readonly InputRef[] | undefined): InputRef | undefined =>
  inputs?.find(({ stageId }) => stageId === PROP_FINISH_STAGE)

/** Whether cuts made on the 05 in `inputs` still belong to `source`: new points or a new 충돌 모양 leave the picture as it is. */
export async function onSamePicture(asset: AssetHandle, inputs: readonly InputRef[] | undefined, source: Version): Promise<boolean> {
  const pin = finishPin(inputs)
  if (!pin) return false
  if (pin.version === source.version && pin.hash === source.documentHash) return true
  return samePicture(await body(asset, (await readPinned(asset, pin)).document), await body(asset, source.document))
}

/** The confirmed cuts of `source`, or null for none (one cut: taken out again). `stale`: made on another picture. */
export async function propAnimationOf(asset: AssetHandle, source: Version): Promise<{ version: Version; stale: boolean } | null> {
  const version = await new StageStore<PixelDocument>(asset, PROP_ANIMATION_STAGE).latestVersion()
  return version && version.document.frames.length > 1 ? { version, stale: !await onSamePicture(asset, version.inputs, source) } : null
}

/** Opening the editor alone leaves a single still cut. Only an actual change needs a decision. */
export async function pendingPropAnimation(asset: AssetHandle) {
  if (asset.meta.kind !== 'prop' || asset.meta.method !== 'pixel') return null
  const stage = new StageStore<PixelDocument>(asset, PROP_ANIMATION_STAGE)
  if (!await stage.hasDraft()) return null
  const draft = await stage.readDraft()
  const latest = await stage.latestVersion()
  const count = draft.document.frames.length
  if (count === 1 && (!latest || latest.document.frames.length === 1)) return null
  const hash = documentHash(draft.document)
  const source = await new StageStore<PixelDocument>(asset, PROP_FINISH_STAGE).latestVersion()
  if (!source) return null
  const current = latest && await onSamePicture(asset, latest.inputs, source) ? latest : null
  if (current?.documentHash === hash) return null
  const confirmed = current && current.document.frames.length > 1 ? current.version : null
  return { stage, source, draft, count, hash, confirmed, moved: !await onSamePicture(asset, draft.origin?.inputs, source) }
}

export const PROP_ANIMATION_CHANGED = '성공 연출이나 마무리 그림이 바뀌었습니다. 성공 연출을 다시 열어 주세요.'

export async function confirmPendingProp(asset: AssetHandle, hash: string) {
  const pending = await pendingPropAnimation(asset)
  if (!pending || pending.hash !== hash || pending.moved) throw new Error(PROP_ANIMATION_CHANGED)
  const { stage, source, draft, count } = pending
  if (draft.document.width * count > PROP_ANIMATION_MAX_SHEET) throw new Error(propAnimationTooWide(draft.document.width))
  await stage.commitVersion('human', [versionRef(asset, source)], hash)
}

/** Why this prop has no 성공 연출, or null. */
export async function propAnimationWhy(asset: AssetHandle): Promise<string | null> {
  const request = await readKindRequest(asset)
  return request?.settings.kind === 'prop' && !request.layered && !request.settings.prop.exitFrame ? null
    : '한 장 그림 소품에서만 성공 연출을 만들 수 있습니다. 문틀과 레이어 소품에는 만들지 않습니다.'
}

/** `cut` on a new picture: the cells it shares with the old picture follow the new one, the cells drawn for the cut stay. */
function onNewPicture(cut: Rgba, before: Rgba, after: Rgba): Rgba {
  const data = new Uint8Array(cut.data)
  for (let i = 0; i < data.length; i += 4) {
    if ([0, 1, 2, 3].every((n) => cut.data[i + n] === before.data[i + n])) data.set(after.data.subarray(i, i + 4), i)
  }
  return { ...cut, data }
}

/** The cuts of `old` (made on `from`) on the picture of `to`; a canvas change in between moves them along. */
async function carriedOver(asset: AssetHandle, old: PixelDocument, from: Version, to: Version): Promise<PixelDocument> {
  const { width, height, palette } = to.document
  const size = { width, height }
  const shift = propCanvasShift(await readKindRequest(asset), from.inputs, to.inputs) ?? { x: 0, y: 0 }
  const moved = shift.x || shift.y || old.width !== width || old.height !== height
  const doc = moved ? await resizedDocument(old, asset.blobs, size, shift) : old
  const before = await body(asset, moved ? await resizedDocument(from.document, asset.blobs, size, shift) : from.document)
  const after = await body(asset, to.document)
  // Only the layer that holds the prop itself follows the new picture; the ones drawn over it stay.
  const base = doc.layers.find((layer) => layer.kind === 'pixel')
  if (base?.kind !== 'pixel') return doc
  const cels: typeof base.cels = {}
  for (const [id, { z }] of Object.entries(base.cels)) {
    const cut = await renderFrame({ ...doc, layers: [{ ...base, visible: true }] }, { blobs: asset.blobs }, id, PREVIEW_KINDS)
    cels[id] = { image: await asset.blobs.put(encodePng(onNewPicture(cut, before, after)), 'png'), x: 0, y: 0, z }
  }
  return { ...doc, palette: [...new Set([...palette, ...doc.palette])], layers: doc.layers.map((layer) => layer === base ? { ...base, cels } : layer) }
}

/** Opens the working cuts of the newest 05: made from its picture, or carried over from the cuts on an older one. Under the graph lock. */
export async function openPropAnimation(asset: AssetHandle, stage: StageStore<PixelDocument>, source: Version): Promise<void> {
  const why = await propAnimationWhy(asset)
  if (why) throw new Error(why)
  const draft: DraftFile<PixelDocument> | null = await stage.hasDraft() ? await stage.readDraft() : null
  const latest = draft ? null : await stage.latestVersion()
  const inputs = draft ? draft.origin?.inputs : latest?.inputs
  const same = await onSamePicture(asset, inputs, source)
  if (draft && same) return
  const pin = versionRef(asset, source)
  const old = draft?.document ?? latest?.document
  const used = finishPin(inputs)
  const document = old && same ? old
    : old && used ? await carriedOver(asset, old, await readPinned(asset, used), source)
    : pixelDocument(source.document.width, source.document.height, source.document.palette, await asset.blobs.put(encodePng(await body(asset, source.document)), 'png'))
  await stage.replaceDraft(document, 'human', { inputs: [pin], startedFrom: pin }, draft)
}

/** The cuts side by side, each finished as the prop's own picture is. */
export async function propAnimationSheet(asset: AssetHandle, { document: doc }: Version, size: { width: number; height: number }): Promise<Rgba> {
  const { width, height, frames } = doc
  if (width !== size.width || height !== size.height) throw new Error('성공 연출의 그림판 크기가 마무리와 다릅니다. 성공 연출을 다시 확정한 뒤 보내 주세요.')
  if (width * frames.length > PROP_ANIMATION_MAX_SHEET) throw new Error(propAnimationTooWide(width))
  const sheet = blankImage(width * frames.length, height)
  for (const [i, { id }] of frames.entries()) {
    const cut = await renderFrame(doc, { blobs: asset.blobs }, id, PREVIEW_KINDS, true)
    paste(sheet, finishImage(cut, doc.palette, asset.meta.finish) as Rgba, i * width, 0, undefined, true)
  }
  return sheet
}
