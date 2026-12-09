import { useEffect, useState, useSyncExternalStore } from 'react'
import { finishImage } from '../../core/methods/pixel/finishImage'
import type { StageFinish } from '../../shared/stages'
import { loadImage } from './images'

// M14b: 「마무리 전 / 후」 is one choice for every preview in the window, 「마무리 후」 first.
let shown = true
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useFinishShown(): [boolean, (next: boolean) => void] {
  const value = useSyncExternalStore(subscribe, () => shown)
  return [value, (next) => {
    shown = next
    listeners.forEach((listener) => listener())
  }]
}

/** Word buttons, the same width either way, so switching never moves the screen. */
export function FinishToggle(): React.JSX.Element {
  const [after, setAfter] = useFinishShown()
  return (
    <div className="seg finish-toggle" role="group" aria-label="보낼 때 외곽선 전후 보기">
      <button type="button" aria-pressed={!after} onClick={() => setAfter(false)}>외곽선 입히기 전</button>
      <button type="button" aria-pressed={after} onClick={() => setAfter(true)}>외곽선 입힌 뒤</button>
    </div>
  )
}

const cache = new Map<string, string>()

async function finishedUrl(src: string, finish: StageFinish, frame: { width: number; height: number } | undefined): Promise<string> {
  const img = await loadImage(src)
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return src
  ctx.drawImage(img, 0, 0)
  const picture = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const out = finishImage(picture, finish.palette, finish.settings, frame)
  if (out === picture) return src
  picture.data.set(out.data)
  ctx.putImageData(picture, 0, 0)
  return canvas.toDataURL('image/png')
}

/**
 * The pictures as they go to the game, while 「마무리」 applies here and 「마무리 후」 is chosen; otherwise (and until a
 * picture is ready) the pictures as drawn, so the screen never waits on an empty box. `frame`: the cut size of a sheet.
 */
export function useFinishedPictures(srcs: (string | null)[], finish: StageFinish | null | undefined, frame?: { width: number; height: number }): (string | null)[] {
  const [after] = useFinishShown()
  const on = after && !!finish
  const settingsKey = finish ? JSON.stringify([finish.settings, finish.palette, frame?.width, frame?.height]) : ''
  const keyOf = (src: string) => `${settingsKey}|${src}`
  const [, setDone] = useState(0)
  const wanted = on ? srcs.filter((src): src is string => !!src && !cache.has(keyOf(src))) : []
  const wantedKey = wanted.map(keyOf).join('\n')
  useEffect(() => {
    if (!on || !finish || !wanted.length) return
    let live = true
    void Promise.all(wanted.map(async (src) => {
      const url = await finishedUrl(src, finish, frame).catch(() => src)
      if (cache.size > 200) cache.clear()
      cache.set(keyOf(src), url)
    })).then(() => live && setDone((n) => n + 1))
    return () => { live = false }
    // wantedKey stands for the pictures still to finish with these settings.
  }, [wantedKey])
  if (!on) return srcs
  return srcs.map((src) => src && (cache.get(keyOf(src)) ?? src))
}

export function useFinishedPicture(src: string | null, finish: StageFinish | null | undefined, frame?: { width: number; height: number }): string | null {
  return useFinishedPictures([src], finish, frame)[0]
}
