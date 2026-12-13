import { Children, isValidElement, type ReactNode } from 'react'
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
      bones: [], needsRebuild: null, rebuildWhy: null, turnWhy: null, structureWhy: null
    },
    frameId: 'f1', selected: null, onSelect, onHoverPart, onFocusPart, rigActive: true, bone: null, onBone: vi.fn(),
    turn: { images: null, text: null }, paintColor: null, scope: 'frame', onScope: vi.fn(), orderChanged: false, act: vi.fn()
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
