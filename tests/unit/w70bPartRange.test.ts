import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { guideColor } from '../../src/shared/mannequinModel'
import { nextPartAt, partColor, partRangeView, partsAt, partsAtWords, pointedOutline, strokeOwner, type PartRangeInput } from '../../src/renderer/editor/partRange'
import { hiddenFill, RigPanel } from '../../src/renderer/editor/RigPanel'
import type { EditorRig, EditorRigPart } from '../../src/shared/editor'

const A = '#aa0000'
const B = '#00bb00'

/** A 4×1 picture: cell 0 and 1 show 몸통, cell 2 shows 팔, cell 3 is empty; 팔's shape also lies under cell 1. */
const part = (id: string, name: string, order: number, cells: (string | null)[]): EditorRigPart => ({
  id, name, depth: 0, parentName: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 }, order, frameOrder: order, turnBones: [],
  placed: null, cells, shapes: [], hiddenText: null, ramps: []
})
const body = part('body', '몸통', 0, [A, A, null, null])
const arm = part('arm', '팔', 1, [null, B, B, null])
const rig = (stage: EditorRig['stage']): EditorRig => ({
  layerId: 'rig', stage, partRig: 'biped', parts: [body, arm], owners: ['body', 'body', 'arm', null], joints: [], ramps: [], pose: null,
  bones: [], needsRebuild: null, rebuildCuts: [], rebuildWhy: null, turnWhy: null, structureWhy: null
})
const input = (over: Partial<PartRangeInput> = {}): PartRangeInput => ({
  rig: rig('parts'), chosen: arm, rigActive: true, inspected: null, cellsOf: (p) => p.cells, picture: [A, A, B, null],
  mode: 'part', strength: 40, hiddenView: false, paintTool: false, ...over
})

describe('W70b 부위 범위 보기: the line over the picture', () => {
  it('names the chosen part with its shown and hidden cells, and asks for a part when none is chosen', () => {
    expect(partRangeView(input()).line).toBe('지금 부위: 팔 · 보이는 칸 1 · 가려진 칸 1')
    expect(partRangeView(input({ chosen: body })).line).toBe('지금 부위: 몸통 · 보이는 칸 2 · 가려진 칸 0')
    expect(partRangeView(input({ chosen: null })).line).toBe('부위를 고르세요')
  })

  it('shows the part the pointer is on in the list, but not the chosen one again', () => {
    expect(partRangeView(input({ inspected: body })).line).toBe('올려 봄: 몸통 · 보이는 칸 2 · 가려진 칸 0')
    expect(partRangeView(input({ inspected: arm })).line).toBe('지금 부위: 팔 · 보이는 칸 1 · 가려진 칸 1')
  })
})

describe('W70b 부위 범위 보기: 고른 부위 over the picture', () => {
  it('keeps the chosen part whole with a solid rim in its colour, the rest at the bar, its hidden cells drawn out in a dashed rim', () => {
    const view = partRangeView(input())
    const color = guideColor(1, 2)
    expect(partColor(arm, rig('parts'))).toBe(color)
    expect(view.focus).toMatchObject({ cells: [null, null, B, null], faint: 0.4 })
    // Drawn out half in the part colour, so the cells show even on a dark figure.
    const mixed = `#${[1, 3, 5].map((at) => Math.round((Number.parseInt(B.slice(at, at + 2), 16) + Number.parseInt(color.slice(at, at + 2), 16)) / 2).toString(16).padStart(2, '0')).join('')}`
    expect(view.pulled).toEqual({ cells: [null, mixed, null, null], own: [null, B, null, null], alpha: 0.85 })
    expect(view.outlines).toEqual([{ cells: [2], color, dashed: false }, { cells: [1], color, dashed: true }])
    expect(view.wash).toEqual([])
  })

  it('draws the drawn-out cells whole while a colour tool is in hand', () => {
    expect(partRangeView(input({ paintTool: true })).pulled).toEqual({ cells: [null, B, null, null], own: [null, B, null, null], alpha: 1 })
  })

  it('does not only fade: a part with no cell in the cut says so and leaves the picture as it is', () => {
    const view = partRangeView(input({ chosen: { ...arm, cells: [null, null, null, null] }, rig: { ...rig('parts'), owners: ['body', 'body', null, null] } }))
    expect(view.line).toBe('지금 부위: 팔 · 보이는 칸 0 · 가려진 칸 0 · 이 컷에 칸이 없습니다')
    expect(view.focus).toBeNull()
  })

  it('treats 가려진 곳 보기 on the rig as 고른 부위, and 끔 draws nothing but the line', () => {
    expect(partRangeView(input({ mode: 'none', hiddenView: true })).pulled).not.toBeNull()
    expect(partRangeView(input({ mode: 'none' }))).toMatchObject({ focus: null, pulled: null, wash: [], outlines: [] })
  })

  it('rims the part under the pointer in white', () => {
    expect(pointedOutline(rig('parts'), body.id, partRangeView(input({})).targetId)).toEqual([{ cells: [0, 1], color: '#ffffff', dashed: false }])
    expect(pointedOutline(rig('parts'), arm.id, arm.id)).toEqual([])
  })
})

describe('W70b 부위 범위 보기: 부위 색 모두 보기', () => {
  it('washes every part in its own colour, the chosen part left out while a colour tool is in hand', () => {
    expect(partRangeView(input({ mode: 'all' })).wash.map(({ index, color }) => [index, color]))
      .toEqual([[0, guideColor(0, 2)], [1, guideColor(0, 2)], [2, guideColor(1, 2)]])
    expect(partRangeView(input({ mode: 'all', paintTool: true })).wash.map(({ index }) => index)).toEqual([0, 1])
  })
})

describe('W70b 부위 범위 보기: the parts under the pointer', () => {
  it('lists every part on a cell front first, and picks the next one down on a second press', () => {
    const stack = partsAt(rig('parts'), 1)
    expect(stack.map((p) => p.id)).toEqual(['body', 'arm'])
    expect(partsAtWords(stack)).toBe('몸통 · 그 아래 팔(가려짐)')
    expect(partsAtWords([])).toBe('부위 없음')
    expect(nextPartAt(stack, null)?.id).toBe('body')
    expect(nextPartAt(stack, 'body')?.id).toBe('arm')
    expect(nextPartAt(stack, 'arm')?.id).toBe('body')
  })

  it('keeps the joint stage as before: only the list hover shows a part', () => {
    expect(partRangeView(input({ rig: rig('joints') }))).toMatchObject({ line: null, focus: null, outlines: [] })
    expect(partRangeView(input({ rig: rig('joints'), inspected: body })).focus?.label).toBe('몸통 · 올려 봄')
  })
})

describe('W70b 부위 범위 보기: the part list', () => {
  it('puts the part colour by each name and the colour choice over the tree', () => {
    const markup = renderToStaticMarkup(createElement(RigPanel, {
      rig: rig('parts'), frameId: 'f1', selected: arm, onSelect: vi.fn(), onHoverPart: vi.fn(), onFocusPart: vi.fn(), rigActive: true, bone: null,
      onBone: vi.fn(), turn: { images: null, text: null }, paintColor: null, scope: 'frame', onScope: vi.fn(), orderChanged: false, act: vi.fn(),
      onNote: vi.fn(), range: { mode: 'all', setMode: vi.fn(), strength: 50, setStrength: vi.fn() }, points: null
    }))
    expect(markup).toContain(`class="ed-rig-dot" style="background:${guideColor(0, 2)}"`)
    expect(markup).toMatch(/aria-pressed="true"[^>]*>부위 색 모두 보기<\/button>/)
    expect(markup).toContain('aria-label="부위 색 진하기"')
  })
})

describe('W70b 부위 범위 보기: the panel row of hidden cells reads like the line over the picture', () => {
  it('counts the hidden cells of the cut shown and says how they were filled', () => {
    expect(hiddenFill(rig('parts'), arm)).toBe('가려진 칸 1 · 채운 기록 없음')
    expect(hiddenFill(rig('parts'), { ...arm, hiddenText: '규칙으로 채움 · 아직 빈 칸 1' })).toBe('가려진 칸 1 · 규칙으로 채움 · 아직 빈 칸 1')
    expect(hiddenFill(rig('parts'), body)).toBe('가려진 칸 0')
  })
})

describe('W70b 리뷰2 3: a motion stroke paints the part drawn on its first cell', () => {
  // Cell 1: B (front) shows; A, the chosen part, has a hidden cell under it.
  const owners = ['A', 'B', null]
  const drawnOut = [null, '#123456', null]

  it('paints the chosen part where its hidden cell is drawn out (밑바탕 보기 off)', () => {
    expect(strokeOwner({ owners, index: 1, chosenId: 'A', pulled: drawnOut, hiddenShown: false })).toBeNull()
  })

  it('paints the part in front when nothing is drawn out there (밑바탕 보기 on)', () => {
    expect(strokeOwner({ owners, index: 1, chosenId: 'A', pulled: null, hiddenShown: false })).toBe('B')
  })

  it('keeps the chosen part on its own cell and while 가려진 곳 보기 shows', () => {
    expect(strokeOwner({ owners, index: 0, chosenId: 'A', pulled: null, hiddenShown: false })).toBeNull()
    expect(strokeOwner({ owners, index: 1, chosenId: 'A', pulled: null, hiddenShown: true })).toBeNull()
  })
})
