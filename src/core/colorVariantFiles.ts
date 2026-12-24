import { join } from 'node:path'
import { applyVariantColors, rgbaColor, type ColorVariantEdits } from '../shared/colorVariant'
import type { AssetHandle } from './asset'
import { exists, readJson } from './fsx'
import type { MethodExport } from './method'
import { decodePng, encodePng } from './png'

export interface ColorVariantRecord extends ColorVariantEdits {
  schemaVersion: 1
  sourceName?: string
  sourceSnapshot: string
  sourceVersions: Record<string, number>
}

export const colorVariantPath = (asset: AssetHandle) => join(asset.dir, 'color-variant.json')

export async function readColorVariant(asset: AssetHandle): Promise<ColorVariantRecord | null> {
  if (!asset.meta.variantOf || !await exists(colorVariantPath(asset))) return null
  return await readJson(colorVariantPath(asset)) as ColorVariantRecord
}

export async function recolorBundle<T extends MethodExport>(asset: AssetHandle, out: T): Promise<T> {
  const edits = await readColorVariant(asset)
  if (!edits) return out
  const used = new Set<string>()
  for (const file of out.files) {
    if (!file.path.endsWith('.png')) continue
    const image = decodePng(file.bytes)
    applyVariantColors(image.data, edits.colors, new Set(edits.kept[file.path]))
    for (let i = 0; i < image.data.length; i += 4) if (image.data[i + 3]) used.add(rgbaColor(image.data, i))
    file.bytes = encodePng(image)
  }
  const palette = out.assetJson.palette as { file: string | null; colors: string[] } | undefined
  if (palette && Array.isArray(palette.colors)) {
    const colors = [...new Set([...used, ...palette.colors.map(color => edits.colors[color] ?? color)])]
    if (used.size > 256) throw new Error('그림에 색이 256개를 넘습니다. 색을 줄인 뒤 보내 주세요.')
    out.assetJson.palette = { ...palette, colors: colors.slice(0, 256) }
  }
  return out
}
