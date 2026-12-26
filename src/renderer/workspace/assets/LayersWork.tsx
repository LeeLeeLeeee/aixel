import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { LAYERS_STAGE, nextTouchWords, REDRAW_LIMIT } from '../../../shared/characterLayers'
import type { CharacterTasksView } from '../../../shared/characterTasks'
import type { RunResult, RunView } from '../../../shared/runs'
import { RunChoiceFields, useRunChoice } from '../../common/RunChoice'
import { useStageSettings } from '../../common/StageSettings'
import { Editor } from '../../editor/Editor'
import { CharacterStageFrame } from '../../stage/CharacterStageFrame'
import { runFailureWords } from '../../stage/words'
import type { CharacterNavigation, WorkspaceCommand } from '../contract'
import './layersWork.css'

const live = (run: RunView | undefined): boolean => run?.state === 'queued' || run?.state === 'running'
const redraws = (run: RunView): boolean => run.task.kind === 'stage' && !!run.task.layerRedraw
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** The picture as large as the room allows in whole cells, with the cells that differ marked. */
function Picture({ src, alt, marks = [], onClick }: { src: string | null; alt: string; marks?: number[]; onClick?: () => void }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  useEffect(() => {
    if (!box.current) return
    const watch = new ResizeObserver(([{ contentRect }]) => setRoom({ width: contentRect.width, height: contentRect.height }))
    watch.observe(box.current)
    return () => watch.disconnect()
  }, [])
  const zoom = size ? Math.max(1, Math.floor(Math.min((room.width - 32) / size.width, (room.height - 32) / size.height))) : 1
  return <div className="lw-picture" ref={box}>
    {src ? <div className="lw-art" onClick={onClick}>
      <img className="px" src={src} alt={alt} style={size ? { width: size.width * zoom, height: size.height * zoom } : { visibility: 'hidden' }}
        onLoad={({ currentTarget: { naturalWidth: width, naturalHeight: height } }) => setSize({ width, height })} />
      {size && marks.length ? <svg aria-hidden="true" viewBox={`0 0 ${size.width} ${size.height}`}>
        <path d={marks.map((cell) => `M${cell % size.width} ${Math.floor(cell / size.width)}h1v1h-1z`).join('')} />
      </svg> : null}
    </div> : null}
  </div>
}

/** W233 레이어: the 손질 picture taken apart by an AI, worked on layer by layer, and one layer drawn anew. */
export function LayersWork({ root, assetId, tasks, runs, navigation, onLibrary, reload }: {
  root: string
  assetId: string
  tasks: CharacterTasksView
  runs: RunView[]
  navigation: CharacterNavigation
  onLibrary: () => void
  reload: () => Promise<unknown>
}): React.JSX.Element {
  const target = useMemo(() => ({ root, assetId, stageId: LAYERS_STAGE }), [root, assetId])
  const { settings } = useStageSettings()
  const pick = useRunChoice('none', { tool: 'claude', account: settings?.runDefaults.claude?.account ?? null, model: 'opus', effort: 'high' })
  const stage = tasks.stages.find(({ def }) => def.id === LAYERS_STAGE)
  const touch = tasks.stages.find(({ def }) => def.id === '04-touch')?.versions.at(-1)
  const draft = stage?.draft ?? null
  const own = runs.filter(({ target: at, task }) => at.stageId === LAYERS_STAGE && task.kind === 'stage')
  const run: RunView | undefined = own[0]
  const waiting = run?.state === 'done' && run.decision === 'waiting' ? run : null
  const [asking, setAsking] = useState(false)
  const [seenFailure, setSeenFailure] = useState<string | null>(null)
  const [typed, setTyped] = useState(false)
  const [names, setNames] = useState('')
  const [request, setRequest] = useState<{ layerId: string; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [result, setResult] = useState<RunResult | null>(null)
  const [before, setBefore] = useState(false)
  const [opened, setOpened] = useState(0)
  const [hash, setHash] = useState<string | null>(null)

  const act = async (work: () => Promise<{ ok: true } | { ok: false; error: string }>): Promise<boolean> => {
    setBusy(true)
    setNote(null)
    try {
      const answer = await work()
      if (!answer.ok) setNote(answer.error)
      return answer.ok
    } catch (error) {
      setNote(messageOf(error))
      return false
    } finally {
      setBusy(false)
    }
  }
  const take = (found: RunResult): Promise<boolean> => act(async () => {
    const answer = await window.aixelRuns.acceptRun({ runId: found.runId, aiHash: found.aiHash, draftHash: found.draftHash, picks: [], destination: 'cells' })
    if (answer.ok) {
      await reload()
      setAsking(false)
      setResult(null)
      setOpened((n) => n + 1)
    }
    return answer
  })
  // A split that passed its checks opens as the draft by itself; a redrawn layer waits for the person's word.
  useEffect(() => {
    setResult(null)
    if (!waiting) return
    let left = false
    void window.aixelRuns.runResult(waiting.runId).then((answer) => {
      if (left) return
      if (!answer.ok) return setNote(answer.error)
      setBefore(false)
      setResult(answer.result)
      if (answer.result && !redraws(waiting)) void take(answer.result)
    }, (error: unknown) => { if (!left) setNote(messageOf(error)) })
    return () => { left = true }
  }, [waiting?.runId])

  const start = (task: Extract<RunView['task'], { kind: 'stage' }>, seenDraftHash: string | null): Promise<boolean> => act(() =>
    window.aixelRuns.startRun({ target, task, worker: { type: 'cli', choice: pick.choice }, seenDraftHash }))
  const cancel: WorkspaceCommand = { id: 'stop', label: '그만두기', disabledWhy: busy ? '처리하는 중' : null, run: () => { if (run) void act(() => window.aixelRuns.cancelRun(run.runId)) } }
  const discard = (): void => { if (waiting) void act(() => window.aixelRuns.discardRun(waiting.runId)) }
  const frame = (state: string, next: WorkspaceCommand | null, picture: ReactNode, side: ReactNode): React.JSX.Element =>
    <CharacterStageFrame root={root} navigation={navigation} onLibrary={onLibrary} legacy={null} state={state} next={next} note={note}>
      <div className="lw">{picture}{side ? <section className="lw-side">{side}</section> : null}</div>
    </CharacterStageFrame>
  const touchPicture = <Picture src={touch?.preview ?? null} alt="손질 그림" />

  if (run && !redraws(run) && (live(run) || waiting)) {
    const stuck = waiting && note && !busy
    return frame(live(run) ? '레이어 나누는 중' : stuck ? '받지 못함' : '나눈 레이어 여는 중',
      live(run) ? cancel : stuck && result ? { id: 'take', label: '다시 받기', run: () => void take(result) } : null, touchPicture,
      stuck ? <><p role="alert">{note}</p><button type="button" className="ws-btn" onClick={discard}>나눈 결과 버리기</button></>
        : <p role="status">{live(run) ? `${touch?.version ?? ''}판 손질 그림을 레이어로 나누고 있습니다. 끝나면 합친 그림을 검사하고 바로 엽니다.` : '검사를 통과했습니다.'}</p>)
  }

  if (waiting && redraws(waiting)) {
    const layer = waiting.task.kind === 'stage' ? waiting.task.layerRedraw : undefined
    return frame('다시 그린 레이어 확인', { id: 'take', label: '받기', disabledWhy: busy || !result ? '읽는 중' : null, run: () => { if (result) void take(result) } },
      <Picture src={(before ? result?.beforePreview : result?.afterPreview) ?? null} alt={before ? '원본' : '붙인 모습'} onClick={() => setBefore(!before)} />,
      <>
        <div className="wa-seg" role="group" aria-label="볼 그림">
          <button type="button" aria-pressed={before} onClick={() => setBefore(true)}>원본</button>
          <button type="button" aria-pressed={!before} onClick={() => setBefore(false)}>붙인 모습</button>
        </div>
        <p>그림을 눌러도 번갈아 보입니다.</p>
        <p>요청: {layer?.request}</p>
        <p>나머지 레이어는 그대로입니다.</p>
        <button type="button" className="ws-btn" disabled={busy} onClick={discard}>버리기</button>
      </>)
  }

  const failed = run && !redraws(run) && run.state === 'failed' ? run : null
  const showFailure = failed && failed.runId !== seenFailure ? failed : null
  if (!draft || asking || showFailure) {
    const failure = showFailure && stage?.layers?.failure?.runId === showFailure.runId ? stage.layers.failure : null
    const list = names.split('\n').map((name) => name.trim()).filter(Boolean)
    const send: WorkspaceCommand = {
      id: 'split', label: showFailure ? '다시 요청' : 'AI로 레이어 나누기',
      disabledWhy: busy ? '보내는 중' : !touch ? '손질 확정 먼저' : pick.why ?? (typed && !list.length ? '레이어 이름 적기 먼저' : null),
      run: () => void start({ kind: 'stage', ...(typed && { layers: { names: list } }) }, draft?.documentHash ?? null)
    }
    return frame(showFailure ? '받지 않음' : draft ? '다시 나누기' : '나누기 전', send,
      <Picture src={touch?.preview ?? null} alt="손질 그림" marks={failure?.cells} />,
      <>
        {showFailure ? <div className="lw-failure" role="alert">
          <strong>나눈 레이어를 받지 않았습니다</strong>
          {failure ? <>
            {failure.cells.length ? <p>차이 {failure.cells.length}칸{failure.layers.length ? ` · ${failure.layers.join(', ')}` : ''}</p> : null}
            {failure.newColors ? <p>새 색 {failure.newColors}개</p> : null}
            {failure.empty.length ? <p>빈 레이어 · {failure.empty.join(', ')}</p> : null}
            {failure.reason ? <p>{failure.reason}</p> : null}
          </> : <p>{runFailureWords(showFailure).reason}</p>}
          {draft ? <p>전에 나눈 레이어는 그대로 있습니다.</p> : null}
        </div> : null}
        <RunChoiceFields pick={pick} />
        {pick.choice.effort === 'high' ? <p className="hint">생각하는 정도: 높음</p> : null}
        <div className="wa-seg" role="group" aria-label="레이어">
          <button type="button" aria-pressed={!typed} onClick={() => setTyped(false)}>AI가 정함</button>
          <button type="button" aria-pressed={typed} onClick={() => setTyped(true)}>직접 적기</button>
        </div>
        {typed ? <textarea className="ws-input" aria-label="레이어 이름" rows={8} value={names} placeholder={'뒤에 있는 것부터 한 줄에 하나씩\n망토\n몸통\n머리'}
          onChange={({ target: { value } }) => setNames(value)} /> : null}
        {draft ? <>
          <p>새로 나누면 지금 레이어를 바꿉니다.</p>
          <button type="button" className="ws-btn" onClick={() => { setAsking(false); setSeenFailure(failed?.runId ?? null) }}>지금 레이어로 돌아가기</button>
        </> : null}
      </>)
  }

  const redrawing = live(run)
  const failedRedraw = run && redraws(run) && run.state === 'failed' ? runFailureWords(run).reason : null
  const { nextTouch = null, confirmWhy = null } = stage?.layers ?? {}
  return <Editor
    key={opened}
    target={target}
    onBack={onLibrary}
    onStage={null}
    workspace
    character={{
      ...navigation, crumbMenus: [], afterCommit: navigation.basis?.next, task: '레이어', timeline: null, commitLabel: '레이어 확정', commitWait: confirmWhy,
      onDraft: setHash,
      ...(redrawing && { next: cancel, state: '레이어 다시 그리는 중' }),
      note: note ?? failedRedraw ?? confirmWhy ?? (nextTouch === null ? null : nextTouchWords(nextTouch)),
      noteKey: `${note ?? ''}/${run?.runId ?? ''}/${run?.state ?? ''}/${nextTouch ?? ''}`,
      bar: <button type="button" className="ws-btn" disabled={redrawing} onClick={() => setAsking(true)}>다시 나누기 · AI</button>,
      layerWork: {
        redrawWhy: redrawing ? '다시 그리는 중' : null,
        onRedraw: ({ id }) => setRequest({ layerId: id, text: '' }),
        card: ({ id }) => request?.layerId !== id ? null : <form className="lw-redraw" onSubmit={(event) => {
          event.preventDefault()
          if (busy || pick.why || !request.text.trim()) return
          void start({ kind: 'stage', layerRedraw: { layerId: id, request: request.text.trim() } }, hash ?? draft.documentHash).then((ok) => { if (ok) setRequest(null) })
        }}>
          <input className="ws-input" aria-label="무엇으로 바꿀지" placeholder="예: 챙이 넓은 초록색 모자" autoFocus maxLength={REDRAW_LIMIT}
            value={request.text} onChange={({ target: { value } }) => setRequest({ layerId: id, text: value })} />
          <div className="pp-actions">
            <button type="submit" className="ws-btn ws-btn-primary" disabled={busy || !!pick.why || !request.text.trim()} title={pick.why ?? undefined}>다시 그리기</button>
            <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setRequest(null)}>그만두기</button>
          </div>
        </form>
      }
    }}
  />
}
