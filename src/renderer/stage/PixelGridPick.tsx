import { useEffect, useState } from 'react'
import { PIXEL_LOGICAL_SIZE_MAX, type PixelLogicalSize } from '../../shared/runs'
import type { PixelGridResult, StageTarget } from '../../shared/stages'
import { StepChips } from '../common/StepChips'
import { wordJosa } from '../../shared/korean'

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
  const gridIs = `${gridLabel}${wordJosa(gridLabel, '은', '는')}`
  const [grid, setGrid] = useState<{ version: string; result: PixelGridResult | null } | null>(null)
  const gridResult = grid?.version === gridKey ? grid?.result : undefined
  const gridBusy = grid?.result === null
  const gridFound = gridResult?.ok && !('skipped' in gridResult) ? gridResult : undefined
  const logicalSize = on && (logicalWidth || logicalHeight) ? { width: Number(logicalWidth), height: Number(logicalHeight) } : undefined
  const logicalWhy = logicalSize && ![logicalSize.width, logicalSize.height].every((n) => Number.isInteger(n) && n >= 1 && n <= PIXEL_LOGICAL_SIZE_MAX)
    ? `논리 크기의 가로·세로를 각각 1~${PIXEL_LOGICAL_SIZE_MAX}px로 적어 주세요.`
    : logicalSize && gridFound && (logicalSize.width > gridFound.source.width || logicalSize.height > gridFound.source.height)
      ? '논리 크기를 원본 PNG 이하로 적어 주세요.' : null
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
  const fitText = gridFound ? `기준 키 ${gridFound.characterHeight}px에 맞는 크기는 ${gridFound.suggested.width}×${gridFound.suggested.height}px입니다.` : ''
  const gridText = gridBusy ? '시안의 픽셀 격자를 검사합니다…'
    : !gridVersion ? '격자를 검사할 디자인 확정 판이 필요합니다.'
    : gridFound ? gridFound.fromScene
      ? `${gridFound.coarse ? `찾은 ${gridFound.logical.width}×${gridFound.logical.height} 격자는 확신이 낮고 너무 거칠어 쓰지 않습니다. `
          : gridFound.found ? `${gridFound.logical.width}×${gridFound.logical.height} 격자를 찾았습니다. 쓰려면 그림 칸 크기에서 고르세요. ` : ''}${
        gridFound.suggested.width === gridFound.source.width && gridFound.suggested.height === gridFound.source.height
          ? `${gridIs} 3D 렌더라 격자 대신 기준 키로 맞춥니다. 본체가 기준 키 ${gridFound.characterHeight}px보다 작아, 「자동」이면 원본 ${gridFound.source.width}×${gridFound.source.height}px를 그대로 씁니다.`
          : `${gridIs} 3D 렌더라 격자 대신 기준 키로 맞춥니다. 「자동」이면 ${gridFound.suggested.width}×${gridFound.suggested.height}px로 줄여 기준 키 ${gridFound.characterHeight}px에 맞춥니다.`}`
      : gridFound.coarse
        ? `${gridLabel}에서 찾은 ${gridFound.logical.width}×${gridFound.logical.height} 격자는 확신이 낮고 거칩니다. 그대로 보내면 큰 블록이 될 수 있습니다. ${fitText}`
        : gridFound.found
          ? `${gridLabel}에서 ${gridFound.logical.width}×${gridFound.logical.height} 격자를 찾았습니다. ${fitText}`
          : `${gridLabel}에서 격자를 찾지 못했습니다. 원본 ${gridFound.source.width}×${gridFound.source.height}px를 줄일 크기를 고를 수 있습니다. ${fitText}`
    : gridResult && !gridResult.ok ? gridResult.error : '칸을 복원하기 어렵다면 그림 칸 크기를 골라 줄일 수 있습니다.'
  const currentText = current ? `지금 판은 ${current.width}×${current.height}px입니다. ` : ''
  const swatchText = `「자동」은 시안에서 픽셀 격자를 찾습니다. 칸이 또렷하지 않아 실패하면 「재질 견본 ${swatch}×${swatch}」를 골라 시안을 그 크기로 줄이세요.`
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
    <p className="hint" aria-live="polite">{currentText}{swatch ? swatchText : gridText}</p>
  </div> : null
  return { logicalSize, why: logicalWhy, node }
}
