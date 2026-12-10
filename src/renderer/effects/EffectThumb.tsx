import { useEffect, useMemo, useRef, useState } from 'react'
import { effectDuration, type StageEffect } from '../../shared/effectStage'
import { drawStageEffectAt } from './setSequence'

/** 주소 → 읽은 그림. 다 읽을 때마다 새 Map을 돌려 그리기를 다시 부릅니다. */
export function useLoadedImages(urls: readonly string[]): ReadonlyMap<string, HTMLImageElement> {
  const key = urls.join('\n')
  const [images, setImages] = useState<ReadonlyMap<string, HTMLImageElement>>(new Map())
  useEffect(() => {
    let live = true
    const unique = [...new Set(urls)]
    void Promise.all(unique.map((url) => new Promise<[string, HTMLImageElement] | null>((done) => {
      const image = new Image()
      image.onload = () => done([url, image])
      image.onerror = () => done(null)
      image.src = url
    }))).then((loaded) => {
      if (live) setImages(new Map(loaded.filter((entry): entry is [string, HTMLImageElement] => entry !== null)))
    })
    return () => { live = false }
  }, [key])
  return images
}

/**
 * 이펙트 하나를 정한 크기의 검은 칸 안에 반복 재생합니다(묶음 칸, 값 후보). 크기는 그대로라 재생 중 화면이 밀리지 않습니다.
 * `effect`가 null이면 `empty` 글을 가운데에 둡니다.
 */
export function EffectThumb({ effect, width = 132, height = 84, label, empty, images, paused }: {
  effect: StageEffect | null
  width?: number
  height?: number
  label: string
  empty?: string
  images?: ReadonlyMap<string, HTMLImageElement>
  paused?: boolean
}): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const own = useLoadedImages(useMemo(() => effect?.kind === 'frames' && !images ? effect.frames.map((f) => f.image) : [], [effect, images]))
  const pictures = images ?? own
  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx) return
    let frame = 0
    const start = performance.now()
    const paint = (now: number): void => {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, width, height)
      if (effect) {
        // Whole cells only, so pixel art stays sharp: the biggest scale that fits.
        const s = Math.max(1, Math.floor(Math.min(width / Math.max(1, effect.width), height / Math.max(1, effect.height))))
        const loop = Math.max(1, effectDuration(effect)) + 300
        const t = paused ? Math.min(effectDuration(effect) / 2, 200) : (now - start) % loop
        ctx.imageSmoothingEnabled = false
        ctx.setTransform(s, 0, 0, s, Math.round((width - effect.width * s) / 2), Math.round((height - effect.height * s) / 2))
        drawStageEffectAt(ctx, { ...effect, loop: false }, t, 0, 0, pictures)
      }
      if (!paused) frame = requestAnimationFrame(paint)
    }
    frame = requestAnimationFrame(paint)
    return () => cancelAnimationFrame(frame)
  }, [effect, pictures, width, height, paused])
  return (
    <div className="effect-thumb" style={{ width, height }}>
      <canvas ref={canvas} width={width} height={height} role="img" aria-label={label} />
      {effect ? null : <span className="hint effect-thumb-empty">{empty ?? '비어 있음'}</span>}
    </div>
  )
}
