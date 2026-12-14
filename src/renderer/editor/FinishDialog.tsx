import { useEffect, useMemo, useState } from 'react'
import { finishEdits, type CellEdit, type FinishSettings, type Grid, type Rect } from '../../core/methods/pixel/tools'
import { StepChips } from '../common/StepChips'
import type { CanvasPreview } from './Canvas'

/** U4: the colour the picture shows the cells that will change in, over a darkened picture (「바뀔 칸만 밝게」). */
export const PREVIEW_LIT = '#5ef2ff'

export type PreviewMode = 'lit' | 'result'
export type EffectPreview =
  | { mode: 'lit'; overlay: CanvasPreview }
  | { mode: 'result'; edits: CellEdit[] }

/** The cells an effect changes, as the canvas preview draws them in the chosen mode. */
export function previewOf(edits: readonly CellEdit[], mode: PreviewMode): EffectPreview | null {
  const changed = edits.filter((c) => c.before !== c.after)
  if (mode === 'result') return { mode, edits: changed }
  if (!changed.length) return null
  return { mode, overlay: { cells: changed.map((c) => ({ x: c.x, y: c.y, color: PREVIEW_LIT })) } }
}

/** Buttons that pick one of a few values, in a group named by its label. */
export function Seg<T extends string | number>({ label, value, options, onPick, disabled }: {
  label: string
  value: T
  options: readonly { value: T; text: React.ReactNode; name?: string }[]
  onPick: (value: T) => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <div className="ed-fx-row">
      <span className="ed-fx-label">{label}</span>
      <div className="ed-seg ed-fx-seg" role="group" aria-label={label}>
        {options.map((o) => (
          <button key={String(o.value)} type="button" aria-label={o.name} aria-pressed={o.value === value} disabled={disabled} onClick={() => onPick(o.value)}>
            {o.text}
          </button>
        ))}
      </div>
    </div>
  )
}

export function EffectHead({ id, title, target, rect, onWhole }: { id: string; title: string; target: string; rect: boolean; onWhole: () => void }): React.JSX.Element {
  return (
    <div className="ed-fx-head">
      <h2 id={id}>{title}</h2>
      <div className="ed-fx-scope">
        <span className="dim-text">{target}{rect ? ' · 사각형 선택 안' : ''}</span>
        {rect ? <button type="button" className="ed-btn-sm" onClick={onWhole}>전체 그림으로</button> : null}
      </div>
    </div>
  )
}

/** The bottom of an effect panel: what the preview shows, how many cells change and why none do, then 취소 and the one orange button. */
export function EffectFoot({ mode, onMode, count, text, warning, action, onApply, onClose }: {
  mode: PreviewMode
  onMode: (mode: PreviewMode) => void
  count: number
  text: string
  warning?: string
  action: string
  onApply: () => void
  onClose: () => void
}): React.JSX.Element {
  useEffect(() => {
    const down = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', down)
    return () => window.removeEventListener('keydown', down)
  }, [onClose])
  return (
    <>
      <hr className="ed-fx-hr" />
      <Seg label="미리 보기" value={mode} onPick={onMode} options={[{ value: 'lit', text: '바뀔 칸만 밝게' }, { value: 'result', text: '결과 그대로' }]} />
      <h3 className="ed-fx-count" aria-live="polite">바뀔 칸 {count}개</h3>
      <p className="ed-fx-text">{text}</p>
      {warning ? <p className="ed-fx-warning" role="status">{warning}</p> : null}
      <p className="ed-fx-back dim-text">팔레트와 레이어는 이 창을 닫으면 다시 보입니다.</p>
      <div className="ed-fx-actions">
        <button type="button" className="ed-fx-cancel" onClick={onClose}>취소</button>
        <button type="button" className="ed-fx-apply" disabled={count === 0} onClick={onApply}>{action}</button>
      </div>
    </>
  )
}

/**
 * U4-2: 외곽선 그리기 in the right column instead of a window over the picture. Every change of a box redraws the
 * cells it would change on the picture (`onPreview`); nothing is drawn until 「그리기」.
 */
export function FinishPanel({ grid, options, paint, onPaint, target, onWhole, onPreview, onApply, onClose }: {
  grid: Grid
  options: { palette: readonly string[]; rect?: Rect; otherParts?: readonly boolean[] }
  paint: string | null
  onPaint: (hex: string) => void
  target: string
  onWhole: () => void
  onPreview: (preview: EffectPreview | null) => void
  onApply: (edits: CellEdit[]) => void
  onClose: () => void
}): React.JSX.Element {
  const [outline, setOutline] = useState(true)
  const [shade, setShade] = useState(false)
  const [antialias, setAntialias] = useState(false)
  const [auto, setAuto] = useState(true)
  const [neighbors, setNeighbors] = useState<4 | 8>(4)
  const [includeBoundaries, setIncludeBoundaries] = useState(false)
  const [light, setLight] = useState<'top-left' | 'top-right'>('top-left')
  const [minRun, setMinRun] = useState(2)
  const [mode, setMode] = useState<PreviewMode>('lit')
  const { palette, rect, otherParts } = options
  const color = auto || !paint ? 'auto' : paint
  const edits = useMemo(() => {
    const settings: FinishSettings = {
      outline: outline && { color, neighbors },
      shade: shade && { light },
      antialias: antialias && { minRun }
    }
    return finishEdits(grid, palette, settings, { rect, otherParts, includeBoundaries })
  }, [grid, palette, rect, otherParts, outline, color, neighbors, shade, light, antialias, minRun, includeBoundaries])
  const count = edits.filter((c) => c.before !== c.after).length
  const edgeCount = edits.filter(({ x, y, before, after }) => before === null && after !== null &&
    (x === 0 || y === 0 || x === grid.width - 1 || y === grid.height - 1)).length
  const warning = edgeCount ? `캔버스 끝줄에 ${edgeCount}픽셀을 채웁니다. 투명 여백 검사에 걸릴 수 있습니다.` : undefined
  useEffect(() => onPreview(previewOf(edits, mode)), [edits, mode, onPreview])
  useEffect(() => () => onPreview(null), [onPreview])

  const where = rect ? '고른 곳' : '그림'
  const whole = rect ? ', 위 「전체 그림으로」를 눌러 선택을 풀어' : ''
  const text = count > 0
    ? mode === 'lit'
      ? `${outline ? `${where}의 가장자리 칸을 ${color === 'auto' ? '안쪽 색보다 어두운 색' : `칠할 색 ${color}`}으로 칠합니다. ` : ''}그림에서 하늘색 칸이 바뀔 칸이고, 실제 색은 「결과 그대로」에서 봅니다.`
      : '그림이 그린 뒤 모습입니다. 「그리기」를 눌러야 그려집니다.'
    : !outline && !shade && !antialias ? '외곽선, 그늘색, 안티에일리어싱 가운데 하나를 켜 주세요.'
      : antialias && !outline && !shade ? `${where}에는 ${minRun}칸 이상 이어진 꺾임이 없습니다. 최소 길이를 줄이거나${whole} 보세요.`
        : `지금 설정으로 바뀔 칸이 없습니다. ${where}이 비었거나 이미 외곽선이 있습니다. 다른 효과를 켜거나${whole} 보세요.`

  return (
    <section className="ed-fx" role="dialog" aria-labelledby="ed-finish-title">
      <EffectHead id="ed-finish-title" title="외곽선 그리기" target={target} rect={rect !== undefined} onWhole={onWhole} />
      <label className="ed-finish-toggle"><input type="checkbox" checked={outline} onChange={(e) => setOutline(e.target.checked)} />외곽선</label>
      <fieldset disabled={!outline}>
        <Seg label="색" value={auto ? 'auto' : 'paint'} onPick={(v) => setAuto(v === 'auto')} disabled={!outline} options={[
          { value: 'auto', text: '안쪽보다 어둡게' },
          { value: 'paint', name: '칠할 색', text: <><span aria-hidden="true" className="ed-chip" style={{ background: paint ?? 'transparent' }} /> 칠할 색</> }
        ]} />
        {!auto ? (
          <div className="ed-fx-palette">
            <div className="ed-fx-swatches" role="group" aria-label="칠할 색 고르기">
              {palette.map((hex) => (
                <button key={hex} type="button" aria-label={hex} aria-pressed={hex === paint} className="ed-fx-swatch" style={{ background: hex }} onClick={() => onPaint(hex)} />
              ))}
            </div>
            <p className="dim-text">{paint ?? '색 없음'} · 여기서 바로 바꿉니다</p>
          </div>
        ) : null}
        <Seg label="모서리" value={neighbors} onPick={setNeighbors} disabled={!outline} options={[{ value: 4, text: '4방향' }, { value: 8, text: '8방향' }]} />
        {otherParts ? (
          <Seg label="범위" value={includeBoundaries ? 'all' : 'outside'} onPick={(v) => setIncludeBoundaries(v === 'all')} disabled={!outline}
            options={[{ value: 'outside', text: '바깥만' }, { value: 'all', text: '부위 경계도' }]} />
        ) : null}
      </fieldset>
      <label className="ed-finish-toggle"><input type="checkbox" checked={shade} onChange={(e) => setShade(e.target.checked)} />그늘색</label>
      <fieldset disabled={!shade}>
        <Seg label="빛 방향" value={light} onPick={setLight} disabled={!shade} options={[{ value: 'top-left', text: '왼쪽 위' }, { value: 'top-right', text: '오른쪽 위' }]} />
      </fieldset>
      <label className="ed-finish-toggle"><input type="checkbox" checked={antialias} onChange={(e) => setAntialias(e.target.checked)} />안티에일리어싱</label>
      <fieldset disabled={!antialias}>
        <StepChips label="최소 길이" value={minRun} onPick={setMinRun} disabled={!antialias}
          steps={[2, 3, 4].map((n) => ({ value: n, text: `${n}칸 이상` }))} now={`${minRun}칸 이상 이어진 꺾임만`} />
      </fieldset>
      <EffectFoot mode={mode} onMode={setMode} count={count} text={text} warning={warning} action="그리기" onApply={() => onApply(edits)} onClose={onClose} />
    </section>
  )
}
