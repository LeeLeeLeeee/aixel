import { useEffect, useState } from 'react'
import type { CellPoint } from '../../shared/stages'

const cache = new Map<string, Promise<HTMLImageElement>>()

export function loadImage(src: string): Promise<HTMLImageElement> {
  let found = cache.get(src)
  if (!found) {
    found = new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('그림을 읽지 못했습니다'))
      img.src = src
    })
    cache.set(src, found)
    if (cache.size > 200) cache.delete(cache.keys().next().value as string)
  }
  return found
}

/** Pixel size of a data URL picture, or null while it loads (or when there is none). */
export function useImageSize(src: string | null): { width: number; height: number } | null {
  const [size, setSize] = useState<{ src: string; width: number; height: number } | null>(null)
  useEffect(() => {
    if (!src) return
    let live = true
    void loadImage(src).then((img) => live && setSize({ src, width: img.naturalWidth, height: img.naturalHeight }), () => undefined)
    return () => {
      live = false
    }
  }, [src])
  return src && size?.src === src ? { width: size.width, height: size.height } : null
}

export function pixels(img: HTMLImageElement): ImageData {
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('그림을 읽지 못했습니다')
  ctx.drawImage(img, 0, 0)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

/** Cells that differ between two pictures of the same size; null when the sizes differ or one is missing. */
export function useDiffCells(a: string | null, b: string | null): CellPoint[] | null {
  const [diff, setDiff] = useState<{ key: string; cells: CellPoint[] | null } | null>(null)
  const key = `${a ?? ''}|${b ?? ''}`
  useEffect(() => {
    if (!a || !b) return
    let live = true
    void Promise.all([loadImage(a), loadImage(b)]).then(([ia, ib]) => {
      if (!live) return
      if (ia.naturalWidth !== ib.naturalWidth || ia.naturalHeight !== ib.naturalHeight) return setDiff({ key, cells: null })
      const pa = pixels(ia).data
      const pb = pixels(ib).data
      const cells: CellPoint[] = []
      for (let i = 0; i < pa.length; i += 4) {
        const clearA = pa[i + 3] === 0
        const clearB = pb[i + 3] === 0
        if (clearA && clearB) continue
        if (clearA !== clearB || pa[i] !== pb[i] || pa[i + 1] !== pb[i + 1] || pa[i + 2] !== pb[i + 2] || pa[i + 3] !== pb[i + 3]) {
          const n = i / 4
          cells.push({ x: n % ia.naturalWidth, y: Math.floor(n / ia.naturalWidth) })
        }
      }
      setDiff({ key, cells })
    }, () => live && setDiff({ key, cells: null }))
    return () => {
      live = false
    }
  }, [a, b, key])
  return diff?.key === key ? diff.cells : null
}

/** `#rrggbb` (or null for clear) seen at a cell of a picture. */
export async function colorAt(src: string, cell: CellPoint): Promise<string | null> {
  const img = await loadImage(src)
  const data = pixels(img).data
  const i = (cell.y * img.naturalWidth + cell.x) * 4
  if (data[i + 3] === 0) return null
  return `#${[data[i], data[i + 1], data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** Whole-number zoom so pixels stay square; pictures larger than the box are shrunk to fit. */
export function fitScale(size: { width: number; height: number }, box: { width: number; height: number }): number {
  const fit = Math.min(box.width / size.width, box.height / size.height)
  return fit >= 1 ? Math.floor(fit) : fit
}

export interface PaintCell {
  x: number
  y: number
  /** `#rrggbb`, or null to clear. */
  color: string | null
}

/** A picture with some cells painted over (the result as accepting would leave it); the picture itself when none. */
export function usePaintedPreview(src: string | null, paints: PaintCell[]): string | null {
  const key = `${src ?? ''}|${paints.map((p) => `${p.x},${p.y}=${p.color ?? ''}`).join(';')}`
  const [out, setOut] = useState<{ key: string; url: string } | null>(null)
  useEffect(() => {
    if (!src || paints.length === 0) return
    let live = true
    void loadImage(src).then((img) => {
      if (!live) return
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(img, 0, 0)
      for (const p of paints) {
        ctx.clearRect(p.x, p.y, 1, 1)
        if (!p.color) continue
        ctx.fillStyle = p.color
        ctx.fillRect(p.x, p.y, 1, 1)
      }
      setOut({ key, url: canvas.toDataURL('image/png') })
    }, () => undefined)
    return () => {
      live = false
    }
    // key stands for src and paints
  }, [key])
  if (!src || paints.length === 0) return src
  return out?.key === key ? out.url : null
}
