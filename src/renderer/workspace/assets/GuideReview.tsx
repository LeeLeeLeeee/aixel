import { useRef, useState } from 'react'
import type { CharacterTasksView, CharacterTaskView, PoseTaskView } from '../../../shared/characterTasks'
import type { RunView } from '../../../shared/runs'
import { guideCutPicture, guideInk, guidePair, PoseGuideList, PoseLayers, poseStages, type GuideComparison } from '../../stage/tasks/PoseTask'
import { TaskCompareBar, TaskPicture, useTaskCompare, useTaskDiff } from '../../stage/tasks/TaskCompare'
import { TaskRecords } from '../../stage/tasks/TaskRecords'
import { usePopClose } from '../../stage/usePopClose'

export function GuideReview({ view, task, pose, runs, last, close }: {
  view: CharacterTasksView
  task: CharacterTaskView
  pose: PoseTaskView
  runs: RunView[]
  last: GuideComparison | null
  close: () => void
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  usePopClose(true, box, close, true)
  const { parts, touch } = poseStages(view.stages)
  const base = touch?.versions.find(row => row.version === pose.upstream?.used.version) ?? touch?.versions.at(-1)
  const picture = guideCutPicture(parts)
  const applied = !pose.guidesChanged && last?.hash === picture?.documentHash ? last : null
  const conflict = pose.recut?.kind === 'conflict' ? pose.recut : null
  const { before, after } = guidePair(conflict, applied, base?.preview ?? null, pose, picture)
  const [outline, setOutline] = useState(!last && !conflict)
  const [record, setRecord] = useState<string | null>(null)
  const [version, setVersion] = useState<number | null>(null)
  const shown = task.versions.find(row => row.representative.version === version) ?? task.versions.at(-1) ?? null
  const compare = useTaskCompare()
  const diff = useTaskDiff(before.src, after.src)
  const stopped = pose.guideStatus === '멈춤'
  const fences = stopped || outline
  return <div className="ws-pop ed-guide-review" ref={box} data-ws-menu role="dialog" aria-label="울타리 비교와 자르기 기록">
    <div className="ws-pop-foot">
      <button type="button" className="ws-btn" aria-pressed={!record && fences} onClick={() => { setRecord(null); setOutline(true) }}>그린 울타리</button>
      <button type="button" className="ws-btn" aria-pressed={!record && !fences} disabled={stopped || !after.src}
        onClick={() => { setRecord(null); setOutline(false) }}>{conflict ? '새로 자른 부위 비교' : '자른 결과'}</button>
      <span>{pose.guideError ?? pose.guideStatus}</span>
      <button type="button" className="ws-btn" onClick={close}>닫기</button>
    </div>
    <div className="ws-pop-body">
      {record ? <img className="px" src={record} alt="기록 그림" />
        : fences ? <PoseLayers touch={base?.preview ?? null} parts={picture?.preview ?? null} guide={null} rig={null}
          views={{ model: false, parts: true, joints: false, hidden: false }} label="그린 울타리" fences={pose.guides}
          fenceOn fenceProblems={pose.guideProblems} backdrop={compare.backdrop} />
        : <>
          <TaskCompareBar compare={compare} missing={before.src ? null : '비교할 그림 없음'} showBackground={false} diffLabel="바뀐 칸만" />
          <div className="task-picture"><TaskPicture compare={compare} before={before.src} after={after.src}
            beforeName={before.name} afterName={after.name} diff={diff} /></div>
        </>}
      <PoseGuideList pose={pose} body={parts?.body} locked={!!pose.guideAction} previous={applied?.counts}
        ink={guideInk(parts, pose, pose.guides?.groups ?? [])} />
      <TaskRecords task={task} stages={view.stages} runs={runs} labels={new Map(view.stages.map(({ def }) => [def.id, def.label]))}
        shown={shown} viewing={version} onView={(_stage, _version, preview) => setRecord(preview)}
        onViewVersion={value => { setVersion(value); setRecord(null) }} />
    </div>
  </div>
}
