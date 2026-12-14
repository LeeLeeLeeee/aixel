import { useEffect, useState } from 'react'
import type { MotionView } from '../../shared/motions'

const text = {
  '05-joints': '다리 관절이 겹쳐 있습니다. 관절 단계에서 「모형으로 다시 채우기」를 실행한 뒤 확정하세요. 부위를 다시 만들고 확정한 뒤 걷기를 지으세요.',
  '06-parts': '새 관절이 확정됐습니다. 부위를 다시 만들고 확정한 뒤 걷기를 지으세요.',
  source: '이 동작은 이전 부위 판을 씁니다. 「새 기준 고르기」로 새 부위를 받은 뒤 걷기를 지으세요.'
}

/** W74 C2: a character on the task screens fixes 관절 and 부위 in 자세 확인, confirmed once (계획 3.4). */
const poseText = {
  '05-joints': '다리 관절이 겹쳐 있습니다. 자세 확인에서 모형을 다시 맞춰 관절과 부위를 다시 준비하고 확정한 뒤 걷기를 지으세요.',
  '06-parts': '자세 확인의 관절이 바뀌었습니다. 자세 확인에서 부위를 다시 준비하고 확정한 뒤 걷기를 지으세요.',
  source: text.source
}

/**
 * W74 B6p: whether the character has 자세 확인 (its 관절 and 부위 are fixed there). Read once per character: the motion
 * screens only need it for the words and the button of this notice.
 */
export function usePoseTask(root: string, assetId: string): boolean {
  const [held, setHeld] = useState<{ key: string; pose: boolean } | null>(null)
  const key = `${root}|${assetId}`
  useEffect(() => {
    let live = true
    void window.aixelStages.readCharacterTasks({ root, assetId }).then(
      (r) => { if (live) setHeld({ key, pose: r.ok && r.view.tasks.some(({ id }) => id === 'pose') }) },
      () => { if (live) setHeld({ key, pose: false }) })
    return () => {
      live = false
    }
  }, [root, assetId, key])
  return held?.key === key && held.pose
}

export function RigRefreshNotice({ id, step, onStage, onPose }: {
  id: string
  step: NonNullable<MotionView['rigRefresh']>
  onStage: (stageId: string) => void
  /** Set for a character on the task screens: the button opens 자세 확인 instead of the 관절 or 부위 stage. */
  onPose?: () => void
}) {
  if (onPose) {
    return (
      <div className="rig-refresh-notice">
        <p className="hint hint-warn" id={id}>{poseText[step]}</p>
        {step !== 'source' ? <button type="button" className="btn btn-sm" onClick={onPose}>자세 확인 열기</button> : null}
      </div>
    )
  }
  return (
    <div className="rig-refresh-notice">
      <p className="hint hint-warn" id={id}>{text[step]}</p>
      {step !== 'source' ? (
        <button type="button" className="btn btn-sm" onClick={() => onStage(step)}>{step === '05-joints' ? '관절 단계 열기' : '부위 단계 열기'}</button>
      ) : null}
    </div>
  )
}
