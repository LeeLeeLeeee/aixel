import { useEffect, useState } from 'react'
import { TRAIL_PARTS, type TrailPartId, type TrailView } from '../../../../shared/trail'

/** The three parts' pictures, ready to be drawn on a canvas. */
export function usePictures({ head, body, tail }: TrailView['images']): Record<TrailPartId, HTMLImageElement> | null {
  const [pictures, setPictures] = useState<Record<TrailPartId, HTMLImageElement> | null>(null)
  useEffect(() => {
    let left = false
    const load = async (url: string): Promise<HTMLImageElement> => {
      const image = new Image()
      image.src = url
      await image.decode()
      return image
    }
    void Promise.all([tail!, body!, head!].map(load)).then((loaded) => {
      if (!left) setPictures(Object.fromEntries(TRAIL_PARTS.map((id, i) => [id, loaded[i]])) as Record<TrailPartId, HTMLImageElement>)
    }, () => undefined)
    return () => { left = true }
  }, [head, body, tail])
  return pictures
}
