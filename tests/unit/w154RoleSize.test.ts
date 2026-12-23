import { describe, expect, it } from 'vitest'
import { latestBodyPlan, readBodyPlan, BODY_EXAMPLES } from '../../src/shared/bodyPlan'
import { boardForReach, reachCut, reachCutWords, roleHeight, ROLE_IDS } from '../../src/shared/characterRole'
import { initialDrawPose } from '../../src/shared/drawPose'
import { modelView, resolvePose, type MannequinTemplate } from '../../src/shared/mannequin'
import { drawingProfile, parseGameProfile } from '../../src/core/profile'
import { measureReach } from '../../src/renderer/library/direct/reach'

const side = modelView('side', 'biped')
const standing = (plan: MannequinTemplate) => measureReach(plan, side, resolvePose(plan, initialDrawPose(plan, side, false)))
const example = (id: string): MannequinTemplate => {
  const found = BODY_EXAMPLES.find((entry) => entry.id === id)!
  return readBodyPlan({ ...found.plan, id: `~example-${id}`, version: 1 }, found.label)
}

describe('W154 D2 역할별 키와 여백', () => {
  it('게임 화면 높이에서 역할마다 키를 제안한다', () => {
    const at = (screen: number) => ROLE_IDS.map((role) => roleHeight(role, screen))
    expect(at(270)).toEqual([62, 54, 97, 176])
    expect(at(360)).toEqual([83, 72, 130, 234])
    expect(at(400)).toEqual([92, 80, 144, 260])
    // 960×540부터는 주인공이 화면의 16%입니다(W195).
    expect(at(540)).toEqual([87, 76, 136, 246])
  })

  it('화면 높이는 있을 때만 읽고, 에셋에 남기는 프로필에는 넣지 않는다', () => {
    const raw = { schemaVersion: 1, gameId: 'g', version: 1, view: 'side', tileSize: null, palette: null, style: null, referenceHeight: 48, characters: [], items: [] }
    expect(parseGameProfile(raw)).not.toHaveProperty('screenHeight')
    const read = parseGameProfile({ ...raw, screenHeight: 270 })
    expect(read.screenHeight).toBe(270)
    expect(drawingProfile(read)).toEqual(parseGameProfile(raw))
  })

  it('키 264에 높이 288이면 든 주먹이 잘린다고 알리고, 들어가는 캔버스를 낸다', () => {
    for (const plan of [latestBodyPlan('humanoid')!, example('gorilla')]) {
      const reach = standing(plan)
      expect(reach.measured).toBe(true)
      expect(reach.up).toBeGreaterThan(1.1)
      expect(reachCut(264, { width: 480, height: 288 }, reach)?.up).toBeGreaterThan(0)
      expect(reachCutWords(264, { width: 480, height: 288 }, reach)).toMatch(/^팔이나 무기를 뻗으면 위로 \d+칸 잘릴 수 있음$/)
      expect(reachCut(264, boardForReach(264, reach), reach)).toBeNull()
    }
  })

  it('32×24 캔버스의 키 20 날개 몸은 잘린다고 알린다', () => {
    const reach = standing(example('dragon'))
    expect(reachCut(20, { width: 32, height: 24 }, reach)).not.toBeNull()
    expect(reachCut(20, boardForReach(20, reach), reach)).toBeNull()
  })

  it('팔이 없는 몸은 머리 위 3할을 어림으로 남긴다', () => {
    const reach = { up: 1.3, wide: 0.6, measured: false }
    expect(reachCutWords(100, { width: 104, height: 104 }, reach)).toBe('동작에 따라 위로 27칸 잘릴 수 있음')
    expect(boardForReach(100, reach)).toEqual({ width: 64, height: 136 })
  })
})
