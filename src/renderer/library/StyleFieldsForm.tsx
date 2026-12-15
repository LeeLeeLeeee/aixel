import { useState, type ReactNode } from 'react'
import type { LibraryPalette } from '../../shared/palettes'
import { STYLE_SHADING_STEPS, type StyleDrawing, type StyleFields } from '../../shared/styles'
import { paletteLabel, StyleError, useStylePalette } from './StyleLibraryParts'
import { DETAILS, DITHERING, LIGHTS, MANUAL_FIELDS, OUTLINES, paletteKey, PROPORTIONS, styleRows } from './styleLibraryModel'

function Choices<T extends string>({ label, options, value, onChange }: {
  label: string; options: Record<T, string>; value: T; onChange: (value: T) => void
}) {
  return <div className="style-choices" role="group" aria-label={label}>
    {(Object.keys(options) as T[]).map((key) => <button type="button" className="btn" key={key}
      aria-pressed={value === key} onClick={() => onChange(key)}>
      <span className="style-check" aria-hidden="true">{value === key ? '✓' : ''}</span>{options[key]}
    </button>)}
  </div>
}

export function StyleFieldsForm({ root, fields, baseline, ai, palettes, paletteError, onRetryPalettes, disabled, state, showStatus, statusError, actions, onChange }: {
  root: string; fields: StyleFields | null; baseline: StyleFields | null; ai: boolean; palettes: LibraryPalette[]
  paletteError: string; onRetryPalettes: () => void
  disabled: boolean; state: string; showStatus: boolean; statusError: string; actions?: ReactNode; onChange: (fields: StyleFields) => void
}) {
  const current = fields ?? MANUAL_FIELDS
  const { drawing, pixelization, paletteRef } = current
  const palette = useStylePalette(root, paletteRef, palettes)
  const [outlineColor, setOutlineColor] = useState('#241c2a')
  const changeDrawing = <K extends keyof StyleDrawing>(key: K, next: StyleDrawing[K]) =>
    onChange({ ...current, drawing: { ...drawing, [key]: next } })
  function chooseOutline(mode: StyleDrawing['outline']['mode']) {
    if (drawing.outline.mode === 'one-color') setOutlineColor(drawing.outline.color)
    changeDrawing('outline', mode === 'one-color'
      ? { mode, color: drawing.outline.mode === 'one-color' ? drawing.outline.color : outlineColor }
      : { mode })
  }
  const currentRows = new Map<string, string>(styleRows(current))
  const baseRows = new Map<string, string>(baseline ? styleRows(baseline) : [])
  const row = (label: string, control: ReactNode, note?: string) => {
    const changed = baseline && (label === '어울리는 팔레트'
      ? paletteKey(paletteRef) !== paletteKey(baseline.paletteRef)
      : currentRows.get(label) !== baseRows.get(label))
    const marker = changed ? '고침' : ai && label !== '어울리는 팔레트' ? 'AI 초안' : ''
    return <div className="style-field">
      <span>{label}<span className="style-field-marker">{fields ? marker : ''}</span>
        {note && <small>{note}</small>}</span>
      <div className="style-field-control">{control}</div>
    </div>
  }

  return <section className="card style-fields" aria-label="고를 값">
    <div className="style-card-title"><h2>고를 값</h2></div>
    {showStatus && <div className="style-actions style-inference-status">
      <span role="status" className={statusError ? 'style-warning' : ''}>{state}</span>
      <StyleError error={statusError} />
      <div className="style-actions style-inference-actions">{actions}</div>
    </div>}
    <fieldset className={fields ? '' : 'style-skeleton'} disabled={disabled || !fields} aria-label="화풍 값">
      {row('이름', <input aria-label="화풍 이름" value={current.name} onChange={(event) => onChange({ ...current, name: event.target.value })} />)}
      {row('설명 글', <textarea aria-label="설명 글" value={current.description} onChange={(event) => onChange({ ...current, description: event.target.value })} />, '고른 값 우선')}
      <h3 className="style-subheading">그림 <small>디자인 시안 요청부터</small></h3>
      {row('외곽선', <Choices label="외곽선" options={OUTLINES} value={drawing.outline.mode} onChange={chooseOutline} />)}
      {row('외곽선 색', <input className="style-color" aria-label="외곽선 색" type="color"
        value={drawing.outline.mode === 'one-color' ? drawing.outline.color : outlineColor}
        disabled={drawing.outline.mode !== 'one-color'} onChange={(event) => changeDrawing('outline', { mode: 'one-color', color: event.target.value })} />)}
      {row('명암 단계', <div className="style-stepper">
        <button type="button" className="btn" aria-label="명암 단계 줄이기" disabled={drawing.shadingSteps <= STYLE_SHADING_STEPS.min}
          onClick={() => changeDrawing('shadingSteps', drawing.shadingSteps - 1)}>−</button>
        <output aria-label="명암 단계">{drawing.shadingSteps}단계</output>
        <button type="button" className="btn" aria-label="명암 단계 늘리기" disabled={drawing.shadingSteps >= STYLE_SHADING_STEPS.max}
          onClick={() => changeDrawing('shadingSteps', drawing.shadingSteps + 1)}>+</button>
      </div>)}
      {row('빛 방향', <Choices label="빛 방향" options={LIGHTS} value={drawing.lightDirection} onChange={(next) => changeDrawing('lightDirection', next)} />)}
      {row('비율', <Choices label="비율" options={PROPORTIONS} value={drawing.proportions} onChange={(next) => changeDrawing('proportions', next)} />)}
      {row('묘사 정도', <Choices label="묘사 정도" options={DETAILS} value={drawing.detail} onChange={(next) => changeDrawing('detail', next)} />)}
      <h3 className="style-subheading">픽셀화 <small>다시 그리기 요청에만</small></h3>
      {row('디더링', <Choices label="디더링" options={DITHERING} value={pixelization.dithering}
        onChange={(dithering) => onChange({ ...current, pixelization: { ...pixelization, dithering } })} />)}
      {row('경계 중간색', <Choices label="경계 중간색" options={{ off: '안 씀', on: '씀' }} value={pixelization.edgeMidtones ? 'on' : 'off'}
        onChange={(next) => onChange({ ...current, pixelization: { ...pixelization, edgeMidtones: next === 'on' } })} />)}
      {row('어울리는 팔레트', <div className="style-actions">
        <select aria-label="어울리는 팔레트" value={paletteKey(paletteRef)} onChange={(event) => {
          const picked = palettes.find((item) => paletteKey(item) === event.target.value)
          onChange({ ...current, paletteRef: picked ? { paletteId: picked.paletteId, version: picked.version } : null })
        }}>
          <option value="">고르지 않음</option>
          {paletteRef && !palettes.some((item) => paletteKey(item) === paletteKey(paletteRef)) &&
            <option value={paletteKey(paletteRef)}>{palette ? paletteLabel(palette) : palette === null ? '팔레트를 찾을 수 없음' : '팔레트 읽는 중'}</option>}
          {palettes.map((item) => <option key={paletteKey(item)} value={paletteKey(item)}>{paletteLabel(item)}</option>)}
        </select>
        {palette && <span className="style-palette-colors" aria-hidden="true">
          {palette.colors.map((color, index) => <i key={index} style={{ backgroundColor: color }} />)}
        </span>}
        {paletteError && <>
          <span className="style-warning" role="status">팔레트 목록 읽기 실패</span>
          <StyleError error={paletteError} />
          <button className="btn" type="button" onClick={onRetryPalettes}>팔레트 다시 읽기</button>
        </>}
      </div>)}
    </fieldset>
  </section>
}
