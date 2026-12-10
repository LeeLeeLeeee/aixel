import { useEffect, useRef } from 'react'
import { paintEffect, representativeEffectTime } from '../../shared/effects/draw'
import type { EffectFile, EffectLayer, EffectPalettes } from '../../shared/effects/types'

const SIZE = 80

export function EffectPicture({ layers, palettes, seed, time }: {
  layers: EffectLayer[]; palettes?: EffectPalettes; seed?: number; time?: number
}): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, SIZE, SIZE)
    const document: EffectFile = { version: 2, id: 'preview', name: '', description: '', layers, seed }
    paintEffect(document, time ?? representativeEffectTime(document), { x: SIZE / 2, y: SIZE / 2 },
      { palettes, maxLayerScale: 16 }, (x, y, w, h, color, alpha) => {
        ctx.globalAlpha = Math.max(0, Math.min(1, alpha))
        ctx.fillStyle = color
        ctx.fillRect(x, y, w, h)
      })
    ctx.globalAlpha = 1
  }, [layers, palettes, seed, time])
  return <canvas className="value-picture" ref={canvas} width={SIZE} height={SIZE} aria-hidden="true" />
}
