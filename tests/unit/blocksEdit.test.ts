// W82 I5 덩어리 칠하기: the screen's sheet changes, read back with the shared checkBlocks (contract-blocks.md).
import { expect, it } from 'vitest'
import { checkBlocks, type BlockSheet } from '../../src/shared/blocks'
import {
  addItem, blockColor, brushCells, connectedCells, duplicateShape, lineCells, moveItem, paintCells, resizeShape, rotateShape,
  shapeAt, shapeCorners, shapeFromDrag
} from '../../src/renderer/workspace/assets/blocks/blockEdit'

const W = 8, H = 8
const ink = Array.from({ length: W * H }, (_, c) => c).filter((c) => c % W >= 2 && c % W <= 5)
const inkSet = new Set(ink)
const sheet = (): BlockSheet => ({
  items: [{ id: 'head', name: '머리', parent: null }, { id: 'torso', name: '몸통', parent: null }],
  paint: { brush: {}, shapes: [] }
})

it('붓은 그림 픽셀만 덮어 칠하고 지우개는 도형 위도 덩어리 없음으로 둔다', () => {
  // A 3 px brush at the picture's left edge reaches only the ink.
  expect(brushCells(1, 1, 3, W, H, inkSet)).toEqual([2, 10, 18])
  let s = paintCells(sheet(), brushCells(3, 3, 2, W, H, inkSet), 'head')
  s = paintCells(s, [3 * W + 3], 'torso')
  const shape = shapeFromDrag('shape_1', 'head', 'rect', { x: 2, y: 0 }, { x: 5, y: 7 })
  s = { ...s, paint: { ...s.paint, shapes: [shape] } }
  s = paintCells(s, [0 * W + 2], null)
  const check = checkBlocks(s, W, H, ink)
  expect(check.owners[3 * W + 3]).toBe('torso')
  expect(check.owners[2 * W + 2]).toBe('head')
  expect(check.empty).toEqual([2])
})

it('끌기는 사이 픽셀을 빠뜨리지 않고 채우기는 같은 덩어리의 이어진 픽셀만', () => {
  expect(lineCells({ x: 0, y: 0 }, { x: 3, y: 1 })).toHaveLength(4)
  const s = paintCells(sheet(), ink.filter((c) => c < 4 * W), 'head')
  const owners = checkBlocks(s, W, H, ink).owners
  const filled = connectedCells(5 * W + 3, owners, W, inkSet)
  expect(filled).toHaveLength(16)
  expect(filled.every((c) => c >= 4 * W)).toBe(true)
  expect(connectedCells(0, owners, W, inkSet)).toEqual([])
})

it('순서를 바꾸면 겹친 곳을 위 덩어리가 가지고, 색은 ID로 그대로', () => {
  const a = shapeFromDrag('a', 'head', 'rect', { x: 2, y: 0 }, { x: 5, y: 4 })
  const b = shapeFromDrag('b', 'torso', 'rect', { x: 2, y: 3 }, { x: 5, y: 7 })
  const s = { ...sheet(), paint: { brush: {}, shapes: [a, b] } }
  expect(checkBlocks(s, W, H, ink).owners[3 * W + 2]).toBe('head')
  const moved = moveItem(s, 'torso', -1)
  expect(moved.items.map((i) => i.id)).toEqual(['torso', 'head'])
  expect(checkBlocks(moved, W, H, ink).owners[3 * W + 2]).toBe('torso')
  expect(moveItem(moved, 'torso', -1)).toBe(moved)
  expect(blockColor('head')).toBe('#f59e0b')
  expect(blockColor('extra_1')).toBe(blockColor('extra_1'))
})

it('덩어리 더하기는 붙는 덩어리와 저장할 수 있는 ID를 가진다', () => {
  const one = addItem(sheet(), ' 무기 ', 'torso')
  const two = addItem(one.sheet, '꼬리', 'torso')
  expect(one.sheet.items.at(-1)).toEqual({ id: 'extra_1', name: '무기', parent: 'torso' })
  expect(two.id).toBe('extra_2')
})

it('도형: 원은 가로세로가 같고, 크기는 맞은편 모서리를 두고, 돌리기는 위가 0도', () => {
  expect(shapeFromDrag('c', 'head', 'circle', { x: 1, y: 1 }, { x: 4, y: 2 })).toMatchObject({ width: 4, height: 4 })
  const rect = shapeFromDrag('r', 'head', 'rect', { x: 0, y: 0 }, { x: 3, y: 1 })
  const corners = shapeCorners(rect)
  const bigger = resizeShape(rect, 2, { x: corners[2].x + 2, y: corners[2].y + 2 })
  expect(shapeCorners(bigger)[0]).toEqual(corners[0])
  expect(bigger).toMatchObject({ width: 6, height: 4 })
  expect(rotateShape(rect, { x: rect.center.x + 5, y: rect.center.y }).angle).toBe(90)
  expect(rotateShape(rect, { x: rect.center.x, y: rect.center.y - 5 }).angle).toBe(0)
  const turned = { ...rect, angle: 90 }
  expect(shapeAt({ ...sheet(), paint: { brush: {}, shapes: [turned] } }, rect.center.x, rect.center.y + 1.5)?.id).toBe('r')
  const copy = duplicateShape({ ...sheet(), paint: { brush: {}, shapes: [rect] } }, 'r')!
  expect(copy.sheet.paint.shapes).toHaveLength(2)
  expect(copy.sheet.paint.shapes[1].center).toEqual({ x: rect.center.x + 2, y: rect.center.y + 2 })
})
