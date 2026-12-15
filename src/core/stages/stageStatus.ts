import { hashJson } from '../hash'
import type { DraftOrigin, VersionFile } from '../stage'
import { CLEAN, PIXEL } from './character'
import type { StageState } from '../../shared/stages'

/** What the stage screen's state and its 「확정」 button are worked out from (viewUnheld gathers these). */
export interface DraftFacts {
  /** An input moved on and the person has not chosen yet whether to keep it. */
  upstreamChanged: boolean
  /** The person chose to start again from a newer input (selectedRestartInput). */
  restart: boolean
  /** A draft that is not waiting for a run. */
  ready: boolean
  /** Any draft, ready or waiting. */
  draft: boolean
  /** The stage has a confirmed version. */
  confirmed: boolean
  /** 01 시안: how many candidates there are, and whether one is newer than the latest version. */
  candidates: number
  newCandidate: boolean
  /** The ready draft is the latest version again (or the same 02 or 03 result from another script run). */
  sameDocument: boolean
}

export function stageState(f: DraftFacts): StageState {
  if (f.upstreamChanged) return 'upstream-changed'
  if (f.sameDocument && !f.newCandidate && !f.restart) return 'confirmed'
  if (f.ready || f.candidates > 0) return 'review'
  return f.confirmed && !f.draft ? 'confirmed' : 'empty'
}

export interface ConfirmFacts extends DraftFacts {
  design: boolean
  /** The ready draft is the latest version's document from another 02 or 03 script run. */
  duplicateScript: boolean
  /** The failing rigBody check's text; it comes before the general blocked line. */
  rigBodyWhy: string | null
  /** Failing checks that block confirming. */
  blocked: number
  /** Every blocking failure can be confirmed with a reason (a tile kind's seams). */
  confirmReason: boolean
}

/** Why 「확정」 is off, or null when the draft can be confirmed. */
export const ALREADY_CONFIRMED = '이미 확정한 판입니다.'

export function confirmWhy(f: ConfirmFacts): string | null {
  if (f.upstreamChanged) return '바뀐 앞 판을 어떻게 쓸지 골라 주세요.'
  if (f.restart) return '새 앞 판에서 실행하고 결과를 받아들인 뒤 확정해 주세요.'
  if (!f.ready) return f.design ? '시안을 골라야 확정할 수 있습니다.' : '확정할 작업본이 없습니다.'
  if (f.duplicateScript) return '같은 결과라 새 판을 만들지 않았습니다.'
  if (f.sameDocument) return ALREADY_CONFIRMED
  return f.rigBodyWhy ?? (f.blocked && !f.confirmReason ? '확정을 막는 검사 문제를 고쳐 주세요.' : null)
}

/** A script rerun with the same picture and pinned inputs can reuse its last version. */
export function stageVersionMatch(
  stageId: string, latest: Pick<VersionFile<unknown>, 'documentHash' | 'inputs' | 'candidateId' | 'runId' | 'appliedGuideHash' | 'guideRule'> | null,
  hash: string | undefined, origin: DraftOrigin | undefined
) {
  const sameInputs = !!latest && hashJson(latest.inputs) === hashJson(origin?.inputs ?? latest.inputs)
  const sameGuides = (latest?.appliedGuideHash ?? null) === (origin?.pose?.appliedGuideHash ?? null) &&
    latest?.guideRule === origin?.pose?.guideRule
  const sameOrigin = sameInputs && sameGuides && latest.candidateId === origin?.candidateId && latest.runId === origin?.runId
  const matchesLatest = hash !== undefined && latest?.documentHash === hash
  const duplicateScript = matchesLatest && sameInputs && (stageId === PIXEL || stageId === CLEAN) &&
    !!origin?.runId && origin.runId !== latest.runId
  return { sameOrigin, matchesLatest, duplicateScript, sameDocument: matchesLatest && (sameOrigin || duplicateScript) }
}
