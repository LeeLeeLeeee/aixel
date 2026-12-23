import { describe, expect, it } from 'vitest'
import { blankImage, setPixel } from '../../src/core/png'
import { cutPictureNotes, poseHeightNote } from '../../src/core/stages/plannedMotion'
import { planNoteChecks } from '../../src/renderer/workspace/checkList'

const cut = { cutId: 'c1', durationMs: 100, poseText: '', grounded: true }
const rules = { heightTolerance: 3, footTolerance: 2 }
const body = (height: number, spear = 0) => {
  const image = blankImage(48, 48)
  for (let y = 46 - height + 1; y <= 46; y++) {
    for (let x = 10; x < 20; x++) setPixel(image, x, y, '#604020')
  }
  for (let y = 46 - spear + 1; y <= 46; y++) setPixel(image, 20, y, '#604020')
  return image
}

describe('동작의 몸 크기 알림', () => {
  it('그 컷의 자세만큼 낮아진 컷은 넘어가고 모형 자세 없는 컷의 키 검사는 유지한다', () => {
    const base = body(35, 42)
    expect(poseHeightNote(body(12), cut.cutId, 12)).toBeNull()
    expect(cutPictureNotes(body(12), cut, base, null, rules)).toEqual([
      { cutId: 'c1', level: 'note', text: '키 12칸(기준 42칸)' }
    ])
  })

  it('몸 위로 뻗은 가는 무기 때문에 작아진 몸의 알림이 사라지지 않는다', () => {
    const warning = poseHeightNote(body(24, 42), cut.cutId, 36)!
    expect(warning).toMatchObject({ cutId: 'c1', level: 'note', text: '몸 높이 24칸(모형 자세 36칸)' })
    expect(planNoteChecks([warning], [cut])[0]).toMatchObject({ level: 'size', spot: { frameId: 'c1' } })
  })
})
