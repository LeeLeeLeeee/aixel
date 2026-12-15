import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PIXEL_CHARACTER_BASE, type CellPoint, type RegionReferenceKind } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import { autoScale, boundsAround, crop, enlarge } from '../ai/view'
import type { PixelDocument } from '../methods/pixel/document'
import { decodePng, encodePng } from '../png'
import { StageStore, type DraftFile } from '../stage'
import { designReferenceRecord, type ReferenceFit } from './designRedraw'
import { readPinned } from './state'

const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE

type PixelDraft = DraftFile<PixelDocument>

export async function regionReference(asset: AssetHandle, stageId: string, draft: PixelDraft) {
  if (asset.meta.method !== 'pixel' || stageId === DESIGN ||
      !draft.document.layers.some(({ kind }) => kind === 'pixel' || kind === 'fx')) return null
  const refs = draft.origin?.pixelDesign ? [draft.origin.pixelDesign] : [...(draft.origin?.inputs ?? [])]
  const seen = new Set<string>()
  let design
  for (const ref of refs) {
    const key = `${ref.stageId}/${ref.version}/${ref.hash}`
    if (ref.assetId !== asset.meta.assetId || seen.has(key)) continue
    seen.add(key)
    const version = await readPinned(asset, ref).catch(() => null)
    if (version?.stageId === DESIGN) {
      design = version
      break
    }
    if (version) refs.push(...version.inputs)
  }
  const pinned = !!design
  design ??= await new StageStore<PixelDocument>(asset, DESIGN).latestVersion()
  if (!design) return null
  const taken = design.kindPixelization
  if (taken && await asset.blobs.has(taken.source)) {
    const sameLayout = stageId === PIXEL || stageId === CLEAN || stageId === TOUCH
    const fit = pinned && sameLayout && taken.referenceFit?.sourceHash === taken.source.hash ? taken.referenceFit : undefined
    return { kind: taken.sourceKind, image: taken.source, fit }
  }
  const record = await designReferenceRecord(asset, design.version, design.candidateId).catch(() => null)
  const improved = record?.improved
  const original = design.document.layers.find((layer) => layer.kind === 'reference')?.image
  const kind: RegionReferenceKind = improved && await asset.blobs.has(improved) ? 'improved' : 'design'
  const image = kind === 'improved' ? improved : original
  if (!image || (kind === 'design' && !await asset.blobs.has(image))) return null
  // Later stages can lay out cuts or tiles differently even on a canvas of the same size.
  const sameLayout = stageId === PIXEL || stageId === CLEAN || stageId === TOUCH
  const fit = pinned && sameLayout && record?.fit?.sourceHash === image.hash ? record.fit : undefined
  return { kind, image, fit }
}

function regionBox(fit: ReferenceFit, selection: ReturnType<typeof boundsAround>, original: { width: number; height: number }) {
  const { source, result, width, height } = fit
  const boxFits = (box: typeof source, w: number, h: number) =>
    box && Object.values(box).every(Number.isSafeInteger) && box.x >= 0 && box.y >= 0 &&
    box.width > 0 && box.height > 0 && box.x + box.width <= w && box.y + box.height <= h
  if (!boxFits(source, original.width, original.height) || !boxFits(result, width, height)) return null
  const x0 = Math.max(result.x, selection.x) - result.x
  const y0 = Math.max(result.y, selection.y) - result.y
  const x1 = Math.min(result.x + result.width, selection.x + selection.width) - result.x
  const y1 = Math.min(result.y + result.height, selection.y + selection.height) - result.y
  if (x1 <= x0 || y1 <= y0) return null
  const x = Math.floor(x0 * source.width / result.width)
  const y = Math.floor(y0 * source.height / result.height)
  return {
    x: source.x + x, y: source.y + y,
    width: Math.ceil(x1 * source.width / result.width) - x,
    height: Math.ceil(y1 * source.height / result.height) - y
  }
}

export async function writeRegionReferences(asset: AssetHandle, stageId: string, draft: PixelDraft, cells: CellPoint[], dir: string) {
  const reference = await regionReference(asset, stageId, draft)
  if (!reference) return []
  const bytes = await asset.blobs.get(reference.image)
  const full = join(dir, 'region-reference.png')
  await writeFile(full, bytes)
  const { fit } = reference
  const { width, height } = draft.document
  if (!fit || fit.width !== width || fit.height !== height) return [full]
  const original = decodePng(bytes)
  const area = regionBox(fit, boundsAround(cells, 0, width, height), original)
  if (!area) return [full]
  const detail = join(dir, 'region-reference-detail.png')
  const cut = crop(original, area)
  const scale = autoScale(cut.width, cut.height)
  await writeFile(detail, encodePng(scale > 1 ? enlarge(cut, scale, 'transparent') : cut))
  return [full, detail]
}
