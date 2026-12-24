import type { EditorTarget } from './editor'

export type GifScale = 1 | 2 | 4

export interface MotionGifSource {
  target: EditorTarget
  hash: string
  version?: number
  tag?: string
  polish?: boolean
}

export interface MotionGifPreview {
  width: number
  height: number
  frames: { id: string; number: number; ms: number; picture: string }[]
}

export type MotionGifPreviewResult = { ok: true; preview: MotionGifPreview } | { ok: false; error: string }
export type MotionGifSaveResult = { ok: true; saved: boolean } | { ok: false; error: string }
