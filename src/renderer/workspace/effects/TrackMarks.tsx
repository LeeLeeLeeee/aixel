import type { EffectLayer } from '../../../shared/effects/types'
import { DragHandle } from './DragHandle'
import { useShown, type Draft } from './draft'
import { HandleTags } from './HandleTags'
import type { TagNumber } from './placeTags'
import { barNumbers, timeMarks } from './valueTime'

/** 고른 값 레이어의 막대 안 동그라미: 쓸고 가는 시간, 맥동 주기, 잔상 간격, 꼬리, 펼침 시간. */
export function ValueTimeMarks({ draft, layer: saved, pxPerMs, disabled }: {
  draft: Draft<EffectLayer>; layer: EffectLayer; pxPerMs: number; disabled: boolean
}): React.JSX.Element {
  const layer = useShown(draft, saved)
  const find = (from: EffectLayer, key: string) => timeMarks(from).find((mark) => mark.key === key)
  const numberOf = (reason: string, { set, ...number }: Omit<TagNumber, 'save'> & { set: (value: number) => EffectLayer }): TagNumber => ({ ...number, save: (value) => {
    if (!draft.from(saved)) return
    draft.show(set(value))
    draft.drop(`${reason} 바꾸기`)
  } })
  return <>{timeMarks(layer).map(({ key, label, ms, text, step }) => <DragHandle key={key} name={key} className="d4-time-mark" label={`${label} 끌기`} value={text}
    disabled={disabled} style={{ left: (layer.delayMs + ms) * pxPerMs }}
    start={() => {
      const from = draft.from(saved)
      const mark = from && find(from, key)
      if (!mark) return null
      return {
        move: (dx, _dy, { alt }) => {
          const wanted = mark.ms + dx / pxPerMs
          draft.show(mark.set(alt ? wanted : Math.round(wanted / mark.step) * mark.step))
        },
        end: () => draft.drop(`${label} 바꾸기`), cancel: draft.cancel
      }
    }}
    nudge={(dx, dy, big) => {
      const from = draft.from(saved)
      const mark = from && find(from, key)
      if (mark) draft.show(mark.set(mark.ms + (dx || -dy) * step * (big ? 8 : 1)))
    }}
    settle={() => draft.drop(`${label} 바꾸기`)} />)}
    <HandleTags track of={layer.id} disabled={disabled} tags={[...timeMarks(layer).map(({ key, label, number }) => ({ key, label, numbers: [numberOf(label, number)] })),
      { key: 'bar', label: '', numbers: barNumbers(layer).map((number) => numberOf(number.name, number)) }]} /></>
}
