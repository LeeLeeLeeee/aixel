import { describe, expect, it } from 'vitest'
import { excess, figureFloor, misfitText, walkRows, type AlphaPicture } from '../../src/renderer/stage/holdPlan'

/** A 16-wide picture painted on columns 5–10 from row 2 to row `floor` (the figure's last row). */
function figure(floor: number): AlphaPicture {
  const width = 16, height = 32
  const alpha = new Uint8Array(width * height)
  for (let y = 2; y <= floor; y++) for (let x = 5; x <= 10; x++) alpha[y * width + x] = 255
  return { width, height, alpha }
}

describe('한 장 움직이기 rows (M15c 리뷰 2)', () => {
  it('stops a fitting cut before its moved rows would cover the floor', () => {
    const p = figure(24)
    expect(figureFloor(p)?.floor).toBe(24)
    // Rows 0–16 moved down 3: taking rows in stops at 20, where row 20 lands on row 23, just above the floor.
    const score = (n: number) => excess(p, 24, 0, n, 0, 3)
    expect(walkRows(16, 23, score)).toBe(20)
    expect(misfitText(p, 24, 0, 23, 0, 3)).toBe('이 행까지 옮기면 바닥 줄을 덮어 여기서 멈춥니다')
  })

  it('lets a cut already out of range (a new base with a higher floor) be dragged back into range', () => {
    // Planned on a floor at 31 (아래 행 26, down 3); the new base's floor is 24.
    const p = figure(24)
    const score = (n: number) => excess(p, 24, 0, n, 0, 3)
    expect(score(26)).toBeGreaterThan(0)
    expect(walkRows(26, 20, score)).toBe(20)
    expect(score(20)).toBe(0)
    expect(misfitText(p, 24, 0, 20, 0, 3)).toBe('')
    // Part of the way back is taken too; from the fitting 20, growing again is not.
    expect(walkRows(26, 23, score)).toBe(23)
    expect(walkRows(20, 23, score)).toBe(20)
  })

  it('also eases a cut moved off the side', () => {
    const p = figure(24)
    // Moved 6 cells right, the figure's right edge (10) lands at 16, one past the picture; rows alone cannot fix it,
    // and they still may be taken out.
    const score = (n: number) => excess(p, 24, 0, n, 6, 0)
    expect(walkRows(10, 4, score)).toBe(4)
    expect(misfitText(p, 24, 0, 4, 6, 0)).toBe('이 행까지 옮기면 그림 칸 밖으로 나가 여기서 멈춥니다')
  })
})
