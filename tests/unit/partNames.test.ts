import { describe, expect, it } from 'vitest'
import { readRigChecks } from '../../src/core/stages/rigStages'
import { chainLabel, jointLabel, partNamesIn } from '../../src/shared/partNames'

// U5 (사용성 18, 20): joints, parts and chains are named on screen; ids stay in the files.
describe('부위 이름', () => {
  it('관절 점은 하는 일의 이름으로: 무릎, 팔꿈치, 손목, 끝', () => {
    expect(jointLabel('pivot', 'leg_l_lo')).toBe('왼 무릎')
    expect(jointLabel('pivot', 'arm_r_lo')).toBe('오른 팔꿈치')
    expect(jointLabel('pivot', 'fl_l_lo')).toBe('왼 앞 무릎')
    expect(jointLabel('pivot', 'hl_far_meta')).toBe('먼 뒷다리 발목 뿌리')
    expect(jointLabel('end', 'arm_l', '왼 아래팔')).toBe('왼 손목')
    expect(jointLabel('end', 'leg_r', '오른 정강이')).toBe('오른 발목')
    expect(jointLabel('end', 'fl_l', '왼 앞다리 아래')).toBe('왼 앞 발목')
    expect(jointLabel('end', 'hl_r', '오른 뒷다리 정강이')).toBe('오른 뒷 발목')
    expect(jointLabel('tip', 'head')).toBe('머리 끝')
    expect(jointLabel('pivot', 'tail_2')).toBe('꼬리 2 뿌리')
    expect(jointLabel('pivot', 'gizmo')).toBe('gizmo 뿌리')
  })

  it('손과 발의 뿌리와 사슬 끝을 다른 이름으로 표시한다', () => {
    expect(jointLabel('pivot', 'hand_l')).toBe('왼 손 뿌리')
    expect(jointLabel('pivot', 'foot_r')).toBe('오른 발 뿌리')
    expect(jointLabel('pivot', 'fl_l_foot')).not.toBe(jointLabel('end', 'fl_l', '왼 앞다리 아래'))
    expect(jointLabel('pivot', 'hl_r_meta')).not.toBe(jointLabel('end', 'hl_r', '오른 뒷다리 정강이'))
  })

  it('검사 글의 부위 ID만 이름으로 바꾸고 파일 이름과 모르는 낱말은 그대로', () => {
    expect(partNamesIn('그림 밖 관절: fl_l_lo (19, 17), arm_l_lo (29, 37)')).toBe('그림 밖 관절: 왼 앞다리 아래 (19, 17), 왼 아래팔 (29, 37)')
    expect(partNamesIn('빈 부위: head (review/flex-4x.png)')).toBe('빈 부위: 머리 (review/flex-4x.png)')
    expect(partNamesIn('skeleton.json에 rest가 없습니다')).toBe('skeleton.json에 rest가 없습니다')
  })

  it('사슬은 제 이름이 부위 낱말이면 그것, 아니면 처음과 끝 부위', () => {
    expect(chainLabel('fl_l', ['왼 앞다리 위', '왼 앞다리 아래'])).toBe('왼 앞다리')
    expect(chainLabel('chain_1', ['꼬리 1', '꼬리 2', '꼬리 3'])).toBe('꼬리 1–꼬리 3')
  })

  it('리그 검사는 이름으로 읽고, 다른 모델의 검토 줄은 부위 ID를 남긴다', () => {
    const [off, look] = readRigChecks([
      { id: 'offPicture', ok: false, detail: '그림 밖 관절: hl_l_shin (8, 17)' },
      { id: 'look-1', ok: false, detail: 'arm_l_lo · 손이 끊김' }
    ])
    expect(off.text).toBe('그림 밖 관절: 왼 뒷다리 정강이 (8, 17)')
    expect(look.text).toBe('arm_l_lo · 손이 끊김')
  })
})
