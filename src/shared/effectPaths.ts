/**
 * M33e 경로 그리기의 약속: 라이브러리 `paths/<pathId>/<revision>.json` 판 저장 IPC, 경로를 붙일 곳(돌아가기), 화면 props.
 * 형식은 `src/shared/effects/paths.ts`.
 */
import type { PathDraft, PathRef, PathRevision, PathUse, TimedPoint } from './effects/paths'
import type { KindAssetRequest } from './kinds'

export type PathReply<T> = { ok: true; value: T } | { ok: false; error: string }

/** 라이브러리 경로 목록의 한 줄: 경로마다 마지막 판. */
export interface PathListItem {
  pathId: string
  /** 마지막 판. */
  revision: number
  name: string
  use: PathUse
  createdAt: string
}

/**
 * 경로를 붙일 곳. 다른 화면에서 경로 그리기를 열면 이것을 넘기고, 화면 머리에 「저장하고 ○○에 붙이기」가 나옵니다.
 * - `valueLayer`: 값 이펙트에 「경로 선」 층으로(`layerId`가 있으면 그 층의 경로를 바꿈). `assetId`가 null이면 새 값 이펙트.
 * - `frameGuide`: 프레임 이펙트 요청의 밑그림(선 그림)과 편집기 밑바탕.
 * - `setTravel`: 스킬 그림 묶음의 날아감 길.
 */
export type PathTarget =
  | { kind: 'valueLayer'; assetId: string; layerId?: string; name: string }
  | { kind: 'valueLayer'; assetId: null; name: string; newEffect?: Pick<KindAssetRequest, 'gameId' | 'profileVersion' | 'palette' | 'request' | 'viewpoint'> }
  | { kind: 'frameGuide'; assetId: string; name: string }
  | { kind: 'setTravel'; setId: string; name: string }

export const PATH_TARGET_LABELS: Readonly<Record<PathTarget['kind'], string>> = {
  valueLayer: '값 이펙트', frameGuide: '프레임 이펙트 밑그림', setTravel: '묶음 날아감 길'
}

/** 붙인 결과. `valueLayer`로 새 값 이펙트를 만들었으면 그 에셋 id. */
export interface PathAttached {
  target: PathTarget
  ref: PathRef
  /** 붙인 에셋(새로 만든 값 이펙트 포함) 또는 묶음 id. */
  ownerId: string
}

/** 리그 뼈 끝 따라가기 결과: 뼈 끝마다 동작 컷 시각의 길. 안 되면 까닭 글(`reason`). */
export type TipTrack =
  | { ok: true; tips: { boneId: string; label: string; points: TimedPoint[] }[]; heightPx: number; cuts: number }
  | { ok: false; reason: string }

export const EFFECT_PATH_IPC = {
  list: 'effect-path:list',
  get: 'effect-path:get',
  revisions: 'effect-path:revisions',
  save: 'effect-path:save',
  remove: 'effect-path:remove',
  tipTrack: 'effect-path:tip-track',
  attach: 'effect-path:attach'
} as const

export interface AixelEffectPathApi {
  list(root: string): Promise<PathReply<{ paths: PathListItem[]; problems: string[] }>>
  get(root: string, ref: PathRef): Promise<PathReply<PathRevision>>
  /** 한 경로의 판 번호들(큰 것부터). */
  revisions(root: string, pathId: string): Promise<PathReply<number[]>>
  /** `base`가 null이면 새 경로(판 1). 아니면 `latestRevision` 다음 판; 그사이 판이 늘었으면 거절합니다. */
  save(root: string, base: { pathId: string; latestRevision: number } | null, draft: PathDraft): Promise<PathReply<PathRevision>>
  /** 목록에 보인 판이 여전히 마지막이고 어디에서도 쓰지 않는 경로의 모든 판을 지웁니다. */
  remove(root: string, ref: PathRef): Promise<PathReply<null>>
  /** 캐릭터 동작의 시작 컷(1부터)부터 컷마다 리그 뼈 끝 자리(발밑 기준). */
  tipTrack(root: string, assetId: string, motion: string, facing: 'right' | 'left', startCut: number): Promise<PathReply<TipTrack>>
  attach(root: string, ref: PathRef, target: PathTarget): Promise<PathReply<PathAttached>>
}

/** 경로 그리기 화면. `target`이 있으면 「저장하고 ○○에 붙이기」로 돌아가고, 없으면 붙일 곳 고르기 칸을 보입니다. */
export interface PathEditorProps {
  root: string
  /** 열 경로 판. 없으면 새 경로. */
  open?: PathRef | null
  /** 새 경로의 쓰임 처음 값. */
  use?: PathUse
  target?: PathTarget | null
  /** 새 경로의 배경 처음 값(값 편집기의 미리 보기 공격자 등). */
  backdrop?: { characterAssetId?: string; motion?: string; startCut?: number }
  onAttached?: (attached: PathAttached) => void | Promise<void>
  onClose: () => void
  /** M36a: whether the drawing has changes not saved as a version (an open request from the game asks first). */
  onDirty?: (dirty: boolean) => void
}
