import { useEffect, useState } from 'react'
import { PIXEL_LOGICAL_SIZE_MAX, type PixelLogicalSize } from '../../shared/runs'
import type { PixelGridResult, StageTarget } from '../../shared/stages'
import { StepChips } from '../common/StepChips'

/** W74 B5: a 시안 checked before it is confirmed, named in the words (「시안 2」). */
export interface GridCandidate { candidateId: string; name: string }

/**
 * 02 픽셀 of a character, on a first run or 처음부터 다시: the design's pixel grid (checked at once for a 3D render, on
 * 「시안 격자 검사」 otherwise) and the 그림 칸 크기 the run makes, picked from chips or typed.
 * `on`: the request shows the grid; `gridVersion`: the 01 version it is checked on. W58 `swatch`: a material's 02, whose
 * swatch size is known (two tiles): no grid check, that size offered as a chip and as the typed default.
 */
export function usePixelGridPick(target: StageTarget, on: boolean, gridVersion: number | GridCandidate | undefined, swatch?: number,
  /** W65: the size of the version on screen, offered first so a redo can keep it; 자동 stays the default. */
  current?: { width: number; height: number } | null): {
  /** The typed or picked size, or undefined for 자동. */
  logicalSize: PixelLogicalSize | undefined
  /** Why the size cannot be sent, or null. */
  why: string | null
  node: React.JSX.Element | null
} {
  const [logicalWidth, setLogicalWidth] = useState('')
  const [logicalHeight, setLogicalHeight] = useState('')
  const [typingSize, setTypingSize] = useState(false)
  // W74 B5: a 시안 not confirmed yet is checked by its id; the words name it instead of a 판.
  const gridKey = gridVersion === undefined ? undefined : typeof gridVersion === 'number' ? String(gridVersion) : `candidate:${gridVersion.candidateId}`
  const gridLabel = gridVersion === undefined ? '' : typeof gridVersion === 'number' ? `${gridVersion}판` : gridVersion.name
  const [grid, setGrid] = useState<{ version: string; result: PixelGridResult | null } | null>(null)
  const gridResult = grid?.version === gridKey ? grid?.result : undefined
  const gridBusy = grid?.result === null
  const gridFound = gridResult?.ok && !('skipped' in gridResult) ? gridResult : undefined
  const logicalSize = on && (logicalWidth || logicalHeight) ? { width: Number(logicalWidth), height: Number(logicalHeight) } : undefined
  const logicalWhy = logicalSize && ![logicalSize.width, logicalSize.height].every((n) => Number.isInteger(n) && n >= 1 && n <= PIXEL_LOGICAL_SIZE_MAX)
    ? `가로·세로 각각 1~${PIXEL_LOGICAL_SIZE_MAX}px`
    : logicalSize && gridFound && (logicalSize.width > gridFound.source.width || logicalSize.height > gridFound.source.height)
      ? '원본 PNG 이하 크기 필요' : null
  const probeGrid = async (onlyFromScene = false): Promise<void> => {
    if (!gridVersion || !gridKey || gridBusy) return
    setGrid({ version: gridKey, result: null })
    try {
      const result = await window.aixelStages.probePixelGrid(target, typeof gridVersion === 'number' ? gridVersion : { candidateId: gridVersion.candidateId }, onlyFromScene)
      setGrid({ version: gridKey, result })
    } catch (error) {
      setGrid({ version: gridKey, result: { ok: false, error: error instanceof Error ? error.message : String(error) } })
    }
  }
  let gridText: string | null = null
  if (gridBusy) gridText = '시안 격자 검사 중'
  else if (!gridVersion) gridText = '디자인 확정 판 필요'
  else if (gridFound) {
    const { logical, suggested, source, characterHeight, coarse, found, fromScene } = gridFound
    const fit = `기준 키 ${characterHeight}px → ${suggested.width}×${suggested.height}px`
    const detected = `격자 ${logical.width}×${logical.height}`
    if (fromScene) {
      const keepsSize = suggested.width === source.width && suggested.height === source.height
      const gridNote = coarse ? ` · ${detected} 확신 낮아 쓰지 않음` : found ? ` · ${detected} 찾음` : ''
      gridText = `${gridLabel} · 3D 렌더 · ${keepsSize ? `기준 키 ${characterHeight}px · 자동은 원본 크기` : fit}${gridNote}`
    } else if (coarse) gridText = `${gridLabel} · ${detected} 확신 낮음, 큰 블록이 될 수 있음 · ${fit}`
    else if (found) gridText = `${gridLabel} · ${detected} 찾음 · ${fit}`
    else gridText = `${gridLabel} · 격자 찾지 못함 · 원본 ${source.width}×${source.height}px · ${fit}`
  } else if (gridResult && !gridResult.ok) gridText = gridResult.error
  // A design taken from a 3D render is checked as soon as 02 offers it. Other designs wait for the button.
  useEffect(() => {
    if (on && !swatch && gridVersion && grid?.version !== gridKey) void probeGrid(true)
  }, [on, gridKey])
  // M15c: common sizes as chips, each kept to the design's shape once its size is known; typing comes after them.
  const sizeSteps = (() => {
    const steps: { value: string; text: string }[] = []
    const add = (w: number, h: number, text: string): void => {
      const value = `${w}×${h}`
      if (w >= 1 && h >= 1 && w <= PIXEL_LOGICAL_SIZE_MAX && h <= PIXEL_LOGICAL_SIZE_MAX && !steps.some((st) => st.value === value)) steps.push({ value, text })
    }
    if (current) add(current.width, current.height, `지금 판 ${current.width}×${current.height}`)
    steps.splice(0, 0, { value: '', text: gridFound?.fromScene ? `자동 ${gridFound.suggested.width}×${gridFound.suggested.height}` : '자동' })
    if (swatch) {
      add(swatch, swatch, `재질 견본 ${swatch}×${swatch}`)
      add(swatch * 2, swatch * 2, `${swatch * 2}×${swatch * 2}`)
      return steps
    }
    if (!gridFound) return steps
    if (gridFound.found && !gridFound.coarse) add(gridFound.logical.width, gridFound.logical.height, `찾은 격자 ${gridFound.logical.width}×${gridFound.logical.height}`)
    if (!gridFound.fromScene) add(gridFound.suggested.width, gridFound.suggested.height, `기준 키 맞춤 ${gridFound.suggested.width}×${gridFound.suggested.height}`)
    const { width, height } = gridFound.source
    for (const n of [32, 48, 64, 96, 128]) {
      if (n > width) break
      const h = Math.max(1, Math.round(n * height / width))
      add(n, h, `${n}×${h}`)
    }
    return steps
  })()
  const node = on ? <div className="pixel-grid-options">
    <div>
      {swatch ? null : <button type="button" className="btn btn-sm" disabled={!gridVersion || gridBusy} onClick={() => void probeGrid(false)}>시안 격자 검사</button>}
      {typingSize ? <>
        <label>가로 <input type="number" min={1} max={PIXEL_LOGICAL_SIZE_MAX} step={1} value={logicalWidth}
          placeholder={gridFound?.fromScene ? String(gridFound.suggested.width) : '자동'} onChange={(event) => setLogicalWidth(event.target.value)} /></label>
        <label>세로 <input type="number" min={1} max={PIXEL_LOGICAL_SIZE_MAX} step={1} value={logicalHeight}
          placeholder={gridFound?.fromScene ? String(gridFound.suggested.height) : '자동'} onChange={(event) => setLogicalHeight(event.target.value)} /></label>
        <button type="button" className="step-chips-type" onClick={() => setTypingSize(false)}>크기 칩으로</button>
      </> : <>
        <StepChips label="그림 칸 크기" value={logicalWidth || logicalHeight ? `${logicalWidth}×${logicalHeight}` : ''} steps={sizeSteps}
          onPick={(value) => { const [w = '', h = ''] = value ? value.split('×') : []; setLogicalWidth(w); setLogicalHeight(h) }} />
        <button type="button" className="step-chips-type" onClick={() => {
          if (swatch && !logicalWidth && !logicalHeight) { setLogicalWidth(String(swatch)); setLogicalHeight(String(swatch)) }
          setTypingSize(true)
        }}>직접 적기</button>
      </>}
    </div>
    {swatch ? null : <p className="hint" aria-live="polite">{gridText}</p>}
  </div> : null
  return { logicalSize, why: logicalWhy, node }
}
