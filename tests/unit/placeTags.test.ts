import { expect, test } from 'vitest'
import { placeTags, type Box } from '../../src/renderer/workspace/effects/placeTags'

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

test('W232 이름표는 그림, 손잡이, 다른 이름표를 덮지 않고 판 안에 놓인다', () => {
  const board = { width: 800, height: 500 }
  const picture = { x: 250, y: 100, width: 300, height: 300 }
  const ats = [{ x: 400, y: 250 }, { x: 400, y: 250 }, { x: 405, y: 255 }, { x: 550, y: 400 }, { x: 250, y: 100 }]
  const handles = ats.map(({ x, y }) => ({ x: x - 13, y: y - 13, width: 26, height: 26 }))
  const boxes = placeTags(ats.map((at) => ({ at, width: 120, height: 26 })), [picture], handles, board)
  boxes.forEach((box, i) => {
    expect([picture, ...handles, ...boxes.slice(0, i)].filter((other) => overlaps(box, other))).toEqual([])
    expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= board.width && box.y + box.height <= board.height).toBe(true)
  })
})

test('W232 그림이 판을 채우면 이름표는 판 안에서 손잡이를 덮지 않는 곳에 놓인다', () => {
  const board = { x: 0, y: 0, width: 400, height: 300 }
  const handle = { x: 187, y: 137, width: 26, height: 26 }
  const [box] = placeTags([{ at: { x: 200, y: 150 }, width: 100, height: 26 }], [board], [handle], board)
  expect(overlaps(box, handle)).toBe(false)
  expect(overlaps(box, board)).toBe(true)
})
