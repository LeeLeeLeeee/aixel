import { useLayoutEffect, useState } from 'react'

/** The game screen a new game-workbench game has, and the part of the monitor its window may fill (its `gameWindow.ts`). */
const GAME_SCREEN = { width: 480, height: 270 }
const WINDOW_SHARE = 0.85

/** How many times the game window shows one picture cell on this monitor, and the same in CSS pixels. `game`: its own screen. */
export function gameZoom(monitor: { width: number; height: number; ratio: number } = { width: screen.availWidth, height: screen.availHeight, ratio: devicePixelRatio }, game: { width: number; height: number } = GAME_SCREEN): { times: number; zoom: number } {
  const { width, height, ratio } = monitor
  const times = Math.max(1, Math.floor(Math.min(width * ratio * WINDOW_SHARE / game.width, height * ratio * WINDOW_SHARE / game.height)))
  return { times, zoom: times / ratio }
}

/** The largest zoom that shows the whole picture in `area`: whole numbers, or a fraction for a picture larger than it. */
export function fitZoom(picture: { width: number; height: number }, area: { width: number; height: number }): number {
  const fit = Math.min(area.width / picture.width, area.height / picture.height)
  return fit >= 1 ? Math.floor(fit) : Math.max(0.05, fit)
}

/** The inner size of the element `ref` is given to, followed while it is shown. */
export function useArea<T extends HTMLElement>(): { ref: (node: T | null) => void; area: { width: number; height: number } | null } {
  const [node, ref] = useState<T | null>(null)
  const [area, setArea] = useState<{ width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    if (!node) return
    const read = (): void => {
      const { paddingLeft, paddingRight, paddingTop, paddingBottom } = getComputedStyle(node)
      const width = node.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
      const height = node.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom)
      setArea((old) => old?.width === width && old.height === height ? old : { width, height })
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  return { ref, area }
}
