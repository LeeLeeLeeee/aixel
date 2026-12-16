import type { ValueEffectCheck } from '../../../shared/effects/editor'
import type { EffectFile, EffectPalettes } from '../../../shared/effects/types'
import type { EffectSheetLayerJson } from '../../../shared/layered/types'
import { EFFECT_LAYER_ID } from '../../../shared/layered/validate'
import { hashJson } from '../../hash'
import { blankImage, encodePng, paste, pixelAt } from '../../png'
import { attachedTouch, compositeValueTouch, valueLayerSampler } from './touches'

// game-workbench packs the exported strip into a texture with this edge limit.
const GAME_SHEET_EDGE = 4096

export function prepareValueTouchSheets(doc: EffectFile, palettes: EffectPalettes, buildFiles: boolean,
  sent?: { document: EffectFile; palettes: EffectPalettes }, collectColors = false) {
  const sheets = new Map<string, { layer: EffectSheetLayerJson; bytes: Buffer | null }>()
  const sheetColors = new Set<string>()
  const problems: ValueEffectCheck[] = []
  const touchedIds = new Set((doc.touches ?? []).map(({ layerId }) => layerId))
  const usedIds = new Set(doc.layers.map(({ id }) => id))
  for (const layerId of touchedIds) {
    const touches = doc.touches!.filter((touch) => touch.layerId === layerId)
    const layer = doc.layers.find(({ id }) => id === layerId)
    if (!layer) {
      for (const { cutId } of touches) problems.push({
        level: 'block', text: `${layerId} 층의 손질이 끊겼습니다. 다른 컷에 붙이거나 버려 주세요.`,
        touch: { layerId, cutId, kind: 'detached' }
      })
      continue
    }
    try {
      const sampler = valueLayerSampler(doc, palettes, layer)
      const { cuts, anchor, loop, canvas: { width, height } } = sampler
      const byCut = new Map(touches.map((touch) => [touch.cutId, touch]))
      const problemsBefore = problems.length
      for (const touch of touches) {
        const cut = cuts.find(({ id }) => id === touch.cutId)
        if (!cut || !attachedTouch(touch, sampler.sample(cut))) {
          problems.push({ level: 'block',
            text: `${layerId} 층의 ${touch.timeMs}ms 손질이 끊겼습니다. 다른 컷에 붙이거나 버려 주세요.`,
            touch: { layerId, cutId: touch.cutId, kind: 'detached' } })
        }
      }
      if (problems.length > problemsBefore || layer.hidden) continue
      const columns = Math.min(cuts.length, Math.floor(GAME_SHEET_EDGE / width))
      if (height * Math.ceil(cuts.length / columns) > GAME_SHEET_EDGE) {
        problems.push({ level: 'block', text: `${layerId} 층의 게임용 시트가 4096×4096px을 넘습니다. 표본 크기나 컷 수를 줄여 주세요.` })
        continue
      }
      if (![anchor.x, anchor.y].every((n) => Number.isSafeInteger(n) && n >= -1024 && n <= 2048)) {
        problems.push({ level: 'block', text: `${layerId} 층의 시트 기준점이 -1024…2048px 범위를 벗어났습니다. 표본 원점을 층의 위치에 가깝게 옮겨 주세요.` })
        continue
      }
      const image = buildFiles ? blankImage(width * cuts.length, height) : null
      const sentLayer = sent?.document.layers.find(({ id }) => id === layerId)
      // Palette conversion changes the generated colors. The saved touch uses the original canvas and coordinates.
      const output = sent && sentLayer ? valueLayerSampler(sent.document, sent.palettes, sentLayer, sampler.canvas) : sampler
      for (const [index, cut] of cuts.entries()) {
        if (!image && (!collectColors || sheetColors.size > 256)) break
        const { image: base } = output.sample(cut)
        const touch = byCut.get(cut.id)
        const frame = touch ? compositeValueTouch(base, touch.pixels) : base
        if (image) paste(image, frame, index * width, 0, undefined, true)
        if (collectColors) {
          for (let y = 0; y < height && sheetColors.size <= 256; y++) {
            for (let x = 0; x < width && sheetColors.size <= 256; x++) {
              const color = pixelAt(frame, x, y)
              if (color) sheetColors.add(color.slice(0, 7))
            }
          }
        }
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
        durations: cuts.map(({ durationMs }) => durationMs), loop, anchor
      }
      sheets.set(layerId, { bytes: image ? encodePng(image) : null, layer: {
        style: 'sheet', id, trigger: layer.trigger, follow: layer.follow, delayMs: layer.delayMs, order: layer.order,
        offsetX: layer.offsetX, offsetY: layer.offsetY, scale: 1, lasts: loop ? 'cast' : 'once', sheet
      } })
    } catch (error) {
      problems.push({ level: 'block', text: `${layerId} 층의 손질을 붙일 수 없습니다. ${error instanceof Error ? error.message : String(error)}` })
    }
  }
  return { sheets, sheetColors, touchedIds, problems }
}
