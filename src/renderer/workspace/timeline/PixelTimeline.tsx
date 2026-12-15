import { useEffect, useMemo, useRef, useState } from 'react'
import type { EditorAction, EditorView } from '../../../shared/editor'
import { drawFit, playRange } from '../../editor/Timeline'
import { WorkspaceTimeline } from './WorkspaceTimeline'
import { timelineFrameIndex, timelineSpans, useTimelinePlayback } from './playback'
import type { TimelineColumn, TimelineCommand, TimelineRow } from './types'

export function PixelTimeline({ view, activeId, checked, aiCuts, blockedCuts, act, onSelectCut, onSelectLayer, onChecked, canCheck,
  playing, onPlaying, onPlayFrame, tag }: {
  view: EditorView
  activeId: string | null
  checked: string[]
  aiCuts: string[] | null
  blockedCuts: ReadonlySet<string>
  act(action: EditorAction): void
  onSelectCut(cutId: string): void
  onSelectLayer(rowId: string): void
  onChecked(ids: string[]): void
  canCheck: boolean
  playing: boolean
  onPlaying(playing: boolean): void
  onPlayFrame(frameId: string | null): void
  tag: string | null
}): React.JSX.Element {
  const columns = useMemo<TimelineColumn[]>(() => view.frames.map((frame, index) => ({
    id: frame.id,
    label: view.timeline ? `컷 ${index + 1}` : '한 장',
    durationMs: view.timeline ? frame.durationMs : undefined,
    durationEdit: view.timeline ? { minMs: 1, maxMs: 60000 } : undefined,
    blocked: blockedCuts.has(frame.id),
    note: [aiCuts?.includes(frame.id) ? 'AI가 고치는 중' : '', ...frame.tags].filter(Boolean).join(' · ') || undefined
  })), [view, aiCuts, blockedCuts])
  const spans = useMemo(() => timelineSpans(columns), [columns])
  const range = useMemo(() => playRange(view, tag), [view, tag])
  const first = view.frames.findIndex(({ id }) => id === range.frames[0]?.id)
  const selected = view.frames.findIndex(({ id }) => id === view.frameId)
  const startMs = spans[first]?.startMs ?? 0
  const endMs = range.frames.length > 1 ? spans[first + range.frames.length - 1]?.endMs ?? 0 : startMs
  const [repeat, setRepeat] = useState<boolean | null>(null)
  const playback = useTimelinePlayback({
    startMs, endMs, selectedMs: spans[selected]?.startMs ?? startMs,
    playing, setPlaying: onPlaying, repeat: repeat ?? !range.once, setRepeat
  })
  const at = timelineFrameIndex(spans, playback.sceneMs)
  const playingId = playback.playing ? view.frames[at]?.id ?? null : null
  useEffect(() => onPlayFrame(playingId), [onPlayFrame, playingId])

  const rows = useMemo<TimelineRow[]>(() => [...view.layers].reverse().map((layer) => ({
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    note: layer.kind === 'reference' ? '참고' : undefined,
    cells: layer.cells.some(Boolean) ? {
      [view.frameId]: <Thumbnail view={view} cells={layer.cells} />
    } : undefined
  })), [view])

  const command = (action: TimelineCommand): void => {
    switch (action.type) {
      case 'selectRow': return onSelectLayer(action.rowId)
      case 'selectCut': return onSelectCut(action.cutId)
      case 'selectCell':
        onSelectLayer(action.rowId)
        return onSelectCut(action.cutId)
      case 'setRowVisible': return act({ type: 'setLayerVisible', layerId: action.rowId, visible: action.visible })
      case 'checkCut': return onChecked(view.frames.map(({ id }) => id).filter((id) => id === action.cutId ? action.checked : checked.includes(id)))
      case 'setCutDuration': return act({ type: 'setDuration', frameId: action.cutId, ms: action.durationMs, expectedHash: action.expectedHash })
      case 'setInterval': return
    }
  }
  return <WorkspaceTimeline axis={{ kind: 'columns', columns, canCheck }} rows={rows}
    selection={{ rowId: activeId, cutId: view.frameId, checkedIds: checked }}
    draftHash={view.docHash} playback={playback} onCommand={command} />
}

function Thumbnail({ view, cells }: { view: EditorView; cells: (string | null)[] }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => drawFit(ref.current, view, cells, 42, 30), [view, cells])
  return <canvas ref={ref} aria-hidden="true" />
}
