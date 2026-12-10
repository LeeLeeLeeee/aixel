/**
 * M33c 약속: 값 이펙트의 「말로 요청 → Codex 값 후보 3개」(설계 2-1절, 3-2절). 그림은 만들지 않고 값만 받습니다.
 *
 *   value-requests/<requestId>/request.json                       요청 글, 대상 에셋, 요청할 때의 작업본(base)
 *   value-requests/<requestId>/runs/<runId>/                      Codex 실행 하나(run.json, activity.log)
 *   value-requests/<requestId>/runs/<runId>/work/out/candidate-N.json   후보 하나(EffectFile 꼴)
 *
 * 실행은 앱의 실행 대기열 하나로 갑니다(`RunView.target`이 `ValueRequestRunTarget`). 후보를 쓰는 일은
 * 값 편집기(M33a)가 작업본 편집 하나로 합니다(`ValueCandidatesProps.onUse`). 새 이펙트 화면의 「말로 요청」은 에셋을 만든 뒤
 * `window.aixelValueCandidates.start`로 보내고, 칸은 그 에셋의 가장 최근 요청(`latest`)을 보입니다.
 */
import type { StageCompare } from './effectStage'
import type { EffectFile } from './effects/types'
import type { AnyRunView, RunActResult, RunView, ValueRequestRunTarget } from './runs'

export type ValueRequestRunView = RunView<ValueRequestRunTarget>

export const VALUE_CANDIDATE_COUNT = 3

export interface ValueRequestChoice {
  account: string | null
  model: string | null
  effort: string | null
}

export interface ValueRequestStartRequest {
  root: string
  assetId: string
  /** 「푸른 불꽃이 튀는 맞은 자리」. */
  request: string
  /** 요청할 때의 작업본. Codex가 이것에서 시작합니다. */
  base: EffectFile
  choice?: ValueRequestChoice
}

/** 후보마다 「말로 다시 요청」: 같은 요청에 새 실행 하나. `from`이 있으면 그 후보에서 시작합니다. */
export interface ValueRequestRerunRequest {
  root: string
  requestId: string
  reason: string
  from?: string
  choice?: ValueRequestChoice
}

export type ValueRequestStartResult = { ok: true; requestId: string; run: ValueRequestRunView } | { ok: false; error: string }

export interface ValueCandidate {
  /** `<runId>-<N>`. */
  id: string
  runId: string
  runNumber: number
  index: number
  /** 읽은 값. 범위 밖이거나 꼴이 틀리면 null이고 `problem`이 까닭. */
  file: EffectFile | null
  problem: string | null
  /** Codex가 적은 한 줄 설명(`description`). */
  note: string
  /** 이 후보를 낸 실행의 다시 요청 이유. 첫 실행이면 null. */
  reason: string | null
}

export interface ValueRequestView {
  requestId: string
  assetId: string
  request: string
  createdAt: string
  /** 새 실행이 먼저. */
  runs: ValueRequestRunView[]
  /** 끝난 실행의 후보, 새 실행이 먼저, 그 안에서는 N 순서. */
  candidates: ValueCandidate[]
}

export interface AixelValueCandidatesApi {
  start(request: ValueRequestStartRequest): Promise<ValueRequestStartResult>
  rerun(request: ValueRequestRerunRequest): Promise<ValueRequestStartResult>
  cancel(runId: string): Promise<RunActResult<AnyRunView>>
  /** 그 에셋의 가장 최근 요청. 없으면 null. */
  latest(root: string, assetId: string): Promise<ValueRequestView | null>
  onRunChanged(listener: (run: ValueRequestRunView) => void): () => void
}

export const VALUE_CANDIDATES_IPC = {
  start: 'valueCandidates:start',
  rerun: 'valueCandidates:rerun',
  latest: 'valueCandidates:latest'
} as const

/**
 * 값 편집기(M33a)의 「값 후보」 칸에 넣는 `ValueCandidates`(`src/renderer/effects/ValueCandidates.tsx`)의 props.
 * 후보 비교는 편집기의 무대에 그리므로, 칸이 `onCompare`로 무대 비교 줄을 넘기고 편집기가 무대 `compare`에 그대로 줍니다.
 */
export interface ValueCandidatesProps {
  root: string
  assetId: string
  /** 지금 작업본. 새 요청의 시작점이고 후보 비교의 「작업본」입니다. */
  working: EffectFile
  /** 게임 팔레트(색 칸 `{ palette: 'game' }`을 칠할 때). */
  palettes: { game?: readonly string[] }
  /** 「후보 N 쓰기」: 작업본을 이 값으로(되돌릴 수 있게) 바꿉니다. 문서 id와 이름은 작업본 것을 둡니다. */
  onUse(file: EffectFile): void
  /** 무대 아래 비교 줄. 후보를 고르지 않으면 null. */
  onCompare(compare: StageCompare | null): void
}
