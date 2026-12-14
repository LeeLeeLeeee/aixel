import { describe, expect, it } from 'vitest'
import type { OverlapCell, RunCell } from '../../src/shared/runs'
import { onCut, runMergePaints } from '../../src/renderer/stage/runMerge'

const cell = (x: number, ai: string | null, extra: Partial<RunCell> = {}): RunCell => ({ layerId: 'body', frameId: 'f1', x, y: 0, base: null, ai, ...extra })
const overlap = (x: number, ai: string | null, extra: Partial<OverlapCell> = {}): OverlapCell => ({ ...cell(x, ai), mine: '#00ff00', ...extra })

describe('fix11 리뷰 2, 3 · 받으면 남을 그림', () => {
  it('paints the AI cells as the place shows and the 겹친 칸 picked 「AI 것」 only', () => {
    const result = { aiCells: [cell(0, '#ff0000', { shown: '#0000ff' }), cell(1, '#ff0000')], overlaps: [overlap(2, '#ff0000'), overlap(3, null)], rig: null }
    const keep = (c: OverlapCell) => (c.x === 3 ? 'ai' as const : 'mine' as const)
    expect(runMergePaints(result, keep, onCut('f1'))).toEqual([
      { x: 0, y: 0, color: '#0000ff' }, { x: 1, y: 0, color: '#ff0000' }, { x: 3, y: 0, color: null }
    ])
  })

  it('leaves out places whose colour the draft palette lacks, unless the AI palette edit goes in too', () => {
    const result = { aiCells: [cell(0, '#ff0000', { outside: true })], overlaps: [overlap(1, '#ff0000', { outside: true })] }
    const ai = () => 'ai' as const
    expect(runMergePaints({ ...result, rig: null }, ai, onCut('f1'))).toEqual([])
    expect(runMergePaints({ ...result, rig: { summary: '팔레트', blocked: '리그를 고쳤습니다' } }, ai, onCut('f1'))).toEqual([])
    expect(runMergePaints({ ...result, rig: { summary: '팔레트', blocked: null } }, ai, onCut('f1'))).toHaveLength(2)
  })

  it('places only the cells of the cut on its picture', () => {
    expect(runMergePaints({ aiCells: [cell(0, '#ff0000'), cell(1, '#ff0000', { frameId: 'f2' })], overlaps: [], rig: null }, () => undefined, onCut('f2')))
      .toEqual([{ x: 1, y: 0, color: '#ff0000' }])
  })
})
