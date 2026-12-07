import { join } from 'node:path'
import { openAsset } from '../../asset'
import { writeFileAtomic } from '../../fsx'
import type { Library } from '../../library'
import { encodePng } from '../../png'
import { StageStore } from '../../stage'
import type { LayerKind, PixelDocument } from './document'
import { PIXEL_EXPORT_STAGE } from './index'
import { PREVIEW_KINDS, renderFrame } from './render'

export type PngExportMode = 'merged' | 'frames' | 'layers'

export async function exportPixelPng(
  lib: Library,
  assetId: string,
  output: string,
  options: { mode: PngExportMode; frame?: string; version?: number }
): Promise<number> {
  const asset = await openAsset(lib, assetId)
  if (asset.meta.method !== 'pixel') throw new Error('픽셀 에셋만 PNG로 내보낼 수 있습니다')
  const stage = new StageStore<PixelDocument>(asset, PIXEL_EXPORT_STAGE)
  const source = options.version !== undefined ? await stage.readVersion(options.version)
    : await stage.hasDraft() ? await stage.readDraft()
    : await stage.latestVersion()
  if (!source) throw new Error('내보낼 작업본이나 확정판이 없습니다')

  const doc = source.document
  const ctx = { blobs: asset.blobs }
  const frames = doc.frames.map((frame, index) => ({ frame, number: fileNumber(index) }))
  const selected = options.frame === undefined ? frames : frames.filter(({ frame }) => frame.id === options.frame)
  if (!selected.length) throw new Error(`없는 프레임: ${options.frame}`)
  const write = async (path: string, document: PixelDocument, frame: string, kinds: readonly LayerKind[]) => {
    await writeFileAtomic(path, encodePng(await renderFrame(document, ctx, frame, kinds)))
  }
  if (options.mode === 'merged') {
    await write(output, doc, selected[0].frame.id, PREVIEW_KINDS)
    return 1
  }
  for (const { frame, number } of selected) {
    if (options.mode === 'frames') {
      await write(join(output, `frame-${number}.png`), doc, frame.id, PREVIEW_KINDS)
      continue
    }
    for (const [index, layer] of doc.layers.entries()) {
      const singleLayer = { ...doc, layers: [{ ...layer, visible: true }] }
      await write(join(output, `frame-${number}-layer-${fileNumber(index)}.png`), singleLayer, frame.id, [layer.kind])
    }
  }
  return options.mode === 'frames' ? selected.length : selected.length * doc.layers.length
}

function fileNumber(index: number): string {
  return String(index + 1).padStart(4, '0')
}
