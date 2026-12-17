import { useEffect, useRef, useState } from 'react'
import { normalizeHex } from '../../core/methods/pixel/tools'
import type { EditorHistoryRow, EditorView } from '../../shared/editor'
import { cellsCanvas } from './paint'

function Swatch({ hex }: { hex: string }): React.JSX.Element {
  return (
    <span className="nowrap">
      <span aria-hidden="true" className="ed-inline-chip" style={{ background: hex }} />
      {hex}
    </span>
  )
}

/** What the palette's message box shows. Kept in a fixed-height box so nothing below moves. */
export type PaletteNote =
  | { kind: 'none' }
  | { kind: 'refused'; picked: string; nearest: string | null; from: string }
  | { kind: 'nearest'; color: string }
  | { kind: 'form'; mode: 'add' | 'edit' }

interface PaletteProps {
  view: EditorView
  color: string | null
  note: PaletteNote
  onPick: (hex: string) => void
  onNote: (note: PaletteNote) => void
  onAdd: (hex: string) => void
  onEdit: (from: string, to: string) => void
  /** Why 색 추가 and 이 색 고치기 are off (a mask keeps black and white), or null. */
  lockedWhy?: string | null
}

export function PalettePanel({ view, color, note, onPick, onNote, onAdd, onEdit, lockedWhy = null }: PaletteProps): React.JSX.Element {
  const [text, setText] = useState('')
  const parsed = normalizeHex(text)
  const formWhy = parsed === null ? '#rrggbb 꼴로' : view.palette.includes(parsed) ? '이미 팔레트에 있음' : null

  useEffect(() => {
    if (note.kind === 'form') setText(note.mode === 'edit' && color ? color : '')
  }, [note, color])

  const submit = (): void => {
    if (!parsed || formWhy) return
    if (note.kind === 'form' && note.mode === 'edit' && color) onEdit(color, parsed)
    else onAdd(parsed)
    onNote({ kind: 'none' })
  }

  return (
    <section className="ed-side-sec">
      <div className="ed-side-head">
        <h2>팔레트</h2>
        <span className="dim-text">{view.palette.length}색 · 팔레트 밖 색은 못 칠함</span>
      </div>
      <div className="ed-swatches">
        {view.palette.map((hex) => (
          <button
            key={hex}
            type="button"
            aria-label={hex}
            aria-pressed={hex === color}
            className="ed-swatch"
            style={{ background: hex, boxShadow: hex === color ? '0 0 0 1px #000000, 0 0 0 3px #ffffff' : 'none' }}
            onClick={() => onPick(hex)}
          />
        ))}
      </div>
      <div className="ed-current">
        <span aria-hidden="true" className="ed-current-chip" style={{ background: color ?? 'transparent' }} />
        <span className="mono">{color ?? '색 없음'}</span>
        <span className="dim-text">{color ? '칠할 색' : '색 고르기 먼저'}</span>
        <span className="ed-current-actions">
          <button type="button" className="ed-btn-sm" disabled={lockedWhy !== null} title={lockedWhy ?? undefined} onClick={() => onNote({ kind: 'form', mode: 'add' })}>
            색 추가
          </button>
          <button type="button" className="ed-btn-sm" disabled={!color || lockedWhy !== null} title={lockedWhy ?? undefined} onClick={() => onNote({ kind: 'form', mode: 'edit' })}>
            이 색 고치기
          </button>
        </span>
      </div>
      <div className="ed-pal-note">
        {note.kind === 'refused' ? (
          <>
            <p>
              거절함 · 스포이트로 {note.from}에서 집은 <Swatch hex={note.picked} /> 팔레트에 없음
              {note.nearest ? (
                <>
                  {' · '}
                  가장 가까운 색 <Swatch hex={note.nearest} />
                </>
              ) : null}
            </p>
            {note.nearest ? (
              <button type="button" className="ed-btn-sm" onClick={() => note.nearest && onPick(note.nearest)}>
                <span aria-hidden="true" className="ed-inline-chip" style={{ background: note.nearest }} />
                가장 가까운 색 쓰기
              </button>
            ) : null}
          </>
        ) : null}
        {note.kind === 'nearest' ? (
          <p>
            가장 가까운 색 <Swatch hex={note.color} /> 고름
          </p>
        ) : null}
        {note.kind === 'form' ? (
          <>
            <p>{note.mode === 'add' ? '팔레트에 넣을 색' : `${color ?? ''} 바꿀 색 · 이 색으로 칠한 픽셀 모두 바뀜`}</p>
            <div className="ed-form-row">
              <input type="color" aria-label="색 고르기" value={parsed ?? '#000000'} onChange={(e) => setText(e.target.value)} />
              <input
                className="ed-input mono"
                aria-label="색 값"
                value={text}
                placeholder="#rrggbb"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submit()
                  if (e.key === 'Escape') onNote({ kind: 'none' })
                }}
              />
              <button type="button" className="ed-btn-sm" disabled={formWhy !== null} onClick={submit}>
                {note.mode === 'add' ? '넣기' : '바꾸기'}
              </button>
              <button type="button" className="ed-btn-sm" onClick={() => onNote({ kind: 'none' })}>
                그만두기
              </button>
            </div>
            <p className="dim-text">{text && formWhy ? formWhy : ' '}</p>
          </>
        ) : null}
      </div>
    </section>
  )
}

function when(iso: string, now: number): string {
  const minutes = Math.floor((now - new Date(iso).getTime()) / 60000)
  if (minutes < 1) return '방금'
  if (minutes < 60) return `${minutes}분 전`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}시간 전`
  const d = new Date(iso)
  return `${d.getMonth() + 1}월 ${d.getDate()}일`
}

/** W77: the main process and saved reasons count picture dots as 「N칸」; the history shows them as 「N픽셀」, the saved value unchanged. */
export const pixelWords = (text: string): string => text.replace(/(\d[\d,]*)칸/g, '$1픽셀')

/** The edit history list; 되돌리기 and 다시 하기 sit in the editor's bottom bar, out of this folded drawer (U4-1). */
export function HistoryPanel({ rows }: { rows: EditorHistoryRow[] }): React.JSX.Element {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => setNow(Date.now()), [rows])
  return (
    <section className="ed-history">
      <div className="ed-history-head">
        <h2>편집 기록</h2>
        <span className="dim-text">수정 {rows.length}건</span>
      </div>
      <div aria-hidden="true" className="ed-history-cols">
        <span />
        <span>누가</span>
        <span>이유</span>
        <span className="right">픽셀 수</span>
        <span className="right">언제</span>
      </div>
      <ol className="ed-history-list">
        {rows.length === 0 ? <li className="ed-history-empty">고친 것 없음</li> : null}
        {rows.map((row, i) => (
          <li key={row.id} className="ed-history-row">
            <span className="dim-text">{rows.length - i}</span>
            <span className="strong nowrap">{row.who}</span>
            <span className="ed-why">
              <span title={pixelWords(row.reason)} className="ed-why-text">
                {pixelWords(row.reason)}
              </span>
              {i === 0 ? <span className="ed-why-note">← 되돌리기 대상</span> : null}
            </span>
            <span className="dim-text right">{pixelWords(row.amount)}</span>
            <span className="dim-text right nowrap">{when(row.at, now)}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** 1× pictures on a dark and a light background, so the real size is always in view. */
export function OneXPreview({ view, cells, children }: { view: EditorView; cells: (string | null)[]; children?: React.ReactNode }): React.JSX.Element {
  const dark = useRef<HTMLCanvasElement>(null)
  const light = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    for (const ref of [dark, light]) {
      const ctx = ref.current?.getContext('2d')
      if (!ctx) continue
      ctx.clearRect(0, 0, view.width, view.height)
      ctx.drawImage(cellsCanvas(view.width, view.height, cells), 0, 0)
    }
  }, [view, cells])
  return (
    <div className="ed-preview">
      <span className="ed-preview-label">1배 미리보기</span>
      <figure>
        <span className="ed-preview-box" style={{ background: '#0b0f15' }}>
          <canvas ref={dark} width={view.width} height={view.height} />
        </span>
        <figcaption>어두운 배경</figcaption>
      </figure>
      <figure>
        <span className="ed-preview-box" style={{ background: '#e5e5e5' }}>
          <canvas ref={light} width={view.width} height={view.height} />
        </span>
        <figcaption>밝은 배경</figcaption>
      </figure>
      {children}
      {view.frameNote ? <span className="dim-text ed-preview-note">{view.frameNote}</span> : null}
    </div>
  )
}
