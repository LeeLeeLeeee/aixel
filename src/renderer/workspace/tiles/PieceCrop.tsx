import { useEffect, useRef } from 'react'
import type { PieceBox } from './tileKindViews'

/** W82 Tkind (KindWall): one wall piece cut out of the sheet picture, enlarged, with the check's cells in red. */
export function PieceCrop(p: { src: string; box: PieceBox; scale: number; marks?: PieceBox[]; label: string }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  const { x, y, width, height } = p.box
  useEffect(() => {
    let live = true
    const image = new Image()
    image.onload = () => {
      const canvas = ref.current
      if (!live || !canvas) return
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')!
      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(image, x, y, width, height, 0, 0, width, height)
      ctx.fillStyle = '#ff3b3bcc'
      for (const mark of p.marks ?? []) ctx.fillRect(mark.x - x, mark.y - y, mark.width, mark.height)
    }
    image.src = p.src
    return () => { live = false }
  }, [p.src, x, y, width, height, p.marks])
  return <canvas ref={ref} className="tw-crop" role="img" aria-label={p.label} style={{ width: width * p.scale, height: height * p.scale }} />
}
