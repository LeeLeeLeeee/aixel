import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { RigPanel } from '../../src/renderer/editor/RigPanel'
import type { EditorRig, EditorRigPart } from '../../src/shared/editor'

const arm: EditorRigPart = {
  id: 'arm', name: '팔', depth: 1, parentName: '몸통', anchor: { x: 3, y: 4 }, pivot: { x: 3, y: 4 }, order: 1, frameOrder: 1, turnBones: [],
  placed: null, cells: [], shapes: [], hiddenText: null, ramps: []
}
const rig: EditorRig = {
  layerId: 'rig', stage: 'parts', partRig: 'biped', parts: [arm], owners: [], joints: [], ramps: [], pose: null, bones: [], needsRebuild: null,
  rebuildCuts: [], rebuildWhy: null, turnWhy: null, structureWhy: null
}
const panel = (part: EditorRigPart, joined: boolean): string => renderToStaticMarkup(createElement(RigPanel, {
  rig, frameId: 'f1', selected: part, onSelect: vi.fn(), onHoverPart: vi.fn(), onFocusPart: vi.fn(), rigActive: true, bone: null, onBone: vi.fn(),
  turn: { images: null, text: null }, paintColor: null, scope: 'frame', onScope: vi.fn(), orderChanged: false, act: vi.fn(), onNote: vi.fn(),
  range: { mode: 'part', setMode: vi.fn(), strength: 40, setStrength: vi.fn() }, points: { joined, onSplit: vi.fn(), onJoin: vi.fn() }
}))

describe('W70b 붙는 점 하나로: the chosen part\'s points', () => {
  it('shows one 붙는 점 with 도는 점 나누기 while the two share a cell', () => {
    const markup = panel(arm, true)
    expect(markup).toContain('(3, 4) <span class="dim-text">부모에 붙는 자리 · 도는 점도 여기</span>')
    expect(markup).not.toContain('<dt>도는 점</dt>')
    expect(markup).toMatch(/<button[^>]*>도는 점 나누기<\/button>/)
  })

  it('shows the 도는 점 row and 도는 점 합치기 once split or apart', () => {
    const markup = panel({ ...arm, pivot: { x: 5, y: 4 } }, false)
    expect(markup).toContain('<dt>도는 점</dt>')
    expect(markup).toContain('(5, 4)')
    expect(markup).toMatch(/<button[^>]*>도는 점 합치기<\/button>/)
  })
})
