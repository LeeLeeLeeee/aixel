import { useEffect, useRef, useState } from 'react'
import type { EditorAction, EditorDrawnCut, EditorFrame, EditorTag, EditorView } from '../../shared/editor'
import { drawnCutWords } from '../../shared/motions'
import { chipLines } from './drawnCuts'
import { cellsCanvas } from './paint'

/**
 * The cut strip under the canvas (plan 6-1, design 3-2): a playing 1× picture, one box per cut with its time,
 * the motions over the cuts, and what can be done to the cut being edited. It shows only when the document has
 * more than one cut or the stage is a motion (6-1 「지금 하는 일에 필요한 것만」).
 */

const THUMB_W = 64
const THUMB_H = 52
/** M15c: dragging a cut's right end by one pixel changes its time by this much, before the 10ms step. */
const DRAG_MS_PER_PX = 5

function drawFit(canvas: HTMLCanvasElement | null, view: EditorView, cells: (string | null)[], boxW: number, boxH: number): void {
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return
  const scale = Math.min(boxW / view.width, boxH / view.height)
  const fit = scale >= 1 ? Math.floor(scale) : scale
  const w = Math.max(1, Math.round(view.width * fit))
  const h = Math.max(1, Math.round(view.height * fit))
  canvas.width = w
  canvas.height = h
  ctx.imageSmoothingEnabled = false
  ctx.clearRect(0, 0, w, h)
  ctx.drawImage(cellsCanvas(view.width, view.height, cells), 0, 0, w, h)
}

/** The motions holding the cut being edited. */
export function tagsAt(view: EditorView): EditorTag[] {
  return view.tags.filter((t) => t.fromIndex <= index(view) && index(view) <= t.toIndex)
}

/**
 * The cuts a play goes through: the chosen motion if it holds the cut being edited, else the first that does,
 * else every cut. A motion played once stops after its last cut, as the game plays it.
 */
export function playRange(view: EditorView, chosen: string | null = null): { frames: EditorFrame[]; label: string; once: boolean } {
  const holding = tagsAt(view)
  const tag = holding.find((t) => t.name === chosen) ?? holding[0]
  if (!tag) return { frames: view.frames, label: `컷 ${view.frames.length}개`, once: false }
  return { frames: view.frames.slice(tag.fromIndex, tag.toIndex + 1), label: `${tag.name} · ${tag.toIndex - tag.fromIndex + 1}컷`, once: tag.repeat !== 0 }
}

/** Motions whose cuts overlap share one bar, each name its own button, so none hides another. */
function tagGroups(tags: EditorTag[]): { fromIndex: number; toIndex: number; tags: EditorTag[] }[] {
  const groups: { fromIndex: number; toIndex: number; tags: EditorTag[] }[] = []
  for (const tag of [...tags].sort((a, b) => a.fromIndex - b.fromIndex)) {
    const last = groups[groups.length - 1]
    if (last && tag.fromIndex <= last.toIndex) {
      last.toIndex = Math.max(last.toIndex, tag.toIndex)
      last.tags.push(tag)
      continue
    }
    groups.push({ fromIndex: tag.fromIndex, toIndex: tag.toIndex, tags: [tag] })
  }
  return groups
}

export function index(view: EditorView): number {
  return Math.max(0, view.frames.findIndex((f) => f.id === view.frameId))
}

interface Props {
  view: EditorView
  checked: string[]
  onChecked: (ids: string[]) => void
  act: (action: EditorAction) => void
  onNote: (text: string, refused: boolean) => void
  /** Sends the checked cuts to 「정한 컷만 다시」; null where this screen cannot (the motion stage screen can). */
  onRedoCuts: ((frameIds: string[]) => void) | null
  /** Cuts an AI run is changing now (정한 컷만 다시), or null. */
  aiCuts: string[] | null
}

export function Timeline({ view, checked, onChecked, act, onNote, onRedoCuts, aiCuts }: Props): React.JSX.Element {
  const [playing, setPlaying] = useState(false)
  const [at, setAt] = useState(0)
  const [light, setLight] = useState(false)
  const [tagEdit, setTagEdit] = useState<{ name: string | null; draft: TagDraft } | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const previewRef = useRef<HTMLCanvasElement>(null)
  const range = playRange(view, chosen)
  const holding = tagsAt(view)
  const current = index(view)
  const cut = view.frames[current]
  const drawnCut = view.drawn?.cuts[cut.id] ?? null
  const loopMs = range.frames.reduce((sum, f) => sum + f.durationMs, 0)
  const shown = playing ? (range.frames[at % range.frames.length] ?? cut) : cut

  useEffect(() => {
    if (!playing || range.frames.length === 0) return
    const frame = range.frames[at % range.frames.length]
    const last = at % range.frames.length === range.frames.length - 1
    const timer = setTimeout(() => (last && range.once ? setPlaying(false) : setAt((n) => (n + 1) % range.frames.length)), frame.durationMs)
    return () => clearTimeout(timer)
  }, [playing, at, range.frames, range.once])

  useEffect(() => drawFit(previewRef.current, view, shown.cells, 72, 64), [view, shown])

  const select = (id: string): void => act({ type: 'selectFrame', frameId: id })
  const toggle = (id: string): void => onChecked(checked.includes(id) ? checked.filter((c) => c !== id) : view.frames.map((f) => f.id).filter((f) => f === id || checked.includes(f)))
  const numbers = (ids: string[]): string => ids.map((id) => view.frames.findIndex((f) => f.id === id) + 1).join(', ')
  const redoWhy = !onRedoCuts ? '고른 컷만 다시 요청은 동작, 자세, 프레임 단계에서 합니다' : checked.length === 0 ? '컷 오른쪽 위 네모로 고르세요'
    : view.firstCutWhy && checked.includes(view.frames[0]?.id) ? view.firstCutWhy : null
  const structureWhy = view.rig?.structureWhy ?? view.cutsWhy ?? null
  const deleteWhy = structureWhy ?? (view.frames.length === 1 ? '마지막 한 컷은 지울 수 없습니다' : null)
  const moveWhy = structureWhy ?? (view.frames.length === 1 ? '컷이 하나라 옮길 수 없습니다' : current === 0 ? '첫 컷이라 앞으로 옮길 수 없습니다' : current === view.frames.length - 1 ? '끝 컷이라 뒤로 옮길 수 없습니다' : null)
  /**
   * W70b 28번: the reasons go with their buttons. The five cut-count and cut-order buttons share one line (one reason
   * when the motion's plan holds them all); 이 컷 되돌리기 has its own beside it.
   */
  const structureLine = structureWhy ? `복제·삭제·옮기기·빈 컷 추가 · ${structureWhy}`
    : [deleteWhy, moveWhy].filter((w): w is string => w !== null).join(' · ')
  const picked = checked.length > 0 && onRedoCuts ? `${checked.length}컷 고름 · ${numbers(checked)}` : ''
  const redoLine = `${[picked, redoWhy, view.tagsWhy].filter(Boolean).join(' · ')}${aiCuts ? ` · AI가 고치는 컷 ${numbers(aiCuts)}, 그 실행은 다른 컷을 못 고침` : ''}`

  const openTag = (tag: EditorTag | null): void => {
    if (tag) return setTagEdit({ name: tag.name, draft: { name: tag.name, from: tag.from, to: tag.to, loop: tag.repeat === 0 } })
    const ids = checked.length > 0 ? checked : [view.frameId]
    const order = ids.map((id) => view.frames.findIndex((f) => f.id === id)).sort((a, b) => a - b)
    setTagEdit({ name: null, draft: { name: '', from: view.frames[order[0]].id, to: view.frames[order[order.length - 1]].id, loop: true } })
  }

  return (
    <div className="ed-timeline">
      <div className="ed-tl-play">
        <span className="ed-tl-preview" style={{ background: light ? '#e5e5e5' : '#0b0f15' }}>
          <canvas ref={previewRef} aria-label={`1배 미리보기 · 컷 ${view.frames.findIndex((f) => f.id === shown.id) + 1}`} />
        </span>
        <button type="button" className="ed-tl-bg" aria-pressed={light} onClick={() => setLight(!light)}>
          {light ? '배경 밝음' : '배경 어두움'}
        </button>
      </div>
      <div className="ed-tl-nav">
        {holding.length > 1 ? (
          <select className="ed-tl-title ed-tl-pick" aria-label="재생할 구간" value={holding.find((t) => t.name === chosen)?.name ?? holding[0].name} onChange={(e) => setChosen(e.target.value)}>
            {holding.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name} · {t.toIndex - t.fromIndex + 1}컷 · 1배
              </option>
            ))}
          </select>
        ) : (
          <strong className="ed-tl-title">{range.label} · 1배</strong>
        )}
        <div className="ed-tl-buttons">
          <button
            type="button"
            className="ed-tl-playbtn"
            aria-pressed={playing}
            onClick={() => {
              setAt(Math.max(0, range.frames.findIndex((f) => f.id === view.frameId)))
              setPlaying(!playing)
            }}
          >
            {/* W70b 29번: this plays the small 1× picture; the bottom bar's 재생 plays the big one. */}
            {playing ? '1배 멈춤' : '1배 재생'}
          </button>
        </div>
        <span className="dim-text">한 바퀴 {loopMs}ms</span>
      </div>
      <div className="ed-tl-strip">
        <div className="ed-tl-tags">
          {tagGroups(view.tags).map((group) => (
            <div key={group.tags[0].name} className="ed-tl-tagrow" style={{ left: group.fromIndex * (THUMB_W + 4), width: (group.toIndex - group.fromIndex + 1) * (THUMB_W + 4) - 4 }}>
              {group.tags.map((tag) => (
                <button
                  key={tag.name}
                  type="button"
                  className="ed-tl-tag"
                  title={`${tag.name} · 컷 ${tag.fromIndex + 1}–${tag.toIndex + 1} · 누르면 이 구간의 이름, 범위, 반복을 고칩니다`}
                  onClick={() => {
                    setChosen(tag.name)
                    openTag(tag)
                  }}
                >
                  {group.tags.length > 1 ? `${tag.name} ${tag.fromIndex + 1}–${tag.toIndex + 1}` : tag.name} · {tag.repeat === 0 ? '반복' : '한 번'}
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="ed-tl-cuts">
          {view.frames.map((frame, i) => (
            <Cut
              key={frame.id}
              view={view}
              frame={frame}
              n={i + 1}
              editing={frame.id === view.frameId}
              checked={checked.includes(frame.id)}
              ai={aiCuts?.includes(frame.id) ?? false}
              drawn={view.drawn?.cuts[frame.id] ?? null}
              onSelect={() => select(frame.id)}
              onCheck={() => toggle(frame.id)}
              onDuration={(ms) => {
                if (!Number.isInteger(ms) || ms < 1 || ms > 60000) return onNote('컷 시간은 1–60000ms 정수로 적어 주세요', true)
                if (ms !== frame.durationMs) act({ type: 'setDuration', frameId: frame.id, ms })
              }}
              onNote={(text) => onNote(text, false)}
            />
          ))}
        </div>
      </div>
      <div className="ed-tl-cut">
        <div className="ed-tl-cut-head">
          <strong className="ed-tl-cut-title">편집 중인 컷 · {current + 1}{cut.rigOrderChanged ? ' · 순서 바꿈' : ''}</strong>
          {view.drawn ? <span className="ed-tl-chipline" title={drawnCut ? drawnCutWords(drawnCut) : undefined}>{drawnCut ? drawnCutWords(drawnCut) : ''}</span> : null}
        </div>
        <div className="ed-tl-actions">
          <button type="button" className="btn btn-sm" disabled={structureWhy !== null} title={structureWhy ?? undefined} onClick={() => act({ type: 'duplicateFrame', frameId: view.frameId })}>
            복제
          </button>
          <button type="button" className="btn btn-sm" disabled={deleteWhy !== null} title={deleteWhy ?? undefined} onClick={() => act({ type: 'deleteFrame', frameId: view.frameId })}>
            삭제
          </button>
          <button type="button" className="btn btn-sm" disabled={structureWhy !== null || current === 0} title={structureWhy ?? (current === 0 ? '첫 컷입니다' : undefined)} onClick={() => act({ type: 'moveFrame', frameId: view.frameId, toIndex: current - 1 })}>
            ← 앞으로
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={structureWhy !== null || current === view.frames.length - 1}
            title={structureWhy ?? (current === view.frames.length - 1 ? '끝 컷입니다' : undefined)}
            onClick={() => act({ type: 'moveFrame', frameId: view.frameId, toIndex: current + 1 })}
          >
            뒤로 →
          </button>
          <button type="button" className="btn btn-sm" disabled={structureWhy !== null} title={structureWhy ?? undefined} onClick={() => act({ type: 'addFrame', after: view.frameId })}>
            빈 컷 추가
          </button>
        </div>
        <span className="dim-text ed-tl-why" title={structureLine}>
          {structureLine}
        </span>
        <div className="ed-tl-actions ed-tl-restore">
          <button type="button" className="btn btn-sm" disabled={view.restoreWhy !== null} title={view.restoreWhy ?? (view.drawn ? '확정한 판대로(그 판에 그린 그림이 없으면 마지막으로 받은 그림대로) 이 컷의 그림과 자세를 되돌립니다' : '확정한 판대로(확정 전이면 지은 그대로) 이 컷만 되돌립니다')} onClick={() => act({ type: 'restoreFrame', frameId: view.frameId })}>
            이 컷 되돌리기
          </button>
          <span className="dim-text ed-tl-why" title={view.restoreWhy ?? ''}>
            {view.restoreWhy ?? ''}
          </span>
        </div>
        <div className="ed-tl-actions">
          <button type="button" className="btn btn-sm" disabled={redoWhy !== null} onClick={() => onRedoCuts?.(checked)}>
            고른 컷만 다시 요청
          </button>
          <button type="button" className="btn btn-sm" disabled={!!view.tagsWhy} title={view.tagsWhy ?? '고른 컷(없으면 편집 중인 컷)에 구간 이름을 붙입니다'} onClick={() => openTag(null)}>
            컷 구간 이름 붙이기
          </button>
        </div>
        <span className="dim-text ed-tl-why" title={redoLine}>
          {redoLine}
        </span>
      </div>
      {tagEdit ? (
        <TagEditor
          view={view}
          editing={tagEdit.name}
          initial={tagEdit.draft}
          onClose={() => setTagEdit(null)}
          onSave={(draft) => {
            const next = { name: draft.name, from: draft.from, to: draft.to, repeat: draft.loop ? 0 : 1 }
            act(tagEdit.name === null ? { type: 'addTag', ...next } : { type: 'editTag', name: tagEdit.name, next })
            setTagEdit(null)
          }}
          onDelete={() => {
            if (tagEdit.name !== null) act({ type: 'deleteTag', name: tagEdit.name })
            setTagEdit(null)
          }}
        />
      ) : null}
    </div>
  )
}

function Cut(props: {
  view: EditorView
  frame: EditorFrame
  n: number
  editing: boolean
  checked: boolean
  ai: boolean
  /** W71: the cut's state on a drawn motion (바탕 상태 and marks), or null. */
  drawn: EditorDrawnCut | null
  onSelect: () => void
  onCheck: () => void
  onDuration: (ms: number) => void
  onNote: (text: string) => void
}): React.JSX.Element {
  const { view, frame, n, editing } = props
  const ref = useRef<HTMLCanvasElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [text, setText] = useState(String(frame.durationMs))
  // M15c: the time is set by dragging the cut's right end (10ms steps, one undo per drag); typing waits behind a click.
  const [typing, setTyping] = useState(false)
  const [drag, setDrag] = useState<{ x: number; ms: number; now: number } | null>(null)
  const shownMs = drag?.now ?? frame.durationMs
  // Only the drag moves the time, in 10ms steps: back at the start it is the time it was (137ms stays 137ms), and at a
  // limit it stops without going the other way (a 7ms cut dragged left stays 7ms). M15c 리뷰 4.
  const stepBy = (from: number, delta: number): number => {
    const want = from + delta
    const ms = Math.max(Math.min(10, from), Math.min(Math.max(60000, from), want))
    if (ms !== want) props.onNote('끌어서 바꾸는 컷 시간은 10–60000ms에서 멈춥니다')
    return ms
  }
  const dragTo = (from: number, dx: number): number => stepBy(from, Math.round(dx * DRAG_MS_PER_PX / 10) * 10)
  /** Set by Escape before the box loses focus, so the blur that follows saves nothing. */
  const cancelled = useRef(false)
  useEffect(() => {
    if (editing) box.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [editing])
  useEffect(() => drawFit(ref.current, view, frame.cells, THUMB_W - 8, THUMB_H - 6), [view, frame.cells])
  useEffect(() => setText(String(frame.durationMs)), [frame.durationMs])
  const done = (): void => {
    if (cancelled.current) {
      cancelled.current = false
      setTyping(false)
      return setText(String(frame.durationMs))
    }
    const ms = Number(text.trim())
    setTyping(false)
    if (String(ms) === String(frame.durationMs)) return
    props.onDuration(ms)
    setText(String(frame.durationMs))
  }
  return (
    <div className="ed-tl-cutbox" ref={box}>
      <button
        type="button"
        className="ed-tl-thumb"
        aria-pressed={editing}
        aria-label={`컷 ${n}${editing ? ' · 편집 중' : ''}${frame.rigOrderChanged ? ' · 순서 바꿈' : ''}${props.ai ? ' · AI가 고치는 중' : ''}${props.drawn ? ` · ${drawnCutWords(props.drawn)}` : ''}`}
        style={{ background: editing ? '#404040' : '#171717' }}
        onClick={props.onSelect}
      >
        <span className="ed-tl-n" style={{ color: editing ? '#ffffff' : '#a3a3a3' }}>
          {n}
          {frame.rigOrderChanged ? ' · 순서 바꿈' : ''}
          {props.ai ? ' AI' : ''}
        </span>
        <canvas ref={ref} />
      </button>
      <input type="checkbox" className="ed-tl-check" aria-label={`컷 ${n} 고르기`} checked={props.checked} onChange={props.onCheck} />
      {props.drawn ? (
        // W71 4-2: a fixed box of up to three lines, so the words changing never moves the cuts or the buttons.
        <span className={`ed-tl-chip ed-tl-chip-${props.drawn.state}`} title={drawnCutWords(props.drawn)}>
          {chipLines(props.drawn).map((line) => <span key={line}>{line}</span>)}
        </span>
      ) : null}
      <span
        role="slider"
        tabIndex={0}
        className="ed-tl-end"
        aria-label={`컷 ${n} 시간 끌기`}
        aria-valuemin={10}
        aria-valuemax={60000}
        aria-valuenow={shownMs}
        aria-valuetext={`${shownMs}ms`}
        title="끌어서 컷 시간 늘이기·줄이기 (10ms 단위)"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          setDrag({ x: e.clientX, ms: frame.durationMs, now: frame.durationMs })
        }}
        onPointerMove={(e) => { if (drag) setDrag({ ...drag, now: dragTo(drag.ms, e.clientX - drag.x) }) }}
        onPointerUp={() => {
          if (drag && drag.now !== frame.durationMs) props.onDuration(drag.now)
          setDrag(null)
        }}
        onPointerCancel={() => setDrag(null)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
          e.preventDefault()
          const ms = stepBy(frame.durationMs, e.key === 'ArrowRight' ? 10 : -10)
          if (ms !== frame.durationMs) props.onDuration(ms)
        }}
      />
      <label className="ed-tl-ms">
        {typing ? (
          <input
            aria-label={`컷 ${n} 시간(ms)`}
            value={text}
            inputMode="numeric"
            autoFocus
            onChange={(e) => setText(e.target.value)}
            onBlur={done}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                cancelled.current = true
                e.currentTarget.blur()
              }
            }}
          />
        ) : (
          <button type="button" className="ed-tl-ms-btn" aria-label={`컷 ${n} 시간 직접 적기`} title="눌러서 직접 적기" onClick={() => setTyping(true)}>{shownMs}</button>
        )}
        <span>ms</span>
      </label>
    </div>
  )
}

interface TagDraft {
  name: string
  from: string
  to: string
  loop: boolean
}

function TagEditor(props: { view: EditorView; editing: string | null; initial: TagDraft; onClose: () => void; onSave: (draft: TagDraft) => void; onDelete: () => void }): React.JSX.Element {
  const { view } = props
  const [draft, setDraft] = useState(props.initial)
  const fromAt = view.frames.findIndex((f) => f.id === draft.from)
  const toAt = view.frames.findIndex((f) => f.id === draft.to)
  const why = !draft.name.trim() ? '구간 이름을 적어 주세요' : fromAt > toAt ? '첫 컷이 끝 컷보다 뒤에 있습니다' : null
  const options = view.frames.map((f, i) => (
    <option key={f.id} value={f.id}>
      컷 {i + 1}
    </option>
  ))
  return (
    <div className="ed-tl-tagedit" role="dialog" aria-label={props.editing ? `구간 「${props.editing}」` : '새 구간'}>
      <strong>{props.editing ? `구간 「${props.editing}」` : '새 구간'}</strong>
      <label>
        이름
        <input value={draft.name} placeholder="걷기" autoFocus onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </label>
      <label>
        첫 컷
        <select value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })}>
          {options}
        </select>
      </label>
      <label>
        끝 컷
        <select value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })}>
          {options}
        </select>
      </label>
      <div className="ed-seg" role="group" aria-label="반복">
        {[true, false].map((loop) => (
          <button key={String(loop)} type="button" aria-pressed={draft.loop === loop} style={{ background: draft.loop === loop ? '#404040' : 'transparent', color: draft.loop === loop ? '#ffffff' : '#a3a3a3' }} onClick={() => setDraft({ ...draft, loop })}>
            {loop ? '끝없이 반복' : '한 번'}
          </button>
        ))}
      </div>
      <button type="button" className="btn btn-sm" disabled={why !== null} onClick={() => props.onSave(draft)}>
        {props.editing ? '저장' : '만들기'}
      </button>
      {props.editing ? (
        <button type="button" className="btn btn-sm" onClick={props.onDelete}>
          구간 지우기
        </button>
      ) : null}
      <button type="button" className="btn btn-sm" onClick={props.onClose}>
        닫기
      </button>
      <span className="dim-text ed-tl-tagwhy">{why ? `${why} · ` : ''}게임이 이 이름으로 재생할 컷 범위를 정합니다. 새 동작(걷기, 뛰기)은 동작 화면에서 만듭니다.</span>
    </div>
  )
}
