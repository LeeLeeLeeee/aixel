import { useRef, useState } from 'react'
import type { CharacterTasksView, CharacterTaskView, PoseTaskView } from '../../../shared/characterTasks'
import type { PoseRecutKind } from '../../stage/tasks/PoseFirst'
import type { RunView } from '../../../shared/runs'
import { guideCutPicture, guideInk, guidePair, guideQuestionLines, guideStopLines, RecutButtons, PoseGuideList, PoseLayers, poseStages, type GuideComparison } from '../../stage/tasks/PoseTask'
import { TaskCompareBar, TaskPicture, useTaskCompare } from '../../stage/tasks/TaskCompare'
import { TaskRecords } from '../../stage/tasks/TaskRecords'
import { usePopClose } from '../../stage/usePopClose'

export function GuideReview({ view, task, pose, runs, last, busy, decide, close }: {
  view: CharacterTasksView
  task: CharacterTaskView
  pose: PoseTaskView
  runs: RunView[]
  last: GuideComparison | null
  busy: boolean
  decide: (kind: PoseRecutKind) => void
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
  const groups = pose.guides?.groups ?? []
  const [outline, setOutline] = useState(!applied && !pose.recut)
  const [hidden, setHidden] = useState(false)
  const [selected, setSelected] = useState<string>()
  const focus = groups.find(group => group.id === selected)?.parts[0]
  const [inner, setInner] = useState<string | null>(null)
  const [version, setVersion] = useState<number | null>(null)
  const shown = (version === null ? task.versions.at(-1) : task.versions.find(row => row.representative.version === version)) ?? null
  const compare = useTaskCompare(conflict ? 'overlay' : 'wipe')
  const record = inner ?? (version === null ? null : shown?.representative.preview)
  const showCurrent = (fences: boolean): void => {
    setVersion(null)
    setInner(null)
    setOutline(fences)
  }
  const stopped = pose.guideStatus === '멈춤'
  const fences = stopped || (outline && groups.length > 0)
  return <div className="ws-pop ed-guide-review" ref={box} data-ws-menu role="dialog" aria-label="울타리 비교와 자르기 기록">
    <div className="ws-pop-foot">
      {groups.length > 0 && <button type="button" className="ws-btn" aria-pressed={!record && fences} onClick={() => showCurrent(true)}>그린 울타리</button>}
      {groups.length > 0 && fences && !record && <button type="button" className="ws-btn" aria-pressed={hidden}
        onClick={() => setHidden(!hidden)}>울타리만 끄기</button>}
      <button type="button" className="ws-btn" aria-pressed={!record && !fences} disabled={stopped || !after.src}
        onClick={() => showCurrent(false)}>{conflict ? '새로 자른 부위 비교' : '자른 결과'}</button>
      <span>{stopped ? guideStopLines(pose, parts?.body).join(' · ') : pose.guideStatus}</span>
      <button type="button" className="ws-btn" onClick={close}>닫기</button>
    </div>
    {pose.recut && !record && <div className="ws-pop-foot">
      <div>{guideQuestionLines(pose.recut).map(text => <div key={text}>{text}</div>)}</div>
      <RecutButtons ask={pose.recut} busy={busy} onDecide={decide} />
    </div>}
    <div className="ws-pop-body">
      {pose.guideError && <p role="alert">{pose.guideError}</p>}
      {record ? <img className="px" src={record} alt="기록 그림" />
        : fences ? <PoseLayers touch={base?.preview ?? null} parts={picture?.preview ?? null} guide={null} rig={null}
          views={{ model: false, parts: true, joints: false, hidden: false }} label="그린 울타리" fences={pose.guides}
          focus={focus} fenceOn={!hidden} fenceProblems={pose.guideProblems} backdrop={compare.backdrop} />
        : <>
          <TaskCompareBar compare={compare} missing={before.src ? null : '비교할 그림 없음'} showBackground={false} showDiff={false}
            line={before.src ? `${before.name} ↔ ${after.name}` : null} />
          <div className="task-picture"><TaskPicture compare={compare} before={before.src} after={after.src}
            beforeName={before.name} afterName={after.name} diff={null} /></div>
        </>}
      {groups.length > 0 && <PoseGuideList pose={pose} body={parts?.body} locked={!!pose.guideAction} previous={applied?.counts}
        ink={guideInk(parts, pose, groups)} selected={fences && !record && !hidden ? selected : undefined}
        onSelect={id => { setSelected(id); showCurrent(true); setHidden(false) }} />}
      <TaskRecords task={task} stages={view.stages} runs={runs} labels={new Map(view.stages.map(({ def }) => [def.id, def.label]))}
        pictureVersions shown={shown} viewing={version} onView={(_stage, _version, preview) => setInner(preview)}
        onViewVersion={value => { setVersion(value); setInner(null) }} />
    </div>
  </div>
}
