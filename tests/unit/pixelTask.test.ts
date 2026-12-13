import { describe, expect, it } from 'vitest'
import type { PixelTaskView } from '../../src/shared/characterTasks'
import type { RunResult } from '../../src/shared/runs'
import type { StageView } from '../../src/shared/stages'
import { pixelPrepareKey, runClash } from '../../src/renderer/stage/tasks/PixelTask'

const stage = (draftHash: string | null, versionHash: string | null): StageView => ({
  draft: draftHash ? { documentHash: draftHash } : null,
  versions: versionHash ? [{ documentHash: versionHash }] : []
}) as unknown as StageView

describe('픽셀 손질: 후보 준비와 AI 결과의 겹친 칸', () => {
  it('픽셀 그림이 있고 잠기지 않았고 아직 준비 안 됐을 때만 준비한다', () => {
    expect(pixelPrepareKey({ lockedWhy: null }, null, stage('d', 'v'))).toBe('d')
    expect(pixelPrepareKey({ lockedWhy: null }, null, stage(null, 'v'))).toBe('v')
    expect(pixelPrepareKey({ lockedWhy: null }, null, stage(null, null))).toBeNull()
    expect(pixelPrepareKey({ lockedWhy: '디자인 고르기를 먼저 확정해 주세요.' }, null, stage('d', null))).toBeNull()
    expect(pixelPrepareKey({ lockedWhy: null }, {} as PixelTaskView, stage('d', null))).toBeNull()
    expect(pixelPrepareKey({ lockedWhy: null }, null, undefined)).toBeNull()
  })

  it('AI 결과는 받은 해시와 지금 최종 그림, 막힌 까닭을 그대로 넘긴다', () => {
    expect(runClash(null, 'final')).toBeNull()
    const result = { aiHash: 'ai', draftHash: 'draft', afterPreview: 'after', overlaps: [{ x: 1, y: 2 }], pixelClashBlockedWhy: '크기가 다릅니다' } as unknown as RunResult
    expect(runClash(result, 'final')).toEqual({
      proposalHash: 'ai', draftHash: 'draft', beforePreview: 'final', afterPreview: 'after', overlaps: [{ x: 1, y: 2 }], blockedWhy: '크기가 다릅니다'
    })
    expect(runClash({ ...result, pixelClashBlockedWhy: undefined }, null)?.blockedWhy).toBeNull()
  })
})
