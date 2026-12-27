import { useEffect, useState } from 'react'
import { opaqueBox } from '../../../shared/mannequinHandles'
import { loadImage, pixels } from '../../common/images'

export type CutSize = { width: number; height: number } | null

const area = (size: { width: number; height: number }): number => size.width * size.height
/** More than a third gone or added on one side, and at least 4 cells: smaller steps are ordinary movement. */
const jumped = (a: number, b: number): boolean => Math.min(a, b) * 3 < Math.max(a, b) * 2 && Math.abs(a - b) >= 4

/**
 * The cuts whose drawing is suddenly larger or smaller than the cut before, by index, in words. An effect played once
 * may grow out of its first cut and shrink away at its end; blank cuts are not compared.
 */
export function sizeJumps(sizes: readonly CutSize[], loop: boolean): Map<number, string> {
  const drawn = sizes.flatMap((size, index) => size ? [{ ...size, index }] : [])
  const found = new Map<number, string>()
  drawn.forEach((cut, i) => {
    const before = drawn[i - 1] ?? (loop ? drawn.at(-1) : undefined)
    if (!before || (!jumped(before.width, cut.width) && !jumped(before.height, cut.height))) return
    if (!loop) {
      const appearing = drawn.slice(1, i + 1).every((next, at) => area(next) >= area(drawn[at]))
      const last = drawn[drawn.length - 1]
      const vanishing = area(cut) < area(before) && drawn.slice(i + 1).every((next, at) => area(next) <= area(drawn[i + at])) &&
        (last === cut || area(last) * 2 <= area(cut))
      if (appearing || vanishing) return
    }
    const ratio = (side: 'width' | 'height'): number => Math.min(before[side], cut[side]) / Math.max(before[side], cut[side])
    const side = ratio('width') <= ratio('height') ? 'width' : 'height'
    found.set(cut.index, `${side === 'width' ? '너비' : '높이'} ${before[side]}→${cut[side]}`)
  })
  return found
}

type MeasuredCut = (NonNullable<CutSize> & { bottom: number }) | null

/** The drawn box of every cut in canvas cells, or null until all are read. */
export function useCutSizes(cuts: readonly { preview: string }[], canvasWidth: number | undefined): MeasuredCut[] | null {
  const [read, setRead] = useState<{ key: string; sizes: MeasuredCut[] } | null>(null)
  const key = canvasWidth ? cuts.map(({ preview }) => preview).join('\n') : ''
  useEffect(() => {
    if (!key || !canvasWidth) return
    let live = true
    void Promise.all(key.split('\n').map(async (src) => {
      if (!src) return null
      const image = pixels(await loadImage(src))
      const box = opaqueBox(image)
      const scale = image.width / canvasWidth
      return box && { bottom: Math.round((box.bottom + 1) / scale), width: Math.round((box.right - box.left + 1) / scale), height: Math.round((box.bottom - box.top + 1) / scale) }
    })).then((sizes) => { if (live) setRead({ key, sizes }) }, () => undefined)
    return () => { live = false }
  }, [key, canvasWidth])
  return read?.key === key ? read.sizes : null
}
