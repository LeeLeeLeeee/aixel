import type { LayeredDoc } from '../../shared/layered/types'
import { effectLength } from '../../shared/layered/sample'
import { barSegments, barSpan, layerNow } from './layerModel'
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
    <section className="repeat-bar" aria-label="반복 막대">
      <div className="repeat-head">
        <h3>반복 막대</h3>
        <span className="hint">{effect
          ? `이펙트 전체 ${length}ms · 줄 앞 빈칸 = 시작 지연 · 줄이 끝나면 사라짐 · 파란 선 = 시전 끝(${effect.castMs}ms) · 주황 선 = 지금`
          : '레이어마다 자기 길이로 반복 · 노랑 = 한 바퀴 첫 컷 · 값과 흐르는 그림은 이어진 띠 · 줄 앞 빈칸 = 시작 어긋남 · 주황 선 = 지금'}</span>
      </div>
      <div className="repeat-grid">
        <span />
        <div className="repeat-ticks">{ticks.map((tick) => <span key={tick} style={{ left: `${(tick / span) * 100}%` }}>{tick}</span>)}</div>
        <span className="hint">한 바퀴 · 지금</span>
        {doc.layers.map((layer) => (
          <div className="repeat-row" key={layer.id} data-testid={`repeat-${layer.id}`}>
            <button type="button" className={layer.id === picked ? 'repeat-name repeat-name-picked' : 'repeat-name'} onClick={() => onPick(layer.id)}>{layer.name}</button>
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
            <span className="repeat-time">{effect ? effectLayerState(layer, effect.castMs) : layerNow(layer, t)}</span>
          </div>
        ))}
      </div>
    </section>
  )
}
