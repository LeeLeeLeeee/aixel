import { describe, expect, it } from 'vitest'
import { strayCells } from '../../src/shared/strayCells'

const RED = '#c03030', BLUE = '#3050c0', LINE = '#101010'
/** Two parts side by side, 6 wide each; one red pixel belongs to the blue part. */
function rig(stray: string) {
  const width = 12, height = 6
  const owners = Array.from({ length: width * height }, (_, i) => i % width < 6 ? 'arm' : 'body')
  const colour = (i: number): string => i === 2 * width + 6 ? stray : i % width < 6 ? RED : BLUE
  const parts = ['arm', 'body'].map((id) => ({ id, cells: owners.map((owner, i) => owner === id ? colour(i) : null) }))
  return { width, rig: { parts, owners } }
}

describe('부위 배정: the pixels in a neighbour part\'s material', () => {
  it('names the part they belong to and where they are', () => {
    const { rig: parts, width } = rig(RED)
    expect(strayCells(parts, width, [RED, BLUE, LINE])).toEqual([{ from: 'body', to: 'arm', cells: [{ x: 6, y: 2 }] }])
  })
  it('leaves the outline colour and a clean split alone', () => {
    for (const stray of [LINE, BLUE]) {
      const { rig: parts, width } = rig(stray)
      expect(strayCells(parts, width, [RED, BLUE, LINE])).toEqual([])
    }
  })
})
