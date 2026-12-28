import { Fragment, useLayoutEffect, useMemo, useState } from 'react'
import type { EditorAction, EditorView } from '../../../shared/editor'
import type { MotionGifPreview, MotionGifSource } from '../../../shared/motionGif'
import { isMotionStage } from '../../../shared/motions'
import { MotionGifAction } from './MotionGif'
import { playRange } from '../../editor/Timeline'
import { WorkspaceTimeline } from './WorkspaceTimeline'
import { timelineFrameIndex, timelineSpans, timelineTimeText, useTimelinePlayback } from './playback'
import type { TimelineColumn, TimelineCommand, TimelineRow } from './types'

/** A group's row is named apart from the layers' ids. */
export const GROUP_ROW = 'group:'

export function PixelTimeline({ view, activeId, checked, aiCuts, blockedCuts, act, onNote, onSelectCut, onSelectLayer, onChecked, canCheck, canLock, naming, onLayerMenu, group,
  playing, onPlaying, onPlayFrame, clock, tag, rowsFor, onOtherRowVisible, headAction, columnsEnd, gif }: {
  view: EditorView
  activeId: string | null
  checked: string[]
  aiCuts: string[] | null
  blockedCuts: ReadonlySet<string>
  act(action: EditorAction): void
  onNote(text: string, refused: boolean): void
  onSelectCut(cutId: string): void
  onSelectLayer(rowId: string): void
  onChecked(ids: string[]): void
  canCheck: boolean
  /** The layers here are the person's own to lock. */
  canLock: boolean
  naming?: React.ComponentProps<typeof WorkspaceTimeline>['naming']
  onLayerMenu?: (layerId: string, at: { x: number; y: number }) => void
  /** The groups: the one chosen, the folded ones, and what choosing one does. `editing`: what the next edit changes. */
  group: { id: string | null; shut: ReadonlySet<string>; onSelect(groupId: string): void; onOpen(groupId: string, open: boolean): void; editing?: { rowIds: string[]; cutIds: string[] } }
  playing: boolean
  onPlaying(playing: boolean): void
  onPlayFrame(frameId: string | null): void
  /** W201: the play's own time, for what is drawn on the canvas each frame without rendering the editor. */
  clock?: React.RefObject<number>
  tag: string | null
  /** W81 F2b: the rows as a kind shows them (a motion's 구간 above, its cut pictures, 몸 틀 below). */
  rowsFor?: (rows: TimelineRow[], frames: { id: string; tags: string[] }[]) => TimelineRow[]
  /** A row that is not a layer was shown or hidden. */
  onOtherRowVisible?: (rowId: string, visible: boolean) => void
  /** W87 머리 줄 오른쪽 끝: 앞뒤 컷 겹치기 · 레이어 더하기, then 컷 더하기. */
  headAction?: React.ReactNode
  columnsEnd?: React.ReactNode
  gif?: MotionGifSource
}): React.JSX.Element {
  const columns = useMemo<TimelineColumn[]>(() => view.frames.map((frame, index) => ({
    id: frame.id,
    label: view.timeline ? `컷 ${index + 1}` : '한 장',
    durationMs: view.timeline ? frame.durationMs : undefined,
    durationEdit: view.timeline ? { minMs: 1, maxMs: 60000, gestureMinMs: 10 } : undefined,
    blocked: blockedCuts.has(frame.id),
    note: [aiCuts?.includes(frame.id) ? 'AI가 고치는 중' : '', ...frame.tags].filter(Boolean).join(' · ') || undefined
  })), [view, aiCuts, blockedCuts])
  const spans = useMemo(() => timelineSpans(columns), [columns])
  const range = useMemo(() => playRange(view, tag), [view, tag])
  const first = view.frames.findIndex(({ id }) => id === range.frames[0]?.id)
  const selected = view.frames.findIndex(({ id }) => id === view.frameId)
  const startMs = spans[first]?.startMs ?? 0
  const endMs = range.frames.length > 0 && view.frames.length > 1 ? spans[first + range.frames.length - 1]?.endMs ?? startMs : startMs
  const [repeat, setRepeat] = useState<boolean | null>(null)
  const itemAnimation = view.itemAnimationLoop !== undefined
  const playback = useTimelinePlayback({
    startMs, endMs, selectedMs: spans[selected]?.startMs ?? startMs,
    playing, setPlaying: onPlaying, repeat: (view.propAnimation ? null : view.itemAnimationLoop) ?? repeat ?? !range.once,
    setRepeat: itemAnimation && !view.propAnimation ? (loop) => act({ type: 'setItemAnimationLoop', loop }) : setRepeat,
    playFromStart: itemAnimation,
    onEnd: itemAnimation ? () => {
      const last = view.frames.at(-1)
      if (last) onSelectCut(last.id)
    } : undefined
  })
  const at = timelineFrameIndex(spans, playback.sceneMs)
  const playingId = playback.playing ? view.frames[at]?.id ?? null : null
  useLayoutEffect(() => onPlayFrame(playingId), [onPlayFrame, playingId])
  useLayoutEffect(() => { if (clock) clock.current = playback.sceneMs }, [clock, playback.sceneMs])

  const rows = useMemo<TimelineRow[]>(() => {
    const own = [...view.layers].reverse().map((layer): TimelineRow & { groupId?: string } => ({
      ...(layer.groupId !== undefined && { groupId: layer.groupId, inGroup: true }),
      id: layer.id,
      name: layer.name,
      visible: layer.visible,
      ...((layer.kind === 'pixel' || layer.kind === 'fx') && canLock && { locked: layer.locked === true }),
      note: layer.kind === 'reference' ? '참고' : undefined,
      cells: Object.fromEntries(Object.entries(layer.cutPreviews ?? {}).map(([id, src]) => [id, <img src={src} alt="" />]))
    }))
    const grouped = own.flatMap((row, i): TimelineRow[] => {
      const found = view.groups.find(({ id }) => id === row.groupId)
      if (!found) return [row]
      const open = !group.shut.has(found.id)
      const inside = own.filter(({ groupId }) => groupId === found.id)
      const head: TimelineRow[] = own[i - 1]?.groupId === found.id ? [] : [{
        id: GROUP_ROW + found.id, name: found.name, open, visible: inside.some(({ visible }) => visible), note: `레이어 ${inside.length}`,
        ...(canLock && { locked: inside.every(({ locked }) => locked) }),
        cells: Object.fromEntries(view.frames.map(({ id }) => [id, [...inside].reverse().map((layer) => <Fragment key={layer.id}>{layer.cells?.[id]}</Fragment>)]))
      }]
      return open ? [...head, row] : head
    })
    return rowsFor ? rowsFor(grouped, view.frames) : grouped
  }, [view, rowsFor, canLock, group.shut])

  const command = (action: TimelineCommand): void => {
    // A row that is not a layer (구간, 몸 틀) picks no layer.
    const layerRow = view.layers.some(({ id }) => id === (action.type === 'selectRow' || action.type === 'selectCell' ? action.rowId : ''))
    const groupId = 'rowId' in action && action.rowId.startsWith(GROUP_ROW) ? action.rowId.slice(GROUP_ROW.length) : null
    if (groupId !== null) switch (action.type) {
      case 'selectRow': return group.onSelect(groupId)
      case 'selectCell':
        group.onSelect(groupId)
        return onSelectCut(action.cutId)
      case 'setRowVisible': return act({ type: 'setGroupVisible', groupId, visible: action.visible })
      case 'setRowLocked': return act({ type: 'setGroupLocked', groupId, locked: action.locked })
      case 'openRow': return group.onOpen(groupId, action.open)
    }
    switch (action.type) {
      case 'selectRow': return layerRow ? onSelectLayer(action.rowId) : undefined
      case 'selectCut': return onSelectCut(action.cutId)
      case 'selectCell':
        if (layerRow) onSelectLayer(action.rowId)
        return onSelectCut(action.cutId)
      case 'setRowVisible':
        if (!view.layers.some(({ id }) => id === action.rowId)) return onOtherRowVisible?.(action.rowId, action.visible)
        return act({ type: 'setLayerVisible', layerId: action.rowId, visible: action.visible })
      case 'setRowLocked': return act({ type: 'setLayerLocked', layerId: action.rowId, locked: action.locked })
      case 'checkCut': return onChecked(view.frames.map(({ id }) => id).filter((id) => id === action.cutId ? action.checked : checked.includes(id)))
      case 'setCutDuration':
        return act({ type: 'setDuration', frameId: action.cutId, ms: action.durationMs, expectedHash: action.expectedHash,
          afterOwnEdit: action.typed, checkedIds: action.checkedIds })
      case 'setInterval':
      case 'openRow': return
    }
  }
  const gifSource = gif && { ...gif, tag: range.tag }
  return <WorkspaceTimeline axis={{ kind: 'columns', columns, canCheck }} rows={rows}
    selection={{ rowId: group.id === null ? activeId : GROUP_ROW + group.id, cutId: view.frameId, checkedIds: checked, editing: group.editing }}
    draftHash={view.docHash} playback={playback} headAction={<>{headAction}{gifSource && (range.tag || (gifSource.target.stageId && isMotionStage(gifSource.target.stageId)))
      && <MotionGifAction source={gifSource} />}</>} columnsEnd={columnsEnd} onCommand={command} onNote={onNote}
    naming={naming} rowMenu={onLayerMenu && { has: (id) => id.startsWith(GROUP_ROW) || view.layers.some((layer) => layer.id === id), open: onLayerMenu }} />
}

export function motionVersion(source: MotionGifSource, preview: MotionGifPreview, ms: number) {
  const columns = preview.frames.map(frame => ({ id: frame.id, label: `컷 ${frame.number}`, durationMs: frame.ms }))
  const spans = timelineSpans(columns)
  const selected = timelineFrameIndex(spans, ms)
  // Keep the exact time when comparing a split cut with its earlier, longer version.
  return { source, preview, columns, spans, ms, selected: selected < 0 ? spans.length - 1 : selected }
}

export type MotionVersion = ReturnType<typeof motionVersion>

export function MotionVersionTimeline({ version, onSelect, playing, onPlaying, onPlayFrame, clock }: {
  version: MotionVersion
  onSelect(index: number): void
  playing: boolean
  onPlaying(playing: boolean): void
  onPlayFrame(frameId: string | null): void
  clock: React.RefObject<number>
}): React.JSX.Element {
  const { columns, spans, selected, source, preview, ms } = version
  const [repeat, setRepeat] = useState(true)
  const endMs = spans.at(-1)!.endMs
  const playback = useTimelinePlayback({
    startMs: 0, endMs: spans.length > 1 ? endMs : 0, selectedMs: ms < endMs ? ms : spans[selected].startMs,
    playing, setPlaying: onPlaying, repeat, setRepeat
  })
  const playingId = playback.playing ? columns[timelineFrameIndex(spans, playback.sceneMs)]?.id ?? null : null
  useLayoutEffect(() => onPlayFrame(playingId), [onPlayFrame, playingId])
  useLayoutEffect(() => { clock.current = playback.sceneMs }, [clock, playback.sceneMs])
  const cells = useMemo(() => Object.fromEntries(preview.frames.map(frame => [frame.id, <img src={frame.picture} alt="" />])), [preview])
  const name = `${source.version}판`
  const control = <div className="wt-row-text"><div className="wt-row-label"><span className="wt-row-name">{name} · 보기 전용</span></div>
    <span className="wt-row-time" aria-label="시간">{timelineTimeText(playback.sceneMs)}</span>
  </div>
  return <WorkspaceTimeline axis={{ kind: 'columns', columns }} rows={[{ id: 'version', name, cells, control }]}
    selection={{ rowId: 'version', cutId: columns[selected].id }} playback={playback} headAction={<MotionGifAction source={source} />}
    onCommand={command => {
      if (command.type === 'selectCut' || command.type === 'selectCell') onSelect(columns.findIndex(({ id }) => id === command.cutId))
    }} />
}
