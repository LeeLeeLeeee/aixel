import type { KindPixelizationSize, PixelizationRequest, StyleImageRef } from '../../shared/styles'
import { outlineRule, type AssetHandle } from '../asset'
import { hashJson } from '../hash'
import { readKindRequest } from './kinds'
import type { ReferenceFit } from './designRedraw'

export interface KindPixelizationPin {
  runId: string
  settingsHash: string
  targetSize: KindPixelizationSize
  sourceKind: PixelizationRequest['source']
  source: StyleImageRef
  result: StyleImageRef
  palette: string[]
  referenceFit?: ReferenceFit
}

export async function readKindPixelization(asset: AssetHandle) {
  if (asset.meta.method !== 'pixel' || !['item', 'prop', 'effect'].includes(asset.meta.kind)) return null
  const request = await readKindRequest(asset)
  if (!request || request.settings.kind !== asset.meta.kind ||
      (request.settings.kind === 'effect' && request.layered)) return null
  const { defaults, fit, settings, palette } = request
  const targetSize: KindPixelizationSize = { ...defaults.canvas, kind: settings.kind }
  const outline = outlineRule(asset.meta)
  const { footprint, tileSize, heightAllowance, view } = settings.kind === 'prop' ? settings.prop : {}
  const settingsHash = hashJson({ targetSize, fit, outline, palette: defaults.palette, maxColors: defaults.maxColors,
    footprint, tileSize, heightAllowance, view })
  return { targetSize, settingsHash, defaults, fit, palette }
}
