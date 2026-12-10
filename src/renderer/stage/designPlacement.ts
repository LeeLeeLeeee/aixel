import { useEffect, useState } from 'react'
import { loadImage, pixels } from '../common/images'

export type Box = { x: number; y: number; width: number; height: number }
type Placement = { source: Box; placed: Box }

/** Match the cutoff and 8-connected speck rule used by 02 before placing the body. */
export function bodyBounds({ data, width, height }: ImageData): Box | null {
  const seen = new Uint8Array(width * height)
  const piece: number[] = []
  let left = width
  let right = -1
  let top = height
  let bottom = -1
  for (let i = 0; i < seen.length; i += 1) {
    if (seen[i] || data[i * 4 + 3] < 128) continue
    piece.length = 0
    piece.push(i)
    seen[i] = 1
    for (let at = 0; at < piece.length; at += 1) {
      const x = piece[at] % width
      const y = Math.floor(piece[at] / width)
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
          const n = ny * width + nx
          if (seen[n] || data[n * 4 + 3] < 128) continue
          seen[n] = 1
          piece.push(n)
        }
      }
    }
    if (piece.length <= 2) continue
    for (const cell of piece) {
      const x = cell % width
      const y = Math.floor(cell / width)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

/** Use the placed 02 body for scale, floor and padding while preserving 01's original pixels. */
export function useDesignPlacement(before: string | null, after: string | null): Placement | null {
  const [loaded, setLoaded] = useState<{ before: string; after: string; placement: Placement | null } | null>(null)
  useEffect(() => {
    if (!before || !after) return
    let live = true
    void Promise.all([loadImage(before), loadImage(after)]).then(([design, pixel]) => {
      if (!live) return
      const source = bodyBounds(pixels(design))
      const placed = bodyBounds(pixels(pixel))
      setLoaded({ before, after, placement: source && placed ? { source, placed } : null })
    }).catch(() => {
      if (live) setLoaded({ before, after, placement: null })
    })
    return () => { live = false }
  }, [before, after])
  return loaded?.before === before && loaded.after === after ? loaded.placement : null
}
