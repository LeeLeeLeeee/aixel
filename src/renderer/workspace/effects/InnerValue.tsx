import { useMemo, useState } from 'react'
import { STYLE_LABEL } from '../../../shared/effects/params'
import type { EffectLayer } from '../../../shared/effects/types'
import type { SampleSources } from '../../../shared/layered/sample'
import type { LayeredDoc, LoopLayer } from '../../../shared/layered/types'
import { partOf, type Draft } from './draft'
import { patchLayer } from './layerHandleModel'
import { ValueCurves } from './ValueCurves'
import { LayerChoices } from './ValueEffectsWorkspace'
import { ValueHandleNumbers } from './ValueHandles'

export interface InnerValue { layer: EffectLayer; draft: Draft<EffectLayer> }

/** 값 레이어 안에서 고른 움직임 하나. 문서 초안의 그 부분만 끕니다. */
export function useInnerValue(draft: Draft<LayeredDoc>, doc: LayeredDoc, layer: LoopLayer | undefined): {
  inner: InnerValue | null; innerId: string | null; setInnerId: (id: string | null) => void
} {
  const [innerId, setInnerId] = useState<string | null>(null)
  const innerLayer = layer?.body.kind === 'values' ? layer.body.layers.find(({ id }) => id === innerId) : undefined
  const inner = useMemo(() => {
    if (!layer || !innerLayer) return null
    const valuesOf = (whole: LayeredDoc): EffectLayer[] => {
      const body = whole.layers.find(({ id }) => id === layer.id)?.body
      return body?.kind === 'values' ? body.layers : []
    }
    return { layer: innerLayer, draft: partOf<LayeredDoc, EffectLayer>(draft, doc, (whole) => valuesOf(whole).find(({ id }) => id === innerLayer.id) ?? null,
      (whole, value) => patchLayer(whole, layer.id, (item) => item.body.kind === 'values'
        ? { ...item, body: { ...item.body, layers: item.body.layers.map((old) => old.id === value.id ? value : old) } } : item), layer.name) }
  }, [draft, doc, layer, innerLayer])
  return { inner, innerId, setInnerId }
}

export function InnerDetails({ layer, draft, palettes, disabled, onChange }: {
  layer: EffectLayer; draft: Draft<EffectLayer>; palettes: NonNullable<SampleSources['palettes']>; disabled: boolean
  onChange: (next: EffectLayer, reason: string) => void
}): React.JSX.Element {
  return <section className="d4-details-group" aria-label="고른 값 레이어">
    <h3>{STYLE_LABEL[layer.style]}</h3>
    <ValueHandleNumbers draft={draft} layer={layer} times disabled={disabled} onChange={onChange} />
    <LayerChoices layer={layer} disabled={disabled} onChange={onChange} />
    <ValueCurves draft={draft} layer={layer} palettes={palettes} disabled={disabled} onChange={onChange} />
  </section>
}
