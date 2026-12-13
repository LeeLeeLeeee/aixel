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

type Crop = { x: number; y: number; w: number; h: number; zoom: number }

/** Room left round the cells that change, so the joint and its seam show in the crop. */
const CROP_MARGIN = 3

/**
 * W70b 23번: the part of the picture the turn changes (the cells that differ between the three pictures), with a small
 * margin, drawn as large as the box allows in whole steps, so a ±15° turn and an opening seam can be seen.
 */
export function turnCrop(pictures: ImageData[], boxW: number, boxH: number): Crop | null {
  const first = pictures[0]
  if (!first) return null
  const { width, height } = first
  let x0 = width, y0 = height, x1 = -1, y1 = -1
  for (let i = 0; i < width * height; i++) {
    const p = i * 4
    const differs = pictures.some((pic) => pic.data[p] !== first.data[p] || pic.data[p + 1] !== first.data[p + 1] || pic.data[p + 2] !== first.data[p + 2] || pic.data[p + 3] !== first.data[p + 3])
    if (!differs) continue
    const x = i % width, y = Math.floor(i / width)
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y)
  }
  if (x1 < 0) return null
  const x = Math.max(0, x0 - CROP_MARGIN), y = Math.max(0, y0 - CROP_MARGIN)
  const w = Math.min(width, x1 + CROP_MARGIN + 1) - x, h = Math.min(height, y1 + CROP_MARGIN + 1) - y
  const zoom = Math.max(1, Math.floor(Math.min(boxW / w, boxH / h)))
  return { x, y, w, h, zoom }
}

function readPixels(src: string): Promise<ImageData | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) return resolve(null)
      ctx.drawImage(img, 0, 0)
      resolve(ctx.getImageData(0, 0, canvas.width, canvas.height))
    }
    img.onerror = () => resolve(null)
    img.src = src
  })
}

const BOX_H = 72

/** A fixed area: three boxes when there are pictures, otherwise the words; the row does not move either way. */
export function TurnRow({ state, boxW, label }: { state: TurnState; boxW: number; label: string }): React.JSX.Element {
  const gap = 8
  const [mode, setMode] = useState<CompareMode>('split')
  const [opacity, setOpacity] = useState(50)
  const [crop, setCrop] = useState<Crop | null>(null)
  const current = state.images?.find((image) => image.deg === 0)
  useEffect(() => {
    let live = true
    const images = state.images
    if (!images) return
    void Promise.all(images.map((image) => readPixels(image.src))).then((pictures) => {
      if (!live) return
      const read = pictures.filter((p): p is ImageData => p !== null)
      setCrop(read.length === images.length ? turnCrop(read, boxW, BOX_H) : null)
    })
    return () => {
      live = false
    }
  }, [state.images, boxW])
  /** One picture: the crop drawn at its zoom, or the whole picture at 1× while there is none. */
  const picture = (src: string, className: string, style?: React.CSSProperties): React.JSX.Element => crop ? (
    <span className={className} style={{ ...style, width: crop.w * crop.zoom, height: crop.h * crop.zoom, overflow: 'hidden', display: 'block' }}>
      <img src={src} alt="" style={{ display: 'block', maxWidth: 'none', imageRendering: 'pixelated', transformOrigin: '0 0', transform: `scale(${crop.zoom}) translate(${-crop.x}px, ${-crop.y}px)` }} />
    </span>
  ) : <img className={className} src={src} alt="" style={style} />
  return (
    <>
      <div className="ed-preview-compare">
        <span className="dim-text ed-turn-label">
          {label} · {crop ? `둘레 ${crop.zoom}배` : '1배'}
          {state.images && state.text ? <span className="ed-turn-busy">다시 그리는 중</span> : null}
        </span>
        <CompareView pair={!!current} mode={mode} setMode={setMode} opacity={opacity} setOpacity={setOpacity} separate="나란히" />
      </div>
      <div className="ed-turn-pics" style={{ width: boxW * 3 + gap * 2, gap }}>
        {state.images ? (
          state.images.map((image) => (
            <figure key={image.deg} className="ed-turn-fig">
              <span className="ed-preview-box" role="img" aria-label={image.label} style={{ width: boxW, background: '#0b0f15' }}>
                {picture(image.src, 'ed-turn-img')}
                {mode === 'overlay' && current && image.deg !== 0
                  ? picture(current.src, 'ed-turn-img ed-preview-upper', { opacity: opacity / 100 }) : null}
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
