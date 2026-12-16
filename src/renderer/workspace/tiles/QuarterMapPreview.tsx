import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { QuarterSides } from '../../../shared/quarterSides'
import { testMapPiece, type TestMapCells } from '../../../shared/tileTestMap'
import { clipQuarterMapTop, quarterMapWithSides, quarterPiecePosition } from './quarterTestMap'

type Props = {
  map: TestMapCells
  tileSize: number
  pieces: HTMLCanvasElement[]
  floorThickness: number
  style: QuarterSides
  sky?: string
  /** W83 qmap: what map this is (예시 맵), said on the picture. */
  label?: string
}

export function QuarterMapPreview({ map, tileSize, pieces, floorThickness, style, sky, label }: Props): React.JSX.Element {
  const picture = useRef<HTMLCanvasElement>(null)
  const before = useRef<HTMLCanvasElement>(null)
  const [wipe, setWipe] = useState(35)
  const width = (map.cols + map.rows) * tileSize / 2
  const height = Math.ceil(width / 2)
  const top = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    for (let y = 0; y <= map.rows; y++) for (let x = 0; x <= map.cols; x++) {
      ctx.drawImage(pieces[testMapPiece(map, x, y)], ...quarterPiecePosition(x, y, map.rows, tileSize))
    }
    const rgba = ctx.getImageData(0, 0, width, height)
    clipQuarterMapTop(rgba, map, tileSize)
    return rgba
  }, [map, tileSize, pieces, width, height])
  const withSides = useMemo(() => quarterMapWithSides(top, map, tileSize, floorThickness, !!sky, style),
    [top, map, tileSize, floorThickness, sky, style])
  useLayoutEffect(() => {
    const ctx = picture.current!.getContext('2d')!
    const image = ctx.createImageData(withSides.width, withSides.height)
    image.data.set(withSides.data)
    ctx.putImageData(image, 0, 0)
    before.current?.getContext('2d')!.putImageData(top, 0, 0)
  }, [top, withSides])

  return <div className="es-quarter-preview">
    <div className="es-quarter-map" style={{ backgroundColor: sky,
      width: `min(calc(100cqw - 32px), calc((100cqh - 32px) * ${withSides.width / withSides.height}))` }}>
      <canvas ref={picture} role="img" aria-label="쿼터뷰 시험 맵" width={withSides.width} height={withSides.height}
        style={floorThickness ? { clipPath: `inset(0 0 0 ${wipe}%)` } : undefined} />
      {label ? <span className="tm-tag tm-tag-bottom">{label}</span> : null}
      {floorThickness > 0 ? <>
        <canvas ref={before} role="img" aria-label="두께 0 px" width={width} height={height}
          className="es-quarter-before" style={{ clipPath: `inset(0 ${100 - wipe}% 0 0)` }} />
        <span className="tm-tag tm-tag-left">두께 0 px</span>
        <span className="tm-tag tm-tag-right">게임 두께 {floorThickness} px</span>
        <div className="tm-wipe" style={{ left: `${wipe}%` }} aria-hidden="true">
          <span className="tm-wipe-grip">⇔</span>
        </div>
        <input className="es-quarter-wipe" type="range" min={0} max={100} value={wipe}
          aria-label={`밀어 보기 · 두께 0 px ↔ 게임 두께 ${floorThickness} px`}
          onChange={(event) => setWipe(Number(event.target.value))} />
      </> : null}
    </div>
  </div>
}
