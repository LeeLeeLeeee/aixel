import { useEffect, useState } from 'react'
import { designBox } from '../../../shared/designBox'
import { footCenter } from '../../../shared/mannequinHandles'
import type { PixelizationFit } from '../../../shared/stages'
import { loadImage, pixels } from '../../common/images'

type Picture = Pick<ImageData, 'width' | 'height' | 'data'>

/** Fit the before picture to the after picture's body height and standing position, preserving proportions. */
export function improvementFit(before: Picture, after: Picture): PixelizationFit | null {
  const source = designBox(before)
  const result = designBox(after)
  if (!source || !result) return null
  const aHeight = source.bottom - source.top + 1
  const bHeight = result.bottom - result.top + 1
  // The whole image height gives no way to distinguish the body from the background.
  if (aHeight === before.height || bHeight === after.height) return null
  const aWidth = source.right - source.left + 1
  const scale = bHeight / aHeight
  return {
    source: { x: source.left, y: source.top, width: aWidth, height: aHeight },
    result: {
      x: footCenter(after, result) + (source.left - footCenter(before, source)) * scale,
      y: result.top, width: aWidth * scale, height: bHeight
    },
    sourceSize: { width: before.width, height: before.height },
    resultSize: { width: after.width, height: after.height }
  }
}

export function useImprovementFit(before: string | null, after: string | null): PixelizationFit | null {
  const [current, setCurrent] = useState<{ before: string; after: string; fit: PixelizationFit | null } | null>(null)
  useEffect(() => {
    if (!before || !after) return
    let active = true
    void Promise.all([loadImage(before), loadImage(after)]).then(([first, last]) => {
      if (active) setCurrent({ before, after, fit: improvementFit(pixels(first), pixels(last)) })
    }).catch(() => { if (active) setCurrent(null) })
    return () => { active = false }
  }, [before, after])
  return current && current.before === before && current.after === after ? current.fit : null
}
