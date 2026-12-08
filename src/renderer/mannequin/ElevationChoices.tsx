import { useEffect, useRef } from 'react'
import { opaqueBox } from '../../shared/mannequinHandles'
import { fitToBox, guideRgba, partMask, posedModel } from '../../shared/mannequinModel'
import type { MannequinFit } from '../../shared/mannequin'

/** M10f (design 6-3, 12-1의 1): the height angles shown side by side; the game's default is one of them. */
export const ELEVATION_CHOICES = [20, 30, 40, 50] as const

/**
 * The model at `elevation`, rescaled to the 04 picture's painted box so only the shape differs between choices. The ground
 * stays where it is across (M12c): turning the camera up or down moves nothing sideways, so a hand-moved 모형 keeps its place.
 */
export function atElevation(fit: MannequinFit, elevation: number, picture: ImageData | null): MannequinFit {
  const turned = { ...fit, view: { ...fit.view, elevation } }
  const box = picture && opaqueBox(picture)
  if (!box) return turned
  const placed = fitToBox(turned, box)
  return { ...turned, scale: placed.scale, ground: { x: fit.ground.x, y: placed.ground.y } }
}

function draw(canvas: HTMLCanvasElement, fit: MannequinFit, picture: ImageData | null, width: number, height: number): void {
  const mask = partMask(fit, posedModel(fit), width, height)
  const guide = guideRgba(mask, null)
  const cells = new ImageData(width, height)
  for (let i = 0; i < width * height; i++) {
    const p = picture && i * 4 < picture.data.length ? picture.data.subarray(i * 4, i * 4 + 4) : null
    const g = guide.subarray(i * 4, i * 4 + 4)
    if (g[3] > 0 && (!p || p[3] === 0)) cells.data.set([g[0], g[1], g[2], 200], i * 4)
    else if (g[3] > 0 && p) cells.data.set([(g[0] + p[0]) >> 1, (g[1] + p[1]) >> 1, (g[2] + p[2]) >> 1, 255], i * 4)
    else if (p && p[3] > 0) cells.data.set(p, i * 4)
  }
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')?.putImageData(cells, 0, 0)
}

/**
 * 「내려다보는 각도」: the guide at each choice over the 04 picture at 1×, side by side. Pointing at one shows it in the
 * large overlay; pressing it saves that angle (and the scale that keeps the 04 height) as one edit.
 */
export function ElevationChoices({ fit, picture, canvas, disabledWhy, defaultElevation, onPreview, onPick }: {
  fit: MannequinFit
  picture: ImageData | null
  canvas: { width: number; height: number }
  disabledWhy: string | null
  defaultElevation: number | null
  onPreview: (next: MannequinFit | null) => void
  onPick: (next: MannequinFit) => void
}): React.JSX.Element {
  const refs = useRef<(HTMLCanvasElement | null)[]>([])
  useEffect(() => {
    ELEVATION_CHOICES.forEach((elevation, i) => {
      const element = refs.current[i]
      if (element) draw(element, atElevation(fit, elevation, picture), picture, canvas.width, canvas.height)
    })
  }, [fit, picture, canvas.width, canvas.height])
  return (
    <div className="mq-group">
      <span className="mq-group-label">내려다보는 각도 고르기 · 지금 {Math.round(fit.view.elevation)}°{defaultElevation === null ? '' : ` · 기본 ${defaultElevation}°`}</span>
      <div className="mq-elevations">
        {ELEVATION_CHOICES.map((elevation, i) => {
          const now = Math.round(fit.view.elevation) === elevation
          return (
            <button key={elevation} type="button" className="mq-elevation" disabled={!!disabledWhy || now}
              onPointerEnter={() => onPreview(atElevation(fit, elevation, picture))} onPointerLeave={() => onPreview(null)}
              onClick={() => onPick(atElevation(fit, elevation, picture))}>
              <canvas ref={(el) => { refs.current[i] = el }} className="mq-pixel" aria-label={`${elevation}° 가이드와 04 그림 1배`} />
              <span>{elevation}°{now ? ' · 지금' : elevation === defaultElevation ? ' · 기본' : ''}</span>
            </button>
          )
        })}
      </div>
      <span className="dim-text">{disabledWhy ?? '04 그림과 가장 닮은 각도를 고릅니다. 방향 그림(07)의 가이드와 방향 부위(08)가 이 각도로 찍힙니다.'}</span>
    </div>
  )
}
