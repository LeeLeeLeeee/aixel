import { inflateSync } from 'node:zlib'
import type { BlobRef } from '../../blobs'
import { sha256 } from '../../hash'
import { blankImage, encodePng } from '../../png'
import { PIXEL_SCHEMA_VERSION, TAG_DIRECTIONS, parsePixelDocument, type Cel, type FrameTag, type Layer, type PixelDocument } from './document'

const MAX_PALETTE_SIZE = 65_536
const MAX_TOTAL_CEL_PIXELS = 64 * 1024 * 1024
const TILEMAP_CEL_ERROR = '타일맵 셀이 있는 Aseprite 파일은 가져올 수 없습니다'

type Color = [number, number, number, number]
type PaletteChange = { size?: number; colors: Map<number, Color> }
type SourceLayer = { name: string; visible: boolean; type: number; depth: number; flags: number }
type SourceImage = { width: number; height: number; data: Buffer }
type SourceCel = {
  x: number; y: number; z: number; opacity: number
  source: SourceImage | number
  bounds?: [number, number, number, number]
}
type SourceFrame = { durationMs: number; cels: Map<number, SourceCel>; palette: Color[] }

class Reader {
  private offset = 0

  constructor(readonly bytes: Buffer) {}

  get remaining(): number {
    return this.bytes.length - this.offset
  }

  take(count: number): Buffer {
    if (count < 0 || count > this.remaining) throw new Error('Aseprite 파일이 중간에서 끊겼습니다')
    const start = this.offset
    this.offset += count
    return this.bytes.subarray(start, this.offset)
  }

  u8(): number { return this.take(1)[0] }
  u16(): number { return this.take(2).readUInt16LE() }
  i16(): number { return this.take(2).readInt16LE() }
  u32(): number { return this.take(4).readUInt32LE() }
  i32(): number { return this.take(4).readInt32LE() }
  text(): string { return this.take(this.u16()).toString('utf8') }
}

/** Reads the little-endian Aseprite format. Images are normalized to aixel's binary-alpha PNG blobs. */
export function parseAseprite(bytes: Buffer): { document: PixelDocument; images: Map<string, Buffer> } {
  const input = new Reader(bytes)
  const header = new Reader(input.take(128))
  if (header.u32() !== bytes.length || header.u16() !== 0xa5e0) throw new Error('올바른 Aseprite 파일 머리글이 아닙니다')
  const frameCount = header.u16()
  const width = header.u16()
  const height = header.u16()
  checkImageSize(width, height)
  const canvas = { width, height }
  const depth = header.u16()
  if (depth !== 8 && depth !== 16 && depth !== 32) throw new Error(`지원하지 않는 Aseprite 색 깊이: ${depth}`)
  const flags = header.u32()
  const speed = header.u16()
  header.take(8)
  const transparent = header.u8()
  header.take(3)
  const paletteSize = header.u16() || 256

  const layers: SourceLayer[] = []
  const frames: SourceFrame[] = []
  const tags: FrameTag[] = []
  const declared = new Set<string>()
  const countSourcePixels = celPixelBudget()
  let palette: Color[] = Array.from({ length: paletteSize }, () => [0, 0, 0, 255])
  for (let index = 0; index < frameCount; index++) {
    const frame = new Reader(input.take(input.u32() - 4))
    if (frame.u16() !== 0xf1fa) throw new Error(`Aseprite 프레임 ${index + 1} 머리글이 올바르지 않습니다`)
    const oldCount = frame.u16()
    const durationMs = frame.u16() || speed || 100
    frame.take(2)
    const count = frame.u32() || oldCount
    const cels = new Map<number, SourceCel>()
    const oldPalettes: PaletteChange[] = []
    const newPalettes: PaletteChange[] = []
    let previousCel: SourceCel | undefined
    for (let i = 0; i < count; i++) {
      const chunk = new Reader(frame.take(frame.u32() - 4))
      switch (chunk.u16()) {
        case 0x2004:
          layers.push(readLayer(chunk, flags, layers))
          break
        case 0x2005: {
          const layer = chunk.u16()
          if (cels.has(layer)) throw new Error(`Aseprite 프레임 ${index + 1}에 같은 레이어의 셀이 두 개 있습니다`)
          if (layers[layer]?.type === 2) throw new Error(TILEMAP_CEL_ERROR)
          previousCel = readCel(chunk, depth / 8, canvas, countSourcePixels)
          cels.set(layer, previousCel)
          break
        }
        case 0x2006:
          if (previousCel && (chunk.u32() & 1) !== 0) {
            previousCel.bounds = [chunk.i32() / 65536, chunk.i32() / 65536, chunk.i32() / 65536, chunk.i32() / 65536]
          }
          break
        case 0x2018:
          tags.push(...readTags(chunk))
          break
        case 0x0004:
          oldPalettes.push(readOldPalette(chunk, false))
          break
        case 0x0011:
          oldPalettes.push(readOldPalette(chunk, true))
          break
        case 0x2019:
          newPalettes.push(readPalette(chunk))
          break
      }
    }
    const changes = newPalettes.length ? newPalettes : oldPalettes
    if (changes.length) {
      palette = updatePalette(palette, changes)
      for (const change of changes) {
        for (const i of change.colors.keys()) {
          const color = palette[i]
          if (color?.[3] === 255 && (depth !== 8 || i !== transparent)) declared.add(hex(color))
        }
      }
    }
    frames.push({ durationMs, cels, palette })
  }
  if (input.remaining) throw new Error('Aseprite 마지막 프레임 뒤에 읽을 수 없는 데이터가 있습니다')
  for (const frame of frames) {
    for (const layer of frame.cels.keys()) {
      if (!layers[layer]) throw new Error(`Aseprite 셀이 없는 레이어 ${layer}을(를) 가리킵니다`)
      if (layers[layer].type === 2) throw new Error(TILEMAP_CEL_ERROR)
    }
  }

  const images = new Map<string, Buffer>()
  const finalLayers = convertLayers(layers, frames, depth, transparent, declared, images)
  const document = parsePixelDocument({
    schemaVersion: PIXEL_SCHEMA_VERSION, width, height, palette: [...declared], tags, layers: finalLayers,
    frames: frames.map(({ durationMs }, i) => ({ id: frameId(i), durationMs }))
  })
  return { document, images }
}

function checkImageSize(width: number, height: number): void {
  // The file can claim a multi-gigabyte image in only a few header bytes.
  if (!width || !height || width * height > 64 * 1024 * 1024) throw new Error(`Aseprite 이미지 크기를 읽을 수 없습니다: ${width}×${height}`)
}

function celPixelBudget(): (pixels: number) => void {
  let total = 0
  return (pixels) => {
    total += pixels
    if (total > MAX_TOTAL_CEL_PIXELS) throw new Error(`Aseprite 파일의 셀 이미지 픽셀이 ${MAX_TOTAL_CEL_PIXELS}개를 넘습니다`)
  }
}

function readLayer(chunk: Reader, flags: number, layers: SourceLayer[]): SourceLayer {
  const layerFlags = chunk.u16()
  const type = chunk.u16()
  const depth = chunk.u16()
  chunk.take(4)
  const blend = chunk.u16()
  const opacity = chunk.u8()
  chunk.take(3)
  const name = chunk.text()
  if (type > 2) throw new Error(`지원하지 않는 Aseprite 레이어 종류: ${type}`)
  const parent = depth ? layers.findLast((layer) => layer.depth < depth) : undefined
  if (depth && (parent?.type !== 1 || parent.depth !== depth - 1)) throw new Error(`Aseprite 레이어 그룹이 올바르지 않습니다: ${name}`)
  const groupStyle = type === 1 && (flags & 2) !== 0
  const effectiveOpacity = (type === 1 ? groupStyle : (flags & 1) !== 0) ? opacity : 255
  if ((type === 0 || groupStyle) && (blend !== 0 || (effectiveOpacity !== 255 && effectiveOpacity !== 0))) {
    throw new Error(`Aseprite 레이어의 혼합 모드 또는 반투명을 가져올 수 없습니다: ${name}`)
  }
  return {
    name,
    visible: (layerFlags & 1) !== 0 && effectiveOpacity !== 0 && (parent?.visible ?? true),
    type, depth, flags: layerFlags
  }
}

function readCel(
  chunk: Reader, stride: number, canvas: { width: number; height: number }, countPixels: (pixels: number) => void
): SourceCel {
  const x = chunk.i16()
  const y = chunk.i16()
  const opacity = chunk.u8()
  const type = chunk.u16()
  const z = chunk.i16()
  chunk.take(5)
  if (type === 1) return { x, y, z, opacity, source: chunk.u16() }
  if (type === 3) throw new Error(TILEMAP_CEL_ERROR)
  if (type !== 0 && type !== 2) throw new Error(`지원하지 않는 Aseprite 셀 종류: ${type}`)
  const width = chunk.u16()
  const height = chunk.u16()
  if (!width || !height || width > canvas.width || height > canvas.height) {
    throw new Error(`Aseprite 셀 이미지 크기가 캔버스 범위를 벗어났습니다: ${width}×${height} (캔버스 ${canvas.width}×${canvas.height})`)
  }
  countPixels(width * height)
  const expected = width * height * stride
  const raw = chunk.take(chunk.remaining)
  let data = raw
  if (type === 2) {
    try {
      data = inflateSync(raw, { maxOutputLength: expected })
    } catch (cause) {
      throw new Error('Aseprite 셀의 압축 이미지 데이터를 풀 수 없습니다', { cause })
    }
  }
  if (data.length !== expected) throw new Error('Aseprite 셀의 크기와 이미지 데이터가 다릅니다')
  return { x, y, z, opacity, source: { width, height, data } }
}

function readTags(chunk: Reader): FrameTag[] {
  const count = chunk.u16()
  chunk.take(8)
  return Array.from({ length: count }, () => {
    const from = frameId(chunk.u16())
    const to = frameId(chunk.u16())
    const direction = TAG_DIRECTIONS[chunk.u8()]
    if (!direction) throw new Error('Aseprite 태그의 재생 방향이 올바르지 않습니다')
    const repeat = chunk.u16()
    chunk.take(10)
    return { name: chunk.text(), from, to, direction, repeat }
  })
}

function readOldPalette(chunk: Reader, sixBit: boolean): PaletteChange {
  const count = chunk.u16()
  const colors = new Map<number, Color>()
  const channel = () => {
    const value = chunk.u8()
    return sixBit ? (value << 2) | (value >> 4) : value
  }
  let index = 0
  for (let i = 0; i < count; i++) {
    index += chunk.u8()
    const length = chunk.u8() || 256
    if (index + length > MAX_PALETTE_SIZE) throw new Error('Aseprite 팔레트 범위가 올바르지 않습니다')
    for (let j = 0; j < length; j++) colors.set(index++, [channel(), channel(), channel(), 255])
  }
  return { colors }
}

function readPalette(chunk: Reader): PaletteChange {
  const size = chunk.u32()
  const first = chunk.u32()
  const last = chunk.u32()
  chunk.take(8)
  if (size > MAX_PALETTE_SIZE || last < first || last >= size || last - first + 1 > chunk.remaining / 6) {
    throw new Error('Aseprite 팔레트 범위가 올바르지 않습니다')
  }
  const colors = new Map<number, Color>()
  for (let i = first; i <= last; i++) {
    const named = (chunk.u16() & 1) !== 0
    colors.set(i, [chunk.u8(), chunk.u8(), chunk.u8(), chunk.u8()])
    if (named) chunk.text()
  }
  return { size, colors }
}

function updatePalette(palette: Color[], changes: PaletteChange[]): Color[] {
  const next = [...palette]
  for (const change of changes) {
    if (change.size !== undefined) next.length = Math.min(next.length, change.size)
    for (const [index, color] of change.colors) next[index] = color
  }
  return next
}

function convertLayers(
  layers: SourceLayer[], frames: SourceFrame[], depth: number, transparent: number,
  colors: Set<string>, images: Map<string, Buffer>
): Layer[] {
  const finalLayers: Layer[] = []
  const countRenderedPixels = celPixelBudget()
  const layerPositions = new Map<number, number>()
  layers.forEach((layer, i) => {
    if (layer.type === 0) layerPositions.set(i, layerPositions.size)
  })
  const zByFrame = frames.map((frame) => {
    if (layers.length === layerPositions.size) return null
    // Group and tilemap entries disappear from the layer list. Preserve the original draw order.
    const order = [...layerPositions].sort(([a], [b]) => {
      const az = frame.cels.get(a)?.z ?? 0
      const bz = frame.cels.get(b)?.z ?? 0
      return a + az - (b + bz) || az - bz
    })
    return new Map(order.map(([i, position], orderIndex) => [i, orderIndex - position]))
  })
  for (const [i, layer] of layers.entries()) {
    if (layer.type !== 0) continue
    const id = `l${i + 1}`
    const base = { id, name: layer.name, visible: layer.visible }
    const cels: Record<string, Cel> = {}
    const entries = frames.map((frame) => frame.cels.get(i))
    const reference = (layer.flags & 64) !== 0
    const mask = (layer.flags & 8) !== 0 ? -1 : transparent
    const cache = new Map<SourceImage, Map<Color[] | null, BlobRef>>()
    for (const [index, cel] of entries.entries()) {
      if (!cel || cel.opacity === 0) continue
      if (cel.opacity !== 255) throw new Error(`Aseprite 셀의 반투명을 가져올 수 없습니다: ${layer.name} / ${index + 1}`)
      const source = resolveImage(entries, index)
      const [x, y] = cel.bounds ?? [cel.x, cel.y]
      if (cel.bounds && (!Number.isInteger(x) || !Number.isInteger(y) || cel.bounds[2] !== source.width || cel.bounds[3] !== source.height)) {
        throw new Error(`크기를 바꾼 Aseprite 참고 그림을 가져올 수 없습니다: ${layer.name}`)
      }
      const palette = depth === 8 ? frames[index].palette : null
      const byPalette = cache.get(source) ?? new Map<Color[] | null, BlobRef>()
      cache.set(source, byPalette)
      let image = byPalette.get(palette)
      if (!image) {
        // A linked indexed image can produce a new PNG when its frame uses a different palette.
        countRenderedPixels(source.width * source.height)
        image = storeImage(source, depth, palette, mask, colors, images)
        byPalette.set(palette, image)
      }
      cels[frameId(index)] = { image, x, y, z: zByFrame[index]?.get(i) ?? cel.z }
    }
    if (reference) {
      const refs = Object.values(cels)
      const first = refs[0]
      if (!first || refs.length !== frames.length) {
        throw new Error(`Aseprite 참고 레이어의 일부 또는 모든 프레임에 그림이 없습니다: ${layer.name}`)
      }
      if (refs.some((cel) => cel.image.hash !== first.image.hash || cel.x !== first.x || cel.y !== first.y)) {
        throw new Error(`Aseprite 참고 레이어의 그림이나 위치가 프레임마다 다릅니다: ${layer.name}`)
      }
      finalLayers.push({ ...base, kind: 'reference', image: first.image, x: first.x, y: first.y })
      continue
    }
    finalLayers.push({ ...base, kind: layer.name.startsWith('fx.') ? 'fx' : 'pixel', cels })
  }
  return finalLayers
}

function resolveImage(cels: (SourceCel | undefined)[], index: number): SourceImage {
  const visited = new Set<number>()
  let source = cels[index]?.source
  while (typeof source === 'number') {
    if (visited.has(source)) throw new Error('Aseprite 셀 연결이 서로를 가리킵니다')
    visited.add(source)
    source = cels[source]?.source
  }
  if (!source) throw new Error(`Aseprite 프레임 ${index + 1}의 셀 이미지를 찾을 수 없습니다`)
  return source
}

function storeImage(
  source: SourceImage, depth: number, palette: Color[] | null, transparent: number,
  colors: Set<string>, images: Map<string, Buffer>
): BlobRef {
  const image = blankImage(source.width, source.height)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const p = y * image.width + x
      if (palette && source.data[p] === transparent) continue
      const i = p * (depth / 8)
      const gray = source.data[i]
      const color = palette ? palette[gray] : depth === 16
        ? [gray, gray, gray, source.data[i + 1]]
        : source.data.subarray(i, i + 4)
      if (!color) throw new Error(`Aseprite 팔레트에 없는 인덱스: ${gray}`)
      if (color[3] === 0) continue
      if (color[3] !== 255) throw new Error(`반투명 칸을 가져올 수 없습니다: (${x}, ${y})`)
      image.data.set(color, p * 4)
      colors.add(hex(color))
    }
  }
  const bytes = encodePng(image)
  const hash = sha256(bytes)
  images.set(hash, bytes)
  return { hash, ext: 'png' }
}

const HEX_BYTE = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, '0'))

function hex(color: ArrayLike<number>): string {
  return `#${HEX_BYTE[color[0]]}${HEX_BYTE[color[1]]}${HEX_BYTE[color[2]]}`
}

function frameId(index: number): string {
  return `f${index + 1}`
}
