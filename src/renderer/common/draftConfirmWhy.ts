import type { StageView } from '../../shared/stages'

type ConfirmStage = Pick<StageView, 'draft' | 'confirmReason' | 'confirmWhy'>

export function draftConfirmWhy(busy: boolean, seenHash: string | null, stage: ConfirmStage | null, pending = false): string | null {
  if (busy) return '작업본 저장 중'
  if (seenHash === null || !stage) return '상태 읽는 중'
  if (pending) return '저장 또는 Esc 먼저'
  if (stage.draft?.documentHash !== seenHash) return '상태 읽는 중'
  if (stage.confirmReason) return '검사 알림 · 단계 화면에서 까닭을 적고 확정'
  return stage.confirmWhy
}
