import { describe, expect, it } from 'vitest'
import { cleanupReviewStart, withCleanupSelection } from '../../src/core/stages/cleanupReview'
import { cleanupAdviceRequest, cleanupChangedRules, explicitCleanupOverrides, keepCleanup } from '../../src/renderer/stage/tasks/cleanupSelection'
import { pixelClashAction, type PixelClashView } from '../../src/renderer/stage/tasks/PixelClash'
import { pixelRunAcceptRequest } from '../../src/renderer/stage/useRunReview'
import type { CleanupPlan, CleanupReview } from '../../src/shared/runs'
import { comparePixelMerge, overlapCellKey, pixelOverlapPicks, resolvePixelMerge, type PixelMergeGrid } from '../../src/shared/pixelMerge'

const plane = { frameId: 'front', layerId: 'paint' }
const red = '#ff0000'
const blue = '#0000ff'
const green = '#00ff00'
const grid = (cells: PixelMergeGrid['cells']): PixelMergeGrid => ({ width: 3, height: 2, cells })

const cleanupPlan: CleanupPlan = {
  schemaVersion: 1, width: 3, height: 2, palette: [red, blue, green], protected: '', manualGaps: '',
  outline: { color: blue, darkest: blue },
  candidates: [
    { id: 'c1', cells: '0,0,2', options: [
      { id: 'o1', rule: 'fragments', cells: '0,0,2', color: blue, requiresOutline: false },
      { id: 'o2', rule: 'specks', cells: '1,0,1', color: green, requiresOutline: false }
    ] },
    { id: 'c2', cells: '2,0,1', options: [
      { id: 'o1', rule: 'closedInside', cells: '2,0,1', color: blue, requiresOutline: true }
    ] }
  ],
  source: {
    inputPngHash: 'a'.repeat(64), inputSpecHash: 'b'.repeat(64), documentHash: 'c'.repeat(64),
    inputs: [], from: 'draft', marked: null, dither: [], settings: { outline: null, skip: [] }
  }
}

describe('pixel task cleanup choices', () => {
  it('starts and resets to explicit keep, including an empty plan', () => {
    expect(keepCleanup(cleanupPlan)).toEqual({ outline: false, options: { c1: null, c2: null } })
    expect(keepCleanup({ ...cleanupPlan, candidates: [], outline: null })).toEqual({ outline: false, options: {} })
    expect(cleanupChangedRules(cleanupReviewStart(cleanupPlan))).toEqual([])
  })

  it('keeps a connected patch as one choice, replaces its alternative, and counts affected cells', () => {
    const initial = cleanupReviewStart(cleanupPlan)
    const pick = (id: string, outline: boolean): CleanupReview =>
      withCleanupSelection(initial, { outline, options: { c1: id, c2: 'o1' } })
    expect(cleanupChangedRules(pick('o1', false))).toEqual([
      expect.objectContaining({ key: 'clean:fragments', count: 2, cells: ['0,0,2'] })
    ])
    expect(pick('o2', true).selection.options).toEqual({ c1: 'o2', c2: 'o1' })
    expect(cleanupChangedRules(pick('o2', true))).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'clean:specks', count: 1, cells: ['1,0,1'] }),
      expect.objectContaining({ key: 'clean:closed', count: 1, cells: ['2,0,1'] })
    ]))
  })

  it('keeps explicit choices when recommendations refresh and builds a separate scoped request', () => {
    const initial = cleanupReviewStart(cleanupPlan)
    const selected = withCleanupSelection(initial, { options: { c1: 'o2' } })
    const ai: CleanupReview['ai'] = {
      requested: true, model: 'test', status: 'completed', outline: { use: true, reason: '외곽선입니다.' },
      recommendations: { c1: { optionId: 'o1', reason: '색 조각입니다.' }, c2: { optionId: 'o1', reason: '틈입니다.' } }
    }
    expect(withCleanupSelection({ ...selected, ai }, explicitCleanupOverrides(selected)).selection).toEqual({
      outline: false, options: { c1: 'o2' }
    })
    const request = cleanupAdviceRequest('source', selected, 'model', 'specks')
    expect(request).toEqual({
      sourceHash: 'source', planHash: selected.planHash,
      choice: { account: null, model: 'model', effort: null }, candidates: ['c1']
    })
    expect(cleanupAdviceRequest('source', selected, '', null)).not.toHaveProperty('candidates')
  })
})

describe('pixel task three-way merge', () => {
  it('only reports collisions when both changed to different colors, including erasures', () => {
    const base = grid([red, red, red, red, red, null])
    const ai = grid([red, null, red, blue, blue, green])
    const mine = grid([red, red, null, blue, null, blue])
    const merge = comparePixelMerge(plane, base, ai, mine)
    expect(merge).toEqual({
      aiCells: [{ ...plane, x: 1, y: 0, base: red, ai: null }],
      mineCount: 1,
      overlaps: [
        { ...plane, x: 1, y: 1, base: red, ai: blue, mine: null },
        { ...plane, x: 2, y: 1, base: null, ai: green, mine: blue }
      ]
    })
    if (!merge) throw new Error('Expected a compatible grid')
    const [erased, colored] = merge.overlaps
    expect(resolvePixelMerge(merge)).toEqual([{ ...plane, x: 1, y: 0, before: red, after: null }])
    expect(resolvePixelMerge(merge, pixelOverlapPicks(merge.overlaps, new Map([[overlapCellKey(erased), 'ai']])))).toEqual([
      { ...plane, x: 1, y: 0, before: red, after: null },
      { ...plane, x: 1, y: 1, before: null, after: blue }
    ])
    expect(resolvePixelMerge(merge, pixelOverlapPicks(merge.overlaps, 'ai'))).toContainEqual({
      ...plane, x: colored.x, y: colored.y, before: blue, after: green
    })
  })

  it('keeps layer and frame separate when resolving picks at the same coordinates', () => {
    const base = grid([red, red, red, red, red, red])
    const ai = grid([null, red, red, red, red, red])
    const mine = grid([blue, red, red, red, red, red])
    const front = comparePixelMerge(plane, base, ai, mine)
    const side = comparePixelMerge({ ...plane, frameId: 'side' }, base, ai, mine)
    const shade = comparePixelMerge({ ...plane, layerId: 'shade' }, base, ai, mine)
    if (!front || !side || !shade) throw new Error('Expected compatible grids')
    const picks = pixelOverlapPicks([...front.overlaps, ...side.overlaps, ...shade.overlaps],
      new Map([[overlapCellKey(front.overlaps[0]), 'ai']]))
    expect(picks.map((pick) => pick.keep)).toEqual(['ai', 'mine', 'mine'])
    expect(resolvePixelMerge(front, picks)).toEqual([{ ...plane, x: 0, y: 0, before: blue, after: null }])
    expect(resolvePixelMerge(side, picks)).toEqual([])
    expect(resolvePixelMerge(shade, picks)).toEqual([])
  })

  it('blocks differently sized grids and incomplete grids', () => {
    const base = grid([null, null, null, null, null, null])
    expect(comparePixelMerge(plane, base, { ...base, width: 2, height: 3 }, base)).toBeNull()
    expect(comparePixelMerge(plane, base, base, grid([red]))).toBeNull()
  })
})

describe('pixel task clash actions', () => {
  const clash: PixelClashView = {
    proposalHash: 'proposal', draftHash: 'draft', beforePreview: null, afterPreview: null, blockedWhy: null,
    overlaps: [
      { ...plane, x: 0, y: 0, base: red, mine: null, ai: blue },
      { ...plane, x: 1, y: 0, base: blue, mine: red, ai: null }
    ]
  }

  it('uses each choice for the base, all received colors for full acceptance, and the proposal alone for discard', () => {
    const choices = new Map([[overlapCellKey(clash.overlaps[1]), 'ai']] as const)
    expect(pixelClashAction(clash, choices)).toEqual({
      kind: 'accept', proposalHash: 'proposal', draftHash: 'draft',
      picks: [{ ...plane, x: 0, y: 0, keep: 'mine' }, { ...plane, x: 1, y: 0, keep: 'ai' }]
    })
    expect(pixelClashAction(clash, 'ai')).toMatchObject({ picks: [{ keep: 'ai' }, { keep: 'ai' }] })
    const blocked = { ...clash, blockedWhy: '레이어가 달라졌습니다.' }
    expect(pixelClashAction(blocked, choices)).toBeNull()
    expect(pixelClashAction(blocked, 'ai')).toBeNull()
    expect(pixelClashAction(blocked, 'discard')).toEqual({ kind: 'discard', proposalHash: 'proposal' })
  })

  it('sends the same picks and current hashes to AI cell acceptance and rejects stale selections', () => {
    const action = pixelClashAction(clash, new Map())
    if (action?.kind !== 'accept') throw new Error('Expected cell acceptance')
    const result = { runId: 'run', aiHash: 'proposal', draftHash: 'draft' }
    expect(pixelRunAcceptRequest(result, action)).toEqual({ ...result, destination: 'cells', picks: action.picks })
    expect(pixelRunAcceptRequest({ ...result, aiHash: 'new proposal' }, action)).toBeNull()
    expect(pixelRunAcceptRequest({ ...result, draftHash: 'new draft' }, action)).toBeNull()
  })
})
