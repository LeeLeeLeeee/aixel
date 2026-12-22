import { describe, expect, it } from 'vitest'
import { drawPoseFit, guideImage } from '../../src/core/methods/pixel/mannequin'
import { blankImage, setPixel } from '../../src/core/png'
import { measurePose } from '../../src/core/stages/poseSheet'
import { motionButtonFor } from '../../src/renderer/stage/stageModel'
import { drawnWhole, type PoseSession } from '../../src/shared/motionPose'
import type { StageView } from '../../src/shared/stages'

describe('W132 부위 없이 모형만 확정한 캐릭터', () => {
  it('팔을 벌린 그림에서 모형의 머리가 조금 낮아도 팔 너비를 머리로 재지 않는다', () => {
    const box = blankImage(64, 64)
    for (let y = 8; y < 56; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
    // Drawn from a lower angle than the game's: the 모형 put on it has its head lower.
    const drawn = drawPoseFit('humanoid', { azimuth: 0, elevation: 30 }, box, true)
    const picture = guideImage(drawn, drawn.rest, 64, 64, { joints: false })
    const fit = drawPoseFit('humanoid', { azimuth: 0, elevation: 50 }, picture, true)
    expect(measurePose({ fit, picture }, fit, picture)!.head.width).toBeLessThan(16)
  })

  it('서 있기는 부위가 있으면 부위로, 없으면 새로 그린다', () => {
    const session = (ready: boolean) => ({
      copies: [{ id: 'm', name: '서 있기' }], directions: [{ dir: 's', ready, drawable: true }], view: { id: 'm', document: { cuts: [] } }
    }) as unknown as PoseSession
    expect(drawnWhole(session(true))).toBe(false)
    expect(drawnWhole(session(false))).toBe(true)
  })

  it('모형을 확정하면 부위 없이도 동작 화면을 연다', () => {
    const stage = (id: string, version = 0) => ({ def: { id }, versions: version ? [{ version }] : [] }) as unknown as StageView
    expect(motionButtonFor([stage('04-touch', 1), stage('mannequin'), stage('06-parts')], new Map()).why).toContain('부위')
    expect(motionButtonFor([stage('04-touch', 1), stage('mannequin', 1), stage('06-parts')], new Map()).why).toBeNull()
  })
})
