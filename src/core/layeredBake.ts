import { effectColors } from '../shared/effectTemplates'
import type { EffectFile } from '../shared/effects/types'
import { effectPaletteProblems, resolveEffectColor } from '../shared/effects/validate'
import { hexRgb, nearestIndex, rgbHex } from '../shared/layered/color'
import { bakeCuts, blankRgba, composePlaced, drawLayerAt, drawLayerLocal, isEmptyLayer, type Placed, type Rgba, type SampleSources } from '../shared/layered/sample'
import type { LayerBlob, LayeredDoc, LayerSheetJson, LayeredSendPreview, LayersJson, LoopLayer } from '../shared/layered/types'
import { layeredProblems } from '../shared/layered/validate'
import type { AssetHandle } from './asset'
import { layerBlobs } from './kinds/layeredStages'
import type { PixelDocument } from './methods/pixel/document'
import { effectCheckProfile } from './methods/effectValues/export'
import { decodePng, encodePng } from './png'
import { pngUrl } from './stages/pictures'

const SHEET_LIMIT = 1024
const rgbKey = (r: number, g: number, b: number) => (r << 16) | (g << 8) | b
const toPng = ({ width, height, data }: Rgba) => encodePng({ width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) })
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

function boxOf(layer: LoopLayer, frames: (Placed | null)[]) {
  const { body } = layer
  if (body.kind !== 'values') return { x: layer.x, y: layer.y, width: body.width, height: body.height }
  const drawn = frames.filter((frame): frame is Placed => frame !== null)
  if (!drawn.length) return null
  const x = Math.min(...drawn.map((frame) => frame.x))
  const y = Math.min(...drawn.map((frame) => frame.y))
  return {
    x, y,
    width: Math.max(...drawn.map((frame) => frame.x + frame.image.width)) - x,
    height: Math.max(...drawn.map((frame) => frame.y + frame.image.height)) - y
  }
}

function sheetColumns(count: number, width: number, height: number): number {
  const min = Math.ceil(count / Math.floor(SHEET_LIMIT / height))
  const max = Math.min(count, Math.floor(SHEET_LIMIT / width))
  return min > max ? 0 : Math.min(max, Math.max(min, Math.ceil(Math.sqrt(count))))
}

function pasteFrame(sheet: Rgba, frame: Placed, x: number, y: number) {
  const rowBytes = frame.image.width * 4
  for (let row = 0; row < frame.image.height; row++) {
    sheet.data.set(frame.image.data.subarray(row * rowBytes, (row + 1) * rowBytes), ((y + row) * sheet.width + x) * 4)
  }
}

/** Verify the pixels the artist supplied, including scroll areas hidden by a mask or not seen at time zero. */
function rasterProblems(layer: LoopLayer, sources: SampleSources, allowed: Set<number>): string[] {
  const { body } = layer
  if (body.kind === 'values') return []
  const problems: string[] = []
  function check(label: string, blob: LayerBlob, width: number, height: number, part?: 'pattern' | 'mask') {
    const image = sources.picture(blob)
    if (!image || image.width !== width || image.height !== height) {
      problems.push(`${label} 그림을 읽을 수 없거나 크기가 ${width}×${height}px와 다릅니다.`)
      return
    }
    const outside = new Map<number, number>()
    let badAlpha = 0
    for (let i = 0; i < image.data.length; i += 4) {
      const alpha = image.data[i + 3]
      if (alpha !== 255 && (alpha !== 0 || part === 'pattern')) badAlpha++
      if (!alpha || part === 'mask') continue
      const rgb = rgbKey(image.data[i], image.data[i + 1], image.data[i + 2])
      if (!allowed.has(rgb)) outside.set(rgb, (outside.get(rgb) ?? 0) + 1)
    }
    if (badAlpha) problems.push(`${label} 그림에 허용되지 않는 진하기가 ${badAlpha}칸 있습니다.`)
    for (const [rgb, count] of outside) {
      problems.push(`${label}에 팔레트 밖 색 ${rgbHex(rgb >>> 16, (rgb >>> 8) & 255, rgb & 255)}가 ${count}칸 있습니다.`)
    }
  }

  const { width, height } = body
  if (body.kind === 'still') {
    if (body.image) check(layer.name, body.image, width, height)
    else if (layer.base) problems.push(`${layer.name} 그림이 없습니다. 05 마무리를 다시 실행하고 확정해 주세요.`)
  } else if (body.kind === 'frames') {
    body.cuts.forEach(({ image }, i) => check(`${layer.name} ${i + 1}번째 컷`, image, width, height))
  } else {
    if (body.pattern) check(`${layer.name} 무늬`, body.pattern, body.patternWidth, body.patternHeight, 'pattern')
    if (body.mask) check(`${layer.name} 마스크`, body.mask, width, height, 'mask')
  }
  return problems
}

function edgeDifferences(layer: LoopLayer, sources: SampleSources): number | undefined {
  const { body } = layer
  if (body.kind !== 'scroll' || !body.pattern) return undefined
  const image = sources.picture(body.pattern)
  if (!image) return undefined
  const vertical = body.direction === 'up' || body.direction === 'down'
  const count = vertical ? image.width : image.height
  let different = 0
  for (let i = 0; i < count; i++) {
    const a = (vertical ? i : i * image.width) * 4
    const b = a + (vertical ? (image.height - 1) * image.width : image.width - 1) * 4
    if ([0, 1, 2].some((channel) => image.data[a + channel] !== image.data[b + channel])) different++
  }
  return different
}

export function bakeLayers(doc: LayeredDoc, sources: SampleSources, colors: string[], preview = false) {
  const palette = colors.map(hexRgb)
  const allowed = new Set(palette.map(([r, g, b]) => rgbKey(r, g, b)))
  const allowedHex = new Set(colors.map((color) => color.toLowerCase()))
  const issues = layeredProblems(doc)
  if (colors.length < 2 || colors.length > 256) issues.push('레이어 소품을 보내려면 팔레트에 2–256색이 있어야 합니다.')
  const manifest: LayersJson = { version: 1, canvas: doc.canvas, layers: [] }
  const files: { path: string; bytes: Buffer }[] = []
  const rows: LayeredSendPreview['rows'] = []
  const adjusted: LayeredSendPreview['adjusted'] = []
  const emptyLayers: string[] = []
  const first: { layer: LoopLayer; placed: Placed }[] = []
  const nearest = new Map<number, number>()

  function quantize(image: Rgba, name: string) {
    if (!palette.length) return
    const changed: number[] = []
    let count = 0
    for (let i = 0; i < image.data.length; i += 4) {
      if (!image.data[i + 3]) continue
      const [r, g, b] = [image.data[i], image.data[i + 1], image.data[i + 2]]
      const key = rgbKey(r, g, b)
      if (allowed.has(key)) continue
      let index = nearest.get(key)
      if (index === undefined) {
        index = nearestIndex(r, g, b, palette)
        nearest.set(key, index)
      }
      image.data.set(palette[index], i)
      count++
      if (preview) changed.push(i)
    }
    if (!count) return
    const marked = preview ? { ...image, data: image.data.slice() } : null
    if (marked) for (const i of changed) marked.data.set([255, 0, 255, 255], i)
    adjusted.push({ name, count, ...(marked && { picture: pngUrl(toPng(marked)) }) })
  }

  for (const layer of [...doc.layers].reverse()) {
    if (isEmptyLayer(layer)) {
      emptyLayers.push(layer.name)
      continue
    }
    const { body } = layer
    const problems = rasterProblems(layer, sources, allowed)
    if (body.kind === 'values') {
      const effect: EffectFile = { version: 2, id: layer.id, name: layer.name, description: '', layers: body.layers.filter((value) => !value.hidden) }
      const palettes = sources.palettes ?? {}
      const direct = effectColors(effect)
      const stops = effect.layers.flatMap((value) => (value.colorRamp ?? []).flatMap(({ color }) => resolveEffectColor(color, palettes) ?? []))
      for (const color of new Set([...direct, ...stops])) {
        if (!allowedHex.has(color.toLowerCase())) problems.push(`${layer.name}에 팔레트 밖 입력 색 ${color}가 있습니다.`)
      }
      for (const problem of effectPaletteProblems(effect, palettes)) problems.push(`${layer.name} · ${problem}`)
    }
    if (problems.length) {
      issues.push(...problems)
      continue
    }

    try {
      const { taus, durations } = bakeCuts(layer)
      if (durations.some((duration) => duration < 20 || duration > 60000)) throw new Error('굽고 난 컷 시간은 20–60000ms여야 합니다. 레이어 속도를 조절해 주세요.')
      const valueFrames = body.kind === 'values' ? taus.map((tau) => drawLayerLocal(layer, tau, sources)) : null
      const box = boxOf(layer, valueFrames ?? [])
      if (!box) {
        emptyLayers.push(layer.name)
        continue
      }
      const { x, y, width: cellWidth, height: cellHeight } = box
      const frameCount = taus.length
      const columns = sheetColumns(frameCount, cellWidth, cellHeight)
      if (!columns) throw new Error('레이어 시트의 가로 또는 세로가 1024px를 넘습니다.')
      if ([x, y].some((position) => position < -1024 || position > 2048)) throw new Error('구운 칸의 위치가 −1024~2048px 범위를 벗어납니다.')

      const entry: LayerSheetJson = {
        id: layer.id, name: layer.name, file: `layers/${layer.id}.png`, cellWidth, cellHeight, columns,
        frameCount, durations, x, y, blend: layer.blend, order: manifest.layers.length
      }
      const sheet = blankRgba(columns * cellWidth, Math.ceil(frameCount / columns) * cellHeight)
      taus.forEach((tau, i) => {
        const frame = valueFrames ? valueFrames[i] : drawLayerLocal(layer, tau, sources)
        if (frame) pasteFrame(sheet, frame, i % columns * cellWidth + frame.x - x, Math.floor(i / columns) * cellHeight + frame.y - y)
      })
      if (body.kind === 'values') quantize(sheet, layer.name)
      const firstFrame = drawLayerAt(layer, 0, sources)
      if (firstFrame) first.push({ layer, placed: firstFrame })
      manifest.layers.push(entry)
      files.push({ path: entry.file, bytes: toPng(sheet) })
      rows.push({
        id: layer.id, name: layer.name, kind: body.kind, frameCount, blend: layer.blend, hidden: !!layer.hidden,
        outside: Math.max(-x, -y, x + cellWidth - doc.canvas.width, y + cellHeight - doc.canvas.height, 0),
        edgeDifferences: edgeDifferences(layer, sources)
      })
    } catch (error) {
      issues.push(`${layer.name} · ${errorText(error)}`)
    }
  }

  if (!manifest.layers.length && !issues.length) issues.push('보낼 레이어가 없습니다. 레이어에 그림이나 값을 넣어 주세요.')
  const composite = composePlaced(doc, first, 'canvas').image
  quantize(composite, '합친 첫 컷')
  return { picture: toPng(composite), manifest, files, rows, adjusted, emptyLayers, issues, colors }
}

export async function bakeLayeredProp(asset: AssetHandle, doc: PixelDocument, gameId?: string | null, preview = false) {
  if (!doc.layered) throw new Error('확정 판에 레이어 문서가 없습니다.')
  const profile = await effectCheckProfile(asset, gameId)
  const colors = profile?.colors ?? doc.palette
  const images = new Map<string, Rgba | null>()
  for (const blob of layerBlobs(doc.layered)) {
    if (images.has(blob.hash)) continue
    try {
      const image = decodePng(await asset.blobs.get(blob))
      images.set(blob.hash, { ...image, data: new Uint8ClampedArray(image.data) })
    } catch {
      images.set(blob.hash, null)
    }
  }
  return bakeLayers(doc.layered, {
    picture: (blob) => images.get(blob.hash) ?? null, base: null, palettes: { game: colors }
  }, colors, preview)
}
