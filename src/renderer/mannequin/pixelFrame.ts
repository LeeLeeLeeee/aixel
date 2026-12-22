import { useLayoutEffect, useRef, useState } from 'react'
import { opaqueBox } from '../../shared/mannequinHandles'

export interface PixelFrame { x: number; y: number; width: number; height: number }

export function pixelFrame(picture: ImageData | null, frame: PixelFrame, border = 0): PixelFrame {
  const content = picture ? opaqueBox(picture) : null
  if (!content) return frame
  const x = Math.max(frame.x, content.left - border)
  const y = Math.max(frame.y, content.top - border)
  const right = Math.min(frame.x + frame.width, content.right + 1 + border)
  const bottom = Math.min(frame.y + frame.height, content.bottom + 1 + border)
  return { x, y, width: right - x, height: bottom - y }
}

export function pixelZoom(frame: PixelFrame, panel: { width: number; height: number }): number {
  return Math.max(1, Math.floor(Math.min(panel.width / frame.width, panel.height / frame.height)))
}

export function usePixelPanel() {
  const panel = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const node = panel.current
    if (!node) return
    const update = (): void => setSize({ width: node.clientWidth, height: node.clientHeight })
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return { panel, size }
}
