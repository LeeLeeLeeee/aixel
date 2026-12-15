import { describe, expect, it } from 'vitest'
import type { PixelTaskView } from '../../src/shared/characterTasks'
import type { RunResult } from '../../src/shared/runs'
import type { StageView } from '../../src/shared/stages'
import { FROM_DESIGN_WAITING, fromDesignButton, pixelPrepareKey, pixelWorkCandidate, runClash } from '../../src/renderer/stage/tasks/PixelTask'
import { touchOnlyPicture } from '../../src/renderer/stage/stageModel'
import { upstreamText, type PixelUpstreamPick } from '../../src/renderer/stage/tasks/PixelUpstream'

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

  // fix5 리뷰 1: 실제 녹 병정에는 받을지 정하지 않은 픽셀 실행 결과가 있다. 그 결과가 먼저고, 새로 만들기는 까닭과 함께 꺼진다.
  it('확정한 디자인으로 픽셀 원본 만들기는 기다리는 실행 결과가 있으면 꺼지고 까닭을 말한다', () => {
    expect(fromDesignButton({ fromDesign: 1 }, null, null, false)).toEqual({ version: 1, lockedWhy: null })
    expect(fromDesignButton({ fromDesign: 1 }, null, null, true)).toEqual({ version: 1, lockedWhy: FROM_DESIGN_WAITING })
    expect(fromDesignButton({ fromDesign: null }, null, null, true)).toBeNull()
    expect(fromDesignButton({ fromDesign: 1 }, {} as PixelTaskView, null, false)).toBeNull()
  })

  it('픽셀 원본 없이 손질만 있으면 잠긴 픽셀 손질에 손질 그림을 보이고 일 띠에서 열린다', () => {
    const at = (id: string, draft: string | null, versions: string[]) => ({
      def: { id, label: id === '04-touch' ? '손질' : '픽셀' },
      draft: draft ? { documentHash: 'd', preview: draft } : null,
      versions: versions.map((preview, i) => ({ version: i + 1, documentHash: `v${i}`, preview }))
    }) as unknown as StageView
    const locked = { id: 'pixel' as const, lockedWhy: '그림 한 장으로 만든 캐릭터라 픽셀 원본이 없습니다.' }
    expect(touchOnlyPicture(locked, [at('02-pixel', null, []), at('04-touch', null, ['a', 'b'])])).toEqual({ name: '손질 2판', src: 'b' })
    expect(touchOnlyPicture(locked, [at('02-pixel', null, []), at('04-touch', 'w', ['a'])])).toEqual({ name: '손질 작업본', src: 'w' })
    // A design-first character before its design: nothing to show. With a 픽셀 원본 or unlocked: the usual task.
    expect(touchOnlyPicture(locked, [at('02-pixel', null, []), at('04-touch', null, [])])).toBeNull()
    expect(touchOnlyPicture(locked, [at('02-pixel', 'p', []), at('04-touch', null, ['a'])])).toBeNull()
    expect(touchOnlyPicture({ ...locked, lockedWhy: null }, [at('02-pixel', null, []), at('04-touch', null, ['a'])])).toBeNull()
    // Only 픽셀 손질: another locked task keeps its closed card.
    expect(touchOnlyPicture({ ...locked, id: 'pose' }, [at('02-pixel', null, []), at('04-touch', null, ['a'])])).toBeNull()
  })

  it('앞 판 선택이 열려 있으면 후보를 준비하지 않는다', () => {
    const upstream: PixelUpstreamPick = { sourceHash: 's', beforePreview: null, afterPreview: null, keepBlockedWhy: null, modifiedCells: 3 }
    expect(pixelPrepareKey({ lockedWhy: null }, null, stage('d', 'v'), upstream)).toBeNull()
  })

  it('앞 판 선택 글: 유지가 막힌 까닭, 버릴 픽셀 수, 세지 못한 경우', () => {
    const upstream: PixelUpstreamPick = { sourceHash: 's', beforePreview: null, afterPreview: null, keepBlockedWhy: null, modifiedCells: 3 }
    expect(upstreamText(upstream, false)).toContain('직접 칠한 픽셀 3개')
    expect(upstreamText({ ...upstream, keepBlockedWhy: '크기가 바뀌었습니다.' }, false)).toContain('크기가 바뀌었습니다.')
    expect(upstreamText({ ...upstream, modifiedCells: null }, true)).toContain('직접 칠한 픽셀 수를 세지 못함')
    expect(upstreamText(upstream, true)).toContain('직접 칠한 픽셀 3개')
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

// W79F 리뷰 5: 대표 그림과 나란히 follows the 시안 of the design version the pixel work came from.
describe('pixelWorkCandidate', () => {
  const ref = (stageId: string, version: number) => ({ assetId: 'a', stageId, version, hash: 'h' })
  const design = { def: { id: '01-design' }, draft: null, versions: [], design: { confirmed: [{ version: 1, candidateId: 'c1' }, { version: 2, candidateId: 'c2' }] } }
  const pixel = (draft: unknown, versions: unknown[] = []) => ({ def: { id: '02-pixel' }, draft, versions, design: null })
  const stages = (...list: unknown[]) => list as Parameters<typeof pixelWorkCandidate>[0]

  it('작업본이 시작한 디자인 판의 시안', () => {
    expect(pixelWorkCandidate(stages(design, pixel({ startedFrom: ref('01-design', 1) })))).toBe('c1')
  })
  it('작업본이 없으면 마지막 픽셀 판이 만든 디자인 판의 시안', () => {
    expect(pixelWorkCandidate(stages(design, pixel(null, [{ inputs: [ref('01-design', 1)] }])))).toBe('c1')
  })
  it('알 수 없으면 마지막 디자인 판', () => {
    expect(pixelWorkCandidate(stages(design, pixel(null)))).toBe('c2')
  })
})
