import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { opaqueBox } from '../../shared/mannequinHandles'
import type { RunWorker } from '../../shared/runs'
import { resize } from '../methods/paint/runPixels'
import { blankImage, decodePng, paste, parseHex, setPixel, type Rgba } from '../png'
import { pngUrl } from '../stages/pictures'
import { prepareStills, readStills, stillZoom, writeLook, type StillJob } from '../stages/stillDraw'
import type { LayerPictureCandidate, LayerPicturePart, LayerPictureRequest, LayerPictureSelection } from '../../shared/layered/pictureRequests'
import type { LayerBlob, LayeredDoc, LoopLayer } from '../../shared/layered/types'
import type { BlobStore } from '../blobs'

const MAX_PNG_URL = 2_000_000

export function pictureLayer(doc: LayeredDoc, layerId: string, part: LayerPicturePart) {
  const layer = doc.layers.find(({ id }) => id === layerId)
  if (!layer || layer.base || layer.body.kind === 'values') throw new Error('그림을 넣을 레이어를 골라 주세요.')
  const { body } = layer
  if (body.kind === 'scroll' && part === 'pattern') return { layer, width: body.patternWidth, height: body.patternHeight }
  if (body.kind === 'scroll' ? part !== 'mask' : part !== 'picture') throw new Error('이 레이어에 넣는 그림 종류가 아닙니다.')
  return { layer, width: body.width, height: body.height }
}

export function pictureCutIndex(layer: LoopLayer, cutId: string): number {
  const match = /^cut-([1-9][0-9]*)$/.exec(cutId)
  const index = match ? Number(match[1]) - 1 : -1
  if (layer.body.kind !== 'frames' || index < 0 || index >= layer.body.cuts.length) {
    throw new Error('레이어에서 그림을 넣을 컷을 다시 골라 주세요.')
  }
  return index
}

export function layerPictureReference(layer: LoopLayer, part: LayerPicturePart, cutId?: string): LayerBlob | null {
  const { body } = layer
  const index = cutId === undefined ? 0 : pictureCutIndex(layer, cutId)
  if (body.kind === 'still') return body.image
  if (body.kind === 'scroll') return part === 'mask' ? body.mask : body.pattern
  return body.kind === 'frames' ? body.cuts[index]?.image ?? null : null
}

export function layerPng(url: string, width: number, height: number): { bytes: Buffer; image: Rgba } {
  const prefix = 'data:image/png;base64,'
  if (typeof url !== 'string' || !url.startsWith(prefix) || url.length > MAX_PNG_URL) throw new Error('PNG 그림을 골라 주세요.')
  const bytes = Buffer.from(url.slice(prefix.length).split('#', 1)[0], 'base64')
  if (bytes.length < 24 || bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) {
    throw new Error(`이 그림은 ${width}×${height} 픽셀이어야 합니다.`)
  }
  return { bytes, image: decodePng(bytes) }
}

export async function applyLayerPicture(doc: LayeredDoc, palette: string[], blobs: BlobStore, layerId: string,
  input: string | LayerPictureSelection): Promise<LayeredDoc> {
  const current = doc.layers.find(({ id }) => id === layerId)
  if (!current) throw new Error('그림을 넣을 레이어를 골라 주세요.')
  const { part, cuts, x, y, prompt } = typeof input === 'string'
    ? { part: current.body.kind === 'scroll' ? 'pattern' as const : 'picture' as const, cuts: [input], x: current.x, y: current.y, prompt: current.prompt }
    : input
  const { layer, width, height } = pictureLayer(doc, layerId, part)
  const { body } = layer
  const cutId = typeof input === 'string' ? undefined : input.cutId
  const cutIndex = cutId === undefined ? null : pictureCutIndex(layer, cutId)
  if (cutIndex !== null && cuts?.length !== 1) throw new Error('고른 컷에는 그림 한 장을 넣어 주세요.')
  if (!Array.isArray(cuts) || cuts.length < 1 || cuts.length > (body.kind === 'frames' ? 64 : 1)) {
    throw new Error('레이어에 넣을 컷 수를 확인해 주세요.')
  }
  if (![x, y].every(Number.isSafeInteger) || typeof prompt !== 'string' || prompt.length > 2000) {
    throw new Error('레이어 위치와 그림 요청을 확인해 주세요.')
  }
  const colors = new Set(palette.map((color) => parseHex(color).reduce((rgb, channel) => (rgb << 8) | channel, 0)))
  const pictures = cuts.map((url) => {
    const { bytes, image } = layerPng(url, width, height)
    const data = image.data
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3]
      if (alpha !== 0 && alpha !== 255) throw new Error('PNG의 픽셀은 완전히 투명하거나 불투명해야 합니다.')
      if (part === 'pattern' && alpha === 0) throw new Error('무늬 타일을 불투명한 픽셀로 채워 주세요.')
      if (part !== 'mask' && alpha && !colors.has((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])) {
        throw new Error('PNG에 이 에셋의 팔레트 밖 색이 있습니다.')
      }
    }
    return bytes
  })
  const images: LayerBlob[] = []
  for (const bytes of pictures) {
    const { hash } = await blobs.put(bytes, 'png')
    images.push({ hash, ext: 'png' })
  }
  const next = cutIndex === null ? { ...layer, x, y, prompt } : { ...layer, prompt }
  if (body.kind === 'still') next.body = { ...body, image: images[0] }
  if (body.kind === 'scroll') next.body = { ...body, [part === 'mask' ? 'mask' : 'pattern']: images[0] }
  if (body.kind === 'frames') {
    const cuts = cutIndex === null
      ? images.map((image, index) => ({ image, durationMs: body.cuts[index]?.durationMs ?? 100 }))
      : body.cuts.map((cut, index) => index === cutIndex ? { ...cut, image: images[0] } : cut)
    const length = cuts.reduce((ms, cut) => ms + cut.durationMs, 0)
    next.phaseMs %= length
    next.body = { ...body, cuts }
  }
  return { ...doc, layers: doc.layers.map((entry) => entry.id === layerId ? next : entry) }
}

/** The layer's box on the canvas, outlined in orange. */
function boundsGuide(reference: Rgba, placement: { x: number; y: number }, width: number, height: number): Rgba {
  const guide = { ...reference, data: reference.data.slice() }
  const right = placement.x + width - 1
  const bottom = placement.y + height - 1
  for (let y = Math.max(0, placement.y); y <= Math.min(bottom, guide.height - 1); y++) {
    for (let x = Math.max(0, placement.x); x <= Math.min(right, guide.width - 1); x++) {
      if (x === placement.x || x === right || y === placement.y || y === bottom) setPixel(guide, x, y, MARK)
    }
  }
  return guide
}

const MARK = '#ff9140'
const drawn = (image: Rgba): boolean => opaqueBox(image) !== null

/** What the AI is told of a layer: its canvas, its place on it, and the request itself. */
function layerRequest(doc: LayeredDoc, { layerId, part, cutId, placement, prompt }: LayerPictureRequest): string {
  const { layer, width, height } = pictureLayer(doc, layerId, part)
  const { x, y } = placement ?? layer
  const { canvas, anchor } = doc
  return [
    prompt.trim(),
    `그릴 레이어는 ${layer.name}${cutId ? `의 ${pictureCutIndex(layer, cutId) + 1}번 컷` : ''}입니다. ${anchor ? '이펙트' : '소품'} 캔버스는 ${canvas.width}×${canvas.height}칸이고 왼쪽 위가 (0,0)입니다.`,
    // M38: an effect has no base picture; the anchor is where it sits on a character.
    anchor && `(${anchor.x}, ${anchor.y})이 캐릭터에 붙는 기준점입니다.`,
    part !== 'pattern' && `그릴 판은 캔버스의 (${x}, ${y})부터 ${width}×${height}칸입니다. 판의 왼쪽 위가 (0,0)입니다.`,
    part === 'pattern' && layer.body.kind === 'scroll' && `게임에서 ${{ up: '위로', down: '아래로', left: '왼쪽으로', right: '오른쪽으로' }[layer.body.direction]} 밀립니다.`
  ].filter(Boolean).join('\n')
}

export interface LayerPictureOptions {
  resourceRoot: string
  pythonPath: string
  worker: RunWorker
  /** Runs the AI in the folder and has it mend what the app finds off. */
  draw(folder: string, run: Awaited<ReturnType<typeof prepareStills>>): Promise<unknown>
  layerReference?: Buffer
  signal?: AbortSignal
}

/** W175: the layer's pictures painted on its own grid, from the ones it has (or the candidate picked) when there are any. */
export async function drawLayerPictures(workRoot: string, doc: LayeredDoc, base: Buffer, palette: string[],
  request: LayerPictureRequest, options: LayerPictureOptions): Promise<{ candidates: LayerPictureCandidate[]; problems: string[] }> {
  const { signal } = options
  signal?.throwIfAborted()
  const { layer, width, height } = pictureLayer(doc, request.layerId, request.part)
  const { part, prompt, guide, source, cutId } = request
  if (part !== 'mask' && !palette.length) throw new Error('그림을 요청하기 전에 이 에셋의 팔레트를 골라 주세요.')
  const { x, y } = request.placement ?? layer
  const from = cutId === undefined ? 0 : pictureCutIndex(layer, cutId)
  const count = layer.body.kind === 'frames' && cutId === undefined ? request.count : 1
  if (!Number.isInteger(count) || count < 1 || count > 64) throw new Error('컷 수는 1장부터 64장까지입니다.')
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) throw new Error('그림 요청을 1자부터 2000자까지 적어 주세요.')
  if (![x, y].every(Number.isSafeInteger)) throw new Error('그림 요청 위치를 확인해 주세요.')
  if (source && (!Array.isArray(source) || source.length !== count)) throw new Error('다시 그릴 시안의 컷 수를 확인해 주세요.')
  const reference = decodePng(base)
  if (!doc.anchor && !drawn(reference)) throw new Error('바탕 그림을 먼저 그려 주세요.')
  const now = source ? source.map((url) => layerPng(url, width, height).image) : options.layerReference ? [decodePng(options.layerReference)] : []
  const scene = part === 'pattern' ? reference : boundsGuide(reference, { x, y }, width, height)
  const place = blankImage(width, height)
  paste(place, reference, -x, -y, undefined, true)
  if (guide) {
    const marks = layerPng(guide, doc.canvas.width, doc.canvas.height).image
    paste(scene, marks, 0, 0, undefined, true)
    paste(place, marks, -x, -y, undefined, true)
  }
  // A mask is white cells only: there is nothing in the old one to take after but its outline.
  const start = part !== 'mask' && now[0] && drawn(now[0]) ? now[0] : null
  const zoom = stillZoom(place)
  const cuts = layer.body.kind === 'frames'
  const job: StillJob = {
    base: start ?? blankImage(width, height), palette: part === 'mask' ? ['#ffffff'] : palette, zoom,
    stills: Array.from({ length: count }, (_, i) => ({
      id: `cut-${from + i + 1}`, name: cuts ? `${from + i + 1}번 컷` : layer.name, floats: true,
      limit: { left: 0, top: 0, right: width - 1, bottom: height - 1 }, guide: resize(place, width * zoom, height * zoom, true),
      ...(part === 'pattern' && { check: (image: Rgba) => {
        const empty = image.data.filter((value, k) => k % 4 === 3 && !value).length
        return empty ? [`무늬에 빈칸 ${empty}개(판 전체를 채워야 함)`] : []
      } })
    }))
  }
  await mkdir(workRoot, { recursive: true })
  const folder = await mkdtemp(join(workRoot, 'layer-pictures-'))
  try {
    const redrawn = start ? now.slice(1) : now
    for (const [i, image] of redrawn.entries()) await writeLook(folder, `drawn-${now.length - redrawn.length + i + 1}.png`, image, zoom)
    await writeLook(folder, 'scene.png', scene, stillZoom(scene))
    const run = await prepareStills(folder, job, options, {
      request: layerRequest(doc, request),
      base: source ? '사람이 고른 후보' : '이 레이어의 지금 그림',
      rules: part === 'mask' ? ['보일 자리'] : part === 'pattern' ? ['흐르는 무늬'] : ['레이어 그림', ...(count > 1 ? ['레이어 컷', layer.play?.lasts === 'once' ? '한 번 나는 레이어' : '되풀이되는 레이어'] : [])],
      compare: part === 'mask' ? '바탕의 가장자리와 어긋난 칸, 구멍, 떨어진 한 칸'
        : part === 'pattern' ? '이어 붙였을 때 끊기는 변, 되풀이되어 눈에 띄는 모양, 결의 방향, 비슷해서 구별되지 않는 색'
          : '요청과 다른 모양, 바탕과 어긋난 자리, 밝은 속에서 가장자리로 가는 색의 차례, 앞뒤 컷과 이어지지 않는 조각, 앞 컷과 거의 같은 컷',
      given: [
        `scene.png: ${doc.anchor ? '이펙트 캔버스' : '바탕 그림'} 전체입니다.${part === 'pattern' ? ' 색과 결을 맞출 때 봅니다.' : ' 주황 테두리가 그릴 판의 자리입니다.'}${guide ? ' 주황으로 칠한 곳은 사람이 표시한 자리입니다. 표시는 그리지 않습니다.' : ''}`,
        `pose-N.png: 그릴 판의 자리에 있는 바탕을 ${zoom}배로 확대한 것입니다. 바탕은 그리지 않습니다.`,
        ...(redrawn.length ? ['drawn-N.png: N번 컷의 지금 그림입니다. 요청한 곳을 고쳐 새로 그립니다.'] : [])
      ]
    })
    await options.draw(folder, run)
    signal?.throwIfAborted()
    const problems: string[] = []
    const pictures = await readStills(folder, job, options, (text) => problems.push(text))
    return { candidates: [{ number: 1, cuts: pictures.map((png) => pngUrl(png)) }], problems }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
