import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { opaqueBox } from '../../shared/mannequinHandles'
import { NO_ROOM, type CanvasRoom } from '../../shared/motionPlan'
import type { Direction } from '../../shared/rig'
import type { AssetHandle } from '../asset'
import { mannequinLayer } from '../methods/pixel/mannequin'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, decodePng, paste, type Rgba } from '../png'
import { StageStore, type InputRef } from '../stage'
import { TOUCH } from './character'
import { latestReference } from './motions'
import { pinnedStage, versionRef } from './state'
import { samePoseInput } from './taskInputs'
import type { Edges } from './poseSheet'

export interface ReferenceHead { box: Edges; mask?: Rgba }

export function partChin(part: Rgba): number | null {
  const box = opaqueBox(part)
  if (!box) return null
  const widths = Array.from({ length: box.bottom - box.top + 1 }, (_, i) => {
    let width = 0
    for (let x = box.left; x <= box.right; x++) if (part.data[((box.top + i) * part.width + x) * 4 + 3]) width++
    return width
  })
  const narrow = Math.max(...widths) * 0.6
  // A sharp narrowing that persists to the end of the lower half is usually a knot or a tail.
  let last = widths.length - 1
  while (last >= widths.length / 2 && widths[last] <= narrow) last--
  // A tapered jaw can already be narrow. Keep it when a sharper break leads into the neck.
  for (let y = widths.length - 2; y > last; y--) {
    if (widths[y + 1] <= widths[y] * 0.65 && widths.slice(y + 1).every(width => width <= widths[y + 1])) {
      return box.top + y
    }
  }
  return box.top + last
}

async function headMask(asset: AssetHandle, source: InputRef, dir?: Direction): Promise<{ mask: Rgba; chin: number | null } | undefined> {
  const rig = await latestReference(asset, 'rig', dir)
  if (!rig) return
  if (!samePoseInput(versionRef(asset, rig), source)) {
    const basis = await pinnedStage(asset, rig.inputs, source.stageId)
    if (!basis || !samePoseInput(versionRef(asset, basis), source)) return
  }
  const layer = rig.document.layers.find((layer) => layer.kind === 'rig-part' && layer.parts.some(({ id }) => id === 'head'))
  if (!layer || layer.kind !== 'rig-part') return
  const placements = layer.frames[rig.document.frames[0].id] ?? []
  const mask = blankImage(rig.document.width, rig.document.height)
  const add = async (partId: string) => {
    const placement = placements.find((p) => p.partId === partId)
    const shape = layer.shapes.find(({ id }) => id === placement?.shapeId)
    if (placement && shape) paste(mask, decodePng(await asset.blobs.get(shape.image)), placement.x, placement.y)
  }
  await add('head')
  const chin = partChin(mask)
  for (const part of layer.parts) if (part.id !== 'head' && part.joint === 'head') await add(part.id)
  return { mask, chin }
}

/** The manual row belongs to the 04 the model is fitted to. A cut part also needs that exact picture's provenance. */
export async function referenceHead(asset: AssetHandle, source: InputRef, size: { width: number; height: number }, dir?: Direction, room: CanvasRoom = NO_ROOM):
Promise<{ chin: number | null; part?: ReferenceHead }> {
  const parts = await headMask(asset, source, dir)
  const mask = parts?.mask
  const basis = source.stageId === TOUCH ? source : !dir ? await pinnedStage(asset, [source], TOUCH).then((version) => version && versionRef(asset, version)) : null
  const stage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  const draft = basis && await stage.hasDraft() ? await stage.readDraft() : null
  const row = draft && !draft.origin?.pending && samePoseInput(draft.origin?.inputs.find(({ stageId }) => stageId === TOUCH), basis!)
    ? mannequinLayer(draft.document)?.layer.mannequin.chinRow : null
  const bounds = mask && opaqueBox(mask)
  const chin = row != null && row >= (bounds?.top ?? 0) && row + room.tall < size.height ? row + room.tall : null
  if (!bounds || !mask) return { chin }
  const bottom = (chin ?? (parts?.chin ?? bounds.bottom) + room.tall) + 1
  const clipped = blankImage(size.width, size.height)
  paste(clipped, mask, room.wide, room.tall)
  clipped.data.fill(0, bottom * clipped.width * 4)
  const box = opaqueBox(clipped)
  if (!box) return { chin }
  return { chin, part: { box: { left: box.left, top: box.top, right: box.right + 1, bottom }, mask: clipped } }
}
