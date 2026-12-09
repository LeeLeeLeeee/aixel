import type { StageView } from '../../shared/stages'

type ConfirmStage = Pick<StageView, 'draft' | 'confirmReason' | 'confirmWhy'>

export function draftConfirmWhy(busy: boolean, seenHash: string | null, stage: ConfirmStage | null, pending = false): string | null {
  if (busy) return '작업본 저장 중입니다.'
  if (seenHash === null || !stage) return '단계 상태를 읽는 중입니다.'
  if (pending) return '고치던 값을 저장하거나 Esc로 되돌려 주세요.'
  if (stage.draft?.documentHash !== seenHash) return '단계 상태를 다시 읽는 중입니다.'
  if (stage.confirmReason) return '단계 화면에서 까닭을 적고 확정해 주세요.'
  return stage.confirmWhy
}
