import { describe, expect, it } from 'vitest'
import { canvasBackground, gridColors, hoverBadgePlacement } from '../../src/renderer/editor/canvasDisplay'

describe('편집기 캔버스 배경', () => {
  it('저장한 배경을 읽고, 값이 없거나 모르면 체크 무늬를 쓴다', () => {
    expect(canvasBackground('white')).toBe('white')
    expect(canvasBackground('black')).toBe('black')
    expect(canvasBackground(null)).toBe('checker')
    expect(canvasBackground('other')).toBe('checker')
  })

  it('흰 배경과 검은 배경 모두 어두운 선과 밝은 선을 함께 쓴다', () => {
    const dark = expect.stringMatching(/^rgba\(0, 0, 0, /)
    const light = expect.stringMatching(/^rgba\(255, 255, 255, /)
    expect(gridColors('white')).toEqual([dark, light])
    expect(gridColors('black')).toEqual([light, dark])
  })
})

describe('편집기 이름표 자리', () => {
  const visible = { x: 40, y: 30, width: 160, height: 100 }

  it('보이는 영역 왼쪽에서는 오른쪽, 오른쪽 아래에서는 왼쪽 위에 공간을 잡는다', () => {
    expect(hoverBadgePlacement({ x: 50, y: 40 }, visible, 250)).toEqual({ left: 56, top: 46, maxWidth: 144 })
    expect(hoverBadgePlacement({ x: 194, y: 126 }, visible, 250)).toEqual({ right: 62, top: 100, maxWidth: 148 })
  })

  it('스크롤로 가려진 칸에는 이름표를 띄우지 않는다', () => {
    expect(hoverBadgePlacement({ x: 39, y: 50 }, visible, 250)).toBeNull()
  })

  it('아주 작은 그림에서는 비좁은 옆 공간 대신 판 너비를 쓴다', () => {
    expect(hoverBadgePlacement({ x: 14, y: 10 }, { x: 0, y: 0, width: 28, height: 40 }, 28)).toEqual({ left: 0, top: 16, maxWidth: 28 })
    expect(hoverBadgePlacement({ x: 8, y: 8 }, { x: 0, y: 0, width: 16, height: 16 }, 16)).toBeNull()
  })
})
