import { describe, expect, it } from 'vitest'
import { readBodySketchStructure } from '../../src/shared/bodySketch'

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
})
