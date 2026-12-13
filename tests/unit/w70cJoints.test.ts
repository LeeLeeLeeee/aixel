import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { RunRigSnapshot } from '../../src/shared/runs'
import { JointOverlay, movedJoints } from '../../src/renderer/stage/JointOverlay'

test('moving only the wrist endpoint marks its old and new positions', () => {
  const before: RunRigSnapshot = {
    width: 64, height: 64, partCount: 1,
    bones: [{ id: 'forearm', parent: null, pivot: { x: 25, y: 38 } }],
    ikEnds: [{ id: 'arm', boneId: 'forearm', point: { x: 30, y: 41 } }],
    tips: { forearm: { x: 28, y: 40 } }
  }
  const after = { ...before, ikEnds: [{ ...before.ikEnds[0], point: { x: 32, y: 40 } }] }
  const moved = movedJoints(before, after)
  expect(moved.size).toBe(1)
  expect(renderToStaticMarkup(createElement(JointOverlay, { rig: before, moved, side: 'before', scale: 2 })))
    .toContain('class="joint-was" cx="61" cy="83"')
  expect(renderToStaticMarkup(createElement(JointOverlay, { rig: after, moved, side: 'after', scale: 2 })))
    .toContain('class="joint-moved" cx="65" cy="81"')
  expect(movedJoints(before, { ...before, tips: { forearm: { x: 29, y: 40 } } }).size).toBe(1)
})
