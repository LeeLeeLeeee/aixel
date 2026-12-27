import { z } from 'zod'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PaintDocument, PaintLayer, PaintSize } from '../../../shared/paint'
import type { BlobStore } from '../../blobs'
import { blankImage, type Rgba } from '../../png'
import { parsePaintDocument } from './document'
import { decodePaintPng, paintTilesFromImage } from './tiles'
import { crop } from './runPixels'

const speeds = { '아주 멂': 0.1, '멂': 0.3, '가운데': 0.6, '가까움': 0.8, '주인공 앞': 1.3 }
const manifest = z.array(z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/), name: z.string().trim().min(1).max(80),
  distance: z.enum(speedsKeys()), repeat: z.boolean()
})).min(2).max(5)

function speedsKeys() {
  return Object.keys(speeds) as (keyof typeof speeds)[]
}

export function backgroundSize({ width, height }: PaintSize) {
  const screen = Math.round(height * 16 / 9)
  return { width: width === screen ? Math.min(4096, screen * 2) : width, height }
}

export function backgroundInput(image: Rgba, pixel: boolean) {
  const { width, height, data } = image
  const colors = new Set<number>()
  let left = width, right = -1
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue
    left = Math.min(left, i / 4 % width)
    right = Math.max(right, i / 4 % width)
    if (colors.size <= 64) colors.add((data[i] << 16) + (data[i + 1] << 8) + data[i + 2])
  }
  if (right < 0) throw new Error('나눌 배경 그림이 없습니다.')
  const picture = left === 0 && right === width - 1 ? image : crop(image, { x: left, y: 0, width: right - left + 1, height })
  return { picture, pixel, precise: pixel && colors.size <= 64, canvas: backgroundSize(image) }
}

export type LayerInput = ReturnType<typeof backgroundInput>

function distanceToObject(mask: Rgba, objects: boolean[]) {
  const { width, height, data } = mask
  const d = new Uint16Array(width * height)
  d.fill(65534)
  for (let i = 0; i < d.length; i++) {
    if (objects[data[4 * i]]) d[i] = 0
    if (i % width) d[i] = Math.min(d[i], d[i - 1] + 1)
    if (i >= width) d[i] = Math.min(d[i], d[i - width] + 1)
  }
  for (let i = d.length - 1; i >= 0; i--) {
    if ((i + 1) % width) d[i] = Math.min(d[i], d[i + 1] + 1)
    if (i + width < d.length) d[i] = Math.min(d[i], d[i + width] + 1)
  }
  return d
}

/** The model labels the visible pixels. Only hidden, discarded and extended pixels come from its paintings. */
export async function readBackgroundLayers(out: string, input: LayerInput, split: boolean, blobs: BlobStore): Promise<PaintDocument> {
  const { canvas, precise, picture } = input
  const rows = manifest.parse(JSON.parse(await readFile(join(out, 'layers.json'), 'utf8')))
  const marks = split ? decodePaintPng(await readFile(join(out, 'marks.png')), picture) : null
  const layers: PaintLayer[] = []
  const { width, height } = picture
  const left = Math.floor((canvas.width - width) / 2)
  const visible = new Set<number>()
  for (let index = 0; index < rows.length; index++) {
    const { id, name, repeat, distance } = rows[index]
    const speed = speeds[distance]
    const object = rows.map((r, j) => !r.repeat && j > index)
    const edge = marks && !precise ? distanceToObject(marks, object) : null
    const ring = Math.round((index ? 2 : 5) * width / 480)
    const image = marks && !repeat && index === rows.length - 1 ? blankImage(canvas.width, canvas.height)
      : decodePaintPng(await readFile(join(out, id + '.png')), canvas)
    for (let i = 0; marks && i < width * height; i++) {
      const label = marks.data[i * 4]
      if (label >= rows.length || marks.data[i * 4 + 3] !== 255) throw new Error('어느 겹에도 속하지 않는 칸이 있습니다.')
      visible.add(label)
      if (label > index || (label === index && edge && edge[i] <= ring)) continue
      const dst = (Math.floor(i / width) * canvas.width + left + i % width) * 4
      if (label < index) image.data.fill(0, dst, dst + 4)
      else image.data.set(picture.data.subarray(i * 4, i * 4 + 4), dst)
    }
    layers.push({ id, name, depth: { speed, repeat, front: speed > 1 }, initialSpeed: speed,
      visible: true, opacity: 255, blend: 'normal', tiles: await paintTilesFromImage(image, blobs) })
  }
  if (marks && visible.size !== layers.length) throw new Error('원본에 없는 겹이 있습니다.')
  const source = split ? { width, tiles: await paintTilesFromImage(picture, blobs), precise } : undefined
  return parsePaintDocument({ schemaVersion: 2, canvas, layers, source, pixel: input.pixel, selection: null, redrawMask: null, layout: null })
}
