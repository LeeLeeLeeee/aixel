import { parseRigLookAnswer } from '../../src/core/stages/rigLook'
import { describe, expect, it } from 'vitest'
import { parseStyleFeatures, styleFeatureLines, suggestedStyleFeatures } from '../../src/core/stages/stylePrompts'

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

it('keeps valid suggestions in their original positions when one box is outside the design', () => {
  const box = { x: 1, y: 2, width: 3, height: 4 }
  const feature = { name: '장화', note: '노란색', box }
  const answer = JSON.stringify([feature, { ...feature, box: { ...box, x: 10 } }, feature])
  expect(suggestedStyleFeatures(answer, { width: 10, height: 10 })).toMatchObject({
    features: [{ id: 'feature-1' }, { id: 'feature-3' }], warnings: [expect.stringContaining('2번')]
  })
})

it('keeps a valid part finding and reports the rejected reply entry', () => {
  const finding = { part: 'torso', kind: '잘린 면', pose: 'rest', severity: 'visible', note: '이음새가 보입니다.' }
  const raw = JSON.stringify({ problems: [finding, { ...finding, part: 'unknown' }] })
  expect(parseRigLookAnswer(raw, ['torso'])).toMatchObject({
    problems: [finding], warnings: [expect.stringContaining('unknown')]
  })
})
