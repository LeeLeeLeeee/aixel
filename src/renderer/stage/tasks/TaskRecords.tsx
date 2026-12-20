import type { CharacterTaskVersion, CharacterTaskView } from '../../../shared/characterTasks'
import type { StageView } from '../../../shared/stages'
import type { RunView } from '../../../shared/runs'
import { recordWho, refText, taskRecordRows } from '../stageModel'
import { innerStageName, TASK_NAMES } from '../words'
import { formatDay, versionSource } from './TaskPieces'

/**
 * 「안에 남은 기록」: the stages inside the task, at the versions the shown representative version really used, or
 * their drafts before the first 확정. A row's 「이 그림 보기」 shows that picture; picking an older representative
 * version shows it read-only (옛 판 열람).
 */
export function TaskRecords({ task, stages, runs, labels, shown, viewing, pictureVersions, onView, onViewVersion }: {
  task: CharacterTaskView
  stages: readonly StageView[]
  runs: readonly RunView[]
  labels: Map<string, string>
  /** The version the rows describe: the viewed old one, else the newest; null before the first 확정. */
  shown: CharacterTaskVersion | null
  viewing: number | null
  /** Select the exact picture even for the latest version, separate from the live draft. */
  pictureVersions?: boolean
  onView: (stageId: string, version: number | null, preview: string | null) => void
  onViewVersion: (version: number | null) => void
}): React.JSX.Element {
  const old = viewing !== null && (pictureVersions || viewing !== task.versions.at(-1)?.representative.version)
  const rows = taskRecordRows(task, stages, shown, !old)
  const name = TASK_NAMES[task.id]
  const summary = shown ? `${name} ${shown.representative.version}판` : rows.some(({ version }) => version !== null) ? `${name} 확정 전 · 확정한 내부 판 있음` : '확정 전 · 모두 작업본'
  const versions = [...task.versions].reverse()
  return (
    <details className="task-records">
      <summary><span className="strong">안에 남은 기록</span> <span className="hint">· {summary}</span></summary>
      {shown?.problems.length ? <p className="hint hint-warn">기록용 · 다시 만들기·보내기 제한 · {shown.problems.join(' ')}</p> : null}
      <table className="task-records-table">
        <thead>
          <tr><th scope="col">앱 안의 단계</th><th scope="col">판</th><th scope="col">무엇에서 만들었나</th><th scope="col">누가 · 언제</th><th scope="col">볼 수 있는 것</th></tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.stageId}/${row.version ?? 'draft'}`}>
              <th scope="row">{innerStageName(row.stageId, labels.get(row.stageId) ?? row.stageId)}</th>
              <td>{row.version === null ? `작업본${row.changedCells ? ` · 고친 칸 ${row.changedCells.toLocaleString()}개` : ''}` : `${row.version}판`}</td>
              <td>{row.version !== null && row.version > 1 && row.inputs?.length === 0
                ? versionSource({ version: row.version, inputs: row.inputs }, labels)
                : refText(row.from, labels) ?? '처음'}</td>
              <td>{row.version === null ? '지금 작업본 · 확정 전' : recordWho(row, runs, formatDay)}</td>
              <td>
                <button type="button" className="btn" disabled={!row.preview} onClick={() => onView(row.stageId, row.version, row.preview)}>이 그림 보기</button>
              </td>
            </tr>
          ))}
          {rows.length === 0 ? <tr><td colSpan={5} className="hint">기록 없음</td></tr> : null}
        </tbody>
      </table>
      <p className="hint">{shown ? '확정할 때 안의 판을 함께 저장함' : '확정하면 안의 작업본을 모두 함께 저장합니다.'}</p>
      {versions.length ? (
        <div className="task-records-versions" role="group" aria-label={`${name} 판`}>
          <span className="hint">확정한 판</span>
          {versions.map(({ representative: { version, preview } }) => {
            const latest = version === task.versions.at(-1)?.representative.version
            const on = viewing === version || (!pictureVersions && latest && viewing === null)
            return (
              <button key={version} type="button" className="btn btn-sm" disabled={pictureVersions && !preview} aria-pressed={on}
                onClick={() => onViewVersion(!pictureVersions && latest ? null : version)}>
                {version}판{latest ? ' · 최신' : ''}{on ? ' · 보는 중' : ''}
              </button>
            )
          })}
        </div>
      ) : null}
    </details>
  )
}
