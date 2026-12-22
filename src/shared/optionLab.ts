/** W108 「옵션 확인」: two sets of options side by side. Nothing asked here is saved, and no AI is called. */
import type { AssetInputChoice } from './assetInputs'
import type { FinishSettings } from './finish'
import { DRAW_RANGES, FACE_VISIBILITY, PORTRAIT_VIEWS } from './initialPose'
import type { KindSettings } from './kinds'
import type { CharacterCamera } from './mannequin'
import type { PaletteRef } from './palettes'
import type { RunTool } from './runs'
import type { LibraryDesignPick } from './stageSetup'
import type { PixelizationDraftMethod, PixelizationSize, StylePixelization, StyleRef } from './styles'

/** 새 에셋의 캐릭터 옵션. `profile` leaves the value to the game profile. */
export interface LabRequestSettings {
  gameId: string | null
  camera: 'profile' | CharacterCamera
  pose: 't' | 'down' | 'stride'
  range: keyof typeof DRAW_RANGES
  face: keyof typeof FACE_VISIBILITY
  view: keyof typeof PORTRAIT_VIEWS
  mannequinReference: boolean
  styleRef: StyleRef | null
  palette: 'profile' | PaletteRef | null
  goal: 'move' | 'stand'
  count: number
  tool: RunTool
}

/** 픽셀화와 그 뒤의 계산. `outline`, `dithering`, `edgeMidtones` are a 화풍's values. */
export interface LabPixelSettings {
  size: PixelizationSize
  draftMethod: PixelizationDraftMethod
  palette: PaletteRef | null
  outline: StylePixelization['outline']
  dithering: StylePixelization['dithering']
  edgeMidtones: boolean
  mix: 'off' | 'check' | 'steps'
  mixWidth: number
  finishOutline: FinishSettings['outline']
  shade: FinishSettings['shade']
  antialias: FinishSettings['antialias']
}

export interface LabPair<T> { now: T; compare: T }

export interface LabRun { tool: RunTool; model: string | null; effort: string | null }

export interface LabRequest extends LabRun {
  prompt: string
  images: { name: string; url: string }[]
  notice?: string
}

/** What one option does alone: the other options stay as they are. */
export interface LabRequestEffect {
  key: keyof LabRequestSettings
  sentences: number
  images: boolean
  run: boolean
}

export interface LabPixels extends LabRun {
  url: string
  width: number
  height: number
  colors: number
  /** Cells changed by 두 색 섞기 and by 보낼 때 덧그리기. */
  mixed: number
  finished: number
  prompt: string
}

export interface LabPixelEffect {
  key: keyof LabPixelSettings
  /** Changed cells, or null when the canvas size differs. */
  cells: number | null
  sentences: number
}

export type LabPicture = { kind: 'example'; id: string } | { kind: 'design'; pick: LibraryDesignPick }

export const LAB_EXAMPLES = [
  { id: 'side-knight', name: '옆모습 기사' },
  { id: 'front-porter', name: '앞모습 짐꾼' }
] as const

export interface LabRequestView extends LabPair<LabRequest> { effects: LabRequestEffect[] }
export interface LabPixelView extends LabPair<LabPixels> {
  effects: LabPixelEffect[]
  source: string
  /** Cells that differ, as a transparent picture over the result; null when the canvas size differs. */
  changed: { cells: number; url: string } | null
}

/** What 새 에셋 would make for an item, a prop, an effect or a tile kind. */
export interface LabKindSettings {
  request: string
  gameId: string | null
  styleRef: StyleRef | null
  palette: 'profile' | PaletteRef | null
  count: number
  tool: RunTool
  settings: KindSettings
  assetInputs: AssetInputChoice[]
  /** The app makes the first 시안 itself, so no AI is asked. */
  appStart: boolean
}

export interface LabKind {
  request: LabRequest | null
  /** The request of a later AI stage, made from the app's draft of the example picture. */
  later: (LabRequest & { stage: string }) | null
  stages: string[]
  canvas: { width: number; height: number }
  /** Pictures the app makes without an AI; `changed` is counted on the first one. */
  pictures: { name: string; url: string; width: number; height: number }[]
  /** The JSON the game gets. */
  values: string | null
}

export interface LabKindEffect {
  key: string
  /** false: the option cannot be changed alone on either side. */
  alone: boolean
  sentences: number
  images: boolean
  run: boolean
  /** One side asks the AI for the 시안 and the other does not. */
  start: boolean
  stages: boolean
  canvas: boolean
  cells: number
  pictures: boolean
  later: { stage: string; sentences: number; images: boolean } | null
  values: boolean
}

/** One differing option swapped alone; null: the settings it gives cannot be made. */
export interface LabSwap extends LabPair<LabKindSettings | null> { key: string }

export interface LabKindView extends LabPair<LabKind> {
  effects: LabKindEffect[]
  source: string | null
  changed: { cells: number; url: string } | null
}

export type LabReply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelOptionLabApi {
  request(root: string, words: string, pair: LabPair<LabRequestSettings>): Promise<LabReply<LabRequestView>>
  pixels(root: string, picture: LabPicture, pair: LabPair<LabPixelSettings>): Promise<LabReply<LabPixelView>>
  kind(root: string, picture: LabPicture, pair: LabPair<LabKindSettings>, swaps: LabSwap[]): Promise<LabReply<LabKindView>>
  /** The request of 「자세 잡기」. */
  pose(tool: RunTool, words: LabPair<string>): Promise<LabReply<LabPair<LabRequest>>>
}

export const OPTION_LAB_IPC = { request: 'optionLab:request', pixels: 'optionLab:pixels', kind: 'optionLab:kind', pose: 'optionLab:pose' } as const

export function labDifferences<T extends object>({ now, compare }: LabPair<T>): (keyof T)[] {
  return (Object.keys(now) as (keyof T)[]).filter((key) => JSON.stringify(now[key]) !== JSON.stringify(compare[key]))
}

export interface LabSentence { text: string; changed: boolean }

const sentences = (text: string): string[] => text.match(/[^\n]*?(?:[.!?](?=\s)[^\S\n]*|\n|$)/g)?.filter(Boolean) ?? []

/** Both texts by sentence; a sentence the other text lacks at that place is `changed`. Joined, they are the texts. */
export function labSentences(now: string, compare: string): LabPair<LabSentence[]> {
  const [a, b] = [sentences(now), sentences(compare)]
  const same = (i: number, j: number): boolean => a[i].trim() === b[j].trim()
  const longest = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      longest[i][j] = same(i, j) ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1])
    }
  }
  const result: LabPair<LabSentence[]> = { now: [], compare: [] }
  let [i, j] = [0, 0]
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(i, j)) {
      result.now.push({ text: a[i++], changed: false })
      result.compare.push({ text: b[j++], changed: false })
    } else if (j >= b.length || (i < a.length && longest[i + 1][j] >= longest[i][j + 1])) {
      result.now.push({ text: a[i], changed: !!a[i++].trim() })
    } else {
      result.compare.push({ text: b[j], changed: !!b[j++].trim() })
    }
  }
  return result
}

/** Sentences changed between two texts; a replaced sentence counts once. */
export function changedSentences(now: string, compare: string): number {
  const marked = labSentences(now, compare)
  return Math.max(...[marked.now, marked.compare].map((list) => list.filter(({ changed }) => changed).length))
}
