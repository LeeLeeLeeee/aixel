/**
 * M37 레이어 소품의 단계 연결 (docs/contracts/m37-layers.md 3절): 04-layers 작업본을 템플릿으로 채우기, 05-prop에
 * 넘기는 합친 그림, 레이어 편집 화면이 받는 값.
 */
import { propCanvas } from '../../shared/kinds'
import {
  EFFECT_LAYERED_TEMPLATES, LAYERED_TEMPLATES,
  type EffectLayeredRequest, type EffectLayeredStageView, type LayeredDoc, type LayeredRequest, type LayeredStageView, type LayerBlob
} from '../../shared/layered/types'
import { finishPicture, type Rgba } from '../../shared/layered/sample'
import { effectLayeredFromOwn, effectLayeredFromTemplate, layeredFromOwn, layeredFromTemplate } from '../../shared/layered/templates'
import type { AssetHandle } from '../asset'
import { sha256 } from '../hash'
import type { Frame, PixelDocument } from '../methods/pixel/document'
import { PIXEL_SCHEMA_VERSION } from '../methods/pixel/document'
import { decodePng, encodePng, type Rgba as CoreRgba } from '../png'
import { StageStore } from '../stage'
import { pixelDocument, pngUrl } from '../stages/pictures'
import type { KindRequestFile } from './registry'
import { framePng } from './run'

/** How many confirmed versions 판 비교 offers, newest first. */
const COMPARED_VERSIONS = 5

/**
 * 3-3: the layer document a new 04-layers draft starts with, from the request's template or my own template. Value
 * colours move into the stage's palette so a template never starts blocked.
 */
export function startingLayers(request: KindRequestFile, palette: readonly string[]): LayeredDoc | null {
  const prop = propLayered(request)
  if (prop) {
    const canvas = propCanvas(prop.settings)
    const own = prop.layered.own
    return own ? layeredFromOwn(own.layers, canvas, palette) : layeredFromTemplate(prop.layered.template, canvas, palette)
  }
  const effect = effectLayered(request)
  if (!effect) return null
  const canvas = { width: effect.settings.frameWidth, height: effect.settings.frameHeight }
  const own = effect.layered.own
  return own ? effectLayeredFromOwn(own, canvas, palette) : effectLayeredFromTemplate(effect.layered.template, canvas, palette)
}

/** The request's layered field when the asset is a layered prop (m37 3-1). */
export function propLayered(request: KindRequestFile) {
  const { layered, settings } = request
  if (!layered || settings.kind !== 'prop' || !LAYERED_TEMPLATES.some((t) => t === layered.template)) return null
  return { layered: layered as LayeredRequest, settings: settings.prop }
}

/** M38: the request's layered field when the asset is a layered effect (m38 3-1). */
export function effectLayered(request: KindRequestFile) {
  const { layered, settings } = request
  if (!layered || settings.kind !== 'effect' || !EFFECT_LAYERED_TEMPLATES.some((t) => t === layered.template)) return null
  return { layered: layered as EffectLayeredRequest, settings: settings.effect }
}

/**
 * M38 3-2: the one 레이어 편집 draft a layered effect is made with: a transparent picture of the canvas (never drawn or
 * sent) and the template document, value colours moved into the palette.
 */
export function effectLayersDocument(request: KindRequestFile, palette: readonly string[]): PixelDocument {
  const layered = effectLayered(request) && startingLayers(request, palette)
  if (!layered) throw new Error('레이어 이펙트의 요청 파일에 템플릿이 없습니다.')
  return { ...pixelDocument(layered.canvas.width, layered.canvas.height, [...palette]), layered }
}

const sampled = (image: CoreRgba): Rgba => ({ width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) })

export async function layerFinishPicture(asset: AssetHandle, doc: LayeredDoc, base: Buffer): Promise<CoreRgba> {
  const pictures = new Map<string, Rgba>()
  for (const blob of layerBlobs(doc)) pictures.set(blob.hash, sampled(decodePng(await asset.blobs.get(blob))))
  const picture = finishPicture(doc, { picture: (blob) => pictures.get(blob.hash) ?? null, base: sampled(decodePng(base)) })
  return { width: picture.width, height: picture.height, data: new Uint8Array(picture.data) }
}

/**
 * 3-4: the 05-prop draft made from a confirmed 04-layers document: the finishing picture (A1 `finishPicture`) as its one
 * picture, and the layer document with the base picture stored as a blob.
 */
export async function finishFromLayers(asset: AssetHandle, layers: PixelDocument): Promise<PixelDocument> {
  if (!layers.layered) throw new Error('레이어 편집의 레이어 문서가 없습니다. 레이어 편집을 다시 확정해 주세요.')
  const baseBytes = await framePng(asset, layers)
  const baseRef = await asset.blobs.put(baseBytes, 'png')
  const picture = await layerFinishPicture(asset, layers.layered, baseBytes)
  const bytes = encodePng(picture)
  await asset.blobs.put(bytes, 'png')
  const frame: Frame = { id: layers.frames[0].id, durationMs: layers.frames[0].durationMs }
  const blob: LayerBlob = { hash: baseRef.hash, ext: 'png' }
  const layered: LayeredDoc = {
    ...structuredClone(layers.layered),
    layers: layers.layered.layers.map((layer) => layer.base && layer.body.kind === 'still' ? { ...structuredClone(layer), body: { ...layer.body, image: blob } } : structuredClone(layer))
  }
  return {
    schemaVersion: PIXEL_SCHEMA_VERSION, width: picture.width, height: picture.height, palette: [...layers.palette], frames: [frame], tags: [],
    layers: [{ id: 'body', name: '몸', visible: true, kind: 'pixel', cels: { [frame.id]: { image: { hash: sha256(bytes), ext: 'png' }, x: 0, y: 0, z: 0 } } }],
    layered
  }
}

/** Every blob a layer document names. */
export function layerBlobs(doc: LayeredDoc): LayerBlob[] {
  return doc.layers.flatMap(({ body }) => body.kind === 'still' ? body.image ? [body.image] : []
    : body.kind === 'frames' ? body.cuts.map(({ image }) => image)
      : body.kind === 'scroll' ? [body.pattern, body.mask].filter((blob): blob is LayerBlob => blob !== null) : [])
}

async function images(asset: AssetHandle, doc: LayeredDoc): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const blob of layerBlobs(doc)) out[blob.hash] ??= pngUrl(await asset.blobs.get(blob))
  return out
}

/** 3-5: what the 04-layers stage screen hands the layer editor. */
export async function layeredStageView(asset: AssetHandle, stageId: string, document: PixelDocument, request: KindRequestFile): Promise<LayeredStageView | undefined> {
  if (!document.layered) return
  if (request.settings.kind === 'effect') return effectStageView(asset, stageId, document)
  if (request.settings.kind !== 'prop') return
  const { tileSize, view, footprint } = request.settings.prop
  const store = new StageStore<PixelDocument>(asset, stageId)
  const numbers = (await store.listVersions()).slice(-COMPARED_VERSIONS).reverse()
  const versions: Extract<LayeredStageView, { kind: 'prop' }>['versions'] = []
  for (const version of numbers) {
    const { document: old } = await store.readVersion(version)
    if (!old.layered) continue
    versions.push({ version, doc: old.layered, images: await images(asset, old.layered), base: pngUrl(await framePng(asset, old)) })
  }
  return {
    kind: 'prop', doc: document.layered, images: await images(asset, document.layered), base: pngUrl(await framePng(asset, document)),
    palette: [...document.palette], tileSize, view, footprint, versions
  }
}

/** M38 3-3: what the 레이어 편집 stage of a layered effect hands the layer editor (no base or floor: the stage shows it). */
async function effectStageView(asset: AssetHandle, stageId: string, document: PixelDocument): Promise<EffectLayeredStageView | undefined> {
  if (!document.layered) return
  const store = new StageStore<PixelDocument>(asset, stageId)
  const numbers = (await store.listVersions()).slice(-COMPARED_VERSIONS).reverse()
  const versions: EffectLayeredStageView['versions'] = []
  for (const version of numbers) {
    const { document: old } = await store.readVersion(version)
    if (old.layered) versions.push({ version, doc: old.layered, images: await images(asset, old.layered) })
  }
  const draft = await store.readDraft().catch(() => null)
  return { kind: 'effect', doc: document.layered, images: await images(asset, document.layered), palette: [...document.palette], versions,
    undoId: draft?.history.done.at(-1) ?? null, redoId: draft?.history.undone.at(-1) ?? null }
}
