import { useEffect, useState } from 'react'
import type { EditorTarget, EditorTurnImage } from '../../shared/editor'
import { CompareView, type CompareMode } from '../stage/Picture'

/** What 「±15° 돌려 보기」 shows: the pictures, or one line of words while they are drawn or when they cannot be. */
export type TurnState = { images: EditorTurnImage[] | null; text: string | null }

/**
 * Asks the app for the chosen part turned −15°, 0° and +15° (Python) a moment after the part, the cut or the draft
 * changes. `why` is the view's reason the preview is off; then nothing is asked.
 */
export function useTurnPreview(target: EditorTarget, partId: string | null, partName: string | null, key: string, why: string | null): TurnState {
  const [state, setState] = useState<TurnState>({ images: null, text: null })
  useEffect(() => {
    if (why) return setState({ images: null, text: why })
    if (!partId) return setState({ images: null, text: '돌려 볼 부위를 고르세요' })
    let live = true
    setState((s) => ({ images: s.images, text: `${partName ?? partId} 돌려 보는 중` }))
    const timer = setTimeout(() => {
      void window.aixelEditor.editorTurnPreview(target, partId).then((result) => {
        if (!live) return
        if (!result.ok) return setState({ images: null, text: `돌려 보지 못했습니다: ${result.error}` })
        setState({ images: result.images, text: null })
      })
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [target, partId, partName, key, why])
  return state
}

/** A fixed area: three boxes when there are pictures, otherwise the words; the row does not move either way. */
export function TurnRow({ state, boxW, label }: { state: TurnState; boxW: number; label: string }): React.JSX.Element {
  const gap = 8
  const [mode, setMode] = useState<CompareMode>('split')
  const [opacity, setOpacity] = useState(50)
  const current = state.images?.find((image) => image.deg === 0)
  return (
    <>
      <div className="ed-preview-compare">
        <span className="dim-text ed-turn-label">
          {label}
          {state.images && state.text ? <span className="ed-turn-busy">다시 그리는 중</span> : null}
        </span>
        <CompareView pair={!!current} mode={mode} setMode={setMode} opacity={opacity} setOpacity={setOpacity} separate="나란히" />
      </div>
      <div className="ed-turn-pics" style={{ width: boxW * 3 + gap * 2, gap }}>
        {state.images ? (
          state.images.map((image) => (
            <figure key={image.deg} className="ed-turn-fig">
              <span className="ed-preview-box" style={{ width: boxW, background: '#0b0f15' }}>
                <img className="ed-turn-img" src={image.src} alt={image.label} />
                {mode === 'overlay' && current && image.deg !== 0
                  ? <img className="ed-turn-img ed-preview-upper" src={current.src} alt="" style={{ opacity: opacity / 100 }} /> : null}
              </span>
              <figcaption>{image.label}</figcaption>
            </figure>
          ))
        ) : (
          <p className="dim-text ed-turn-note">{state.text ?? ' '}</p>
        )}
      </div>
    </>
  )
}
