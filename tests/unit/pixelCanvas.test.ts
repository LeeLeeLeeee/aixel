import { expect, it, vi } from 'vitest'
import { beginPixelDraw, drawPixelImage, pixelCell, pixelPosition } from '../../src/renderer/editor/pixelCanvas'

it('draws the visible corner of a 4096×4096 picture at 1× and addresses every source cell', () => {
  const size = 4096
  const area = { ratio: 1, width: size, height: size, offsetX: 0, offsetY: 0, clip: { x: 3584, y: 3712, width: 512, height: 384 } }
  const ctx = { resetTransform: vi.fn(), clearRect: vi.fn(), setTransform: vi.fn(), drawImage: vi.fn() }
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
  const image = { width: size, height: size } as HTMLCanvasElement
  const draw = beginPixelDraw(canvas, area)!
  drawPixelImage(draw.ctx, image, size, size, draw.clip)
  expect(ctx.clearRect).toHaveBeenCalledExactlyOnceWith(0, 0, 512, 384)
  expect(ctx.setTransform).toHaveBeenCalledExactlyOnceWith(1, 0, 0, 1, -3584, -3712)
  expect(ctx.drawImage).toHaveBeenCalledExactlyOnceWith(image, 3584, 3712, 512, 384, 3584, 3712, 512, 384)

  const rect = { left: -3584, top: -3712, right: 512, bottom: 384 } as DOMRect
  for (let index = 0; index < size; index++) {
    const event = { clientX: rect.left + index + 0.5, clientY: rect.top + index + 0.5 }
    expect(pixelCell(event, rect, size, size, 1)).toEqual({ x: index, y: index })
    expect(pixelCell(event, rect, size, size, 1, true)).toEqual({ x: size - index - 1, y: index })
  }
})

it('uses the drawn cell centre and snapped boundary for flipped and unflipped handles', () => {
  const rect = { left: -12.4, top: 0.4, right: 172.31, bottom: 76.29 } as DOMRect
  const ratio = 1.25
  const area = { ratio, width: 230, height: 94, offsetX: 0.4, offsetY: 0.4 }
  for (const flip of [false, true]) {
    const center = pixelPosition(area, 1.5, 1.5, 5, 2, flip)
    const edge = pixelPosition(area, 2, 1.5, 5, 2, flip)
    const event = { clientX: rect.left + center.x, clientY: rect.top + center.y }
    expect(pixelCell(event, rect, 5, 2, ratio, flip)).toEqual({ x: 1, y: 1 })
    expect(pixelCell({ ...event, clientX: rect.left + edge.x + (flip ? 0.1 : -0.1) }, rect, 5, 2, ratio, flip).x).toBe(1)
    expect(pixelCell({ ...event, clientX: rect.left + edge.x + (flip ? -0.1 : 0.1) }, rect, 5, 2, ratio, flip).x).toBe(2)
  }
})
