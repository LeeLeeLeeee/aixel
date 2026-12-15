import type { EffectFile, EffectPalettes } from '../../../shared/effects/types'
import type { EffectSheetLayerJson } from '../../../shared/layered/types'
import { EFFECT_LAYER_ID } from '../../../shared/layered/validate'
import { hashJson } from '../../hash'
import { blankImage, encodePng, paste } from '../../png'
import { attachedTouch, compositeValueTouch, valueLayerSampler, valueSampleColors } from './touches'

export function prepareValueTouchSheets(doc: EffectFile, palettes: EffectPalettes, buildFiles: boolean) {
  const sheets = new Map<string, { layer: EffectSheetLayerJson; colors: Map<string, number>; bytes: Buffer | null }>()
  const problems: string[] = []
  const touchedIds = new Set((doc.touches ?? []).map(({ layerId }) => layerId))
  const usedIds = new Set(doc.layers.map(({ id }) => id))
  for (const layerId of touchedIds) {
    const touches = doc.touches!.filter((touch) => touch.layerId === layerId)
    const layer = doc.layers.find(({ id }) => id === layerId)
    if (!layer) {
      problems.push(`${layerId} 층의 손질이 끊겼습니다. 다른 컷에 붙이거나 버려 주세요.`)
      continue
    }
    try {
      const sampler = valueLayerSampler(doc, palettes, layer)
      const { cuts, canvas: { width, height, origin } } = sampler
      const byCut = new Map(touches.map((touch) => [touch.cutId, touch]))
      const problemsBefore = problems.length
      for (const touch of touches) {
        const cut = cuts.find(({ id }) => id === touch.cutId)
        if (!cut || !attachedTouch(touch, sampler.sample(cut))) {
          problems.push(`${layerId} 층의 ${touch.timeMs}ms 손질이 끊겼습니다. 다른 컷에 붙이거나 버려 주세요.`)
        }
      }
      if (problems.length > problemsBefore) continue
      const image = buildFiles ? blankImage(width * cuts.length, height) : null
      const colors = new Map<string, number>()
      for (const [index, cut] of cuts.entries()) {
        const sample = sampler.sample(cut)
        const touch = byCut.get(cut.id)
        const composite = touch ? compositeValueTouch(sample.image, touch.pixels) : sample.image
        for (const [color, count] of valueSampleColors(composite)) colors.set(color, (colors.get(color) ?? 0) + count)
        if (image) paste(image, composite, index * width, 0, undefined, true)
      }
      // The value editor's UUID-based layer IDs can exceed the sheet format's 32-character limit.
      let id = layerId
      if (!EFFECT_LAYER_ID.test(layerId)) {
        let attempt = 0
        do id = `value-${hashJson([layerId, attempt++]).slice(0, 26)}`
        while (usedIds.has(id))
        usedIds.add(id)
      }
      const sheet: EffectSheetLayerJson['sheet'] = {
        file: `layers/${id}.png`, frameWidth: width, frameHeight: height, frameCount: cuts.length,
        durations: cuts.map(({ durationMs }) => durationMs), loop: false, anchor: { x: -origin.x || 0, y: -origin.y || 0 }
      }
      sheets.set(layerId, { colors, bytes: image ? encodePng(image) : null, layer: {
        style: 'sheet', id, trigger: layer.trigger, follow: layer.follow, delayMs: layer.delayMs, order: layer.order,
        offsetX: 0, offsetY: 0, scale: 1, lasts: 'once', sheet
      } })
    } catch (error) {
      problems.push(`${layerId} 층의 손질을 붙일 수 없습니다. ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { sheets, touchedIds, problems }
}
