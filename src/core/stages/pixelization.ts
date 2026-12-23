import type { PixelBox } from '../../shared/characterTasks'
import type { KindPixelizationSize, PixelizationSize, PixelizationTargetSize } from '../../shared/styles'
import { asInt, asRecord } from '../../shared/json'
import { pixelAt, type Rgba } from '../png'

export function parsePixelizationSize(raw: unknown): PixelizationSize {
  const { width: w, height: h, characterHeight: body } = asRecord(raw, '픽셀화 크기')
  const width = asInt(w, '캔버스 가로', 3)
  const height = asInt(h, '캔버스 세로', 3)
  const characterHeight = asInt(body, '키', 1)
  if (width > 4096 || height > 4096) throw new Error('캔버스의 가로와 세로는 4096칸 이하여야 합니다.')
  if (characterHeight > height - 2) throw new Error('키는 한 칸씩 위아래 여백을 둔 캔버스에 들어가야 합니다.')
  return { width, height, characterHeight }
}

export function inspectPixelization(image: Rgba, palette: string[], kind?: PixelizationTargetSize['kind']) {
  const { width, height } = image
  const allowed = new Set(palette.map((color) => color.toLowerCase()))
  const outside = new Set<string>()
  let left = width
  let right = -1
  let first = height
  let last = -1
  let edge = false
  let partial = false
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = pixelAt(image, x, y)
      if (color === null) continue
      if (color.length !== 7) partial = true
      else if (!allowed.has(color)) outside.add(color)
      left = Math.min(left, x)
      right = Math.max(right, x)
      first = Math.min(first, y)
      last = y
      if (x === 0 || x === width - 1 || y === 0 || (kind !== 'prop' && y === height - 1)) edge = true
    }
  }
  const actual = last < 0 ? 0 : last - first + 1
  const bodyWidth = right - left + 1
  return { left, first, right, last, actual, bodyWidth, outside: outside.size, edge, partial }
}

/** `drawn`: a character picture's whole height, taller than `characterHeight` when a weapon rises above the head (W160). */
export function validatePixelization(image: Rgba, size: PixelizationTargetSize, palette: string[], motion = false, drawn = size.characterHeight): PixelBox {
  const { width, height } = image
  if (width !== size.width || height !== size.height) {
    throw new Error(`캔버스는 ${size.width}×${size.height}칸이어야 합니다. 그림은 ${width}×${height}칸입니다.`)
  }
  const { left, first, right, last, actual, bodyWidth, outside, edge, partial } = inspectPixelization(image, palette, size.kind)
  const longSide = Math.max(bodyWidth, actual)
  const errors = [
    size.kind !== undefined && last < 0 && '그림에 불투명한 칸이 없습니다.',
    size.kind === 'item' && size.longSide !== undefined && longSide !== size.longSide &&
      `긴 변은 ${size.longSide}칸이어야 합니다. 그림의 긴 변은 ${longSide}칸입니다.`,
    size.kind === 'item' && last >= 0 && (Math.abs(left - (width - 1 - right)) > 1 || Math.abs(first - (height - 1 - last)) > 1) &&
      '아이템을 캔버스 가운데에 놓아야 합니다.',
    size.kind === 'prop' && last !== height - 1 && '소품은 캔버스 맨 아랫줄에 닿아야 합니다.',
    !motion && size.kind === undefined && actual !== drawn && `키는 ${drawn}칸이어야 합니다. 그림의 키는 ${actual}칸입니다.`,
    outside > 0 && `팔레트 밖 색이 ${outside}개 있습니다.`,
    !motion && edge && (size.kind === 'prop' ? '소품의 위와 양옆을 한 칸씩 비워야 합니다.' : '캔버스 테두리 한 칸을 모두 비워야 합니다.'),
    !motion && size.kind === undefined && last >= 0 && last !== height - 2 && '그림 밑에 투명한 한 줄을 남겨야 합니다.',
    partial && '반투명 칸이 있습니다.'
  ].filter(Boolean)
  if (errors.length) throw new Error(errors.join(' '))
  return { x: left, y: first, width: bodyWidth, height: actual }
}

export function measureKindDraft(image: Rgba, target: KindPixelizationSize, palette: string[]): KindPixelizationSize {
  const { width, height } = validatePixelization(image, target, palette)
  return target.kind === 'item' ? { ...target, longSide: Math.max(width, height) } : target
}
