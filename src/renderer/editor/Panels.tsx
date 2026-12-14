import { useEffect, useRef, useState } from 'react'
import { normalizeHex } from '../../core/methods/pixel/tools'
import type { EditorHistoryRow, EditorLayer, EditorView } from '../../shared/editor'
import { OpacityControl } from '../common/OpacityControl'
import type { LayerOpacity } from './layerOpacity'
import { cellsCanvas } from './paint'

const EYE_ON = 'M2.5 10 C5 5.5 15 5.5 17.5 10 C15 14.5 5 14.5 2.5 10 Z M7.8 10 A2.2 2.2 0 1 0 12.2 10 A2.2 2.2 0 1 0 7.8 10'
const EYE_OFF = 'M2.5 10 C5 5.5 15 5.5 17.5 10 C15 14.5 5 14.5 2.5 10 Z M4 16 L16 4'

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

interface LayerProps {
  view: EditorView
  activeId: string | null
  editId?: string
  onActive: (id: string) => void
  onVisible: (layer: EditorLayer) => void
  onMove: (layer: EditorLayer, delta: 1 | -1) => void
  onRename: (layer: EditorLayer, name: string) => void
  onAdd: (kind: 'pixel' | 'fx') => void
  onAddReference: () => void
  onDeleteReference: (layer: EditorLayer) => void
  /** M5 rig screen: the part tree takes the rest of the side, so the list stays short (four rows, then it scrolls). */
  compact?: boolean
  /** W70b 레이어 투명도: the editor-only view opacity of each layer. */
  opacity: LayerOpacity
  /** 가려진 곳 보기 is on: the layers in front of the chosen one are drawn at a quarter of their value. */
  fadeAbove: boolean
  /** 「위 그림 옅게」 is on: its bar fades the whole work over the 밑바탕 drawn whole, and the layer values wait. */
  wholeFade: boolean
}

function layerNote(layer: EditorLayer, active: boolean, opacity: number): string {
  if (!layer.visible) return '숨김'
  const seen = opacity < 100 ? `보임 ${opacity}%` : '보임'
  if (layer.lockedWhy) return `${seen} · 편집 안 함`
  return active ? `${seen} · 고치는 중` : seen
}

/**
 * W70b 레이어 투명도. The chosen layer's view opacity; the note says it changes only what the editor shows. A stroke on
 * a see-through layer is drawn whole while the pointer is down, so the colour being laid is seen as it is.
 */
function LayerOpacityRow({ layer, opacity, fadeAbove, wholeFade }: { layer: EditorLayer; opacity: LayerOpacity; fadeAbove: boolean; wholeFade: boolean }): React.JSX.Element {
  const value = opacity.of(layer)
  const notes = ['보기만 옅게 · 결과 그림은 그대로']
  if (wholeFade) notes.push('「위 그림 옅게」를 켠 동안은 그 막대만 씀')
  else if (value < 100 && !layer.lockedWhy && layer.kind !== 'reference') notes.push('칠하는 동안은 칠하는 픽셀만 진하게')
  if (fadeAbove && !wholeFade) notes.push('가려진 곳 보기 · 위 레이어는 각자 값의 ¼')
  return (
    <div className="ed-layer-opacity">
      <OpacityControl label="보기 불투명도" value={value} onChange={(next) => opacity.set(layer, next)} />
      <p className="dim-text">{notes.join(' · ')}</p>
    </div>
  )
}

export function LayersPanel(props: LayerProps): React.JSX.Element {
  const { view, activeId, editId = activeId } = props
  const [renaming, setRenaming] = useState<string | null>(null)
  const [name, setName] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const top = [...view.layers].reverse()
  const active = view.layers.find((l) => l.id === activeId) ?? null
  const index = active ? view.layers.indexOf(active) : -1

  useEffect(() => {
    if (renaming) inputRef.current?.select()
  }, [renaming])

  const finish = (): void => {
    const layer = view.layers.find((l) => l.id === renaming)
    if (layer && name.trim() && name.trim() !== layer.name) props.onRename(layer, name)
    setRenaming(null)
  }

  return (
    <section className={props.compact ? 'ed-side-sec' : 'ed-side-sec ed-side-grow'}>
      <div className="ed-side-head">
        <h2>레이어</h2>
        <span className="dim-text">위가 앞 · 두 번 누르면 이름 바꾸기</span>
      </div>
      <ul className="ed-layers" style={props.compact ? { maxHeight: 4 * 28 } : undefined}>
        {top.map((layer) => {
          const on = layer.id === activeId
          return (
            <li key={layer.id} className="ed-layer-row" style={{ background: on ? '#262626' : 'transparent' }}>
              <button
                type="button"
                className="ed-eye"
                aria-label={`${layer.name} ${layer.visible ? '숨기기' : '보이기'}`}
                aria-pressed={layer.visible}
                style={{ color: layer.visible ? '#ffffff' : '#8f8f8f' }}
                onClick={() => props.onVisible(layer)}
              >
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20">
                  <path d={layer.visible ? EYE_ON : EYE_OFF} />
                </svg>
              </button>
              <span className="ed-kind">{layer.kindLabel}</span>
              {renaming === layer.id ? (
                <input
                  ref={inputRef}
                  className="ed-input ed-rename"
                  aria-label="레이어 이름"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={finish}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') finish()
                    if (e.key === 'Escape') setRenaming(null)
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="ed-layer-name"
                  style={{ fontWeight: on ? 600 : 400 }}
                  onClick={() => props.onActive(layer.id)}
                  onDoubleClick={() => {
                    setName(layer.name)
                    setRenaming(layer.id)
                  }}
                >
                  {layer.name}
                </button>
              )}
              <span className="ed-layer-note">{layerNote(layer, layer.id === editId, props.opacity.of(layer))}</span>
            </li>
          )
        })}
      </ul>
      <div className="ed-layer-actions">
        <button type="button" className="ed-btn-sm" disabled={!active || index === view.layers.length - 1} onClick={() => active && props.onMove(active, 1)}>
          앞으로
        </button>
        <button type="button" className="ed-btn-sm" disabled={!active || index === 0} onClick={() => active && props.onMove(active, -1)}>
          뒤로
        </button>
        <button type="button" className="ed-btn-sm" onClick={() => props.onAdd('pixel')}>
          새 레이어
        </button>
        <button type="button" className="ed-btn-sm" onClick={() => props.onAdd('fx')}>
          새 이펙트
        </button>
        <button type="button" className="ed-btn-sm" onClick={props.onAddReference}>
          밑바탕 깔기
        </button>
        <button type="button" className="ed-btn-sm" disabled={!active || active.referenceDeleteWhy !== null} onClick={() => active && props.onDeleteReference(active)}>
          밑바탕 지우기
        </button>
      </div>
      {active ? <LayerOpacityRow layer={active} opacity={props.opacity} fadeAbove={props.fadeAbove} wholeFade={props.wholeFade} /> : null}
      <p className="dim-text ed-layer-why">{active?.kind === 'reference' && active.referenceDeleteWhy ? active.referenceDeleteWhy : active?.lockedWhy ?? ' '}</p>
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
