import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cleanCellSpans } from '../../../shared/runs'
import { wordJosa } from '../../../shared/korean'
import { OpacityControl } from '../../common/OpacityControl'
import { useDiffCells } from '../../common/images'
import { CANVAS_BACKGROUNDS, setCanvasBackground, useCanvasBackground, type CanvasBackground } from '../../editor/canvasDisplay'
import { usePopClose } from '../usePopClose'
import { PicturePair, Single, type CompareMode, type Mark } from '../Picture'
import type { RunView } from '../../../shared/runs'
import type { TodoFocus } from '../../../shared/characterTodos'
import type { CellPoint, StageGraph, StageTarget, StageView } from '../../../shared/stages'
import { ChecksCard, ZoomCard } from '../Cards'
import { CheckSettingsMenu, useCheckSettings } from '../CheckSettings'
import { stageTraits } from '../stageModel'
import { useSendOnce } from '../useSendOnce'
import { useStageChecks } from '../useStageChecks'

/**
 * 비교 on the task screens (계획 3.1 「공통 비교와 검사」). Pressing the mode that is on turns the comparison off, and
 * 「바뀐 칸만」 with it; the row keeps its order (배경, 비교, 바뀐 칸만, 더 보기, 투명도) and its places.
 */
export interface TaskCompare {
  mode: CompareMode | null
  setMode?: (mode: CompareMode | null) => void
  pick: (mode: CompareMode) => void
  diff: boolean
  toggleDiff: () => void
  opacity: number
  setOpacity: (value: number) => void
  backdrop: CanvasBackground
}

export function useTaskCompare(start: CompareMode | null = 'wipe'): TaskCompare {
  const [mode, setMode] = useState<CompareMode | null>(start)
  const [diff, setDiff] = useState(true)
  const [opacity, setOpacity] = useState(60)
  const backdrop = useCanvasBackground()
  return {
    mode, setMode, pick: (next) => setMode((now) => nextCompareMode(now, next)),
    diff: diff && mode !== null, toggleDiff: () => setDiff((on) => !on),
    opacity, setOpacity, backdrop
  }
}

/** Pressing the mode that is on turns the comparison off; another mode replaces it. */
export function nextCompareMode(now: CompareMode | null, pressed: CompareMode): CompareMode | null {
  return now === pressed ? null : pressed
}

/** Where each picture sits in the comparison, said on its tag and in the line under the row. */
export function compareSides(mode: CompareMode | null): [string, string] {
  if (mode === 'overlay') return ['아래', '위']
  return ['왼쪽', '오른쪽']
}

/** The line under the row: what is compared with what, and how many cells differ (null while counting). */
export function compareLine(mode: CompareMode | null, before: string, after: string, diffCount: number | null): string {
  if (mode === null) return `비교가 꺼져 있습니다. ${after}만 보입니다. 「바뀐 칸만」도 함께 꺼집니다.`
  const pair = `비교: ${before} ↔ ${after}${diffCount === null ? '' : ` · 다른 칸 ${diffCount.toLocaleString()}개`} · `
  if (mode === 'wipe') return `${pair}가운데 선을 끌어 봅니다. 켠 방식을 다시 누르면 비교가 꺼집니다.`
  if (mode === 'overlay') return `${pair}${after}${wordJosa(after, '을', '를')} 위에 겹쳤습니다. 줄 끝의 투명도 막대로 조절합니다.`
  return `${pair}${mode === '1x' ? '1배로 ' : ''}나란히 봅니다. 켠 방식을 다시 누르면 비교가 꺼집니다.`
}

const SIDE_BY_SIDE_LABELS = { split: '나란히', '1x': '1배 나란히' } as const

export function taskCompareLine(mode: CompareMode | null, before: string, after: string, diffCount: number | null): string {
  if (mode === null) return `${after} · 비교 끔`
  const label = mode === 'split' || mode === '1x' ? `${SIDE_BY_SIDE_LABELS[mode]} · ` : ''
  return `${label}비교: ${before} ↔ ${after}${diffCount === null ? '' : ` · 다른 픽셀 ${diffCount.toLocaleString()}개`}`
}

export function CompareBackground({ value }: { value: CanvasBackground }): React.JSX.Element {
  return (
    <div className="seg" role="group" aria-label="배경">
      {(Object.keys(CANVAS_BACKGROUNDS) as CanvasBackground[]).map((background) => (
        <button key={background} type="button" aria-pressed={value === background}
          onClick={() => setCanvasBackground(background)}>{CANVAS_BACKGROUNDS[background]}</button>
      ))}
    </div>
  )
}

/** The toolbar keeps each control in place when the comparison is off or a picture is missing. */
export function TaskCompareBar({ compare, missing, pixel = true, showBackground = true, showModes = true, showDiff = true, line, diffLabel }: {
  compare: TaskCompare
  missing: string | null
  pixel?: boolean
  showBackground?: boolean
  showModes?: boolean
  line?: string | null
  showDiff?: boolean
  diffLabel?: string
}): React.JSX.Element {
  const { pick, toggleDiff, opacity, setOpacity, backdrop } = compare
  const available = missing === null
  const mode = available ? compare.mode : null
  const sideBySide = mode === 'split' || mode === '1x' ? mode : null
  const diff = available && compare.diff
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDetailsElement>(null)
  const close = useCallback(() => setOpen(false), [])
  usePopClose(open, menu, close)
  return (
    <>
      <div className="task-compare" role="group" aria-label="비교">
        {showBackground ? <>
          <span className="hint task-compare-now">배경 · <span className="strong">{CANVAS_BACKGROUNDS[backdrop]}</span></span>
          <CompareBackground value={backdrop} />
        </> : null}
        {showModes && <>
          <span className="hint">비교</span>
          <div className="seg" role="group" aria-label="비교 방식">
            <button type="button" aria-pressed={mode === 'wipe'} disabled={!available} onClick={() => pick('wipe')}>밀어 보기 · {mode === 'wipe' ? '켬' : '끔'}</button>
            <button type="button" aria-pressed={mode === 'overlay'} disabled={!available} onClick={() => pick('overlay')}>겹쳐 보기 · {mode === 'overlay' ? '켬' : '끔'}</button>
          </div>
        </>}
        {showDiff && <div className="seg">
          <button type="button" aria-pressed={diff} disabled={mode === null} onClick={toggleDiff}>
            {diffLabel ?? '바뀐 칸만'}<span aria-hidden={diffLabel === undefined}> · {diff ? '켬' : '끔'}</span>
          </button>
        </div>}
        <details className="compare-more" ref={menu} open={available && open} onToggle={(e) => setOpen(available && e.currentTarget.open)}>
          <summary className={sideBySide ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
            aria-disabled={!available} onClick={(e) => { if (!available) e.preventDefault() }}>{sideBySide ? SIDE_BY_SIDE_LABELS[sideBySide] : '더 보기'}</summary>
          <div className="stage-list-pop" role="group" aria-label="나란히 보기 방식">
            {(['split', '1x'] as const).filter((id) => pixel || id === 'split').map((id) =>
              <button key={id} type="button" aria-pressed={mode === id} onClick={() => pick(id)}>{SIDE_BY_SIDE_LABELS[id]}<span className="task-compare-selected" aria-hidden="true"> · 선택</span></button>)}
          </div>
        </details>
        <OpacityControl label="투명도" visible={mode === 'overlay'} value={opacity} onChange={setOpacity} />
      </div>
      {line ? <p className="hint task-compare-line">{line}</p> : missing ? <p className="hint">{missing}</p> : null}
    </>
  )
}

/** The cells that differ between the two pictures (null while counting, or when their sizes differ). */
export const useTaskDiff = useDiffCells

/**
 * The picture of a task with its comparison: `after` is what the task will confirm, `before` what it is compared with.
 * Off (or nothing to compare), only `after` shows. `diff` (useTaskDiff) is marked while 「바뀐 칸만」 is on.
 */
export function TaskPicture({ compare, before, after, beforeName, afterName, diff, marks = [] }: {
  compare: TaskCompare
  before: string | null
  after: string | null
  beforeName: string
  afterName: string
  diff: CellPoint[] | null
  marks?: Mark[]
}): React.JSX.Element {
  const { mode, opacity, backdrop } = compare
  const spans = useMemo(() => (diff && compare.diff ? cleanCellSpans(diff) : []), [diff, compare.diff])
  if (mode === null || !before) return <Single src={after} label={afterName} marks={marks} backdrop={backdrop} paint={null} />
  const [left, right] = compareSides(mode)
  const changes: Mark | undefined = spans.length ? { key: 'changed-cells', cell: { x: 0, y: 0 }, label: null, strong: true, spans, outline: true } : undefined
  return <PicturePair mode={mode} opacity={opacity} before={before} after={after} beforeLabel={`${left} · ${beforeName}`} afterLabel={`${right} · ${afterName}`}
    marks={marks} changes={changes} marksAboveCompare={!!changes} backdrop={backdrop} />
}

/**
 * 검사 under a task's picture: the stage's check rows (막음, 알림, 꺼 둔 검사, 다시 검사), 검사 설정, and 「고른 곳 확대」 in a
 * fixed place. A check measured on the whole picture clears the box and says so. The marks go on the task's picture.
 */
export function useTaskChecks({ root, stage, graph, runs, setMessage, onSettingsSaved, todoFocus, title }: {
  root: string
  stage: StageView
  graph: StageGraph
  runs: RunView[]
  setMessage: (text: string | null) => void
  onSettingsSaved: () => void
  /** A 할 일 row opened for this stage: its check is picked, and 「다시 검사」 runs once the check can run. */
  todoFocus?: TodoFocus
  /** The card's title when it is not plain 「검사」 (W74 wfix 12: 「픽셀 검사」 on 픽셀 손질). */
  title?: string
}) {
  const target: StageTarget = { root, assetId: stage.assetId, stageId: stage.def.id }
  const [busy, setBusy] = useState(false)
  const once = useSendOnce(setBusy)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const settings = useCheckSettings(target, revision)
  const checks = useStageChecks({
    stage, traits: stageTraits(graph, stage.def), firstRun: false, sameAsLatest: !!stage.draft?.matchesLatest, runs, target, busy, once, setMessage,
    overlaps: [], cleanup: []
  })
  const recheckWanted = useRef(false)
  useEffect(() => {
    if (todoFocus?.kind !== 'check') return
    if (todoFocus.recheck) recheckWanted.current = true
    if (todoFocus.checkKey) checks.select(todoFocus.checkKey)
  }, [todoFocus])
  const recheckReady = checks.recheck?.why === null
  useEffect(() => {
    if (!recheckWanted.current || !recheckReady) return
    recheckWanted.current = false
    void checks.runCheck()
  }, [recheckReady, todoFocus])
  const zoom = <ZoomCard src={checks.preview ?? stage.draft?.preview ?? stage.versions.at(-1)?.preview ?? null}
    title={checks.zoom.title} text={checks.zoom.text} cell={checks.zoom.cell} emptyWithoutCell />
  const node = (
    <div className="task-checks">
      <ChecksCard stage={stage} title={title} selected={checks.selected} recheck={checks.recheck} inTodo={false} onSettings={() => setSettingsOpen(true)}
        onSelect={(key) => checks.select(checks.selected === key ? null : key)} />
      {zoom}
      <CheckSettingsMenu target={target} settings={settings} open={settingsOpen} onOpen={setSettingsOpen} outline={graph.outline !== undefined}
        onSaved={() => { setRevision((n) => n + 1); onSettingsSaved() }} setMessage={setMessage} />
    </div>
  )
  return { report: stage.checks, recheck: checks.recheck, select: checks.select, selected: checks.selected, zoom: checks.chosen && zoom, marks: checks.marks, node, recheckReady, runCheck: () => void checks.runCheck() }
}
