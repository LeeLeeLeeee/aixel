import { useEffect, useState } from 'react'
import type { MotionView } from '../../shared/motions'

const text = {
  '05-joints': '다리 관절 겹침 · 모형으로 다시 채우기 → 관절 확정 → 부위 만들기 → 부위 확정',
  '06-parts': '새 관절 확정 · 부위 다시 만들기 → 부위 확정',
  source: '이전 부위 판 사용 중 · 새 기준 고르기'
}

/** W74 C2: a character on the task screens fixes 관절 and 부위 in 자세 확인, confirmed once (계획 3.4). */
const poseText = {
  '05-joints': '다리 관절 겹침 · 모형 다시 맞추기',
  '06-parts': '관절 바뀜 · 부위 다시 만들기',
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
