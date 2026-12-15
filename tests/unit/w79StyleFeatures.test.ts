import { describe, expect, it } from 'vitest'
import { parseStyleFeatures, styleFeatureLines } from '../../src/core/stages/stylePrompts'

// W79pxui: a 남길 특징 the person added has a name and a box but no note; 이미지 개선 and 픽셀화 take it by its name.
describe('남길 특징 without a note', () => {
  const size = { width: 100, height: 100 }

  it('is taken with an empty note, and a missing one is still refused', () => {
    const [added] = parseStyleFeatures([{ id: 'boot', name: '장화', note: '', box: { x: 10, y: 80, width: 20, height: 15 } }], size)
    expect(added).toEqual({ id: 'boot', name: '장화', note: '', box: { x: 10, y: 80, width: 20, height: 15 } })
    expect(() => parseStyleFeatures([{ id: 'boot', name: '장화', box: { x: 10, y: 80, width: 20, height: 15 } }], size)).toThrow('특징 설명')
  })

  it('goes into the request lines by its name, a noted one with its note', () => {
    const features = parseStyleFeatures([
      { id: 'eye', name: '눈', note: '얼굴 경계', box: { x: 40, y: 15, width: 15, height: 8 } },
      { id: 'boot', name: '장화', note: '', box: { x: 10, y: 80, width: 20, height: 15 } }
    ], size)
    expect(styleFeatureLines(features)).toBe('- 눈 (40, 15, 15×8): 얼굴 경계\n- 장화 (10, 80, 20×15)')
  })
})
