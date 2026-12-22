import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PLAN_RESULT_TEXT } from '../../src/core/stages/plannedMotion'
import type { MotionView } from '../../src/shared/motions'
import { clearMotionRedoDraft, motionRedoDraftKey, motionRedoReason, parseMotionRedoRules, readMotionRedoDraft, saveMotionRedoDraft } from '../../src/renderer/stage/motionRedoReason'

const parsed = parseMotionRedoRules({ text: readFileSync('resources/rules/motionRedoReason.json', 'utf8') })
if ('error' in parsed) throw new Error(parsed.error)
const { rules } = parsed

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
      { frameId: 'c3', text: '3번: 팔의 위치 변화가 두드러짐', check: 'drawn', rule: 'jitter', notice: true }
    ],
    review: {
      tool: 'claude', measurements: [{ top: null, bottom: null, areaPercent: 0 }],
      report: '1번째 보기 · 요청대로 보임 예 · 자연스러움 아니요\n- 4번 컷 · 몸통 · 종류를 저장하지 않은 지적 (바로 보임)',
      issues: [
        { frame: 4, kind: 'transition', part: '전체', note: '2번에서 3번으로 이어질 때 팔 움직임이 갑작스럽습니다', obvious: true },
        { frame: 4, kind: 'rhythm', part: '전체', note: '동작 중간에서 템포가 달라짐', obvious: true },
        { frame: 4, kind: 'silhouette', part: '몸통', note: '몸 너비가 다른 컷보다 작음(11픽셀)', obvious: true },
        { frame: 4, kind: 'silhouette', part: '몸통', note: '몸 너비가 다른 컷보다 작음(11픽셀)', obvious: true },
        { frame: 4, kind: 'features', part: '외곽선', note: '팔 뒤에 선이 겹침', obvious: false }
      ]
    }
  }
}

describe('motionRedoReason', () => {
  it('잘못된 JSON이나 정규식의 이유를 보여 준다', () => {
    const raw = readFileSync('resources/rules/motionRedoReason.json', 'utf8')
    for (const pattern of ['[', '(a+)+$']) {
      const text = raw.replace('"pattern": "그림이 비어 있|^그림 없음$"', `"pattern": "${pattern}"`)
      expect(parseMotionRedoRules({ text })).toEqual({ error: '다시 요청 분류 규칙 파일의 형식이 올바르지 않습니다.' })
    }
    expect(parseMotionRedoRules({ text: '{' })).toHaveProperty('error')
  })

  it('긴 지적은 분류에서 제외하고 앞부분을 남긴다', () => {
    const view = findings()
    view.rigFailures = [{ frameId: 'c4', text: '바닥' + '가'.repeat(2048), check: 'drawn', notice: true }]
    const lines = motionRedoReason(view, ['c4'], rules).split('\n')
    expect(lines[0]).toContain('몸 너비가 다른 컷보다 작음')
    expect(lines[2]).toMatch(/바닥가+…, 지적한 부분을 자세와 기준 그림에 맞게 수정하게$/)
    expect(lines[2].length).toBeLessThan(600)
  })

  it('넘친 컷과 이어진 컷은 단추 안내를 빼고 고칠 점만 보낸다 (W137)', () => {
    const view = findings()
    view.drawnBlocks = [`3번 컷 · ${PLAN_RESULT_TEXT.over([6, 0])}`, `4번 컷 · ${PLAN_RESULT_TEXT.joined}`]
    view.rigFailures = []
    view.review = null
    const reason = motionRedoReason(view, ['c3', 'c4'], rules)
    expect(reason).toContain('캔버스보다 가로 6칸 넘침, 그림이 캔버스 안에 들어오게')
    expect(reason).toContain('옆 컷과 닿지 않게 자기 칸 안에 그리게')
    expect(reason).not.toMatch(/넓히기|다시 요청|눌러|누르거나/)
  })

  it('크기 막힘의 화면 안내 대신 고칠 점을 보낸다', () => {
    const view = findings()
    view.drawnBlocks = [`3번 컷 · ${PLAN_RESULT_TEXT.size}`]
    view.rigFailures = []
    view.review = null
    const reason = motionRedoReason(view, ['c3'], rules)
    expect(reason).toContain('머리와 몸을 기준 그림과 같은 크기로 그리게')
    expect(reason).not.toContain('편집 메뉴')
  })

  it('고른 컷의 막힘과 그림 지적만 번호순으로 한 줄씩 채운다', () => {
    const view = findings()
    const rejected = ['3번 컷 · 19칸이 캔버스 밖으로 잘립니다', '2번 컷 · 17칸이 캔버스 밖으로 잘립니다']
    expect(motionRedoReason(view, ['c4', 'c3'], rules, rejected).split('\n')).toEqual([
      '컷 3: 그림이 컷 2의 그림과 같습니다, 이 컷의 자세에 맞춰 따로 그리게',
      '컷 3: 가장 낮은 칸이 59행 (바닥 62행), 디딘 곳을 자세 그림의 바닥선에 맞게',
      '컷 3: 19칸 잘림, 캔버스 안에 들어오게',
      '컷 4: 몸통 · 몸 너비가 다른 컷보다 작음(11픽셀), 몸의 크기를 다른 컷과 맞게',
      '컷 4: 외곽선 · 팔 뒤에 선이 겹침, 지적한 부분을 자세와 기준 그림에 맞게 수정하게'
    ])
    const all = motionRedoReason(view, view.frames.map(({ id }) => id), rules, rejected)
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
    const reason = motionRedoReason(view, ['c3'], rules)
    expect(reason.split('\n')).toHaveLength(8)
    expect(reason).toContain('바닥선이 4칸 어긋남')
    expect(reason).toContain('19칸 잘림')
    expect(reason).toContain('외곽선 2칸')
    expect(reason).not.toContain('외곽선 3칸')
  })

  it('동작 전체 지적은 특정 컷에 붙이지 않는다', () => {
    const view = findings()
    view.review?.issues?.push(
      { frame: null, kind: 'silhouette', part: '몸통', note: '외곽선의 모양이 다름', obvious: true },
      { frame: null, kind: 'rhythm', part: '전체', note: '박자가 너무 빠름', obvious: true }
    )
    const reason = motionRedoReason(view, ['c4'], rules)
    expect(reason).toContain('전체: 몸통 · 외곽선의 모양이 다름')
    expect(reason).not.toContain('컷 4: 몸통 · 외곽선의 모양이 다름')
    expect(reason).not.toContain('박자가 너무 빠름')
  })

  it('종류 정보가 없는 그림 검토 글을 추측해서 채우지 않는다', () => {
    const view = findings()
    delete view.review?.issues
    expect(motionRedoReason(view, ['c4'], rules)).toBe('')
  })
})

describe('동작 재요청 글 보존', () => {
  const scope = ['/root', 'asset', 'motion-id'] as const
  const ids = (...order: string[]) => order.map((id) => ({ id }))

  it('전체 컷 순서를 바꾸거나 고른 컷 앞의 컷을 지우면 줄 번호를 다시 붙인다', () => {
    const all = motionRedoDraftKey(...scope, ['a', 'b', 'c'])
    const only = motionRedoDraftKey(...scope, ['c'])
    const frames = ids('a', 'b', 'c')
    saveMotionRedoDraft(all, '컷 1: 외곽선 정리\n컷 3: 앞팔 길이 수정\n기준 그림도 참고', frames, ['a', 'b', 'c'])
    saveMotionRedoDraft(only, '컷 3: 앞팔만 수정', frames, ['c'])
    expect(motionRedoDraftKey(...scope, ['b', 'c', 'a'])).toBe(all)
    expect(readMotionRedoDraft(all, ids('b', 'c', 'a'))).toBe('컷 3: 외곽선 정리\n컷 2: 앞팔 길이 수정\n기준 그림도 참고')
    expect(readMotionRedoDraft(only, ids('b', 'c'))).toBe('컷 2: 앞팔만 수정')
    clearMotionRedoDraft(only)
    expect(readMotionRedoDraft(only, frames)).toBeUndefined()
  })

  it('빈 글도 같은 컷과 같은 레이어의 같은 영역에만 복원한다', () => {
    const frames = ids('a', 'b')
    const region = { layerId: 'ink', first: { x: 1, y: 2 }, last: { x: 3, y: 4 } }
    const key = motionRedoDraftKey(...scope, ['a'], region)
    saveMotionRedoDraft(key, '', frames, ['a'])
    expect(readMotionRedoDraft(key, frames)).toBe('')
    expect(readMotionRedoDraft(motionRedoDraftKey(...scope, ['a']), frames)).toBeUndefined()
    expect(readMotionRedoDraft(motionRedoDraftKey(...scope, ['b'], region), frames)).toBeUndefined()
    expect(readMotionRedoDraft(motionRedoDraftKey(...scope, ['a'], { ...region, layerId: 'fx' }), frames)).toBeUndefined()
    expect(readMotionRedoDraft(motionRedoDraftKey(...scope, ['a'], { ...region, last: { x: 3, y: 5 } }), frames)).toBeUndefined()
  })
})
