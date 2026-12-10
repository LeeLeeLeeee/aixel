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

  it('단면과 두께는 없어도 읽고, 이상한 값은 보정하고 알림만 남긴다', () => {
    expect(readBodySketchStructure({ parts: [{ ...part, section: 'wide', depth: 1.8 }] })).toEqual({ parts: [{ ...part, section: 'wide', depth: 1.8 }] })
    const read = readBodySketchStructure({
      parts: [
        { ...part, section: ' FLAT ', depth: '0.5' },
        { ...part, id: 'fin', label: '지느러미', section: 'thin', depth: 0.1 },
        { ...part, id: 'tail', label: '꼬리', section: null, depth: 'thick' },
        { ...part, id: 'head', label: '머리', depth: 9 }
      ]
    })
    expect(read.parts.map(({ id, section, depth }) => [id, section, depth])).toEqual([
      ['body', 'flat', 0.5], ['fin', undefined, 0.3], ['tail', undefined, undefined], ['head', undefined, 3]
    ])
    expect(read.notes).toEqual([
      '지느러미: 모르는 단면이어서 둥근 단면으로 봅니다(「thin」)', '지느러미: 두께를 0.1에서 0.3으로 맞췄습니다',
      '꼬리: 두께가 숫자가 아니어서 뺐습니다(「thick」)', '머리: 두께를 9에서 3으로 맞췄습니다'
    ])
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
