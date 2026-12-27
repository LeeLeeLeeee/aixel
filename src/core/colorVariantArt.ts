import type { ColorVariantEdits } from '../shared/colorVariant'
import { applyVariantColors, rgbaColor } from '../shared/colorVariant'
import type { AssetHandle } from './asset'
import { renderPixelExport, selectExportPreview } from './exportBundle'
import { kindExporter } from './kinds/export'
import { readProfile } from './library'
import { StageStore } from './stage'
import { exportStageOf } from './stages/kinds'
import type { BlobRef } from './blobs'
import type { PixelDocument, RigPartLayer } from './methods/pixel/document'
import { currentCutCleanup, cutCleanupSource } from './methods/pixel/render'
import { decodePng, encodePng } from './png'

export async function renderVariantArt(asset: AssetHandle) {
  const stage = new StageStore<PixelDocument>(asset, await exportStageOf(asset))
  const version = await stage.latestVersion()
  if (!version) throw new Error('그림을 확정한 뒤 색 변형을 만들 수 있습니다.')
  const profile = asset.meta.profile ? await readProfile(asset.lib, asset.meta.profile.gameId).catch(() => null) : null
  const kind = kindExporter(asset, { exportGameId: profile?.gameId })
  const selection = kind ? null : await selectExportPreview(asset, version)
  const out = kind ? await kind(asset, version)
    : await renderPixelExport(asset, selection!, { blobs: asset.blobs })
  const colors = new Set<string>()
  const pictures = out.files.filter(({ path }) => path.endsWith('.png')).map(({ path, bytes }) => {
    const picture = decodePng(bytes)
    for (let i = 0; i < picture.data.length; i += 4) if (picture.data[i + 3]) colors.add(rgbaColor(picture.data, i))
    return { path, bytes, width: picture.width, height: picture.height }
  })
  return { version, profile, selection, out, colors, pictures }
}

/** Frame coordinates are relative to the document, before any cel offset. */
export type KeptFrames = Map<string, Set<number>>

export async function recolorVariantDocument(
  asset: AssetHandle, doc: PixelDocument, edits: ColorVariantEdits, kept: KeptFrames, gamePalette: string[]
): Promise<PixelDocument> {
  const color = (value: string) => edits.colors[value] ?? value
  const picture = async <T extends BlobRef>(ref: T, frame?: { cells: Set<number>; x: number; y: number }): Promise<T> => {
    const bytes = await asset.blobs.get(ref)
    const image = decodePng(bytes)
    const local = new Set<number>()
    if (frame) for (const point of frame.cells) {
      const x = point % doc.width - frame.x, y = Math.floor(point / doc.width) - frame.y
      if (x >= 0 && x < image.width && y >= 0 && y < image.height) local.add(y * image.width + x)
    }
    const original = Buffer.from(image.data)
    applyVariantColors(image.data, edits.colors, local)
    if (original.equals(image.data)) return ref
    return { ...ref, ...await asset.blobs.put(encodePng(image), 'png') }
  }
  async function rig(layer: RigPartLayer): Promise<RigPartLayer> {
    const shapes = new Map(layer.shapes.map(shape => [shape.id, shape]))
    const used = new Map<string, Set<string>>()
    for (const shape of layer.shapes) {
      const image = decodePng(await asset.blobs.get(shape.image))
      const colors = new Set<string>()
      for (let i = 0; i < image.data.length; i += 4) if (image.data[i + 3]) colors.add(rgbaColor(image.data, i))
      used.set(shape.id, colors)
    }
    const frames = Object.fromEntries(Object.entries(layer.frames).map(([id, placements]) => {
      if (layer.visible && kept.get(id)?.size && placements.length) {
        throw new Error('부위 리그가 있는 컷에서는 남긴 칸을 공유하는 부위 모양에 정확히 옮길 수 없습니다. 이 컷의 남긴 칸을 풀고 저장해 주세요.')
      }
      return [id, placements.map(placement => {
        if (!shapes.has(placement.shapeId) || !Object.keys(placement.swap).length) return placement
        const swap: Record<string, string> = {}
        for (const from of used.get(placement.shapeId) ?? []) {
          const key = color(from), to = color(placement.swap[from] ?? from)
          if (Object.hasOwn(swap, key) && swap[key] !== to) {
            throw new Error('부위 모양에서 한 색으로 합친 두 색을 이 컷에서는 다르게 쓰고 있습니다. 두 색을 다른 색으로 바꿔 주세요.')
          }
          swap[key] = to
        }
        return { ...placement, swap: Object.fromEntries(Object.entries(swap).filter(([from, to]) => from !== to)) }
      })]
    }))
    const next = { ...layer, frames, shapes: await Promise.all(layer.shapes.map(async shape => ({ ...shape, image: await picture(shape.image) }))) }
    if (layer.cutCleanup) next.cutCleanup = Object.fromEntries(Object.keys(layer.cutCleanup).flatMap(id => {
      const cleanup = currentCutCleanup(layer, id)
      return cleanup ? [[id, {
        source: cutCleanupSource(next, id),
        cells: cleanup.cells.map(cell => ({ ...cell, before: cell.before && color(cell.before), after: cell.after && color(cell.after) }))
      }]] : []
    }))
    return next
  }
  const layers = await Promise.all(doc.layers.map(async layer => {
    if (layer.kind === 'reference') return layer
    if (layer.kind === 'rig-part') return rig(layer)
    return { ...layer, cels: Object.fromEntries(await Promise.all(Object.entries(layer.cels).map(async ([id, cel]) => {
      const cells = layer.visible ? kept.get(id) : undefined
      return [id, { ...cel, image: await picture(cel.image, cells && { cells, x: cel.x, y: cel.y }) }]
    }))) }
  }))
  const layered = doc.layered && { ...doc.layered, layers: await Promise.all(doc.layered.layers.map(async layer => {
    const { body } = layer
    switch (body.kind) {
      case 'still': return { ...layer, body: { ...body, image: body.image && await picture(body.image) } }
      case 'frames': return { ...layer, body: { ...body, cuts: await Promise.all(body.cuts.map(async cut => ({ ...cut, image: await picture(cut.image) }))) } }
      case 'scroll': return { ...layer, body: { ...body, pattern: body.pattern && await picture(body.pattern) } }
      case 'values': return { ...layer, body: { ...body, layers: body.layers.map(value => ({
        ...value, colorRamp: value.colorRamp?.map(stop => {
          if (typeof stop.color === 'string') return { ...stop, color: color(stop.color) }
          const from = stop.color.palette === 'game' ? gamePalette[stop.color.index] : undefined
          return from && color(from) !== from ? { ...stop, color: color(from) } : stop
        })
      })) } }
    }
  })) }
  // Retained cells, as well as replaced ones, must be editable pencil colors.
  const palette = [...new Set([...doc.palette.map(color), ...doc.palette])]
  return { ...doc, palette, layers, ...(layered && { layered }),
    ...(doc.ramps && { ramps: doc.ramps.map(ramp => ({ ...ramp, colors: [...new Set(ramp.colors.map(color))] })) }) }
}
