import { Children, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { RigPanel } from '../../src/renderer/editor/RigPanel'
import type { EditorRigPart } from '../../src/shared/editor'

type RowProps = {
  children?: ReactNode
  className?: string
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  onFocus?: () => void
  onBlur?: () => void
}

function rows(node: ReactNode): RowProps[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<RowProps>(child)) return []
    if (child.props.className === 'ed-rig-row') return [child.props]
    return rows(child.props.children)
  })
}

it('previews the hovered and focused part without changing the chosen part', () => {
  const head: EditorRigPart = {
    id: 'head', name: '머리', depth: 0, parentName: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 },
    order: 0, frameOrder: null, turnBones: [], placed: null, cells: [], shapes: [], hiddenText: null, ramps: []
  }
  const onSelect = vi.fn()
  const onHoverPart = vi.fn()
  const onFocusPart = vi.fn()
  const panel = RigPanel({
    rig: {
      layerId: 'rig', stage: 'parts', partRig: 'biped', parts: [head], owners: [], joints: [], ramps: [], pose: null,
      bones: [], needsRebuild: null, rebuildCuts: [], rebuildWhy: null, turnWhy: null, structureWhy: null
    },
    frameId: 'f1', selected: null, onSelect, onHoverPart, onFocusPart, rigActive: true, bone: null, onBone: vi.fn(),
    turn: { images: null, text: null }, paintColor: null, scope: 'frame', onScope: vi.fn(), orderChanged: false, act: vi.fn(), onNote: vi.fn(),
    range: { mode: 'part', setMode: vi.fn(), strength: 50, setStrength: vi.fn() }, points: null
  })
  const [row] = rows(panel)
  row.onMouseEnter?.()
  row.onMouseLeave?.()
  row.onFocus?.()
  row.onBlur?.()
  expect(onHoverPart.mock.calls).toEqual([['head'], [null]])
  expect(onFocusPart.mock.calls).toEqual([['head'], [null]])
  expect(onSelect).not.toHaveBeenCalled()
})

it('동작의 기준 자세에 두 점의 표시와 끌기 손잡이를 함께 그린다', () => {
  const hand: EditorRigPart = {
    id: 'hand', name: '손', depth: 0, parentName: '팔', anchor: { x: 9, y: 10 }, pivot: { x: 11, y: 12 },
    order: 0, frameOrder: null, turnBones: [], placed: null, cells: [], shapes: [], hiddenText: null, ramps: []
  }
  const panel = RigPanel({
    rig: {
      layerId: 'rig', stage: 'motion', partRig: 'biped', parts: [hand], owners: [], joints: [], ramps: [], pose: null,
      bones: [], needsRebuild: null, rebuildCuts: [], rebuildWhy: null, turnWhy: null, structureWhy: null,
      reference: { png: 'data:image/png;base64,aW1hZ2U=', width: 32, height: 64 }
    },
    frameId: 'f1', selected: hand, onSelect: vi.fn(), onHoverPart: vi.fn(), onFocusPart: vi.fn(), rigActive: true, bone: null, onBone: vi.fn(),
    turn: { images: null, text: null }, paintColor: null, scope: 'frame', onScope: vi.fn(), orderChanged: false, act: vi.fn(), onNote: vi.fn(),
    range: { mode: 'part', setMode: vi.fn(), strength: 50, setStrength: vi.fn() }, points: null
  })
  const markup = renderToStaticMarkup(panel)
  expect(markup).toContain('alt="기준 자세"')
  expect(markup).toMatch(/ed-ref-name-anchor[^>]*>붙는 점<\/span>/)
  expect(markup).toMatch(/ed-ref-name-pivot[^>]*>도는 점<\/span>/)
  expect(markup).toContain('aria-label="손 붙는 점 끌기"')
  expect(markup).toContain('aria-label="손 도는 점 끌기"')
})
