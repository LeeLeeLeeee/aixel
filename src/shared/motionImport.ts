import type { PictureSetDirection } from './assetInputs'
import { DIRECTION_SETS, type Direction, type DirectionSetName } from './rig'
import type { InputVersionRef } from './stages'

export interface MotionImportViewpoint {
  camera: 'side' | DirectionSetName
  base: Direction
}

export function motionImportDirection(id: string, { camera }: MotionImportViewpoint): boolean {
  if (id === 'single') return true
  const allowed: readonly string[] = camera === 'side' ? ['e'] : DIRECTION_SETS[camera].allowed
  return allowed.includes(id)
}

/** Loose directional PNGs use the same motion name before each `-direction-cut.png` suffix. */
export function motionPngGroups(names: readonly string[]) {
  const matches = names.map(name => /^(.+?)[ _.-](se|ne|sw|nw|e|s|n|w)[ _.-](\d+)\.png$/i.exec(name))
  const stem = matches[0]?.[1]
  if (!stem || !matches.every(match => match?.[1] === stem)) return null
  const groups = new Map<string, string[]>()
  for (const [index, match] of matches.entries()) {
    if (!match) continue
    const id = match[2].toLowerCase()
    const files = groups.get(id) ?? []
    files.push(names[index])
    groups.set(id, files)
  }
  return { stem, directions: [...groups].map(([id, names]) => ({ id, names })) }
}

export const MOTION_PNG_DURATION_MS = 100

export function motionPngName(names: readonly string[]) {
  const first = [...names].sort()[0]
  if (!first) return ''
  const prefix = /^(.*?)(\d+)\.png$/i.exec(first)?.[1]
  return (motionPngGroups(names)?.stem || prefix?.replace(/[ _.-]+$/, '') || first.replace(/\.png$/i, '')).normalize('NFC')
}

export interface MotionImportSource {
  version: InputVersionRef
  name: string
  cuts: number
  directions: { id: PictureSetDirection; preview: string | null }[]
}

export interface MotionImportPreview {
  frames: { preview: string | null; durationMs: number }[]
  loop: boolean
}

export type MotionImportRequest = { smooth: boolean; name?: string } & (
  | { scene: InputVersionRef }
  | { files: { name: string; bytes: ArrayBuffer }[]; reordered: boolean }
)
