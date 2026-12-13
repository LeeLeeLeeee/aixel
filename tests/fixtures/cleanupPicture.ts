import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Single, type Mark } from '../../src/renderer/stage/Picture'

function picture(size: number, background: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = background
  ctx.fillRect(0, 0, size, size)
  return canvas
}

function mount(canvas: HTMLCanvasElement, box: number, spans: NonNullable<Mark['spans']>, paint: boolean): void {
  const panel = document.createElement('div')
  Object.assign(panel.style, { width: `${box}px`, height: `${box}px`, display: 'flex' })
  document.body.append(panel)
  createRoot(panel).render(createElement(Single, {
    src: canvas.toDataURL(), label: '', backdrop: 'dark',
    marks: [{ key: 'clean', cell: spans[0], spans, label: null, strong: true }],
    paint: paint ? { cells: [{ x: 3, y: 1 }, { x: 5, y: 1 }], onCell: () => {} } : null
  }))
}

const zoomed = picture(8, '#f97316')
const ctx = zoomed.getContext('2d')!
ctx.fillStyle = '#000'
ctx.fillRect(4, 0, 4, 4)
ctx.fillStyle = '#fff'
ctx.fillRect(4, 4, 4, 4)
mount(zoomed, 112, [{ x: 1, y: 1, width: 2 }, { x: 5, y: 1, width: 1 }, { x: 5, y: 5, width: 1 }], false)
mount(picture(512, '#808080'), 192, [{ x: 257, y: 257, width: 1 }, { x: 511, y: 511, width: 1 }, { x: 512, y: 0, width: 1 }], false)
const paint = picture(8, '#808080')
const paintContext = paint.getContext('2d')!
paintContext.fillStyle = '#f97316'
paintContext.fillRect(2, 0, 4, 4)
mount(paint, 112, [{ x: 1, y: 1, width: 1 }, { x: 3, y: 1, width: 1 }], true)
