import type { LayeredDoc } from '../../shared/layered/types'
import { barSegments, barSpan, layerNow } from './layerModel'

/**
 * 반복 막대: one row per layer on one time scale. Frames are split by cut (yellow = the first cut of a loop), value and
 * scroll layers are one band per loop, a start offset is the gap before the first loop. The orange line is now; clicking
 * a bar moves time there, clicking a name picks the layer.
 */
export function RepeatBar({ doc, t, picked, onPick, onSeek }: {
  doc: LayeredDoc
  t: number
  picked: string
  onPick: (id: string) => void
  onSeek: (t: number) => void
}): React.JSX.Element {
  const span = barSpan(doc)
  const now = ((t % span) + span) % span
  const ticks = Array.from({ length: Math.floor(span / 600) + 1 }, (_, i) => i * 600)
  return (
    <section className="repeat-bar" aria-label="반복 막대">
      <div className="repeat-head">
        <h3>반복 막대</h3>
        <span className="hint">레이어마다 자기 길이로 반복 · 노랑 = 한 바퀴 첫 컷 · 값과 흐르는 그림은 이어진 띠 · 줄 앞 빈칸 = 시작 어긋남 · 주황 선 = 지금</span>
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
              {barSegments(layer, span).map((segment, i) => (
                <span key={i} className={`repeat-seg repeat-${segment.kind}`}
                  style={{ left: `${(segment.from / span) * 100}%`, width: `${((segment.to - segment.from) / span) * 100}%` }} />
              ))}
              <span className="repeat-now" style={{ left: `${(now / span) * 100}%` }} />
            </div>
            <span className="repeat-time">{layerNow(layer, t)}</span>
          </div>
        ))}
      </div>
    </section>
  )
}
