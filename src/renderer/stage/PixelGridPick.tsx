import { useState } from 'react'
import { PIXEL_LOGICAL_SIZE_MAX, type PixelLogicalSize } from '../../shared/runs'
import { StepChips } from '../common/StepChips'

/**
 * W58: a material's 02 on a first run or 처음부터 다시: the 그림 칸 크기 the run makes, picked from chips or typed. `swatch`:
 * its known size (two tiles), or undefined when nothing is asked. `current` (W65): the size of the version on screen,
 * offered first so a redo can keep it; 자동 stays the default.
 */
export function usePixelGridPick(swatch: number | undefined, current?: { width: number; height: number } | null): {
  /** The typed or picked size, or undefined for 자동. */
  logicalSize: PixelLogicalSize | undefined
  /** Why the size cannot be sent, or null. */
  why: string | null
  node: React.JSX.Element | null
} {
  const [logicalWidth, setLogicalWidth] = useState('')
  const [logicalHeight, setLogicalHeight] = useState('')
  const [typingSize, setTypingSize] = useState(false)
  if (!swatch) return { logicalSize: undefined, why: null, node: null }
  const logicalSize = logicalWidth || logicalHeight ? { width: Number(logicalWidth), height: Number(logicalHeight) } : undefined
  const why = logicalSize && ![logicalSize.width, logicalSize.height].every((n) => Number.isInteger(n) && n >= 1 && n <= PIXEL_LOGICAL_SIZE_MAX)
    ? `가로·세로 각각 1~${PIXEL_LOGICAL_SIZE_MAX}px` : null
  const steps = [{ value: '', text: '자동' }]
  const add = (w: number, h: number, text: string): void => {
    const value = `${w}×${h}`
    if (w >= 1 && h >= 1 && w <= PIXEL_LOGICAL_SIZE_MAX && h <= PIXEL_LOGICAL_SIZE_MAX && !steps.some((step) => step.value === value)) steps.push({ value, text })
  }
  if (current) add(current.width, current.height, `지금 판 ${current.width}×${current.height}`)
  add(swatch, swatch, `재질 견본 ${swatch}×${swatch}`)
  add(swatch * 2, swatch * 2, `${swatch * 2}×${swatch * 2}`)
  const node = <div className="pixel-grid-options">
    <div>
      {typingSize ? <>
        <label>가로 <input type="number" min={1} max={PIXEL_LOGICAL_SIZE_MAX} step={1} value={logicalWidth} placeholder="자동"
          onChange={(event) => setLogicalWidth(event.target.value)} /></label>
        <label>세로 <input type="number" min={1} max={PIXEL_LOGICAL_SIZE_MAX} step={1} value={logicalHeight} placeholder="자동"
          onChange={(event) => setLogicalHeight(event.target.value)} /></label>
        <button type="button" className="step-chips-type" onClick={() => setTypingSize(false)}>크기 칩으로</button>
      </> : <>
        <StepChips label="그림 칸 크기" value={logicalWidth || logicalHeight ? `${logicalWidth}×${logicalHeight}` : ''} steps={steps}
          onPick={(value) => { const [w = '', h = ''] = value ? value.split('×') : []; setLogicalWidth(w); setLogicalHeight(h) }} />
        <button type="button" className="step-chips-type" onClick={() => {
          if (!logicalWidth && !logicalHeight) { setLogicalWidth(String(swatch)); setLogicalHeight(String(swatch)) }
          setTypingSize(true)
        }}>직접 적기</button>
      </>}
    </div>
  </div>
  return { logicalSize, why, node }
}
