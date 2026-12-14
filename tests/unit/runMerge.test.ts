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

  // fix11c: the same rule as saving: 「팔레트 밖」 by the palette after accepting.
  it('paints places in a colour the draft palette lacks only when the AI palette edit goes in', () => {
    const cells = { aiCells: [cell(0, '#ff0000', { outside: true }), cell(1, '#ff0000')], overlaps: [overlap(2, '#ff0000', { outside: true })] }
    const ai = () => 'ai' as const
    const all = [{ x: 0, y: 0, color: '#ff0000' }, { x: 1, y: 0, color: '#ff0000' }, { x: 2, y: 0, color: '#ff0000' }]
    const inside = [{ x: 1, y: 0, color: '#ff0000' }]
    const rig = { summary: '팔레트', blocked: null }
    expect(runMergePaints({ ...cells, rig }, ai, onCut('f1'))).toEqual(all)
    expect(runMergePaints({ ...cells, rig: null }, ai, onCut('f1'))).toEqual(inside)
    expect(runMergePaints({ ...cells, rig: { ...rig, blocked: '리그를 고쳤습니다' } }, ai, onCut('f1'))).toEqual(inside)
    // Finishing values the person changed meanwhile: only the cells can go in (칸만 받기), without the palette edit.
    expect(runMergePaints({ ...cells, rig, finish: { text: '잡는 점', takeable: false, why: '바뀜' } }, ai, onCut('f1'))).toEqual(inside)
  })

  it('places only the cells of the cut on its picture', () => {
    expect(runMergePaints({ aiCells: [cell(0, '#ff0000'), cell(1, '#ff0000', { frameId: 'f2' })], overlaps: [], rig: null }, () => undefined, onCut('f2')))
      .toEqual([{ x: 1, y: 0, color: '#ff0000' }])
  })
})
