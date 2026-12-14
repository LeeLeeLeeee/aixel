import { RIG_STAGES, RIG_STAGE_LABELS } from '../../shared/rig'
import type { StageView } from '../../shared/stages'
import { POSE_TASK_CONFIRM_WHY } from '../../shared/characterTasks'

/**
 * 리뷰 6: the 모형 opened from its stage screen or the motion screen, with a 자세 확인 draft: 판 확정 is off here (the
 * task confirms 모형, 관절 and 부위 together), so this goes to the task that does.
 */
export function PoseTaskLink({ confirmWhy, onPoseTask }: { confirmWhy: string | null | undefined; onPoseTask?: () => void }): React.JSX.Element | null {
  if (!onPoseTask || confirmWhy !== POSE_TASK_CONFIRM_WHY) return null
  return <button type="button" className="ed-commit" onClick={onPoseTask}>자세 확인으로 가기</button>
}

export function ModelNextActions({ rigged, parts, onStage, onMotions }: {
  /** M12c: whether the character has 05 and 06 (one drawn without a part rig has the 모형 alone until 「부위 리그 더하기」). */
  rigged: boolean
  parts: StageView | undefined
  onStage: (stageId: string) => void
  onMotions: () => void
}): React.JSX.Element {
  if (!rigged) return <p className="dim-text">부위 리그 없음 · 단계 화면의 「부위 리그 더하기」로 더합니다</p>
  return (
    <div className="sc-actions" role="group" aria-label="모형 확정 다음 단계">
      {parts && parts.versions.length > 0 && parts.state !== 'upstream-changed' ? (
        <button type="button" className="btn btn-sm" onClick={onMotions}>동작 고르기</button>
      ) : RIG_STAGES.map((stageId) => (
        <button type="button" className="btn btn-sm" key={stageId} onClick={() => onStage(stageId)}>{RIG_STAGE_LABELS[stageId]}</button>
      ))}
    </div>
  )
}
