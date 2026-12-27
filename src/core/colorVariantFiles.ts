import { join } from 'node:path'
import type { ColorVariantEdits, VariantPalette } from '../shared/colorVariant'
import type { AssetHandle } from './asset'
import { exists, readJson } from './fsx'

export interface ColorVariantRecord extends ColorVariantEdits {
  schemaVersion: 1 | 2
  sourceConfiguration?: number
  sourceStage?: string
  palette?: VariantPalette
  sourceName?: string
  sourceSnapshot: string
  sourceVersions: Record<string, number>
}

export const colorVariantPath = (asset: AssetHandle) => join(asset.dir, 'color-variant.json')

export async function readColorVariant(asset: AssetHandle): Promise<ColorVariantRecord | null> {
  if (!asset.meta.variantOf || !await exists(colorVariantPath(asset))) return null
  return await readJson(colorVariantPath(asset)) as ColorVariantRecord
}
