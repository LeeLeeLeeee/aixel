import type { MotionView } from '../../shared/motions'

const text = {
  '05-joints': '다리 관절이 겹쳐 있습니다. 관절 단계에서 「모형으로 다시 채우기」를 실행한 뒤 확정하세요. 부위를 다시 만들고 확정한 뒤 걷기를 지으세요.',
  '06-parts': '새 관절이 확정됐습니다. 부위를 다시 만들고 확정한 뒤 걷기를 지으세요.',
  source: '이 동작은 이전 부위 판을 씁니다. 「새 기준 고르기」로 새 부위를 받은 뒤 걷기를 지으세요.'
}

export function RigRefreshNotice({ id, step, onStage }: {
  id: string
  step: NonNullable<MotionView['rigRefresh']>
  onStage: (stageId: string) => void
}) {
  return (
    <div className="rig-refresh-notice">
      <p className="hint hint-warn" id={id}>{text[step]}</p>
      {step !== 'source' ? (
        <button type="button" className="btn btn-sm" onClick={() => onStage(step)}>{step === '05-joints' ? '관절 단계 열기' : '부위 단계 열기'}</button>
      ) : null}
    </div>
  )
}
