/// <reference lib="dom" />
/// <reference path="../../src/renderer/env.d.ts" />
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { StageSettingsProvider } from '../../src/renderer/common/StageSettings'
import { WorkspaceFrame } from '../../src/renderer/workspace/WorkspaceFrame'
import { WorkspaceTimeline } from '../../src/renderer/workspace/timeline/WorkspaceTimeline'
import { useTimelinePlayback } from '../../src/renderer/workspace/timeline/playback'
import type { TimelineColumn, TimelineCommand, TimelineInterval, TimelineRow, TimelineSelection } from '../../src/renderer/workspace/timeline/types'
import '../../src/renderer/styles.css'

const pieces: TimelineColumn[] = Array.from({ length: 47 }, (_, i) => ({
  id: `piece-${i + 1}`, label: String(i + 1), keyCut: i === 46, blocked: i === 46
}))
const layers: TimelineRow[] = Array.from({ length: 17 }, (_, i) => ({ id: `layer-${i + 1}`, name: `레이어 ${i + 1}` }))
const initial: TimelineInterval = { id: 'glow', label: '빛', startMs: 200, durationMs: 440, edit: { move: true, start: true, end: true } }

function Fixture(): React.JSX.Element {
  const timed = new URLSearchParams(location.search).has('time')
  const [selection, setSelection] = useState<TimelineSelection>({ rowId: timed ? 'light' : 'layer-1', cutId: timed ? null : 'piece-1' })
  const [interval, setInterval] = useState(initial)
  const [undo, setUndo] = useState<TimelineInterval[]>([])
  const [saves, setSaves] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [repeat, setRepeat] = useState(true)
  const [endMs, setEndMs] = useState(1400)
  const [at, setAt] = useState(440)
  const [columns, setColumns] = useState(pieces)
  const playback = useTimelinePlayback({ startMs: 0, endMs, selectedMs: at, playing, setPlaying: (value) => setPlaying(value), repeat, setRepeat })
  const command = (action: TimelineCommand): void => {
    if (action.type === 'selectRow') setSelection((current) => ({ ...current, rowId: action.rowId }))
    if (action.type !== 'setInterval' || action.expectedHash !== String(saves)) return
    setUndo([...undo, interval])
    setInterval({ ...interval, startMs: action.startMs, durationMs: action.durationMs })
    setSaves(saves + 1)
  }
  return <WorkspaceFrame root={null} crumbs={[{ label: timed ? '빛' : '조각' }]} task="손질" tasks={[]} state="작업본" next={null}
    tools={null} palette={null} canvas={null} checks={null}
    bar={timed ? <>
      <button className="ws-btn" type="button" onClick={() => setEndMs(0)}>빈 구간으로 바꾸기</button>
      <button className="ws-btn" type="button" onClick={() => setEndMs(1400)}>구간 되돌리기</button>
    </> : <>
      <button className="ws-btn" type="button" onClick={() => setSelection({ rowId: 'layer-17', cutId: 'piece-47' })}>끝 고르기</button>
      <button className="ws-btn" type="button" onClick={() => setColumns([pieces[46], ...pieces.slice(0, -1)])}>끝 조각을 앞으로</button>
    </>}
    timeline={<WorkspaceTimeline
      axis={timed ? { kind: 'time', durationMs: 1400 } : { kind: 'columns', columns, columnWidth: 100 }}
      rows={timed ? [{ id: 'light', name: '빛', intervals: [interval] }] : layers}
      draftHash={String(saves)} playback={timed ? playback : undefined} headAction={timed ? undefined : <button className="ws-btn" type="button">오른쪽 끝</button>}
      onSeek={timed ? (ms) => { setPlaying(false); setAt(ms) } : undefined} onCommand={command} selection={selection} />}
    undo={{ id: 'undo', label: '되돌리기', disabledWhy: undo.length ? null : '되돌릴 것 없음', run: () => {
      const before = undo.at(-1)
      if (!before) return
      setInterval(before)
      setUndo(undo.slice(0, -1))
      setSaves(saves + 1)
    } }}
    redo={{ id: 'redo', label: '다시 하기', disabledWhy: '다시 할 것 없음', run: () => undefined }}
    info={timed ? `저장 ${saves}번` : ''} />
}

createRoot(document.getElementById('root')!).render(<StageSettingsProvider><Fixture /></StageSettingsProvider>)
