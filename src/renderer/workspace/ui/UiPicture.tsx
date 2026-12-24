import { useEffect, useRef, useState, type RefObject } from 'react'
import type { UiCells } from '../../../shared/ui'

/** Cells at a whole-number size: one picture pixel is `scale` screen pixels. */
export function UiPicture({ cells: { width, height, cells }, scale, label }: { cells: UiCells; scale: number; label: string }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, width, height)
    cells.forEach((color, i) => {
      if (!color) return
      ctx.fillStyle = color
      ctx.fillRect(i % width, Math.floor(i / width), 1, 1)
    })
  }, [width, height, cells])
  return <canvas ref={canvas} className="ui-picture" role="img" aria-label={label} width={width} height={height}
    style={{ width: width * scale, height: height * scale }} />
}

export function useBoxSize(box: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    if (!box.current) return
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setSize({ width, height }))
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [box])
  return size
}
