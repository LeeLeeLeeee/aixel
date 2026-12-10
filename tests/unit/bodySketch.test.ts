import { describe, expect, it } from 'vitest'
import { readBodySketchStructure } from '../../src/shared/bodySketch'
import { SKETCH_COLOURS, sketchColours } from '../../src/shared/bodySketchColours'

const part = { id: 'body', label: '몸통', parent: null, color: '#E6194B', joint: [10, 20], tip: [30, 20] }

describe('그림 구조 글', () => {
  it('선택적인 이름과 크기가 없어도 그림의 구조를 읽는다', () => {
    expect(readBodySketchStructure({ parts: [part] })).toEqual({ parts: [part] })
  })

  it('나무의 중복과 빠진 부모는 이후 보정에 맡긴다', () => {
    const parts = [part, { ...part, parent: 'missing' }]
    expect(readBodySketchStructure({ label: '몸', width: 100, height: 50, parts }).parts).toEqual(parts)
  })

  it('빈 부위, 잘못된 색과 좌표를 거절한다', () => {
    expect(() => readBodySketchStructure({ parts: [] })).toThrow('부위가 없습니다')
    expect(() => readBodySketchStructure({ parts: [{ ...part, color: 'red' }] })).toThrow('색이 올바르지 않습니다')
    expect(() => readBodySketchStructure({ parts: [{ ...part, tip: [0, Infinity] }] })).toThrow('좌표가 올바르지 않습니다')
  })

  it('먼 쪽의 회색을 쓰지 않고 15개 뒤에도 색을 겹치지 않는다', () => {
    const colours = sketchColours(64)
    expect(colours.slice(0, 15)).toEqual([...SKETCH_COLOURS])
    expect(new Set(colours).size).toBe(64)
    for (const color of colours) {
      const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
      expect(Math.max(...rgb) - Math.min(...rgb)).toBeGreaterThan(20)
    }
  })
})
