import type { KindPixelizationSize, PixelizationRequest, StyleImageRef } from '../../shared/styles'
import { isPortrait } from '../../shared/initialPose'
import { readCharacterSpec } from './character'
import { outlineRule, type AssetHandle } from '../asset'
import { hashJson } from '../hash'
import type { PixelDocument } from '../methods/pixel/document'
import { StageStore } from '../stage'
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
  /** W174: painted on the grid, not shrunk. 03 정리 checks it and leaves its cells alone. */
  drawn?: true
}

/** W174: a picture painted on the grid keeps its own outline colours, unless the person set 「검은 외곽선 두르기」. */
export async function drawnOutlineRule(asset: AssetHandle): Promise<'darkest' | null> {
  if (asset.meta.outline !== undefined) return outlineRule(asset.meta)
  const design = await new StageStore<PixelDocument>(asset, '01-design').latestVersion()
  return design?.kindPixelization?.drawn ? null : outlineRule(asset.meta)
}

export async function readKindPixelization(asset: AssetHandle) {
  if (asset.meta.method !== 'pixel') return null
  if (asset.meta.kind === 'character') {
    const { composition } = asset.meta
    if (!isPortrait(composition)) return null
    const { defaults, palette } = await readCharacterSpec(asset)
    const targetSize: KindPixelizationSize = { ...defaults.canvas, kind: 'character' }
    const fit = 'object' as const
    const settingsHash = hashJson({ targetSize, fit, composition, outline: outlineRule(asset.meta),
      palette: defaults.palette, maxColors: defaults.maxColors, paletteRef: palette })
    return { targetSize, settingsHash, defaults, fit, palette }
  }
  if (!['item', 'prop', 'effect'].includes(asset.meta.kind)) return null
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
