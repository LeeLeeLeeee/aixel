import { describe, expect, it } from 'vitest'
import { cellsToPixels, lengthInCells, pixelsToCells, pixelSizeProblem, sizeLength, sizeWords } from '../../src/shared/pixelSize'

describe('픽셀화 크기', () => {
  it('게임 칸의 가로와 세로를 각 축의 px 크기로 환산한다', () => {
    expect(cellsToPixels('1.5', 24)).toBe(36)
    expect(cellsToPixels('1.5', 32)).toBe(48)
    expect(cellsToPixels('1.333', 32)).toBe(43)
    expect(pixelsToCells(36, 24)).toBe('1.5')
    expect(cellsToPixels(pixelsToCells(49, 24), 24)).toBe(49)
    expect(cellsToPixels('.', 32)).toBeNull()
    expect(cellsToPixels('-1', 32)).toBeNull()
  })

  it('게임 칸이 없으면 표시할 크기는 px로 읽고, 아이템은 긴 변으로 잰다', () => {
    const character = { width: 48, height: 64, characterHeight: 49 }
    const item = { kind: 'item' as const, width: 32, height: 32, longSide: 24 }
    expect(sizeWords(character)).toBe('48×64px · 키 49px')
    expect(sizeWords(item)).toBe('32×32px · 긴 변 24px')
    expect(sizeLength(item)).toEqual({ label: '긴 변', pixels: 24 })
    expect(lengthInCells(48, { width: 24, height: 32 })).toBe('1.5칸')
    expect(lengthInCells(24, { width: 24, height: 32 }, true)).toBe('가로 1칸 · 세로 0.75칸')
  })

  it('8–512px 및 키와 캔버스 세로의 2px 차이를 검사한다', () => {
    expect(pixelSizeProblem({ width: 8, height: 512, characterHeight: 510 })).toBeNull()
    expect(pixelSizeProblem({ width: 512, height: 10, characterHeight: 8 })).toBeNull()
    expect(pixelSizeProblem({ width: 512, height: 10, characterHeight: 9 })).toContain('최대 8px')
    expect(pixelSizeProblem({ width: 48, height: 513, characterHeight: 40 })).toContain('8–512px')
    expect(pixelSizeProblem({ width: 48, height: 64, characterHeight: 7 })).toContain('8–512px')
    expect(pixelSizeProblem({ width: 48.1, height: 64, characterHeight: 40 })).toContain('정수')
  })
})
