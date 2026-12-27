import { designBox } from '../../shared/designBox'
import { useEffect, useState } from 'react'
import { loadImage, pixels } from '../common/images'

export type Box = { x: number; y: number; width: number; height: number }
type Placement = { source: Box; placed: Box }

/** Match the cutoff and 8-connected speck rule used by 02 before placing the body. */
export function bodyBounds({ data, width, height }: ImageData): Box | null {
  const box = designBox({ data, width, height }, 'legacy02')
  return box && { x: box.left, y: box.top, width: box.right - box.left + 1, height: box.bottom - box.top + 1 }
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
