import { EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE } from '../../../shared/effects/editor'
import type { EffectFile } from '../../../shared/effects/types'
import { effectPaletteProblems, resolveEffectColor } from '../../../shared/effects/validate'
import type { StageDef } from '../../../shared/stages'
import { asRecord } from '../../../shared/json'
import type { DrawingMethod } from '../../method'
import { documentHash } from '../../stage'
import { exportEffectValues } from './export'
import { effectPreviewPng } from './preview'
import { parseValueEffectDocument as parseDocument } from './touchDocument'
import { effectPalettesFor } from './index'

const stages: StageDef[] = [{
  id: EFFECT_VALUES_STAGE, label: '값 맞추기', runner: 'human',
  inputs: [], candidates: false, editable: true, branch: 'base', autoNext: null
}]

export const effectValuesMethod: DrawingMethod<EffectFile> = {
  id: EFFECT_VALUES_METHOD,
  label: '값으로 만들기',
  exportStage: EFFECT_VALUES_STAGE,
  graph: () => ({ kind: 'effect', method: EFFECT_VALUES_METHOD, exportStage: EFFECT_VALUES_STAGE, stages }),
  kindSettingsProblem: (kind) => kind === 'effect' ? null : '값으로 만드는 방식은 이펙트에서 쓸 수 있습니다.',
  parseDocument,
  versionDocument: (doc) => doc,
  typedEdits: true,
  async applyChange(doc, change, _ctx, direction) {
    const changeRecord = asRecord(change, '이펙트 편집')
    if (changeRecord.type !== 'effect-values') throw new Error('알 수 없는 이펙트 편집입니다.')
    const before = parseDocument(changeRecord.before)
    const after = parseDocument(changeRecord.after)
    if (before.id !== after.id) throw new Error('이펙트 ID는 바꿀 수 없습니다.')
    const from = direction === 'forward' ? before : after
    if (documentHash(doc) !== documentHash(from)) throw new Error('편집을 시작한 뒤 작업본이 바뀌었습니다.')
    const recorded = { type: 'effect-values', before, after }
    return { doc: direction === 'forward' ? after : before, recorded }
  },
  async commitBlockers(doc, { stage }) {
    if (!doc.layers.some((layer) => !layer.hidden)) return ['보이는 층을 하나 이상 남겨 주세요.']
    return effectPaletteProblems(doc, stage ? await effectPalettesFor(stage.asset) : {})
  },
  async usedPaletteColors(doc, { stage }) {
    const palettes = stage ? await effectPalettesFor(stage.asset) : {}
    return doc.layers.flatMap((layer) => {
      if (layer.hidden || layer.style === 'trail') return []
      const ramp = layer.colorRamp?.map(({ color }) => resolveEffectColor(color, palettes)) ?? []
      const colors = ramp.filter((color): color is string => color !== null)
      if (!ramp.length || colors.length !== ramp.length) {
        colors.push(...(layer.style === 'sparks' ? layer.params.colors : [layer.params.color]))
      }
      if (layer.style === 'orb') colors.push(layer.params.core)
      return colors
    })
  },
  async renderPreview(doc, { stage }) {
    return effectPreviewPng(doc, stage ? await effectPalettesFor(stage.asset) : {})
  },
  placeMarks: () => [],
  exportFiles: exportEffectValues
}
