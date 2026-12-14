import type { LayeredDoc } from '../../shared/layered/types'
import { effectLength } from '../../shared/layered/sample'
import { barSegments, barSpan, layerDisplayName, layerNow } from './layerModel'
import { effectBarSegments, effectBarSpan, effectLayerState } from './effectLayerModel'

/**
 * 반복 막대: one row per layer on one time scale. Frames are split by cut (yellow = the first cut of a loop), value and
 * scroll layers are one band per loop, a start offset is the gap before the first loop. The orange line is now; clicking
 * a bar moves time there, clicking a name picks the layer.
 */
export function RepeatBar({ doc, t, picked, onPick, onSeek, effect = null }: {
  doc: LayeredDoc
  t: number
  picked: string
  onPick: (id: string) => void
  onSeek: (t: number) => void
  /** 이펙트: one row per layer from its delay to the end of its life, on the effect's whole length; the character's cast as a marker. */
  effect?: { castMs: number } | null
}): React.JSX.Element {
  const length = effect ? effectLength(doc, effect.castMs) : 0
  const span = effect ? effectBarSpan(length) : barSpan(doc)
  const now = ((t % span) + span) % span
  const ticks = Array.from({ length: Math.floor(span / 600) + 1 }, (_, i) => i * 600)
  return (
    <section className={effect ? "repeat-bar repeat-bar-effect" : "repeat-bar"} aria-label="반복 막대">
      <div className="repeat-head">
        <h3>반복 막대</h3>
        <div className="side-row" aria-label="반복 막대 범례">
          {effect ? <>
            <span className="chip chip-wait">이펙트 {length}ms</span>
            <span className="chip chip-wait">막대 끝 · 사라짐</span>
            <span className="chip chip-wait">파란 선 · 시전 끝 {effect.castMs}ms</span>
          </> : <>
            <span className="chip chip-wait">노랑 · 첫 컷</span>
            <span className="chip chip-wait">이어진 띠 · 값과 흐르는 그림</span>
          </>}
          <span className="chip chip-wait">빈칸 · {effect ? '시작 지연' : '시작 어긋남'}</span>
          <span className="chip chip-wait">주황 선 · 지금</span>
        </div>
      </div>
      <div className="repeat-grid">
        <div className="repeat-ruler">
          <span />
          <div className="repeat-ticks">{ticks.map((tick) => <span key={tick} style={{ left: `${(tick / span) * 100}%` }}>{tick}</span>)}</div>
          <span className="hint">한 바퀴 · 지금</span>
        </div>
        {doc.layers.map((layer) => (
          <div className="repeat-row" key={layer.id} data-testid={`repeat-${layer.id}`}>
            <button type="button" aria-pressed={layer.id === picked} className={layer.id === picked ? 'repeat-name repeat-name-picked' : 'repeat-name'} onClick={() => onPick(layer.id)}>{layerDisplayName(layer.name, layer.body.kind)}</button>
            <div className="repeat-track" onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect()
              onSeek(Math.round(((event.clientX - box.left) / box.width) * span))
            }}>
              {(effect ? effectBarSegments(layer, span, effect.castMs) : barSegments(layer, span)).map((segment, i) => (
                <span key={i} className={`repeat-seg repeat-${segment.kind}`}
                  style={{ left: `${(segment.from / span) * 100}%`, width: `${((segment.to - segment.from) / span) * 100}%` }} />
              ))}
              {effect ? <span className="repeat-cast" style={{ left: `${Math.min(100, (effect.castMs / span) * 100)}%` }} /> : null}
              <span className="repeat-now" style={{ left: `${(now / span) * 100}%` }} />
            </div>
            <span className="repeat-time">{effect ? effectLayerState(layer, effect.castMs) : layerNow(layer, t)}
              {layer.id === picked ? ' · 고름' : ''}
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}
