import type { LayeredStageView, LoopLayer } from '../../shared/layered/types'
import type { StageResult, StageTarget, StageView } from '../../shared/stages'

/** What the stage screen hands the layer editor (m37-layers.md 3-5). A3 (`src/renderer/layers/`) fills this place. */
export interface LayersStageProps {
  target: StageTarget
  stage: StageView
  view: LayeredStageView
  /** The draft the screen shows; every save sends it as `seenHash`. Null before the draft exists. */
  seenHash: string | null
  busy: boolean
  /** Hands a save's reply back to the stage screen (`StageScreen` `applyStage`). */
  onApply: (result: StageResult) => void
}

const KIND_WORDS: Record<LoopLayer['body']['kind'], string> = { still: '정지', frames: '프레임', scroll: '흐르는 그림', values: '값' }

function stateWords(layer: LoopLayer): string {
  const { body } = layer
  const kind = `${KIND_WORDS[body.kind]}${layer.blend === 'add' ? ' · 더하기' : ''}`
  if (layer.base) return `${kind} · 바탕`
  const empty = body.kind === 'still' ? !body.image : body.kind === 'frames' ? body.cuts.length === 0 : body.kind === 'scroll' ? !body.pattern : false
  if (empty) return `${kind} · 비어 있음`
  return body.kind === 'frames' ? `${kind} · ${body.cuts.length}컷` : kind
}

/**
 * M37 레이어 편집 단계의 자리. The layer editor (A3) replaces the body of this component; until then it lists the layers
 * in words over the base picture so the stage can be opened, confirmed and handed on to 05 마무리.
 */
export function LayersStage({ view }: LayersStageProps): React.JSX.Element {
  return (
    <section className="layers-stage" aria-label="레이어 편집">
      <div className="layers-stage-base">
        <img src={view.base} alt="바탕 그림" style={{ imageRendering: 'pixelated', width: view.doc.canvas.width * 3, height: view.doc.canvas.height * 3 }} />
      </div>
      <ol className="layers-stage-list" aria-label="레이어 (위가 앞)">
        {view.doc.layers.map((layer) => (
          <li key={layer.id}><strong>{layer.name}</strong> <span className="hint">{stateWords(layer)}{layer.hidden ? ' · 숨김' : ''}</span></li>
        ))}
      </ol>
      <p className="hint">캔버스 {view.doc.canvas.width}×{view.doc.canvas.height}px · 레이어 {view.doc.layers.length}개. 레이어 편집 화면은 이 자리에 들어옵니다.</p>
    </section>
  )
}
