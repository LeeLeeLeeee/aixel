import { useEffect, useMemo, useState } from 'react'
import type { EffectPalettes } from '../../shared/effects/types'
import type { Rgba, SampleSources } from '../../shared/layered/sample'

/** Decodes a data: URL into RGBA (not premultiplied). */
function decode(url: string): Promise<Rgba | null> {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const ctx = canvas.getContext('2d')
      if (!ctx || !canvas.width || !canvas.height) return resolve(null)
      ctx.drawImage(image, 0, 0)
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
      resolve({ width: data.width, height: data.height, data: data.data })
    }
    image.onerror = () => resolve(null)
    image.src = url
  })
}

/**
 * The sample sources for one set of pictures (a stage view, or a saved version): blobs by hash and the base picture,
 * decoded once. Until a picture is decoded its layer draws nothing.
 */
export function useLayerPictures(images: Record<string, string>, base: string, palette: readonly string[]): SampleSources {
  const key = `${base.length}:${base.slice(-32)}|${Object.keys(images).sort().join(',')}`
  const [decoded, setDecoded] = useState<{ key: string; pictures: Map<string, Rgba>; base: Rgba | null }>({ key: '', pictures: new Map(), base: null })
  useEffect(() => {
    let alive = true
    void (async () => {
      const pictures = new Map<string, Rgba>()
      for (const [hash, url] of Object.entries(images)) {
        const picture = await decode(url)
        if (picture) pictures.set(hash, picture)
      }
      const basePicture = base ? await decode(base) : null
      if (alive) setDecoded({ key, pictures, base: basePicture })
    })()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const palettes: EffectPalettes = useMemo(() => ({ game: palette }), [palette])
  return useMemo(() => ({ picture: (blob) => decoded.pictures.get(blob.hash) ?? null, base: decoded.base, palettes }), [decoded, palettes])
}
