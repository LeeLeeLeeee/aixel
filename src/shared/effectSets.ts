/**
 * M33c 약속: 스킬 그림 묶음(설계 3-4절, 4-2절), 묶음 템플릿, 색 변형.
 *
 *   effect-sets/<setId>/set.json          지금 묶음(고칠 때마다 저장). `version`은 마지막으로 저장한 판 번호
 *   effect-sets/<setId>/versions/<n>.json 「판으로 저장」한 묶음. 다시 쓰지 않음
 *   effect-sets/<setId>/history.json      되돌리기·다시 하기(단계 칸 바꾸기, 판 올리기, 길)
 *
 * 묶음은 단계마다 이펙트 에셋의 판(`{ assetId, version }`)을 정해 둡니다. 그 이펙트에 더 새 판이 저장돼도 묶음은
 * 저절로 바뀌지 않고, 화면이 「새 판 있음」을 글로 알립니다.
 */
import type { EffectPreview } from './effectStage'
import type { EffectFile } from './effects/types'
import type { LayeredDoc } from './layered/types'

export const SET_PHASES = ['cast', 'travel', 'hit', 'end'] as const
export type SetPhase = (typeof SET_PHASES)[number]
export const SET_PHASE_LABELS: Readonly<Record<SetPhase, string>> = { cast: '시전', travel: '날아감', hit: '맞음', end: '사라짐' }

/** 단계 칸 하나: 이펙트 에셋과 그 판. 날아감 칸의 `path`는 M33e가 채웁니다(없으면 곧게). */
export interface PhaseRef {
  assetId: string
  version: number
  path?: { pathId: string; revision: number }
}

/** 이어 보기 설정. 무대 설정에 더해 비행 거리(그림 칸)와 비행 시간. 미리 보기에만 씁니다. */
export interface SetPreview {
  stage: EffectPreview
  distance: number
  travelMs: number
}

export const SET_TEMPLATES = ['fireball', 'slash', 'heal', 'blast', 'empty'] as const
export type SetTemplateId = (typeof SET_TEMPLATES)[number]
export const SET_TEMPLATE_LABELS: Readonly<Record<SetTemplateId, string>> = {
  fireball: '불덩이', slash: '베기', heal: '회복', blast: '폭발', empty: '빈 묶음'
}

export interface EffectSetFile {
  schemaVersion: 1
  setId: string
  name: string
  /** 마지막으로 「판으로 저장」한 판 번호. 0이면 아직 없음. */
  version: number
  phases: Record<SetPhase, PhaseRef | null>
  preview: SetPreview
  template?: SetTemplateId
  /** 색 변형으로 만든 묶음: 원본 묶음과 그 판, 그때의 이름. 원본을 고쳐도 따라 바뀌지 않습니다. */
  variantOf?: { setId: string; version: number; name: string }
  createdAt: string
  updatedAt: string
}

// ── 화면이 받는 꼴 ──────────────────────────────────────────

/** 묶음 이어 보기와 칸 그림에 쓰는 이펙트 한 판. 값 이펙트는 값 그대로, 프레임 이펙트는 컷 그림. */
export type SetEffectData =
  | { kind: 'values'; file: EffectFile; palettes: { game?: string[] } }
  | {
    kind: 'frames'; width: number; height: number; anchor: { x: number; y: number }; loop: boolean; frames: { image: string; durationMs: number }[]
    /** The picture's palette (`#rrggbb`, lower case): the colours a 색 변형 can swap. */
    colors: string[]
  }
  /** M38 레이어 이펙트: the document (with `anchor` and `play`), its pictures by blob hash and the palette of its values. */
  | { kind: 'layers'; doc: LayeredDoc; images: Record<string, string>; anchor: { x: number; y: number }; palettes: { game?: string[] } }

export interface SetPhaseView {
  phase: SetPhase
  ref: PhaseRef | null
  /** 이펙트 이름. 칸이 비었으면 null. */
  name: string | null
  /** 「값」, 「그림」 또는 「레이어」. */
  method: 'values' | 'frames' | 'layers' | null
  /** 그 이펙트의 가장 새 판. */
  latestVersion: number | null
  /** 묶음 판보다 새 판이 있으면 그 판 번호. */
  newer: number | null
  effect: SetEffectData | null
  /** 이펙트를 읽지 못한 까닭(지워짐 등). */
  problem: string | null
}

/**
 * W65 묶음 보낸 기록: 마지막으로 게임에 보낸 묶음 판(`exports/<setId>/export.json`의 `exportVersion`)과,
 * 지금 묶음의 단계 칸이 그때와 같은지. 한 번도 안 보냈으면 null.
 */
export interface SetSent {
  exportVersion: number
  /** 지금 묶음의 단계 칸(이펙트와 판)이 보낸 것과 같음. null: W65 전에 보낸 묶음이라 보낸 묶음 파일로도 확인하지 못함. */
  current: boolean | null
  changes?: { phase: SetPhase; ref: { assetId: string; version: number } | null }[]
  sentAt: string
}

/** W65: a set's sent state in words, the same on the set screen, the library's set list and the export card. */
export function setSentText(sent: SetSent | null): string {
  if (!sent) return '안 보냄'
  if (sent.current === null) return `${sent.exportVersion}번째 보냄 · 지금과 같은지 확인 못 함`
  return sent.current ? `${sent.exportVersion}번째 보냄` : `${sent.exportVersion}번째 보냄 · 그 뒤 고친 것 있음`
}

export interface EffectSetView {
  file: EffectSetFile
  phases: SetPhaseView[]
  sent: SetSent | null
  /** 구성품 이펙트를 만든 게임(첫 구성품의 게임 프로필). 보내기 창이 미리 고릅니다. */
  gameId: string | null
  /** 마지막 저장한 판과 지금이 다름(「저장 안 한 고친 것 있음」). */
  changed: boolean
  canUndo: boolean
  canRedo: boolean
}

export interface EffectSetSummary {
  setId: string
  name: string
  version: number
  filled: number
  newer: number
  changed: boolean
  blocked: number
  variantOf: string | null
  createdAt: string
  updatedAt: string
  sent: SetSent | null
}

/** 단계 칸 [바꾸기]·[고르기]에서 고를 이펙트. */
export interface EffectChoice {
  assetId: string
  name: string
  method: 'values' | 'frames' | 'layers'
  latestVersion: number
}

// ── 색 변형 ─────────────────────────────────────────────────

/** 「불 → 얼음」처럼 색상만 옮기는 미리 정한 맞바꾸기. 밝기와 진하기는 그대로입니다. */
export const COLOR_PRESETS = ['ice', 'poison', 'lightning', 'fire'] as const
export type ColorPreset = (typeof COLOR_PRESETS)[number]
export const COLOR_PRESET_LABELS: Readonly<Record<ColorPreset, string>> = {
  ice: '얼음', poison: '독', lightning: '번개', fire: '불'
}

/** `preset`: 색상만 옮김. `map`: 색마다 직접 고른 새 색(`#rrggbb` → `#rrggbb`, 없는 색은 그대로). */
export type ColorSwap = { kind: 'preset'; preset: ColorPreset } | { kind: 'map'; map: Record<string, string> }

// ── API ────────────────────────────────────────────────────

export type SetReply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelEffectSetsApi {
  list(root: string): Promise<SetReply<EffectSetSummary[]>>
  read(root: string, setId: string): Promise<SetReply<EffectSetView>>
  /** 템플릿의 값 이펙트를 만들고(각각 판 1로 저장) 그 판들로 묶음 판 1을 만듭니다. 빈 묶음은 이펙트 없이. */
  create(root: string, input: { template: SetTemplateId; name: string; gameId?: string | null }): Promise<SetReply<EffectSetView>>
  /** 칸에 이펙트를 넣거나(가장 새 판) 비웁니다. 되돌릴 수 있습니다. */
  setPhase(root: string, setId: string, phase: SetPhase, assetId: string | null): Promise<SetReply<EffectSetView>>
  /** 칸의 이펙트를 가장 새 판으로 올립니다. 되돌릴 수 있습니다. */
  upgrade(root: string, setId: string, phase: SetPhase): Promise<SetReply<EffectSetView>>
  /** 날아감 길. null = 곧게로 되돌리기. */
  setTravelPath(root: string, setId: string, path: { pathId: string; revision: number } | null): Promise<SetReply<EffectSetView>>
  /** 이어 보기 설정만 저장합니다(되돌리기에 넣지 않음). */
  savePreview(root: string, setId: string, preview: SetPreview): Promise<SetReply<EffectSetView>>
  /** 지금 묶음을 다음 판으로 저장합니다. 고친 것이 없으면 그대로. */
  saveVersion(root: string, setId: string): Promise<SetReply<EffectSetView>>
  undo(root: string, setId: string): Promise<SetReply<EffectSetView>>
  redo(root: string, setId: string): Promise<SetReply<EffectSetView>>
  /** [새로]: 시작 모양으로 새 값 이펙트를 만들어(판 1) 칸에 넣습니다. 만든 에셋 id도 돌려줍니다. */
  newPhaseEffect(root: string, setId: string, phase: SetPhase, startShapeId: string): Promise<SetReply<{ view: EffectSetView; assetId: string }>>
  /** 칸에 고를 수 있는 이펙트(확정 판이 있는 이펙트 에셋). */
  choices(root: string): Promise<SetReply<EffectChoice[]>>
  /** 이펙트 한 판(판 비교에 씀). */
  phaseEffect(root: string, assetId: string, version: number): Promise<SetReply<SetEffectData>>
  /** 묶음 색 변형: 안의 값 이펙트를 모두 새 에셋으로 복제해 새 묶음을 만듭니다. 원본은 바뀌지 않습니다. */
  makeVariant(root: string, setId: string, input: { name: string; swap: ColorSwap }): Promise<SetReply<EffectSetView>>
  /** 이펙트 하나의 색 변형: 값 이펙트의 판(없으면 작업본)을 복제해 새 에셋(판 1)으로. 새 에셋 id. */
  makeEffectVariant(root: string, assetId: string, input: { name: string; swap: ColorSwap }): Promise<SetReply<{ assetId: string }>>
}

export const EFFECT_SETS_IPC = {
  list: 'effect-sets:list',
  read: 'effect-sets:read',
  create: 'effect-sets:create',
  setPhase: 'effect-sets:set-phase',
  upgrade: 'effect-sets:upgrade',
  setTravelPath: 'effect-sets:set-travel-path',
  savePreview: 'effect-sets:save-preview',
  saveVersion: 'effect-sets:save-version',
  undo: 'effect-sets:undo',
  redo: 'effect-sets:redo',
  newPhaseEffect: 'effect-sets:new-phase-effect',
  choices: 'effect-sets:choices',
  phaseEffect: 'effect-sets:phase-effect',
  makeVariant: 'effect-sets:make-variant',
  makeEffectVariant: 'effect-sets:make-effect-variant'
} as const
