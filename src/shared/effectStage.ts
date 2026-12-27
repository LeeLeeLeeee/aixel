/**
 * M33b 미리 보기 무대의 약속: 무대가 받는 이펙트, 캐릭터 동작, 미리 보기 설정(`preview.json`), IPC.
 *
 * 무대(`src/renderer/effects/EffectStage.tsx`)는 값 편집기(M33a), 프레임 그리기 단계, 스킬 그림 묶음의 이어 보기(M33c),
 * 경로 그리기(M33e)가 같이 씁니다. 이펙트는 프레임 시트로 주거나 「시각 t에 그리기」 콜백으로 줍니다.
 */
import type { EffectPlacement } from './kinds'
import type { CellPoint } from './stages'

// ── 무대가 트는 것 ───────────────────────────────────────────

/** 한 컷: 그림 주소(data: URL 등)와 그 컷을 보이는 시간. */
export interface StageFrame {
  image: string
  durationMs: number
}

/**
 * 무대가 트는 이펙트. 좌표는 모두 그림 칸(1칸 = 원본 1px)이고, `anchor`가 붙는 곳(십자)에 놓입니다.
 * - `frames`: 프레임 이펙트(지금 단계의 컷들).
 * - `draw`: 값 이펙트(M33a). 무대가 시각 `tMs`(이펙트 시작부터, 느리게 재생이면 이미 늦춘 시각)마다 부릅니다.
 *   `ctx`의 원점은 `width`×`height` 상자의 왼쪽 위, 1칸 = 1px이고, 무대가 배율과 뒤집기를 미리 걸어 둡니다.
 */
export type StageEffect =
  | { kind: 'frames'; width: number; height: number; anchor: CellPoint; loop: boolean; frames: StageFrame[] }
  | {
      kind: 'draw'
      width: number
      height: number
      anchor: CellPoint
      loop: boolean
      /** 한 바퀴 길이. 반복이 아니면 이 시각 뒤로는 그리지 않습니다. */
      durationMs: number
      /** `pass`가 있으면 그 쪽 층만(값 층 순서 0 미만이 캐릭터 뒤). 없으면 모든 층. */
      draw: (ctx: CanvasRenderingContext2D, tMs: number, pass?: StagePass) => void
    }

/** 무대는 캐릭터 뒤 층을 먼저, 캐릭터를 그 위에, 앞 층을 맨 위에 그립니다. 프레임 이펙트는 모두 앞입니다. */
export type StagePass = 'behind' | 'front'

/** 이펙트 한 바퀴 길이(ms). */
export function effectDuration(effect: StageEffect): number {
  return effect.kind === 'draw' ? effect.durationMs : effect.frames.reduce((sum, frame) => sum + frame.durationMs, 0)
}

/** 라이브러리 캐릭터 하나와 그 동작들(무대의 공격자, 대상 목록). */
export interface StageCharacter {
  assetId: string
  name: string
  motions: { stageId: string; name: string }[]
}

/** 무대에 까는 캐릭터 동작 하나의 컷들. `foot`은 발 자리(그림 칸), `heightCells`는 크기 알림에 쓰는 키. */
export interface StageMotion {
  hitCut?: number
  width: number
  height: number
  frames: StageFrame[]
  foot: CellPoint
  heightCells: number
}

/** 맞은 자리는 보이는 키의 위에서 45% 지점이다. 발에서부터의 거리를 돌려준다. */
export function hitOffset(character: Pick<StageMotion, 'heightCells'> | null, heroHeight: number): number {
  return Math.round((character?.heightCells ?? heroHeight) * 0.55)
}

/** 바닥으로 고를 수 있는 타일셋 에셋: 한 타일 그림. 쿼터뷰 타일은 마름모라 반 칸씩 엇갈려 깝니다. */
export interface StageTileset {
  assetId: string
  name: string
  tile: string
  quarter?: boolean
}

export const EFFECT_MAX_CUTS = 64

export interface EffectCutMarks { key: boolean; locked: boolean }
export interface EffectBetween { leftId: string; rightId: string }

/** 프레임 이펙트 단계(04 프레임) 화면의 컷들: 시간 막대, 이음새 보기, 무대가 씁니다. */
export interface EffectFramesView {
  placement?: EffectPlacement
  gameId?: string
  frames: { id: string; durationMs: number; preview: string; blank: boolean; visibleDrawing: boolean; key: boolean; locked: boolean; pictureOnly?: true }[]
  width: number
  height: number
  loop: boolean
  /** 마무리의 기준점, 없으면 요청한 자리의 기준점. 이전 요청은 가운데 아래. */
  anchor: CellPoint
  /** 무대 판 비교용: 가장 최근 확정 판의 컷들. 없거나 지금과 같으면 null. */
  latest?: { version: number; frames: { id: string; durationMs: number; preview: string }[]; width: number; height: number } | null
}

// ── 미리 보기 설정 (에셋 폴더 `preview.json`, 판 없음) ───────

export const STAGE_SPEEDS = [0.25, 0.5, 1] as const
export type StageSpeed = (typeof STAGE_SPEEDS)[number]
export const STAGE_SCALES = [1, 2, 3] as const
export type StageScale = (typeof STAGE_SCALES)[number]

/**
 * game-workbench와 같은 네 곳에 공격자 「발밑」을 더했습니다. 미리 보기에만 씁니다.
 * 발밑은 캐릭터 그림의 발 자리(`StageMotion.foot`)이고, 경로 그리기의 「공격자 발밑 기준」 길이 여기에 맞습니다.
 */
export const STAGE_ATTACHES = ['attacker', 'feet', 'target', 'contact', 'ground'] as const
export type StageAttach = (typeof STAGE_ATTACHES)[number]
export const STAGE_ATTACH_LABELS: Readonly<Record<StageAttach, string>> = {
  attacker: '공격자', feet: '공격자 발밑', target: '피격자', contact: '접촉점', ground: '바닥'
}

export type StageFloor = { kind: 'light' } | { kind: 'dark' } | { kind: 'tileset'; assetId: string }

export interface EffectPreview {
  version: 1
  /** 캐릭터 위(`character`) 또는 원본 크기만(`plain`). */
  backdrop: 'character' | 'plain'
  /** 공격자 캐릭터와 동작(단계 id). 없으면 마네킹 자리만. */
  attacker: { assetId: string; motion: string } | null
  /** 공격자 동작에서 이펙트가 터지는 컷, 1부터. */
  startCut: number
  attach: StageAttach
  /** 대상 캐릭터(에셋 id). 없으면 null. */
  target: string | null
  floor: StageFloor
  scale: StageScale
  /** Alpha of the reference characters and mannequins, from 0 to 1. */
  characterOpacity: number
  facing: 'right' | 'left'
  speed: StageSpeed
  /** The drawing workspace supports 2×. The classic stage reads `speed` (1× in that case). */
  timelineSpeed?: 2
  /** 타일 격자와 붙는 곳 십자를 그립니다(끄면 이펙트만 봄). */
  grid: boolean
  cross: boolean
}

export const DEFAULT_PREVIEW: EffectPreview = {
  version: 1, backdrop: 'character', attacker: null, startCut: 1, attach: 'contact', target: null,
  floor: { kind: 'dark' }, scale: 2, characterOpacity: 1, facing: 'right', speed: 1, grid: true, cross: true
}

// ── 판 비교 ─────────────────────────────────────────────────

export type StageCompareMode = 'off' | 'slide' | 'overlay'

/** 무대 아래 「비교」 줄. 고를 거리(판, 후보)는 부르는 쪽이 정하고, 고른 것의 이펙트를 `effect`로 줍니다. */
export interface StageCompare {
  /** 「판 1」, 「후보 2」처럼 사람이 읽는 이름. */
  choices: { key: string; label: string }[]
  picked: string | null
  onPick: (key: string | null) => void
  /** 고른 것의 이펙트. 불러오는 중이거나 고르지 않았으면 null. */
  effect: StageEffect | null
}

// ── 무대 props ──────────────────────────────────────────────

export interface EffectStageProps {
  /** 지금 이펙트. 아직 없으면 null(무대는 캐릭터만 돌고 까닭을 글로 보임). */
  effect: StageEffect | null
  preview: EffectPreview
  onPreview: (next: EffectPreview) => void
  characters: StageCharacter[]
  /** 캐릭터 동작의 컷을 불러옵니다. 못 읽으면 null. */
  loadMotion: (assetId: string, stageId: string) => Promise<StageMotion | null>
  tilesets: StageTileset[]
  /** 게임 프로필의 타일 크기(격자). */
  tileSize: number
  compare?: StageCompare | null
  /**
   * 재생 중 시각에 맞춘 한 줄(M33c 「지금: 날아감」). 자리를 잡아 두어 글이 바뀌어도 밀리지 않습니다.
   * `effectMs`: 이펙트 시각(시작 컷부터 센 것, 반복이면 한 바퀴 안), 이펙트가 터지기 전이나 끝난 뒤면 null.
   */
  caption?: (sceneMs: number, effectMs: number | null) => string
  /** 대상까지 거리(그림 칸). M33c 이어 보기의 비행 거리. 생략하면 64. */
  targetDistance?: number
  /** 좁은 칸(묶음 화면 오른쪽)에 한 줄로: 무대와 재생이 위, 장면 설정과 크기가 아래. */
  narrow?: boolean
  /** M45: 무대와 재생만 펼치고 장면·보기 설정은 무대 위에 여는 칸으로(값 편집기, 레이어 이펙트). */
  compact?: boolean
}

/**
 * 에셋 하나에 붙은 무대: 캐릭터, 타일셋, `preview.json`을 IPC로 읽고 저장합니다.
 * 값 편집기와 프레임 단계는 이것을 씁니다. 묶음(M33c)은 설정을 `set.json`에 두므로 `preview`/`onPreview`를 넘깁니다.
 */
export interface EffectStageHostProps {
  root: string
  assetId: string
  effect: StageEffect | null
  compare?: StageCompare | null
  caption?: (sceneMs: number, effectMs: number | null) => string
  targetDistance?: number
  preview?: EffectPreview
  onPreview?: (next: EffectPreview) => void
  narrow?: boolean
  compact?: boolean
}

// ── IPC ────────────────────────────────────────────────────

export type StageReply<T> = { ok: true; value: T } | { ok: false; error: string }

export const EFFECT_STAGE_IPC = {
  readPreview: 'effect-stage:read-preview',
  savePreview: 'effect-stage:save-preview',
  scene: 'effect-stage:scene',
  motion: 'effect-stage:motion'
} as const

export interface AixelEffectStageApi {
  /** 에셋의 `preview.json`. 없으면 기본값. */
  readPreview(root: string, assetId: string): Promise<StageReply<EffectPreview>>
  savePreview(root: string, assetId: string, preview: EffectPreview): Promise<StageReply<EffectPreview>>
  /** 무대에 고를 캐릭터와 타일셋, 게임 프로필의 타일 크기(`assetId`의 프로필, 없으면 라이브러리의 첫 프로필). */
  scene(root: string, assetId?: string): Promise<StageReply<{ characters: StageCharacter[]; tilesets: StageTileset[]; tileSize: number }>>
  /** 캐릭터 동작의 컷들(가장 최근 확정 판, 없으면 작업본). */
  motion(root: string, assetId: string, stageId: string): Promise<StageReply<StageMotion>>
}

export interface EffectTiming {
  durations: number[]
  /** One-based cut number. No recommendation when the peak is ambiguous. */
  peak: number | null
  reasons: string[]
}
