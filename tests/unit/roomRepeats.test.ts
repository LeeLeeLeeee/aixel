import { expect, it } from 'vitest'
import { blankImage, setPixel } from '../../src/core/png'
import { roomMotif, roomRepeats } from '../../src/core/kinds/roomRepeats'
import { gameRoomZoom, repeatedLines } from '../../src/shared/roomSample'

it.each([[16, 0, 16], [0, 16, 16], [8, 4, 8], [-8, 4, 8]])('marks a repeated stone along %i,%i and skips gaps and rims', (dx, dy, h) => {
  const room = blankImage(96, 64)
  const cells = [0, 1, 2, 3].map(i => ({ x: 24 + i * dx, y: i * dy, id: String(i) }))
  const marks = () => roomRepeats(room, cells, 16, h)
  for (const { x, y } of cells) for (let row = 0; row < h; row++) for (let col = 0; col < 16; col++) {
    if (h === 8 && Math.abs(col - 7.5) + 2 * Math.abs(row - 3.5) > 8) continue
    setPixel(room, x + col, y + row, row === 0 ? '#ffffff' : '#504030')
  }
  expect(marks()).toEqual([])
  for (const { x, y } of cells.slice(1)) for (const i of [0, 1, 2, 3]) {
    setPixel(room, x + 7 + i % 2, y + h / 2 - 1 + (i >> 1), '#ffc080')
  }
  expect(marks()).toEqual(cells.slice(1))
  expect(roomRepeats(room, cells.map(cell => ({ ...cell, id: 'mask-3' })), 16, h)).toEqual([])
  setPixel(room, cells[2].x + 7, cells[2].y + h / 2, '#504030')
  expect(marks()).toEqual([])
})

it('ignores similar borders, fine grain and a lone fleck', () => {
  const tile = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    setPixel(tile, x, y, x < 2 ? '#eeeeee' : (x + y) % 2 ? '#505050' : '#606060')
  }
  setPixel(tile, 7, 7, '#ffffff')
  expect(roomMotif(tile)).toBeUndefined()
})

it('picks a single example of each of the two strongest runs', () => {
  const rows = [0, 1, 2, 3].map(y => [0, 1, 2, 3, 4].map(x => ({ x: x * 16, y: y * 16, id: String(Math.min(2, y)) })))
  expect(repeatedLines(rows.flat(), 16, 16, cell => ({ key: cell.id, score: Number(cell.id) + 1 })))
    .toEqual([...rows[2].slice(0, 3), ...rows[1].slice(0, 3)])
})

it('fits a profile into the full monitor on both axes without shrinking pixels', () => {
  expect(gameRoomZoom(540, { width: 1920, height: 1080 })).toBe(2)
  expect(gameRoomZoom(540, { width: 1920, height: 1079 })).toBe(1)
  expect(gameRoomZoom(540, { width: 1800, height: 1200 })).toBe(1)
  expect(gameRoomZoom(180, { width: 1920, height: 1080 })).toBe(6)
  expect(gameRoomZoom(540, { width: 640, height: 480 })).toBe(1)
})
