import { describe, expect, it } from 'vitest'
import type { MotionView } from '../../src/shared/motions'
import { motionRedoReason } from '../../src/renderer/stage/motionRedoReason'

function findings(): Parameters<typeof motionRedoReason>[0] {
  const drawn = { state: 'drawn' as const, handEdited: false, poseChanged: false, pose: '' }
  const frames: MotionView['frames'] = ['c1', 'c2', 'c3', 'c4'].map((id) => ({ id, durationMs: 100, preview: '', drawn }))
  frames[0].drawn = { ...drawn, state: 'missing' }
  return {
    frames,
    drawnBlocks: ['아직 안 그린 컷 1번이 있습니다. 컷을 그린 뒤 확정합니다.', '컷 3 그림이 컷 2의 그림과 같습니다'],
    rigFailures: [
      { frameId: 'c3', text: '3번: 가장 낮은 칸이 59행 (바닥 62행)', check: 'drawn', rule: 'ground' },
      { frameId: 'c3', text: '2→3번: 디딤이 바뀜', check: 'plan', rule: 'swap', notice: true },
      { frameId: 'c3', text: '3번: 2→3번 사이 5칸 더 움직임 (떨림)', check: 'drawn', rule: 'jitter', notice: true },
      { frameId: 'c3', text: '2→3번: 너무 빨라 끊겨 보일 수 있음', notice: true }
    ],
    review: {
      tool: 'claude', measurements: [{ top: null, bottom: null, areaPercent: 0 }],
      report: [
        '자동으로 묶은 같은 지적',
        '- 4번 컷 · 몸통 · 몸 너비가 다른 컷보다 작음(11픽셀) / 4번 컷 · 몸통 · 몸 너비가 다른 컷보다 작음(11픽셀)',
        '1번째 보기 · 요청대로 보임 예 · 자연스러움 아니요',
        '- 4번 컷 · 몸통 · 몸 너비가 다른 컷보다 작음(11픽셀) (바로 보임)',
        '- 3번 컷 · 전체 · 너무 빨라 끊겨 보일 수 있음 (작은 문제)',
        '2번째 보기 · 요청대로 보임 예 · 자연스러움 아니요',
        '- 4번 컷 · 몸통 · 몸 너비가 다른 컷보다 작음(11픽셀) (바로 보임)',
        '- 4번 컷 · 외곽선 · 팔 뒤에 선이 겹침 (작은 문제)'
      ].join('\n')
    }
  }
}

describe('motionRedoReason', () => {
  it('고른 컷의 막힘과 그림 지적만 번호순으로 한 줄씩 채운다', () => {
    const view = findings()
    const rejected = ['3번 컷 · 19칸이 캔버스 밖으로 잘립니다', '2번 컷 · 17칸이 캔버스 밖으로 잘립니다']
    expect(motionRedoReason(view, ['c4', 'c3'], rejected).split('\n')).toEqual([
      '컷 3: 그림이 컷 2의 그림과 같습니다, 이 컷의 자세에 맞춰 따로 그리게',
      '컷 3: 가장 낮은 칸이 59행 (바닥 62행), 디딘 곳을 자세 그림의 바닥선에 맞게',
      '컷 3: 19칸 잘림, 캔버스 안에 들어오게',
      '컷 4: 몸통 · 몸 너비가 다른 컷보다 작음(11픽셀), 몸의 크기를 다른 컷과 맞게',
      '컷 4: 외곽선 · 팔 뒤에 선이 겹침, 지적한 부분을 자세와 기준 그림에 맞게 수정하게'
    ])
    const all = motionRedoReason(view, view.frames.map(({ id }) => id), rejected)
    expect(all.split('\n').slice(0, 2)).toEqual([
      '컷 1: 그림 없음, 자세 그림에 맞춰 그리게',
      '컷 2: 17칸 잘림, 캔버스 안에 들어오게'
    ])
  })

  it('그림 알림은 세 줄까지 고르고 모든 막힘을 유지한다', () => {
    const view = findings()
    view.rigFailures = [
      ...[1, 2, 3, 4].map((n) => ({ frameId: 'c3', text: `바닥선이 ${n}칸 어긋남`, check: 'plan' as const })),
      ...[1, 2, 3, 4].map((n) => ({ text: `3번: 외곽선 ${n}칸`, rule: 'clean', notice: true })),
      { frameId: 'c3', text: '3번: 19칸이 캔버스 밖으로 잘립니다', check: 'drawn', rule: 'fit', notice: true }
    ]
    const reason = motionRedoReason(view, ['c3'])
    expect(reason.split('\n')).toHaveLength(8)
    expect(reason).toContain('바닥선이 4칸 어긋남')
    expect(reason).toContain('19칸 잘림')
    expect(reason).toContain('외곽선 2칸')
    expect(reason).not.toContain('외곽선 3칸')
  })
})
