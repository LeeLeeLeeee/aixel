import { useLayoutEffect, useRef } from 'react'
import { baseLoopMs } from '../../../shared/layered/sample'
import type { LayeredDoc, LoopLayer } from '../../../shared/layered/types'
import { DragHandle } from './DragHandle'
import { useShown, type Draft } from './draft'
import { HandleTags } from './HandleTags'
import { loopMarks, patchLayer } from './layerHandleModel'

/** 「한 바퀴」 줄: 고른 레이어가 한 번 도는 동안. 컷 경계, 뿜는 간격, 끝(배속)과 시작 어긋남을 끕니다. */
export function LoopLane({ draft, doc, layerId, cut, pxPerMs, disabled, onCut }: {
  draft: Draft<LayeredDoc>; doc: LayeredDoc; layerId: string; cut: number; pxPerMs: number; disabled: boolean; onCut: (index: number) => void
}): React.JSX.Element | null {
  const find = (whole: LayeredDoc): LoopLayer | undefined => whole.layers.find(({ id }) => id === layerId)
  const layer = find(useShown(draft, doc))
  const band = useRef<HTMLSpanElement>(null)
  // 레이어를 고르면 바로 아래의 이 줄도 보이게 내립니다.
  useLayoutEffect(() => {
    const row = band.current?.closest('.ws-row'), rows = band.current?.closest('.ws-rows')
    if (!row || !rows) return
    const under = row.getBoundingClientRect().bottom - (rows.getBoundingClientRect().top + rows.clientHeight)
    if (under > 0) rows.scrollTop += under
  }, [])
  if (!layer) return null
  const { body, speed } = layer
  const x = (tau: number): number => ((layer.play?.delayMs ?? 0) + tau / speed) * pxPerMs
  const width = (ms: number): number => ms / speed * pxPerMs
  const marks = loopMarks(layer)
  const starts = body.kind === 'frames' ? body.cuts.map((_, i) => body.cuts.slice(0, i).reduce((sum, { durationMs }) => sum + durationMs, 0)) : []
  return <>
    <span ref={band} className="d4-loop" aria-hidden="true" style={{ left: x(0), width: width(baseLoopMs(body)) }} />
    {body.kind === 'frames' ? body.cuts.map(({ durationMs }, i) => <button key={i} type="button" className="d4-touch-cut d4-loop-cut" aria-label={`한 바퀴 · 컷 ${i + 1}`}
      title={`컷 ${i + 1} · ${durationMs}ms`} aria-pressed={i === cut} style={{ left: x(starts[i]), width: width(durationMs) }} onClick={() => onCut(i)}>{i + 1}</button>) : null}
    {body.kind === 'values' ? Array.from({ length: body.variants - 1 }, (_, i) =>
      <span key={i} className="d4-lap" aria-hidden="true" style={{ left: x((i + 1) * body.everyMs) }} />) : null}
    {marks.map(({ key, label, ms, text }) => <DragHandle key={key} name={key} className="d4-loop-mark" label={`${label} 끌기`} value={text}
      disabled={disabled} style={{ left: ((layer.play?.delayMs ?? 0) + ms) * pxPerMs }}
      start={() => {
        const from = draft.from(doc)
        const start = from && find(from)
        const mark = start && loopMarks(start).find((item) => item.key === key)
        if (!from || !mark) return null
        return {
          move: (dx, _dy, { alt }) => draft.show(dx ? patchLayer(from, layerId, () => mark.set(mark.ms + dx / pxPerMs, alt)) : from),
          end: () => draft.drop(`${layer.name} ${label} 바꾸기`), cancel: draft.cancel
        }
      }}
      nudge={(dx, dy, big) => {
        const from = draft.from(doc)
        const start = from && find(from)
        const mark = start && loopMarks(start).find((item) => item.key === key)
        if (from && mark) draft.show(patchLayer(from, layerId, () => mark.nudge((dx || -dy) * (big ? 8 : 1))))
      }}
      settle={() => draft.drop(`${layer.name} ${label} 바꾸기`)} />)}
    <HandleTags track of={layerId} disabled={disabled} tags={marks.map(({ key, label, number: { set, ...number } }) => ({ key, label, numbers: [{ ...number,
      save: (value) => {
        const from = draft.from(doc)
        if (!from) return
        draft.show(patchLayer(from, layerId, () => set(value)))
        draft.drop(`${layer.name} ${label} 바꾸기`)
      } }] }))} />
  </>
}
