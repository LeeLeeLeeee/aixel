import { CharacterStageFrame } from '../CharacterStageFrame'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { EXPORT_MARKS_RECOVERY_FAILED, EXPORT_PLAN_CHANGED, PALETTE_OUTSIDE, type ExportPreview, type ExportPreviewRow } from '../../../shared/exportPreview'
import { UNKNOWN_HAND_SIDE_NOTE } from '../../../shared/heldArm'
import { isMotionStage } from '../../../shared/motions'
import { DIRECTION_WORDS, type Direction } from '../../../shared/rig'
import type { CharacterTasksView } from '../../../shared/characterTasks'
import type { AssetFinishView, StageView } from '../../../shared/stages'
import { TopBar, useAssetRuns } from '../../common/TopBar'
import { useCanvasBackground, type CanvasBackground } from '../../editor/canvasDisplay'
import { CommandMenu } from '../../workspace/WorkspaceFrame'
import { SendPaletteIssues } from '../../workspace/assets/CharacterPaletteFix'
import { CharacterStageContext } from '../../workspace/assets/CharacterStage'
import { FinishSetting } from '../FinishSetting'
import { OldMotionsAsk, OmittedMotionsAsk, oldMotionsWords } from '../OldMotionsAsk'
import { rememberSentGame, useSendGame } from '../useSendGameName'
import { useSendOnce } from '../useSendOnce'
import { usePopClose } from '../usePopClose'
import type { ChipTone } from '../words'
import { TaskAction } from './TaskAction'
import { taskCompareLine, TaskCompareBar, TaskPicture, useTaskCompare, useTaskDiff } from './TaskCompare'
import { AssetTaskStrip, CharacterTaskAssetLine } from './TaskStrip'
import './send.css'

export type SendAttempt =
  | { kind: 'failed'; previousExport: number; error: string }
  | { kind: 'changed' | 'records-pending'; error: string }
  | { kind: 'sent'; exportVersion: number }
type SendActionKind = 'reading' | 'blocked' | 'retry' | 'warn' | 'ready'
type PlanRead =
  | { state: 'reading' | 'ready'; preview: ExportPreview | null }
  | { state: 'failed'; preview: ExportPreview | null; error: string }

export const sentBlocker = /^\d+판은 이미 게임에 보냈습니다 \((\d+)번째 보냄\)\.$/
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

function exportNumber(preview: ExportPreview | null): number {
  return preview?.lastExport?.exportVersion ?? 0
}

export function sendActionKind(preview: ExportPreview | null, attempt: SendAttempt | null): SendActionKind {
  if (!preview) return 'reading'
  if (preview.baseVersion === null || preview.blockers.length) return 'blocked'
  if (attempt?.kind === 'failed' && exportNumber(preview) <= attempt.previousExport) return 'retry'
  return preview.olderSourceMotions.length || preview.omittedPriorMotions?.length ? 'warn' : 'ready'
}

const stageLabel = (label: string) => label.replace(/^\d+\s+/, '')
const rowKind = { base: '기준', direction: '방향', motion: '동작' }

export function sourceLabel(labels: ReadonlyMap<string, string>, source: NonNullable<ExportPreviewRow['source']>): string {
  return `${stageLabel(labels.get(source.stageId) ?? '기준 그림')} ${source.version}판`
}

export function compareFacts(row: ExportPreviewRow): string[] {
  if (row.exclusion) return [row.exclusion.reason]
  const comparison = row.comparison
  if (comparison?.status !== 'ready') return [comparison?.reason ?? '비교할 그림이 없습니다.']
  return [
    comparison.changedCells === null ? '바뀐 픽셀 수 확인 불가' : `바뀐 픽셀 ${comparison.changedCells.toLocaleString()}개`,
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
                {row.exclusion ? <span className={row.exclusion.kind === 'mirrored' ? 'hint' : 'hint hint-warn'}>{row.exclusion.kind === 'mirrored' ? '뒤집어 씀' : '보내지 않음'}</span> : null}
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

function SendComparison({ row, previousExport, background }: { row: ExportPreviewRow | null; previousExport: number; background: CanvasBackground }): React.JSX.Element {
  const compare = useTaskCompare()
  const before = row?.comparison?.previous ?? null
  const after = row?.comparison?.current ?? null
  const diff = useTaskDiff(compare.diff ? before : null, compare.diff ? after : null)
  const name = row ? `${row.label}${row.kind === 'motion' ? ' 첫 컷' : ''}` : '보낼 그림'
  const previousVersion = row?.comparison?.previousVersion
  const beforeName = `지난 ${previousExport}번째 묶음${previousVersion == null ? '' : ` · ${previousVersion}판`} · ${name}`
  const afterName = `이번 묶음${row?.version == null ? '' : ` · ${row.version}판`} · ${name}`
  const missing = before && after ? null : row?.exclusion?.reason ?? row?.comparison?.reason ?? '비교할 그림 없음'
  return (
    <section className="card send-comparison" aria-label="보낼 그림 비교">
      <h2>{name}</h2>
      <div className="send-picture" data-canvas-background={background}>
        {after ? <TaskPicture compare={compare} before={before} after={after} beforeName={beforeName} afterName={afterName} diff={diff} />
          : <p className="hint">{missing}</p>}
      </div>
      <div className="send-comparison-facts">
        <TaskCompareBar compare={compare} missing={missing} showBackground={false} line={missing ?? taskCompareLine(compare.mode, beforeName, afterName, null)} />
        {!missing && row ? <p className="hint">{compareFacts(row).join(' · ')}</p> : null}
      </div>
    </section>
  )
}

export function blockerLabel(reason: string): string {
  const already = reason.match(sentBlocker)
  if (already) return `같은 판과 설정으로 이미 ${already[1]}번째 묶음을 aixel 보관함에 내보냈습니다.`
  return reason.replace(/(그린 방향)\(([^)]+)\)/g, (match, label: string, entries: string) => {
    const words = entries.split(',').map((direction) => DIRECTION_WORDS[direction.trim() as Direction])
    return words.every(Boolean) ? `${label}(${words.join(', ')})` : match
  })
}

const actions: Record<SendActionKind, { state: string; tone: ChipTone; title: string }> = {
  reading: { state: '읽는 중', tone: 'work', title: '보낼 판 확인 중' },
  blocked: { state: '보낼 수 없음', tone: 'blocked', title: '보내기 전 확인 필요' },
  retry: { state: '다시 시도', tone: 'changed', title: '묶음을 보내지 못했습니다' },
  warn: { state: '확인 필요', tone: 'changed', title: '옛 기준 동작 있음' },
  ready: { state: '보낼 수 있음', tone: 'mine', title: '보낼 판 준비됨' }
}

export function SendTask({ root, assetId, assetName, view, onLibrary, onMotions, onBack, onTask, onSend, onSaved, onFixOld, confirmOld = false }: {
  root: string
  assetId: string
  assetName: string
  view: Pick<CharacterTasksView, 'graph' | 'stages' | 'tasks'> | null
  onLibrary: () => void
  onMotions: () => void
  onFixOld?: (stageId: string) => void
  confirmOld?: boolean
  /** The task screen this was opened from. */
  onBack: () => void
  /** B7: the 일 줄 at the top opens a task (its stage) or 동작. */
  onTask: (stageId: string) => void
  onSend: () => void
  onSaved: () => void
}): React.JSX.Element {
  const inCharacterMap = !!useContext(CharacterStageContext)?.map
  const background = useCanvasBackground()
  const [viewOpen, setViewOpen] = useState(false)
  const viewMenu = useRef<HTMLDivElement>(null)
  const closeView = useCallback(() => setViewOpen(false), [])
  usePopClose(viewOpen, viewMenu, closeView)
  const { gameId, gameName, picker } = useSendGame(root, assetId)
  const runs = useAssetRuns(root, assetId)
  const [read, setRead] = useState<PlanRead>({ state: 'reading', preview: null })
  const [listedStages, setListedStages] = useState<StageView[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [attempt, setAttempt] = useState<SendAttempt | null>(null)
  const [ask, setAsk] = useState(false)
  const [sending, setSending] = useState(false)
  const [editing, setEditing] = useState(false)
  const [finish, setFinish] = useState<AssetFinishView | null>(null)
  const [finishError, setFinishError] = useState<string | null>(null)
  const [folderError, setFolderError] = useState<string | null>(null)
  const once = useSendOnce(setSending)
  const stages = view?.stages ?? listedStages
  const labels = useMemo(() => new Map(stages.map(({ def }) => [def.id, def.label])), [stages])

  const reload = useCallback(async (signal?: AbortSignal, askOld = false) => {
    setAsk(false)
    setRead((old) => ({ ...old, state: 'reading' }))
    setFinishError(null)
    const [result, settings] = await Promise.all([
      window.aixelExport.inspectCharacterSend({ root, assetId, gameId }).catch((reason: unknown) => ({ ok: false as const, error: messageOf(reason) })),
      window.aixelStages.listStages({ root, assetId }).catch(() => null)
    ])
    if (signal?.aborted) return
    if (result.ok) {
      const { preview } = result
      setRead({ state: 'ready', preview })
      if (askOld && (preview.olderSourceMotions.length || preview.omittedPriorMotions?.length) && !preview.blockers.length) setAsk(true)
    } else setRead((old) => ({ state: 'failed', preview: old.preview, error: result.error }))
    if (settings?.ok) setListedStages(settings.stages)
    setFinish(settings?.ok ? settings.graph.finish ?? null : null)
    if (!settings?.ok) setFinishError('덧그리기 설정을 읽지 못했습니다. 다시 읽어 주세요.')
  }, [root, assetId, gameId])
  useEffect(() => {
    const abort = new AbortController()
    void reload(abort.signal, confirmOld)
    return () => abort.abort()
  }, [reload, confirmOld])

  const { preview } = read
  const kind = sendActionKind(read.state === 'ready' ? preview : null, attempt)
  const locked = sending || editing || read.state !== 'ready' || kind === 'blocked'
  const rows = preview?.rows ?? []
  const historyLabels = new Map([...labels].map(([id, label]) => [id, stageLabel(label)]))
  for (const row of rows) {
    if (row.kind === 'motion' && row.id === row.stageId) historyLabels.set(row.stageId, row.label)
  }
  const selected = rows.find(({ id }) => id === selectedId) ?? rows[0] ?? null
  const omitted = preview?.omittedPriorMotions ?? []
  const oldMotions = [...new Set(preview?.olderSourceMotions.map((name) =>
    rows.find((row) => row.kind === 'motion' && row.name === name && row.olderSource)?.label ?? name
  ))]
  const recent = Math.max(exportNumber(preview), attempt?.kind === 'sent' ? attempt.exportVersion : 0)
  const recovered = read.state === 'ready' && attempt?.kind === 'failed' && recent > attempt.previousExport
  const completed = read.state === 'ready' && preview?.blockers.length === 1 && sentBlocker.test(preview.blockers[0])
  const failure = read.state === 'failed' ? read.error
    : attempt?.kind === 'changed' || attempt?.kind === 'records-pending' || (attempt?.kind === 'failed' && !recovered) ? attempt.error : null
  const openArchive = async () => {
    const result = await window.aixelExport.openFolder({ root, assetId, gameId })
      .catch((reason: unknown) => ({ ok: false as const, error: messageOf(reason) }))
    setFolderError(result.ok ? null : result.error)
  }

  const send = () => {
    if (locked || !preview || preview.baseVersion === null) return
    if ((oldMotions.length || omitted.length) && !ask) {
      setAsk(true)
      return
    }
    const { baseVersion, expectedVersions } = preview
    void once(async () => {
      setAsk(false)
      const result = await window.aixelExport.sendToGame({ root, assetId }, baseVersion, gameId, expectedVersions, ask && !!omitted.length)
        .catch((reason: unknown) => ({ ok: false as const, error: messageOf(reason) }))
      if (result.ok) {
        rememberSentGame(root, assetId, gameId)
        setAttempt({ kind: 'sent', exportVersion: result.exportVersion })
      } else {
        const { error } = result
        if (error.startsWith(EXPORT_PLAN_CHANGED)) {
          setAttempt({ kind: 'changed', error })
        } else if (error === EXPORT_MARKS_RECOVERY_FAILED) {
          setAttempt({ kind: 'records-pending', error })
        } else {
          setAttempt({ kind: 'failed', previousExport: exportNumber(preview), error })
        }
      }
      await reload()
      if (result.ok) onSaved()
    })
  }

  const action = sending ? { state: '보내는 중', tone: 'work' as const, title: '묶음 저장 중' }
    : editing ? { state: '저장 중', tone: 'work' as const, title: '덧그리기 설정 저장 중' }
    : ask ? { state: '확인 필요', tone: 'changed' as const, title: omitted.length ? '이전 동작이 빠진 묶음을 보낼까요?' : '옛 기준 동작도 함께 보낼까요?' }
    : attempt?.kind === 'records-pending' ? { state: '기록 오류', tone: 'blocked' as const, title: '보낸 판 기록 저장 실패' }
    : read.state === 'failed' ? { state: '읽기 실패', tone: 'blocked' as const, title: '보낼 판을 읽지 못했습니다' }
    : read.state === 'ready' && attempt?.kind === 'changed' ? { state: '내용 변경', tone: 'changed' as const, title: '보낼 내용이 바뀌었습니다' }
    : completed ? { state: '보냄', tone: 'mine' as const, title: `${recent}번째 묶음이 보관함에 있습니다` }
    : kind === 'warn' && omitted.length ? { ...actions.warn, title: '전에 보낸 동작 일부가 빠집니다' } : actions[kind]
  const sendLabel = sending ? '보내는 중' : completed ? '보냄' : kind === 'retry' ? '다시 보내기' : '게임에 보내기'
  const actionText = ask && !omitted.length ? '동작마다 쓰는 기준 판이 다릅니다.'
    : !sending && attempt?.kind === 'records-pending' ? '묶음은 aixel 보관함에 있습니다.'
    : `대상 · aixel 보관함 → ${gameName}`

  return (
    <div className="app task-screen send-task">
      <CharacterStageFrame root={root} onLibrary={onLibrary} state={action.state} note={actionText}
        next={ask ? null : { id: 'send', label: sendLabel, pending: locked, disabledWhy: locked ? action.title : null, run: send }}
        bar={<button className="ws-btn" type="button" onClick={onBack}>작업으로 돌아가기</button>} legacy={<>
      <TopBar root={root} crumbs={[{ label: '라이브러리', onClick: onLibrary }, { label: assetName, onClick: onBack }, { label: '게임에 보내기' }]}>
        <div className="ws-menu-wrap send-view" ref={viewMenu}>
          <button type="button" className="ws-menu-btn" aria-haspopup="menu" aria-expanded={viewOpen} onClick={() => setViewOpen(!viewOpen)}>보기</button>
          {viewOpen ? <CommandMenu label="보기" background={background} done={closeView} /> : null}
        </div>
      </TopBar>
      <CharacterTaskAssetLine name={assetName} />
      {view ? <AssetTaskStrip view={view} runs={runs} place="send" hasMotions={rows.some(({ kind, id }) => kind === 'motion' && !id.startsWith('tag:'))} onTask={onTask} onSend={onSend} onMotions={onMotions} /> : null}
      </>}>
      <div className="task-body">
        <main className="task-main">
          <div className="task-head"><h1>게임에 보내기</h1></div>
          <section className="card" aria-labelledby="send-plan-title">
            <h2 id="send-plan-title">보낼 판</h2>
            {picker(sending || editing || ask || read.state === 'reading', () => {
              setRead({ state: 'reading', preview: null })
              setAttempt(null)
              setFolderError(null)
              setSelectedId(null)
            })}
            {preview?.viewpointNote && <p className="hint">{preview.viewpointNote}</p>}
            {preview?.scaleNote && <p className="hint">{preview.scaleNote}</p>}
            {preview?.standNote && <p className="hint hint-warn">{preview.standNote}</p>}
            {rows.some(row => row.sideUnknown) && <p className="hint hint-warn">{UNKNOWN_HAND_SIDE_NOTE}</p>}
            {rows.length ? (
              <div className="send-plan-scroll"><SendPlanTable rows={rows} selected={selected} labels={labels} onSelect={setSelectedId} /></div>
            ) : <p className="hint">{read.state === 'ready' ? '보낼 판 없음' : action.title}</p>}
          </section>
          <SendComparison row={selected} previousExport={exportNumber(preview)} background={background} />
        </main>
        <aside className="task-side">
          <TaskAction heading={inCharacterMap ? '보내기 상태' : undefined} chip={{ tone: action.tone, text: action.state }} title={action.title} text={actionText}>
            {ask && !omitted.length ? <OldMotionsAsk names={oldMotions} className="send-action-buttons" sendDisabled={locked} showPrompt={false}
              onSend={send} onFix={() => {
                setAsk(false)
                const row = rows.find(({ kind, direction, olderSource }) => kind === 'motion' && !direction && olderSource)
                  ?? rows.find(({ kind, olderSource }) => kind === 'motion' && olderSource)
                if (row && onFixOld) onFixOld(row.stageId)
                else onMotions()
              }} />
              : <div className="send-action-buttons">
                {!inCharacterMap && !ask && <button className="btn btn-primary" type="button" disabled={locked} onClick={send}>
                  {sendLabel}
                </button>}
                <button className="btn" type="button" disabled={sending || editing || ask || read.state === 'reading'} onClick={() => void reload()}>다시 읽기</button>
              </div>}
          </TaskAction>
          {read.state === 'ready' && preview?.blockers.length ? (
            <section className="card" aria-label="보낼 수 없는 까닭">
              <h2>보낼 수 없는 까닭</h2>
              <ul>{preview.blockers.filter(blocker => !preview.paletteIssues?.length || !blocker.startsWith(PALETTE_OUTSIDE))
                .map((blocker, index) => <li key={index}>{blockerLabel(blocker)}</li>)}</ul>
              <SendPaletteIssues key={preview.expectedVersions.targetProfile?.gameId} root={root} assetId={assetId} preview={preview}
                onConfirmed={() => { void reload(); onSaved() }}
                onStage={(stageId) => isMotionStage(stageId) && onFixOld ? onFixOld(stageId) : onTask(stageId)} />
            </section>
          ) : null}
          {oldMotions.length ? (
            <section className="card" aria-label="옛 기준 동작">
              <h2>옛 기준 동작</h2>
              <p className="hint hint-warn">{oldMotionsWords(oldMotions)} 게임에서 동작마다 기준 그림이 다르게 보입니다.</p>
              {!ask ? <button type="button" className="btn btn-sm" onClick={onMotions}>동작 화면 열기</button> : null}
            </section>
          ) : null}
          {!!omitted.length && <OmittedMotionsAsk names={omitted} confirming={ask} hasOlder={!!oldMotions.length} disabled={locked}
            onSend={send} onCancel={() => setAsk(false)} />}
          {failure && !sending ? <details className="card">
            <summary>실패 상세</summary>
            <p className="hint hint-warn">{failure}</p>
          </details> : null}
          {recent ? <section className="card" aria-label="aixel 보관함">
            <h2>aixel 보관함 · {recent}번째 묶음</h2>
            <button type="button" className="btn btn-sm" onClick={() => void openArchive()}>보관함에서 보기</button>
            <p className="hint">{gameName} · 「aixel에서 가져오기」</p>
            {folderError ? <details><summary>보관함을 열지 못했습니다</summary><p className="hint">{folderError}</p></details> : null}
          </section> : null}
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
      </CharacterStageFrame>
    </div>
  )
}
