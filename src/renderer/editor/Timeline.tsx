import { useEffect, useRef, useState } from 'react'
import type { EditorAction, EditorFrame, EditorTag, EditorView } from '../../shared/editor'
import { cellsCanvas } from './paint'

/**
 * The cut strip under the canvas (plan 6-1, design 3-2): a playing 1× picture, one box per cut with its time,
 * the motions over the cuts, and what can be done to the cut being edited. It shows only when the document has
 * more than one cut or the stage is a motion (6-1 「지금 하는 일에 필요한 것만」).
 */

const THUMB_W = 64
const THUMB_H = 52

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

/** The cuts a play goes through: the first motion holding the cut being edited, else every cut. */
export function playRange(view: EditorView): { frames: EditorFrame[]; label: string } {
  const tag = view.tags.find((t) => t.fromIndex <= index(view) && index(view) <= t.toIndex)
  if (!tag) return { frames: view.frames, label: `컷 ${view.frames.length}개` }
  return { frames: view.frames.slice(tag.fromIndex, tag.toIndex + 1), label: `${tag.name} · ${tag.toIndex - tag.fromIndex + 1}컷` }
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
  const previewRef = useRef<HTMLCanvasElement>(null)
  const range = playRange(view)
  const current = index(view)
  const cut = view.frames[current]
  const loopMs = range.frames.reduce((sum, f) => sum + f.durationMs, 0)
  const shown = playing ? (range.frames[at % range.frames.length] ?? cut) : cut

  useEffect(() => {
    if (!playing || range.frames.length === 0) return
    const frame = range.frames[at % range.frames.length]
    const timer = setTimeout(() => setAt((n) => (n + 1) % range.frames.length), frame.durationMs)
    return () => clearTimeout(timer)
  }, [playing, at, range.frames])

  useEffect(() => drawFit(previewRef.current, view, shown.cells, 72, 64), [view, shown])

  const select = (id: string): void => act({ type: 'selectFrame', frameId: id })
  const step = (delta: number): void => {
    setPlaying(false)
    const next = view.frames[(current + delta + view.frames.length) % view.frames.length]
    if (next) select(next.id)
  }
  const toggle = (id: string): void => onChecked(checked.includes(id) ? checked.filter((c) => c !== id) : view.frames.map((f) => f.id).filter((f) => f === id || checked.includes(f)))
  const numbers = (ids: string[]): string => ids.map((id) => view.frames.findIndex((f) => f.id === id) + 1).join(', ')
  const redoWhy = !onRedoCuts ? '고른 컷만 다시 요청은 동작 단계에서 합니다' : checked.length === 0 ? '컷 오른쪽 위 네모로 고르세요' : null
  const deleteWhy = view.frames.length === 1 ? '마지막 한 컷은 지울 수 없습니다' : null
  const offWhy = [
    view.restoreWhy ? `되돌리기 꺼짐: ${view.restoreWhy}` : null,
    deleteWhy ? `삭제 꺼짐: ${deleteWhy}` : null,
    current === 0 ? '앞으로 꺼짐: 첫 컷' : null,
    current === view.frames.length - 1 ? '뒤로 꺼짐: 끝 컷' : null
  ].filter((w): w is string => w !== null)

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
        <strong className="ed-tl-title">{range.label} · 1배</strong>
        <div className="ed-tl-buttons">
          <button type="button" className="ed-tl-step" aria-label="앞 컷" onClick={() => step(-1)}>
            ‹
          </button>
          <button
            type="button"
            className="ed-tl-playbtn"
            aria-pressed={playing}
            onClick={() => {
              setAt(Math.max(0, range.frames.findIndex((f) => f.id === view.frameId)))
              setPlaying(!playing)
            }}
          >
            {playing ? '멈춤' : '재생'}
          </button>
          <button type="button" className="ed-tl-step" aria-label="다음 컷" onClick={() => step(1)}>
            ›
          </button>
        </div>
        <span className="dim-text">한 바퀴 {loopMs}ms</span>
      </div>
      <div className="ed-tl-strip">
        <div className="ed-tl-tags">
          {view.tags.map((tag) => (
            <button
              key={tag.name}
              type="button"
              className="ed-tl-tag"
              style={{ left: tag.fromIndex * (THUMB_W + 4), width: (tag.toIndex - tag.fromIndex + 1) * (THUMB_W + 4) - 4 }}
              title={`${tag.name} · 컷 ${tag.fromIndex + 1}–${tag.toIndex + 1} · 누르면 이름, 범위, 반복을 고칩니다`}
              onClick={() => openTag(tag)}
            >
              {tag.name} · {tag.repeat === 0 ? '반복' : '한 번'}
            </button>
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
              onSelect={() => select(frame.id)}
              onCheck={() => toggle(frame.id)}
              onDuration={(ms) => {
                if (!Number.isInteger(ms) || ms < 1 || ms > 60000) return onNote('컷 시간은 1–60000ms 정수로 적어 주세요', true)
                if (ms !== frame.durationMs) act({ type: 'setDuration', frameId: frame.id, ms })
              }}
            />
          ))}
        </div>
      </div>
      <div className="ed-tl-cut">
        <strong className="ed-tl-cut-title">편집 중인 컷 · {current + 1}</strong>
        <div className="ed-tl-actions">
          <button type="button" className="btn btn-sm" onClick={() => act({ type: 'duplicateFrame', frameId: view.frameId })}>
            복제
          </button>
          <button type="button" className="btn btn-sm" disabled={deleteWhy !== null} title={deleteWhy ?? undefined} onClick={() => act({ type: 'deleteFrame', frameId: view.frameId })}>
            삭제
          </button>
          <button type="button" className="btn btn-sm" disabled={view.restoreWhy !== null} title={view.restoreWhy ?? '확정한 판대로 이 컷만 되돌립니다'} onClick={() => act({ type: 'restoreFrame', frameId: view.frameId })}>
            이 컷 되돌리기
          </button>
        </div>
        <div className="ed-tl-actions">
          <button type="button" className="btn btn-sm" disabled={current === 0} title={current === 0 ? '첫 컷입니다' : undefined} onClick={() => act({ type: 'moveFrame', frameId: view.frameId, toIndex: current - 1 })}>
            ← 앞으로
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={current === view.frames.length - 1}
            title={current === view.frames.length - 1 ? '끝 컷입니다' : undefined}
            onClick={() => act({ type: 'moveFrame', frameId: view.frameId, toIndex: current + 1 })}
          >
            뒤로 →
          </button>
          <button type="button" className="btn btn-sm" onClick={() => act({ type: 'addFrame', after: view.frameId })}>
            빈 컷 추가
          </button>
        </div>
        <div className="ed-tl-actions">
          <button type="button" className="btn btn-sm" disabled={redoWhy !== null} onClick={() => onRedoCuts?.(checked)}>
            고른 컷만 다시 요청
          </button>
          <button type="button" className="btn btn-sm" title="고른 컷(없으면 편집 중인 컷)으로 동작을 만듭니다" onClick={() => openTag(null)}>
            동작 만들기
          </button>
        </div>
        <span className="dim-text ed-tl-why">
          {checked.length > 0 && onRedoCuts ? `${checked.length}컷 고름 · ${numbers(checked)}` : redoWhy}
          {aiCuts ? ` · AI가 고치는 컷 ${numbers(aiCuts)}, 그 실행은 다른 컷을 못 고침` : ''}
        </span>
        <span className="dim-text ed-tl-why" title={offWhy.join('\n')}>
          {offWhy.join(' · ')}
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
  onSelect: () => void
  onCheck: () => void
  onDuration: (ms: number) => void
}): React.JSX.Element {
  const { view, frame, n, editing } = props
  const ref = useRef<HTMLCanvasElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [text, setText] = useState(String(frame.durationMs))
  useEffect(() => {
    if (editing) box.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [editing])
  useEffect(() => drawFit(ref.current, view, frame.cells, THUMB_W - 8, THUMB_H - 6), [view, frame.cells])
  useEffect(() => setText(String(frame.durationMs)), [frame.durationMs])
  const done = (): void => {
    const ms = Number(text.trim())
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
        aria-label={`컷 ${n}${editing ? ' · 편집 중' : ''}${props.ai ? ' · AI가 고치는 중' : ''}`}
        style={{ background: editing ? '#404040' : '#171717' }}
        onClick={props.onSelect}
      >
        <span className="ed-tl-n" style={{ color: editing ? '#ffffff' : '#a3a3a3' }}>
          {n}
          {props.ai ? ' AI' : ''}
        </span>
        <canvas ref={ref} />
      </button>
      <input type="checkbox" className="ed-tl-check" aria-label={`컷 ${n} 고르기`} checked={props.checked} onChange={props.onCheck} />
      <label className="ed-tl-ms">
        <input
          aria-label={`컷 ${n} 시간(ms)`}
          value={text}
          inputMode="numeric"
          onChange={(e) => setText(e.target.value)}
          onBlur={done}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              setText(String(frame.durationMs))
              e.currentTarget.blur()
            }
          }}
        />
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
  const why = !draft.name.trim() ? '동작 이름을 적어 주세요' : fromAt > toAt ? '첫 컷이 끝 컷보다 뒤에 있습니다' : null
  const options = view.frames.map((f, i) => (
    <option key={f.id} value={f.id}>
      컷 {i + 1}
    </option>
  ))
  return (
    <div className="ed-tl-tagedit" role="dialog" aria-label={props.editing ? `동작 「${props.editing}」 고치기` : '동작 만들기'}>
      <strong>{props.editing ? `동작 「${props.editing}」` : '새 동작'}</strong>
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
          동작 지우기
        </button>
      ) : null}
      <button type="button" className="btn btn-sm" onClick={props.onClose}>
        닫기
      </button>
      <span className="dim-text ed-tl-tagwhy">{why ?? '게임은 앞으로 재생합니다'}</span>
    </div>
  )
}
