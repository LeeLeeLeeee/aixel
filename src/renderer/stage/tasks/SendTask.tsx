import { useCallback, useEffect, useMemo, useState } from 'react'
import { SENT_NEXT } from '../../../shared/api'
import { EXPORT_MARKS_RECOVERY_FAILED, EXPORT_PLAN_CHANGED, type ExportPreview, type ExportPreviewRow } from '../../../shared/exportPreview'
import { DIRECTION_WORDS, type Direction } from '../../../shared/rig'
import type { CharacterTasksView } from '../../../shared/characterTasks'
import type { AssetFinishView } from '../../../shared/stages'
import { OpenFolderButton } from '../../common/SentNext'
import { TopBar, useAssetRuns } from '../../common/TopBar'
import { FinishSetting } from '../FinishSetting'
import { OldMotionsAsk, oldMotionsWords } from '../OldMotionsAsk'
import { useSendOnce } from '../useSendOnce'
import type { ChipTone } from '../words'
import { TaskAction } from './TaskAction'
import { TaskCompareBar, TaskPicture, useTaskCompare, useTaskDiff } from './TaskCompare'
import { AssetTaskStrip, CharacterTaskAssetLine } from './TaskStrip'
import './send.css'

type SendAttempt =
  | { kind: 'failed'; previousExport: number; error: string }
  | { kind: 'changed' | 'records-pending'; error: string }
  | { kind: 'sent'; exportVersion: number }
type SendActionKind = 'reading' | 'blocked' | 'retry' | 'warn' | 'ready'
type PlanRead = { state: 'reading' | 'ready' | 'failed'; preview: ExportPreview | null }

function exportNumber(preview: ExportPreview | null): number {
  return preview?.lastExport?.exportVersion ?? 0
}

export function sendActionKind(preview: ExportPreview | null, attempt: SendAttempt | null): SendActionKind {
  if (!preview) return 'reading'
  if (preview.baseVersion === null || preview.blockers.length) return 'blocked'
  if (attempt?.kind === 'failed' && exportNumber(preview) <= attempt.previousExport) return 'retry'
  return preview.olderSourceMotions.length ? 'warn' : 'ready'
}

const stageLabel = (label: string) => label.replace(/^\d+\s+/, '')
const rowKind = { base: '기준', direction: '방향', motion: '동작' }

function sourceLabel(labels: ReadonlyMap<string, string>, source: NonNullable<ExportPreviewRow['source']>): string {
  return `${stageLabel(labels.get(source.stageId) ?? '기준 그림')} ${source.version}판`
}

function compareFacts(row: ExportPreviewRow): string[] {
  if (row.exclusion) return [row.exclusion.reason]
  const comparison = row.comparison
  if (comparison?.status !== 'ready') return [comparison?.reason ?? '비교할 그림이 없습니다.']
  return [
    comparison.changedCells === null ? '바뀐 칸을 셀 수 없습니다.' : `바뀐 칸 ${comparison.changedCells.toLocaleString()}개`,
    comparison.movedPoints === null ? comparison.movedPointsReason ?? '옮긴 점을 셀 수 없습니다.' : `옮긴 점 ${comparison.movedPoints.toLocaleString()}개`
  ]
}

export function SendPlanTable({ rows, selected, labels, onSelect }: {
  rows: readonly ExportPreviewRow[]
  selected: ExportPreviewRow | null
  labels: ReadonlyMap<string, string>
  onSelect: (id: string) => void
}): React.JSX.Element {
  return (
    <table className="send-plan" aria-label="보낼 판">
      <thead><tr><th scope="col">항목</th><th scope="col">이번 묶음</th><th scope="col">쓴 기준</th><th scope="col">지난 묶음과 비교</th><th scope="col">그림</th></tr></thead>
      <tbody>
        {rows.map((row) => {
          const active = row.id === selected?.id
          return (
            <tr key={row.id} className={active ? 'send-row-picked' : undefined}>
              <th scope="row">
                {row.label}
                {row.kind !== 'base' ? <span className="hint">{rowKind[row.kind]}</span> : null}
              </th>
              <td>
                {row.version === null ? '확정 판 없음' : `${row.version}판 · ${row.frameCount}컷`}
                {row.exclusion ? <span className="hint hint-warn">보내지 않음</span> : null}
              </td>
              <td>
                {row.source ? sourceLabel(labels, row.source) : '—'}
                {row.olderSource ? <span className="hint hint-warn">최신 아님{row.latestSource ? ` · 최신 ${sourceLabel(labels, row.latestSource)}` : ''}</span> : null}
              </td>
              <td>{compareFacts(row).map((fact) => <span key={fact}>{fact}</span>)}</td>
              <td><button type="button" className="btn" aria-label={`${row.label} 비교 보기`} aria-pressed={active} onClick={() => onSelect(row.id)}>{active ? '보는 중' : '보기'}</button></td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function SendComparison({ row, previousExport }: { row: ExportPreviewRow | null; previousExport: number }): React.JSX.Element {
  const compare = useTaskCompare()
  const before = row?.comparison?.previous ?? null
  const after = row?.comparison?.current ?? null
  const diff = useTaskDiff(compare.diff ? before : null, compare.diff ? after : null)
  const name = row ? `${row.label}${row.kind === 'motion' ? ' 첫 컷' : ''}` : '보낼 그림'
  const previousVersion = row?.comparison?.previousVersion
  const beforeName = `지난 ${previousExport}번째 묶음${previousVersion == null ? '' : ` · ${previousVersion}판`} · ${name}`
  const afterName = `이번 묶음${row?.version == null ? '' : ` · ${row.version}판`} · ${name}`
  const missing = before && after ? null : row?.exclusion?.reason ?? row?.comparison?.reason ?? '보낼 판을 읽으면 그림이 여기에 나옵니다.'
  return (
    <section className="card send-comparison" aria-label="보낼 그림 비교">
      <h2>{name}</h2>
      <div className="send-picture">
        {after ? <TaskPicture compare={compare} before={before} after={after} beforeName={beforeName} afterName={afterName} diff={diff} />
          : <p className="hint">{missing}</p>}
      </div>
      <TaskCompareBar compare={compare} missing={missing} />
      {before && after && row ? (
        <div className="send-comparison-facts">
          <p className="hint">{compare.mode ? `${beforeName} ↔ ${afterName}` : `${afterName}만 보고 있습니다.`}</p>
          <p className="hint">{compareFacts(row).join(' · ')}</p>
        </div>
      ) : null}
    </section>
  )
}

function blockerLabel(reason: string): string {
  const already = reason.match(/^\d+판은 이미 게임에 보냈습니다 \((\d+)번째 보냄\)\.$/)
  if (already) return `같은 판과 설정으로 이미 ${already[1]}번째 묶음을 aixel 보관함에 내보냈습니다.`
  return reason.replace(/(그린 방향)\(([^)]+)\)/g, (match, label: string, entries: string) => {
    const words = entries.split(',').map((direction) => DIRECTION_WORDS[direction.trim() as Direction])
    return words.every(Boolean) ? `${label}(${words.join(', ')})` : match
  })
}

const actions: Record<SendActionKind, { state: string; tone: ChipTone; title: string; text: string }> = {
  reading: { state: '읽는 중', tone: 'work', title: '보낼 판을 읽는 중입니다', text: '이번에 보낼 판과 지난 묶음을 읽습니다.' },
  blocked: { state: '막힘', tone: 'blocked', title: '지금은 보낼 수 없습니다', text: '아래에 보낼 수 없는 까닭이 있습니다.' },
  retry: { state: '다시 시도', tone: 'changed', title: '묶음을 보내지 못했습니다', text: '보낼 판을 확인하고 묶음 전체를 다시 보낼 수 있습니다.' },
  warn: { state: '확인 필요', tone: 'changed', title: '옛 기준으로 만든 동작이 있습니다', text: '보내기 전에 이 동작을 함께 보낼지 묻습니다.' },
  ready: { state: '보낼 수 있음', tone: 'mine', title: '묶음을 보낼 차례입니다', text: '표에 있는 판을 한 묶음으로 aixel 보관함에 내보냅니다.' }
}

export function SendTask({ root, assetId, assetName, view, onLibrary, onMotions, onBack, onTask, onSend, onSaved }: {
  root: string
  assetId: string
  assetName: string
  view: Pick<CharacterTasksView, 'graph' | 'stages' | 'tasks'>
  onLibrary: () => void
  onMotions: () => void
  /** The task screen this was opened from. */
  onBack: () => void
  /** B7: the 일 줄 at the top opens a task (its stage) or 동작. */
  onTask: (stageId: string) => void
  onSend: () => void
  onSaved: () => void
}): React.JSX.Element {
  const { stages } = view
  const runs = useAssetRuns(root, assetId)
  const [read, setRead] = useState<PlanRead>({ state: 'reading', preview: null })
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [attempt, setAttempt] = useState<SendAttempt | null>(null)
  const [ask, setAsk] = useState(false)
  const [sending, setSending] = useState(false)
  const [editing, setEditing] = useState(false)
  const [finish, setFinish] = useState<AssetFinishView | null>(null)
  const [finishError, setFinishError] = useState<string | null>(null)
  const [folderError, setFolderError] = useState(false)
  const once = useSendOnce(setSending)
  const labels = useMemo(() => new Map(stages.map(({ def }) => [def.id, def.label])), [stages])

  const reload = useCallback(async (signal?: AbortSignal) => {
    setAsk(false)
    setRead((old) => ({ ...old, state: 'reading' }))
    setFinishError(null)
    const [result, settings] = await Promise.all([
      window.aixelExport.inspectCharacterSend({ root, assetId }).catch(() => null),
      window.aixelStages.listStages({ root, assetId }).catch(() => null)
    ])
    if (signal?.aborted) return
    if (result?.ok) setRead({ state: 'ready', preview: result.preview })
    else setRead((old) => ({ ...old, state: 'failed' }))
    setFinish(settings?.ok ? settings.graph.finish ?? null : null)
    if (!settings?.ok) setFinishError('덧그리기 설정을 읽지 못했습니다. 다시 읽어 주세요.')
  }, [root, assetId])
  useEffect(() => {
    const abort = new AbortController()
    void reload(abort.signal)
    return () => abort.abort()
  }, [reload])

  const { preview } = read
  const kind = sendActionKind(read.state === 'ready' ? preview : null, attempt)
  const locked = sending || editing || read.state !== 'ready' || kind === 'blocked'
  const rows = preview?.rows ?? []
  const historyLabels = new Map([...labels].map(([id, label]) => [id, stageLabel(label)]))
  for (const row of rows) {
    if (row.kind === 'motion' && row.id === row.stageId) historyLabels.set(row.stageId, row.label)
  }
  const selected = rows.find(({ id }) => id === selectedId) ?? rows[0] ?? null
  const oldMotions = [...new Set(preview?.olderSourceMotions.map((name) =>
    rows.find((row) => row.kind === 'motion' && row.name === name && row.olderSource)?.label ?? name
  ))]
  const recent = Math.max(exportNumber(preview), attempt?.kind === 'sent' ? attempt.exportVersion : 0)
  const recovered = read.state === 'ready' && attempt?.kind === 'failed' && recent > attempt.previousExport
  const sent = attempt?.kind === 'sent' || recovered

  const send = () => {
    if (locked || !preview || preview.baseVersion === null) return
    if (oldMotions.length && !ask) {
      setAsk(true)
      return
    }
    const { baseVersion, expectedVersions } = preview
    void once(async () => {
      setAsk(false)
      const result = await window.aixelExport.sendToGame({ root, assetId }, baseVersion, undefined, expectedVersions).catch(() => null)
      if (result?.ok) {
        setAttempt({ kind: 'sent', exportVersion: result.exportVersion })
      } else {
        const error = result?.error ?? ''
        if (error.startsWith(EXPORT_PLAN_CHANGED)) {
          setAttempt({ kind: 'changed', error: error.replace(/ 화면을 보고 다시 보내 주세요\.$/, '') })
        } else if (error === EXPORT_MARKS_RECOVERY_FAILED) {
          setAttempt({ kind: 'records-pending', error })
        } else {
          setAttempt({ kind: 'failed', previousExport: exportNumber(preview),
            error: /다시 (열어|읽어)|같은 이름/.test(error) && !/[\n/\\]/.test(error) ? blockerLabel(error) : 'aixel 보관함에 묶음을 내보내지 못했습니다.' })
        }
      }
      await reload()
      if (result?.ok) onSaved()
    })
  }

  const action = sending ? { state: '내보내는 중', tone: 'work' as const, title: '묶음을 내보내는 중입니다', text: 'aixel 보관함에 묶음 전체를 씁니다.' }
    : editing ? { state: '저장 중', tone: 'work' as const, title: '덧그리기 설정을 적용하는 중입니다', text: '새 설정으로 보낼 판을 다시 읽습니다.' }
    : ask ? { state: '확인 필요', tone: 'changed' as const, title: '옛 기준 동작도 함께 보낼까요?', text: '그대로 보내면 게임에서 동작마다 그림이 달라 보입니다.' }
    : attempt?.kind === 'records-pending' ? { state: '기록 오류', tone: 'blocked' as const, title: '보낸 판 기록을 저장하지 못했습니다', text: attempt.error }
    : read.state === 'failed' ? { state: '읽기 실패', tone: 'blocked' as const, title: '보낼 판을 읽지 못했습니다', text: '다시 읽은 뒤 확인해 주세요.' }
    : read.state === 'ready' && attempt?.kind === 'changed' ? { state: '내용 변경', tone: 'changed' as const, title: '보낼 내용이 바뀌었습니다', text: '새로 읽은 표와 그림을 확인한 뒤 보내 주세요.' }
    : sent && kind === 'blocked' ? { state: '보관함에 있음', tone: 'mine' as const, title: `${recent}번째 묶음이 보관함에 있습니다`, text: '게임에 넣으려면 아래 가져오기 안내를 따라 주세요.' }
    : actions[kind]

  return (
    <div className="app task-screen send-task">
      <TopBar root={root} crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: assetName, onClick: onBack }, { label: '게임에 보내기' }]} />
      <CharacterTaskAssetLine name={assetName} />
      <AssetTaskStrip view={view} runs={runs} place="send" onTask={onTask} onSend={onSend} onMotions={onMotions} />
      <div className="task-body">
        <main className="task-main">
          <div className="task-head"><h1>게임에 보내기</h1></div>
          <section className="card" aria-labelledby="send-plan-title">
            <h2 id="send-plan-title">보낼 판</h2>
            {rows.length ? (
              <div className="send-plan-scroll"><SendPlanTable rows={rows} selected={selected} labels={labels} onSelect={setSelectedId} /></div>
            ) : <p className="hint">{read.state === 'ready' ? '표에 표시할 판이 없습니다.' : action.title}</p>}
          </section>
          <SendComparison row={selected} previousExport={exportNumber(preview)} />
        </main>
        <aside className="task-side">
          <TaskAction chip={{ tone: action.tone, text: action.state }} title={action.title} text={action.text}>
            {ask ? <OldMotionsAsk names={oldMotions} className="send-action-buttons" sendDisabled={locked} showPrompt={false}
              onSend={send} onFix={() => { setAsk(false); onMotions() }} />
              : <div className="send-action-buttons">
                <button className="btn btn-primary" type="button" disabled={locked} onClick={send}>
                  {kind === 'retry' ? '묶음 전체 다시 보내기' : '묶음 전체 보내기'}
                </button>
                <button className="btn" type="button" disabled={sending || editing || read.state === 'reading'} onClick={() => void reload()}>다시 읽기</button>
              </div>}
          </TaskAction>
          {read.state === 'ready' && preview?.blockers.length ? (
            <section className="card" aria-label="보낼 수 없는 까닭">
              <h2>보낼 수 없는 까닭</h2>
              <ul>{preview.blockers.map((blocker, index) => <li key={index}>{blockerLabel(blocker)}</li>)}</ul>
            </section>
          ) : null}
          {oldMotions.length ? (
            <section className="card" aria-label="옛 기준 동작">
              <h2>옛 기준 동작</h2>
              <p className="hint hint-warn">{oldMotionsWords(oldMotions)} 동작 화면에서 새 기준으로 다시 지을 수 있습니다.</p>
            </section>
          ) : null}
          {attempt?.kind === 'changed' || (attempt?.kind === 'failed' && !recovered) ? <p className="hint hint-warn" role="status">{attempt.error}</p> : null}
          <section className="card" aria-label="aixel 보관함에 내보내기">
            <h2>aixel 보관함에 내보내기</h2>
            <p className="hint">{recent ? `보관함에 ${recent}번째 묶음이 있습니다.` : read.state === 'ready' ? '보관함에 내보낸 묶음이 없습니다.' : '보관함 기록을 확인하고 있습니다.'}</p>
            {recent ? <OpenFolderButton root={root} assetId={assetId} onError={(error) => setFolderError(!!error)} /> : null}
            {folderError ? <p className="hint hint-warn" role="status">보관함 폴더를 열지 못했습니다.</p> : null}
          </section>
          <section className="card" aria-label="게임에서 가져오기">
            <h2>게임에서 가져오기</h2>
            <p className="hint">{recent ? SENT_NEXT : '묶음을 보관함에 내보낸 뒤 game-workbench에서 가져올 수 있습니다.'}</p>
          </section>
          <details className="card send-more">
            <summary className="btn">더 보기</summary>
            {finish ? <FinishSetting inline root={root} assetId={assetId} view={finish} disabled={sending || ask || read.state === 'reading'}
              onSaving={(busy) => { setEditing(busy); if (busy) setFinishError(null) }}
              setMessage={() => setFinishError('덧그리기 설정을 저장하지 못했습니다.')} onSaved={async () => { await reload(); onSaved() }} /> : null}
            {finishError ? <p className="hint hint-warn" role="status">{finishError}</p> : null}
            <h3>지난 묶음</h3>
            {preview?.history.length ? <ul>{preview.history.map(({ exportVersion, at, stages: marks }) => (
              <li key={exportVersion}>
                {exportVersion}번째 묶음{at ? ` · ${new Date(at).toLocaleString('ko-KR')}` : ''}
                {marks.length ? <span className="hint">{marks.map(({ stageId, version }) => {
                  const label = historyLabels.get(stageId)
                  return `${label ?? '이름을 확인할 수 없는 항목'} ${version}판`
                }).join(' · ')}</span> : null}
              </li>
            ))}</ul> : <p className="hint">표시할 묶음 기록이 없습니다.</p>}
            {preview?.historyNote ? <p className="hint">{preview.historyNote}</p> : null}
          </details>
        </aside>
      </div>
    </div>
  )
}
