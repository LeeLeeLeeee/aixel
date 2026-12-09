import { RIG_STAGES, RIG_STAGE_LABELS } from '../../shared/rig'
import type { StageView } from '../../shared/stages'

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
