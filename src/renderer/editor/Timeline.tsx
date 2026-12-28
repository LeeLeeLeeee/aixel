import { useState } from 'react'
import type { EditorFrame, EditorTag, EditorView } from '../../shared/editor'

export function tagsAt(view: EditorView): EditorTag[] {
  return view.tags.filter((t) => t.fromIndex <= index(view) && index(view) <= t.toIndex)
}

/**
 * The cuts a play goes through: the chosen motion if it holds the cut being edited, else the first that does,
 * else every cut. A motion played once stops after its last cut, as the game plays it.
 */
export function playRange(view: EditorView, chosen: string | null = null): { frames: EditorFrame[]; label: string; once: boolean; tag?: string } {
  if (view.itemAnimationLoop !== undefined) return { frames: view.frames, label: `컷 ${view.frames.length}개`, once: !view.itemAnimationLoop }
  const holding = tagsAt(view)
  const tag = holding.find((t) => t.name === chosen) ?? holding[0]
  if (!tag) return { frames: view.frames, label: `컷 ${view.frames.length}개`, once: false }
  return { frames: view.frames.slice(tag.fromIndex, tag.toIndex + 1), label: `${tag.name} · ${tag.toIndex - tag.fromIndex + 1}컷`, once: tag.repeat !== 0, tag: tag.name }
}

/** Motions whose cuts overlap share one bar, each name its own button, so none hides another. */
export function index(view: EditorView): number {
  return Math.max(0, view.frames.findIndex((f) => f.id === view.frameId))
}

export interface TagDraft {
  name: string
  from: string
  to: string
  loop: boolean
}

export function TagEditor(props: { view: EditorView; editing: string | null; initial: TagDraft; onClose: () => void; onSave: (draft: TagDraft) => void; onAppend: () => void; onDelete: () => void }): React.JSX.Element {
  const { view } = props
  const [draft, setDraft] = useState(props.initial)
  const fromAt = view.frames.findIndex((f) => f.id === draft.from)
  const toAt = view.frames.findIndex((f) => f.id === draft.to)
  const why = !draft.name.trim() ? '구간 이름 먼저' : fromAt > toAt ? '첫 컷이 끝 컷보다 뒤' : null
  const edited = draft.name !== props.initial.name || draft.from !== props.initial.from ||
    draft.to !== props.initial.to || draft.loop !== props.initial.loop
  const appendWhy = view.cutsWhy || why || (toAt - fromAt < 2 ? '양 끝을 제외하려면 3컷 이상 필요합니다.'
    : edited ? '구간 변경을 먼저 저장하세요.' : null)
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
            <span className="ed-picked" aria-hidden="true"> · 선택</span>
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
      {props.editing && <>
        <button type="button" className="btn btn-sm" disabled={!!appendWhy} onClick={props.onAppend}
          title={appendWhy ?? '양 끝을 빼고 거꾸로 복제해 구간 끝에 붙입니다.'}>돌아오는 컷 붙이기</button>
        {appendWhy && <span className="dim-text">{appendWhy}</span>}
      </>}
      <span className="dim-text ed-tl-tagwhy">{why ? `${why} · ` : ''}게임이 이 이름으로 재생 · 새 동작은 동작 화면에서</span>
    </div>
  )
}
