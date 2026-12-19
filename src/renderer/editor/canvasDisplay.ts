import { useSyncExternalStore } from 'react'
import type { Point, Rect } from '../../core/methods/pixel/tools'

export const CANVAS_BACKGROUNDS = { white: '밝음', black: '어두움', checker: '체크' } as const
export type CanvasBackground = keyof typeof CANVAS_BACKGROUNDS
export const CANVAS_BACKGROUND_KEY = 'aixel:editor:canvas-background'

export function canvasBackground(saved: string | null): CanvasBackground {
  return saved === 'white' || saved === 'black' ? saved : 'checker'
}

function readBackground(): CanvasBackground {
  return canvasBackground(localStorage.getItem(CANVAS_BACKGROUND_KEY))
}

function subscribeBackground(onChange: () => void): () => void {
  window.addEventListener(CANVAS_BACKGROUND_KEY, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(CANVAS_BACKGROUND_KEY, onChange)
    window.removeEventListener('storage', onChange)
  }
}

export function useCanvasBackground(): CanvasBackground {
  return useSyncExternalStore(subscribeBackground, readBackground, () => canvasBackground(null))
}

export function setCanvasBackground(value: CanvasBackground): void {
  localStorage.setItem(CANVAS_BACKGROUND_KEY, value)
  window.dispatchEvent(new Event(CANVAS_BACKGROUND_KEY))
}

export function gridColors(background: CanvasBackground): [string, string] {
  const dark = 'rgba(0, 0, 0, 0.18)'
  const light = 'rgba(255, 255, 255, 0.18)'
  if (background === 'white') return [dark, light]
  return [background === 'black' ? light : 'rgba(255, 255, 255, 0.07)', dark]
}

const BADGE_GAP = 6
const BADGE_HEIGHT = 20
const MIN_BADGE_WIDTH = 24

/** The badge can use only the part of the art currently visible inside the scroller. */
export function hoverBadgePlacement(pointer: Point, visible: Rect, artWidth: number): { left?: number; right?: number; top: number; maxWidth: number } | null {
  if (visible.width < MIN_BADGE_WIDTH || visible.height < BADGE_HEIGHT) return null
  const edge = visible.x + visible.width
  const bottom = visible.y + visible.height
  if (pointer.x < visible.x || pointer.x >= edge || pointer.y < visible.y || pointer.y >= bottom) return null
  const below = pointer.y + BADGE_GAP
  const top = below + BADGE_HEIGHT <= bottom ? below : Math.max(visible.y, pointer.y - BADGE_GAP - BADGE_HEIGHT)
  const left = pointer.x - visible.x - BADGE_GAP
  const right = edge - pointer.x - BADGE_GAP
  if (Math.max(left, right) < MIN_BADGE_WIDTH) return { left: visible.x, top, maxWidth: visible.width }
  return right >= left
    ? { left: pointer.x + BADGE_GAP, top, maxWidth: right }
    : { right: artWidth - pointer.x + BADGE_GAP, top, maxWidth: left }
}
