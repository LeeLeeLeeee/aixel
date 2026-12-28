import { useLayoutEffect, useRef, useState } from 'react'
import { IconButton } from '../../common/IconButton'
import { sceneTiming, stepScene } from '../../effects/previewScene'
import { WorkspaceRows } from '../WorkspaceFrame'
import { intervalTime, useTimelineGesture } from './gesture'
import { timelineFrameIndex, timelineSpans, timelineTimeText } from './playback'
import type { TimelineAxis, TimelineColumn, TimelineCommand, TimelineInterval, TimelinePlayback, TimelineRow, TimelineSelection } from './types'
import './timeline.css'

interface Props {
  axis: TimelineAxis
  rows: readonly TimelineRow[]
  selection: TimelineSelection
  /** Leave out for a read-only draft or a list of pieces without editable times. */
  draftHash?: string
  playback?: TimelinePlayback
  /** The head's left cell when there is no playback. */
  head?: React.ReactNode
  /** W87 머리 줄 오른쪽 끝, always in view: the kind's own (앞뒤 컷 겹치기, 레이어 더하기), then 컷 더하기. */
  headAction?: React.ReactNode
  columnsEnd?: React.ReactNode
  /** 마지막 컷 바로 뒤, 컷과 함께 옆으로 밀립니다. */
  edge?: React.ReactNode | ((columnWidth: number) => React.ReactNode)
  onSeek?: (ms: number) => void
  onCommand(command: TimelineCommand): void
  onNote?(text: string, refused: boolean): void
  /** The rows' own menu, on a right click or the chosen row's 「더 보기」. */
  rowMenu?: { has(rowId: string): boolean; open(rowId: string, at: { x: number; y: number }): void }
  /** The row being named, typed in place of its name. `null`: left as it is. */
  naming?: { rowId: string; done(name: string | null): void; undo(): void } | null
}

/** The narrowest a cut gets: its name, box and time side by side. */
const CUT_MIN = 104

export function WorkspaceTimeline({ axis, rows, selection, draftHash, playback, head, headAction, columnsEnd, edge, onSeek, onCommand, onNote, rowMenu, naming }: Props): React.JSX.Element {
  const selected = useRef<HTMLDivElement>(null)
  const gesture = useTimelineGesture(onCommand)
  const { preview } = gesture
  const columns = axis.kind === 'columns' ? axis.columns : null
  const track = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(Infinity)
  const hasEdge = !!edge
  // The cuts share the width there is; past CUT_MIN each they scroll.
  const columnWidth = columns ? Math.max(CUT_MIN, Math.min(axis.kind === 'columns' && axis.columnWidth || 150, Math.floor(room / columns.length))) : 0
  const pxPerMs = axis.kind === 'time' ? axis.pxPerMs ?? 0.5 : 0
  const tickMs = axis.kind === 'time' ? axis.tickMs ?? 500 : 500
  const timeEnd = axis.kind === 'time' ? Math.max(axis.durationMs,
    preview?.type === 'setInterval' ? preview.startMs + preview.durationMs : 0) : 0
  const trackWidth = columns ? columns.length * columnWidth : (Math.ceil(timeEnd / tickMs) * tickMs + tickMs / 2) * pxPerMs
  const sceneMs = playback?.sceneMs ?? 0
  const spans = columns ? timelineSpans(columns) : []
  const at = timelineFrameIndex(spans, sceneMs)
  const span = spans[at]
  const lineX = columns ? span ? columnWidth * (at + (sceneMs - span.startMs) / (span.endMs - span.startMs)) : null : sceneMs * pxPerMs
  const showLine = !!playback && lineX !== null
  const line = showLine ? <span aria-hidden="true" className="wt-playhead" style={{ left: lineX ?? 0 }} /> : null
  const canCheck = axis.kind === 'columns' && !!axis.canCheck
  const selectedIndex = columns?.findIndex(({ id }) => id === selection.cutId)

  useLayoutEffect(() => {
    const scroll = track.current?.closest<HTMLElement>('.ws-rows')
    const name = scroll?.querySelector<HTMLElement>('.ws-rows-name')
    if (!scroll || !name) return
    const read = (): void => setRoom(scroll.clientWidth - name.offsetWidth - (hasEdge ? 36 : 12))
    read()
    const watch = new ResizeObserver(read)
    watch.observe(scroll)
    return () => watch.disconnect()
  }, [hasEdge])
  useLayoutEffect(() => {
    const cut = selected.current
    const scroll = cut?.closest<HTMLElement>('.ws-rows')
    const name = scroll?.querySelector<HTMLElement>('.ws-rows-name')
    if (!cut || !scroll || !name) return
    const { left, right } = cut.getBoundingClientRect()
    const viewport = scroll.getBoundingClientRect()
    const pinnedRight = viewport.left + name.offsetWidth
    const viewportRight = viewport.left + scroll.clientWidth - 8
    if (right > viewportRight) scroll.scrollLeft += right - viewportRight
    else if (left < pinnedRight) scroll.scrollLeft += left - pinnedRight
  }, [selection.cutId, selectedIndex, columns?.length, columnWidth])

  // 이전 · 다음 컷: from the cut on screen, round at both ends. A time axis has no cuts of its own and goes by 40ms.
  const canStep = columns ? columns.length > 1 && columns.some(({ durationMs }) => durationMs) : !!onSeek && !!playback?.canPlay
  function step(dir: 1 | -1): void {
    if (playback?.playing) playback.toggle()
    if (axis.kind === 'time') return onSeek?.(stepScene(sceneTiming([], 1, axis.playMs ?? axis.durationMs, false), sceneMs, dir))
    const from = at >= 0 ? at : Math.max(0, selectedIndex ?? 0)
    onCommand({ type: 'selectCut', cutId: axis.columns[(from + dir + axis.columns.length) % axis.columns.length].id })
  }

  const ruler = columns ? columns.map((column) => {
    const chosen = selection.cutId === column.id
    const from = column.durationMs
    const shown = preview?.type === 'setCutDuration' && preview.cutId === column.id ? preview.durationMs : from
    const limits = column.durationEdit
    return (
      <div key={column.id} ref={chosen ? selected : undefined} className="wt-column" data-cut-id={column.id} style={{ width: columnWidth }}>
        <button className="wt-cut" type="button" aria-pressed={chosen} title={column.note}
          onClick={() => onCommand({ type: 'selectCut', cutId: column.id })}>
          <span>{column.label}</span>
          <span className="wt-mark">{column.warn ? <b>{column.warn}</b> : null}{column.warn && (column.keyCut || column.blocked || column.candidate || chosen) ? ' · ' : null}{[column.keyCut && '키컷', column.blocked && '막힘', column.candidate && '후보', chosen && '고름'].filter(Boolean).join(' · ')}</span>
        </button>
        {canCheck ? (
          <label className="wt-check">
            <input type="checkbox" aria-label={`${column.label} 고르기`} checked={selection.checkedIds?.includes(column.id) ?? false}
              onChange={(event) => onCommand({ type: 'checkCut', cutId: column.id, checked: event.target.checked })} />
          </label>
        ) : null}
        {shown !== undefined && limits && draftHash !== undefined ? (
          <Duration column={column} shown={shown} hash={draftHash} onNote={onNote}
            checkedIds={canCheck ? selection.checkedIds : undefined}
            commit={(durationMs, expectedHash, checkedIds) => onCommand({ type: 'setCutDuration', cutId: column.id, durationMs, expectedHash, typed: true, checkedIds })} />
        ) : shown !== undefined ? <span className="wt-ms">{shown}ms</span> : null}
        {from !== undefined && limits && draftHash !== undefined ? (
          <span className="wt-cut-handle" tabIndex={0} role="slider" aria-label={`${column.label} 시간 끌기`}
            aria-valuemin={Math.min(limits.gestureMinMs ?? limits.minMs, from)} aria-valuemax={Math.max(limits.maxMs, from)}
            aria-valuenow={shown} aria-valuetext={`${shown}ms`}
            {...gesture.bind((deltaMs, finishing) => {
              const min = limits.gestureMinMs ?? limits.minMs
              const wanted = from + deltaMs
              // A cut entered below the drag minimum keeps its time when shortened.
              const durationMs = Math.max(Math.min(min, from), Math.min(Math.max(limits.maxMs, from), wanted))
              if (finishing && durationMs !== wanted) onNote?.(`끌어 바꾸는 컷 시간은 ${min}–${limits.maxMs}ms에서 멈춤`, false)
              return { type: 'setCutDuration', cutId: column.id, durationMs, expectedHash: draftHash }
            }, 5)} />
        ) : null}
      </div>
    )
  }) : Array.from({ length: Math.ceil(timeEnd / tickMs) + 1 }, (_, index) => {
    const ms = index * tickMs
    return <span key={ms} className="wt-tick" style={{ left: ms * pxPerMs }}>{ms}ms</span>
  })

  return (
    <WorkspaceRows label="시간표" selectedId={selection.rowId}
      head={playback ? <PlaybackControls playback={playback} step={canStep ? step : null} stepNote={columns ? null : '40ms씩'} /> : head}
      columns={<div ref={track} className="wt-track wt-ruler" style={{ width: trackWidth }}>{ruler}{line}{typeof edge === 'function' ? edge(columnWidth) : edge}
        {!columns && onSeek ? <input className="wt-seek" type="range" aria-label="장면 시각" style={{ width: timeEnd * pxPerMs }} min={0} max={Math.max(0, timeEnd - 1)}
          value={Math.floor(Math.min(sceneMs, Math.max(0, timeEnd - 1)))} onChange={(event) => onSeek(event.currentTarget.valueAsNumber)} /> : null}
      </div>}
      headEnd={headAction || columnsEnd ? <div className="wt-end">
        {headAction}
        {headAction && columnsEnd ? <span className="wt-end-sep" aria-hidden="true" /> : null}
        {columnsEnd}
      </div> : null}
      rows={rows.map((row) => {
        const chosen = row.id === selection.rowId
        const openMenu = rowMenu?.has(row.id) ? (event: React.MouseEvent): void => {
          event.preventDefault()
          rowMenu.open(row.id, { x: event.clientX, y: event.clientY })
        } : undefined
        const rowTime = chosen && playback?.canPlay ? timelineTimeText(sceneMs, row.intervals) : null
        return {
          id: row.id,
          name: <>
            {row.visible !== undefined ? <IconButton className="wt-visible" icon={row.visible ? 'eye' : 'eye_off'} tip="above"
              label={`${row.name} · ${row.visible ? '보임' : '숨김'}`}
              onClick={() => onCommand({ type: 'setRowVisible', rowId: row.id, visible: !row.visible })} /> : null}
            {row.locked !== undefined ? <IconButton className="wt-visible" icon={row.locked ? 'lock' : 'unlock'} tip="above"
              label={`${row.name} · ${row.locked ? '잠김' : '안 잠김'}`}
              onClick={() => onCommand({ type: 'setRowLocked', rowId: row.id, locked: !row.locked })} /> : null}
            {row.open !== undefined ? <IconButton className="wt-visible wt-fold" icon={row.open ? 'fold_open' : 'fold_shut'} tip="above"
              label={`${row.name} · ${row.open ? '접기' : '펼치기'}`} aria-expanded={row.open}
              onClick={() => onCommand({ type: 'openRow', rowId: row.id, open: !row.open })} /> : row.inGroup ? <span className="wt-in-group" aria-hidden="true" /> : null}
            {naming?.rowId === row.id ? <RowNameInput name={row.name} done={naming.done} undo={naming.undo} /> : row.control ?? <div className="wt-row-text" onContextMenu={openMenu}>
              <div className="wt-row-label">
                <button type="button" className="wt-row-name" title={row.name} aria-pressed={chosen}
                  onClick={() => onCommand({ type: 'selectRow', rowId: row.id })}>{row.name}</button>
                {chosen || row.note ? <span className="wt-row-note" title={row.note}>{[chosen && '편집', row.note].filter(Boolean).join(' · ')}</span> : null}
              </div>
              {rowTime ? <span className="wt-row-time" aria-label="시간">{rowTime}</span> : null}
            </div>}
            {chosen && openMenu ? <IconButton className="wt-visible" icon="more" label={`${row.name} · 더 보기`} tip="above" aria-haspopup="menu" onClick={openMenu} /> : null}
          </>,
          cells: <div className="wt-track" style={{ width: trackWidth }}>
            {columns?.map((column) => (
              <button type="button" key={column.id} className="wt-cell" style={{ width: columnWidth }}
                data-editing={(selection.editing?.rowIds.includes(row.id) && selection.editing.cutIds.includes(column.id)) || undefined}
                aria-label={`${row.name} · ${column.label}`} aria-pressed={chosen && selection.cutId === column.id} onContextMenu={openMenu}
                onClick={() => onCommand({ type: 'selectCell', rowId: row.id, cutId: column.id })}>
                {row.cells?.[column.id]}
              </button>
            ))}
            {axis.kind === 'time' ? row.intervals?.map((interval) => {
              const shown = preview?.type === 'setInterval' && preview.rowId === row.id && preview.intervalId === interval.id ? preview : interval
              return <Interval key={interval.id} row={row} interval={interval} shown={shown} pxPerMs={pxPerMs}
                hash={draftHash} bind={gesture.bind} select={() => onCommand({ type: 'selectRow', rowId: row.id })} />
            }) : null}
            {axis.kind === 'time' ? row.track : null}
            {line}
          </div>
        }
      })}
    />
  )
}

/** Enter or leaving it takes the name, Esc keeps the one it has. ⌘Z before anything is typed is the editor's undo. */
function RowNameInput({ name, done, undo }: { name: string; done(name: string | null): void; undo(): void }): React.JSX.Element {
  const ended = useRef(false)
  const end = (next: string | null): void => {
    if (ended.current) return
    ended.current = true
    done(next?.trim() && next.trim() !== name ? next.trim() : null)
  }
  return <input className="ws-input wt-row-input" aria-label="새 레이어 이름" autoFocus defaultValue={name} onFocus={(event) => event.currentTarget.select()}
    onBlur={(event) => end(event.currentTarget.value)}
    onKeyDown={(event) => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Enter') return end(event.currentTarget.value)
      if (event.key === 'Escape') return end(null)
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && event.currentTarget.value === name) {
        event.preventDefault()
        end(null)
        undo()
      }
    }} />
}

/** 머리 줄 왼쪽, the same on every screen (W87): 재생 · 이전 컷 · 다음 컷 · 속도 · 반복. With nothing to play they stay in place, off. */
function PlaybackControls({ playback, step, stepNote }: {
  playback: TimelinePlayback
  step: ((dir: 1 | -1) => void) | null
  stepNote: string | null
}): React.JSX.Element {
  const still = playback.canPlay ? null : '재생할 컷 없음'
  const noStep = step ? null : '넘길 컷 없음'
  return (
    <div className="wt-controls">
      <IconButton className="wt-play" icon={playback.playing ? 'stop' : 'play'} label={playback.playing ? '멈춤' : '재생'}
        tip="above" disabledWhy={still} pressed={playback.playing} onClick={playback.toggle} />
      <IconButton className="wt-prev" icon="cut_prev" label="이전 컷" tip="above" disabledWhy={noStep} note={stepNote} onClick={() => step?.(-1)} />
      <IconButton className="wt-next" icon="cut_next" label="다음 컷" tip="above" disabledWhy={noStep} note={stepNote} onClick={() => step?.(1)} />
      <select className="wt-speed" aria-label="재생 속도" title="재생 속도" disabled={!!still} value={playback.speed} onChange={(event) => {
        const speed = Number(event.target.value)
        if (speed === 0.25 || speed === 0.5 || speed === 1 || speed === 2) playback.setSpeed(speed)
      }}>
        <option value={0.25}>0.25배</option><option value={0.5}>0.5배</option><option value={1}>1배</option><option value={2}>2배</option>
      </select>
      {playback.setRepeat && <IconButton className="wt-repeat" icon="loop" label="반복" tip="above" disabledWhy={still} toggle={playback.repeat}
        onClick={() => playback.setRepeat?.(!playback.repeat)} />}
    </div>
  )
}

export function Duration({ column, shown, hash, checkedIds, commit, onNote }: {
  column: TimelineColumn
  shown: number
  hash: string
  checkedIds?: readonly string[]
  commit(ms: number, hash: string, checkedIds?: readonly string[]): void
  onNote?: Props['onNote']
}): React.JSX.Element {
  const [draft, setDraft] = useState<{ text: string; ms: number; hash: string } | null>(null)
  if (draft) {
    const applyMany = checkedIds && checkedIds.length > 1 && checkedIds.includes(column.id)
    const finish = (ids?: readonly string[]): void => {
      setDraft(null)
      if (!column.durationEdit) return
      const ms = Number(draft.text)
      const { minMs, maxMs } = column.durationEdit
      if (!Number.isInteger(ms) || ms < minMs || ms > maxMs) return onNote?.(`컷 시간은 ${minMs}–${maxMs}ms 정수로`, true)
      if (ids || ms !== draft.ms) commit(ms, draft.hash, ids)
    }
    return (
      <div className="wt-ms-edit" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) finish()
      }} onKeyDown={event => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        setDraft(null)
      }}>
        <input className="wt-ms wt-ms-input" autoFocus inputMode="numeric" aria-label={`${column.label} 시간(ms)`}
          value={draft.text} onChange={event => setDraft({ ...draft, text: event.target.value })}
          onKeyDown={event => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.blur()
          }} />
        {applyMany && <button type="button" className="btn wt-ms-apply" onMouseDown={event => event.preventDefault()}
          onClick={() => finish(checkedIds)}>고른 {checkedIds.length}컷에 적용</button>}
      </div>
    )
  }
  return <button className="wt-ms" type="button" aria-label={`${column.label} 시간 직접 적기`}
    title={`${column.durationEdit?.minMs}–${column.durationEdit?.maxMs}ms`}
    onClick={() => setDraft({ text: String(shown), ms: shown, hash })}>{shown}ms</button>
}

function Interval({ row, interval, shown, pxPerMs, hash, bind, select }: {
  row: TimelineRow
  interval: TimelineInterval
  shown: Pick<TimelineInterval, 'startMs' | 'durationMs'>
  pxPerMs: number
  hash?: string
  bind: ReturnType<typeof useTimelineGesture>['bind']
  select(): void
}): React.JSX.Element {
  const control = (handle: 'move' | 'start' | 'end', label: string): React.ReactNode => {
    if (hash === undefined || !interval.edit?.[handle]) return null
    return <span className={`wt-interval-handle wt-interval-${handle}`} tabIndex={0} role="slider"
      aria-label={`${row.name} · ${label}`} aria-valuemin={0}
      aria-valuenow={handle === 'end' ? shown.startMs + shown.durationMs : shown.startMs}
      aria-valuetext={`${shown.startMs}ms부터 ${shown.durationMs}ms`}
      {...bind((deltaMs) => ({
        type: 'setInterval', rowId: row.id, intervalId: interval.id, ...intervalTime(interval, handle, deltaMs), expectedHash: hash
      }), 1 / pxPerMs, handle === 'end' ? interval.edit.endKeyStepMs : undefined)} />
  }
  const time = shown.startMs === interval.startMs && shown.durationMs === interval.durationMs
    ? `${shown.durationMs}ms` : `${interval.durationMs} → ${shown.durationMs}ms · ${shown.startMs}ms부터`
  return (
    <div className="wt-interval" data-interval-id={interval.id}
      style={{ left: shown.startMs * pxPerMs, width: shown.durationMs * pxPerMs }}>
      <button className="wt-interval-label" type="button" title={`${shown.startMs}ms부터 ${time}`} onClick={select}>
        {interval.label ? `${interval.label} · ` : ''}{time}
      </button>
      {control('move', '구간 옮기기')}{control('start', '시작 끌기')}{control('end', '끝 끌기')}
    </div>
  )
}
