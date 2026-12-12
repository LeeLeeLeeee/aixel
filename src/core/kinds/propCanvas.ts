// W61c: the picture side of a prop's 「그림판 크기 바꾸기」 (src/shared/propCanvas.ts): moving and cutting the cels, counting
// the painted cells cut away, and moving the finishing points by the same amount.
import type { KindFinish } from '../../shared/kinds'
import { propCanvasPlan, type PropCanvasView, type PxSize } from '../../shared/propCanvas'
import type { InputRef, VersionFile } from '../stage'
import type { BlobStore } from '../blobs'
import type { Cel, PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, decodePng, encodePng } from '../png'
import type { KindRequestFile } from './registry'

type Shift = { x: number; y: number }
type PropFinish = Extract<KindFinish, { kind: 'prop' }>

/** Painted cells (in every cut) that fall outside the new canvas once the picture moves by `shift`. */
export async function cutCells(doc: PixelDocument, blobs: BlobStore, to: PxSize, shift: Shift): Promise<number> {
  const cut = new Set<number>()
  for (const frame of doc.frames) {
    const { width, height, data } = await renderFrame(doc, { blobs }, frame.id, PREVIEW_KINDS, true)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!data[(y * width + x) * 4 + 3]) continue
        const nx = x + shift.x
        const ny = y + shift.y
        if (nx < 0 || ny < 0 || nx >= to.width || ny >= to.height) cut.add(y * width + x)
      }
    }
  }
  return cut.size
}

/** The cel moved by `shift` and cut to the canvas; null when nothing of it is left on the canvas. */
async function movedCel(cel: Cel, blobs: BlobStore, to: PxSize, shift: Shift): Promise<Cel | null> {
  const image = decodePng(await blobs.get(cel.image))
  const x = cel.x + shift.x
  const y = cel.y + shift.y
  const left = Math.max(0, x)
  const top = Math.max(0, y)
  const right = Math.min(to.width, x + image.width)
  const bottom = Math.min(to.height, y + image.height)
  if (left === x && top === y && right === x + image.width && bottom === y + image.height) return { ...cel, x, y }
  if (right <= left || bottom <= top) return null
  const out = blankImage(right - left, bottom - top)
  for (let row = top; row < bottom; row++) {
    const start = ((row - y) * image.width + (left - x)) * 4
    out.data.set(image.data.subarray(start, start + (right - left) * 4), (row - top) * out.width * 4)
  }
  const dither = cel.dither?.flatMap((p) => {
    const px = p.x + x - left
    const py = p.y + y - top
    return px >= 0 && py >= 0 && px < out.width && py < out.height ? [{ x: px, y: py }] : []
  })
  return { ...cel, image: await blobs.put(encodePng(out), 'png'), x: left, y: top, ...(dither && { dither }) }
}

/**
 * The document on the new canvas: cels and references move by `shift`, cels are cut to the canvas. A cel with nothing
 * left becomes an empty cel. Part layers and layered pictures are not resized here (the stage refuses them).
 */
export async function resizedDocument(doc: PixelDocument, blobs: BlobStore, to: PxSize, shift: Shift): Promise<PixelDocument> {
  const layers: PixelDocument['layers'] = []
  for (const layer of doc.layers) {
    if (layer.kind === 'reference') {
      layers.push({ ...layer, x: layer.x + shift.x, y: layer.y + shift.y })
      continue
    }
    if (layer.kind !== 'pixel' && layer.kind !== 'fx') throw new Error('부위가 있는 그림은 그림판 크기를 바꿀 수 없습니다.')
    const cels: Record<string, Cel> = {}
    for (const [frameId, cel] of Object.entries(layer.cels)) {
      const moved = await movedCel(cel, blobs, to, shift)
      if (moved) cels[frameId] = moved
    }
    layers.push({ ...layer, cels })
  }
  return { ...doc, width: to.width, height: to.height, layers }
}

/** The finishing points moved with the picture and kept on the canvas. A box cut to nothing is left for `finishProblem`. */
export function shiftedPropFinish(finish: PropFinish, shift: Shift, to: PxSize): PropFinish {
  const clamp = (value: number, max: number): number => Math.min(max, Math.max(0, value))
  const point = (p: { x: number; y: number }) => ({ x: clamp(p.x + shift.x, to.width), y: clamp(p.y + shift.y, to.height) })
  const box = finish.collision
  const left = clamp(box.x + shift.x, to.width)
  const top = clamp(box.y + shift.y, to.height)
  const right = clamp(box.x + shift.x + box.width, to.width)
  const bottom = clamp(box.y + shift.y + box.height, to.height)
  return {
    kind: 'prop',
    anchor: point(finish.anchor),
    collision: { x: left, y: top, width: right - left, height: bottom - top },
    light: finish.light ? { ...finish.light, at: point(finish.light.at) } : null
  }
}

/**
 * 마무리 started again from a newer 손질 (chooseUpstream): how far the picture moved between the 손질 version the old
 * values were set on and the new one, from the canvas changes in between. null when none happened (the values stay).
 */
export function propCanvasShift(request: KindRequestFile | null, from: InputRef[], to: InputRef[]): Shift | null {
  const was = from.find(({ stageId }) => stageId === '04-touch')?.version
  const now = to.find(({ stageId }) => stageId === '04-touch')?.version
  const changes = (request?.canvasChanges ?? []).filter(({ touchVersion }) => was !== undefined && now !== undefined && touchVersion > was && touchVersion <= now)
  if (!changes.length) return null
  return changes.reduce((sum, { shift }) => ({ x: sum.x + shift.x, y: sum.y + shift.y }), { x: 0, y: 0 })
}

/** Why the size cannot be changed on this 손질 now, or null. */
export function propCanvasWhy(latest: VersionFile<PixelDocument> | null, draftHash: string | null): string | null {
  if (!latest) return '손질을 한 번 확정한 뒤 그림판 크기를 바꿀 수 있습니다.'
  if (draftHash !== null && draftHash !== latest.documentHash) return '손질에서 고친 것을 먼저 확정해 주세요. 그림판 크기는 확정한 손질에서 바꿉니다.'
  return null
}

/** `StageView.propCanvas` for the 손질 of a one-picture prop; undefined for anything else. */
export function propCanvasView(request: KindRequestFile | null, latest: VersionFile<PixelDocument> | null, draftHash: string | null): PropCanvasView | undefined {
  if (request?.settings.kind !== 'prop' || request.layered) return undefined
  const { prop } = request.settings
  const size = { cols: prop.footprint.cols, rows: prop.footprint.rows, heightAllowance: prop.heightAllowance }
  const plan = propCanvasPlan(prop, size, 'both')
  const { width, height } = typeof plan === 'string' ? request.defaults.canvas : plan.to
  return { size, tileSize: prop.tileSize, view: prop.view, exitFrame: prop.exitFrame, width, height, why: propCanvasWhy(latest, draftHash) }
}
