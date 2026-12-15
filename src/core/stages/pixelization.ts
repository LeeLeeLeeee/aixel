import type { PixelizationSize } from '../../shared/styles'
import { asInt, asRecord } from '../json'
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

export function validatePixelization(image: Rgba, size: PixelizationSize, palette: string[]): void {
  const { width, height } = image
  if (width !== size.width || height !== size.height) {
    throw new Error(`캔버스는 ${size.width}×${size.height}칸이어야 합니다. 그림은 ${width}×${height}칸입니다.`)
  }
  const allowed = new Set(palette.map((color) => color.toLowerCase()))
  const outside = new Set<string>()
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
      first = Math.min(first, y)
      last = y
      if (x === 0 || x === width - 1 || y === 0 || y === height - 1) edge = true
    }
  }
  const actual = last < 0 ? 0 : last - first + 1
  const errors = [
    actual !== size.characterHeight && `키는 ${size.characterHeight}칸이어야 합니다. 그림의 키는 ${actual}칸입니다.`,
    outside.size > 0 && `팔레트 밖 색이 ${outside.size}개 있습니다.`,
    edge && '캔버스 테두리 한 칸을 모두 비워야 합니다.',
    last >= 0 && last !== height - 2 && '그림 밑에 투명한 한 줄을 남겨야 합니다.',
    partial && '반투명 칸이 있습니다.'
  ].filter(Boolean)
  if (errors.length) throw new Error(errors.join(' '))
}
