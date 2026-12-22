import { drawingLimit } from './drawingLimit'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { signalGroup } from '../processGroup'
import { sheetColumns, writeDrawSheet } from '../kinds/draw'
import { writeJsonAtomic } from '../fsx'
import { blankImage, decodePng, encodePng, paste, parseHex, type Rgba } from '../png'
import { pythonToolsError } from '../pythonTools'
import { pngUrl } from '../stages/pictures'
import type { LayerPictureCandidate, LayerPicturePart, LayerPictureRequest, LayerPictureSelection } from '../../shared/layered/pictureRequests'
import type { LayerBlob, LayeredDoc, LoopLayer } from '../../shared/layered/types'
import type { BlobStore } from '../blobs'

const CANDIDATES = 3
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

function gridSheet(cuts: Rgba[], width: number, height: number): Buffer {
  const columns = sheetColumns(cuts.length)
  const sheet = blankImage(columns * width, Math.ceil(cuts.length / columns) * height)
  cuts.forEach((cut, i) => paste(sheet, cut, i % columns * width, Math.floor(i / columns) * height, undefined, true))
  return encodePng(sheet)
}

function boundsGuide(reference: Rgba, placement: { x: number; y: number }, width: number, height: number): Buffer {
  const guide = { ...reference, data: reference.data.slice() }
  const color = [255, 145, 64, 255]
  const right = placement.x + width - 1
  const bottom = placement.y + height - 1
  for (let y = Math.max(0, placement.y); y <= Math.min(bottom, guide.height - 1); y++) {
    for (let x = Math.max(0, placement.x); x <= Math.min(right, guide.width - 1); x++) {
      if (x === placement.x || x === right || y === placement.y || y === bottom) guide.data.set(color, (y * guide.width + x) * 4)
    }
  }
  return encodePng(guide)
}

export function layerPicturePrompt(doc: LayeredDoc, request: LayerPictureRequest, palette: string[], hasLayerReference = false): string {
  const { layer, width, height } = pictureLayer(doc, request.layerId, request.part)
  const { part, count, prompt, source, guide } = request
  const { x, y } = request.placement ?? layer
  const columns = sheetColumns(count)
  const rows = Math.ceil(count / columns)
  // M38: an effect has no base picture (its reference is transparent); the anchor is where it sits on a character.
  const reference = doc.anchor
    ? `reference-01.png은 비어 있는 이펙트 캔버스입니다. 이펙트 캔버스는 ${doc.canvas.width}×${doc.canvas.height}px, 왼쪽 위가 (0,0)이고 (${doc.anchor.x}, ${doc.anchor.y})이 캐릭터에 붙는 기준점입니다.`
    : `reference-01.png은 바탕 그림입니다. 소품 캔버스는 ${doc.canvas.width}×${doc.canvas.height}px, 왼쪽 위가 (0,0)입니다.`
  const region = `reference-02-area.png의 주황 테두리는 그릴 상자 안내입니다. 캔버스에서 왼쪽 위 (${x}, ${y}), ${width}×${height}px입니다. 각 출력 칸의 원점은 이 상자의 왼쪽 위입니다. 상자 전체를 출력하고 투명 여백과 좌표를 그대로 둡니다. 테두리나 바탕은 그리지 않습니다.`
  const tile = `각 시안은 ${width}×${height} 논리 픽셀의 이음새 없는 무늬 타일 한 장입니다. ${layer.body.kind === 'scroll' ? layer.body.direction : ''} 방향으로 밀어 반복해도 양 끝이 자연스럽게 맞아야 합니다. 무늬가 이미지 전체에 닿도록 채우고 투명 칸을 쓰지 않습니다.`
  const color = `팔레트: ${palette.join(', ')}.`
  return [
    prompt.trim(),
    drawingLimit(CANDIDATES),
    reference,
    `그릴 레이어는 ${layer.name} (${layer.id})${request.cutId ? `, 선택한 컷은 ${request.cutId}` : ''}입니다.`,
    hasLayerReference ? 'reference-03-layer.png는 현재 레이어 그림입니다. 기존 그림의 크기와 원점을 확인하는 데 쓰고 요청에서 바꿀 곳을 반영합니다.' : '',
    part === 'pattern' ? tile : region,
    part === 'mask' ? '흰색(#ffffff)은 보일 물줄기나 그림 영역, 검은색(#000000)은 가릴 곳입니다. 흰색과 검은색만 사용합니다.' : color,
    part === 'picture' ? '해당 레이어에 그릴 내용만 투명 배경에 그립니다.' : '',
    count > 1 ? `컷 ${count}장을 ${columns}열 × ${rows}행의 균일한 격자에 행 순서로 놓습니다. 모든 칸에서 상자와 원점을 유지합니다. 남는 칸은 투명하게 비우고, 칸막이나 글자를 그리지 않습니다. 마지막 컷 다음에 첫 컷이 자연스럽게 이어집니다.` : '',
    guide ? 'painted-mask.png의 주황 표시를 배치 안내로 참고하고 출력에는 넣지 않습니다.' : '',
    source?.length ? 'source-candidate.png는 사람이 고른 시안입니다. 구도와 좌표를 유지하고 새 요청을 반영합니다.' : ''
  ].filter(Boolean).join('\n\n')
}

function runPictureProcess(command: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv; timeout?: number }, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let error: Error | undefined
    let stderr = ''
    let bytes = 0
    let grace: NodeJS.Timeout | undefined
    const stop = () => {
      signalGroup(child, 'SIGTERM')
      grace ??= setTimeout(() => signalGroup(child, 'SIGKILL'), 5000)
    }
    const timeout = options.timeout && setTimeout(() => {
      error = new Error('그림을 기다리는 시간이 초과됐습니다.')
      stop()
    }, options.timeout)
    const count = (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes <= 8 * 1024 * 1024 || error) return
      error = new Error('그림 실행 출력이 너무 많습니다.')
      stop()
    }
    child.stdout.on('data', count)
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 8192) stderr += chunk.toString().slice(0, 8192 - stderr.length)
      count(chunk)
    })
    signal?.addEventListener('abort', stop, { once: true })
    child.on('error', (reason) => { error = reason })
    child.on('exit', () => {
      signalGroup(child, 'SIGKILL')
    })
    child.on('close', (code, killed) => {
      if (timeout) clearTimeout(timeout)
      if (grace) clearTimeout(grace)
      signal?.removeEventListener('abort', stop)
      if (signal?.aborted) reject(signal.reason)
      else if (error) reject(error)
      else if (code !== 0) reject(Object.assign(new Error(`그림 도구가 종료됐습니다. (${code ?? killed})`), { stderr }))
      else resolve()
    })
  })
}

export interface LayerPictureOptions {
  resourceRoot: string
  pythonPath: string
  env: NodeJS.ProcessEnv
  layerReference?: Buffer
  signal?: AbortSignal
}

export async function drawLayerPictures(workRoot: string, doc: LayeredDoc, base: Buffer, palette: string[],
  request: LayerPictureRequest, options: LayerPictureOptions): Promise<{ candidates: LayerPictureCandidate[]; problems: string[] }> {
  const { signal } = options
  signal?.throwIfAborted()
  const { layer, width, height } = pictureLayer(doc, request.layerId, request.part)
  const { part, prompt, guide, source } = request
  if (part !== 'mask' && !palette.length) throw new Error('그림을 요청하기 전에 이 에셋의 팔레트를 골라 주세요.')
  const { x, y } = request.placement ?? layer
  const placement = { x, y }
  if (request.cutId !== undefined) pictureCutIndex(layer, request.cutId)
  const count = layer.body.kind === 'frames' && request.cutId === undefined ? request.count : 1
  if (!Number.isInteger(count) || count < 1 || count > 64) throw new Error('컷 수는 1장부터 64장까지입니다.')
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) throw new Error('그림 요청을 1자부터 2000자까지 적어 주세요.')
  if (![placement.x, placement.y].every(Number.isSafeInteger)) throw new Error('그림 요청 위치를 확인해 주세요.')
  if (source && (!Array.isArray(source) || source.length !== count)) throw new Error('다시 그릴 시안의 컷 수를 확인해 주세요.')
  const reference = decodePng(base)
  if (!doc.anchor && !reference.data.some((value, i) => i % 4 === 3 && value > 0)) throw new Error('바탕 그림을 먼저 그려 주세요.')
  const sourceSheet = source && gridSheet(source.map((url) => layerPng(url, width, height).image), width, height)
  const guidePng = guide && layerPng(guide, doc.canvas.width, doc.canvas.height).bytes
  await mkdir(workRoot, { recursive: true })
  const folder = await mkdtemp(join(workRoot, 'layer-pictures-'))
  try {
    const rows = Array.from({ length: count }, (_, i) => ({ pose: `이어지는 ${i + 1}번째 컷`, durationMs: 100 }))
    await writeDrawSheet(folder, base, palette, { rows, maxCuts: 64, firstCut: 'draw' })
    await Promise.all([
      writeFile(join(folder, 'prompt.txt'), layerPicturePrompt(doc, { ...request, count }, palette, Boolean(options.layerReference))),
      ...(options.layerReference ? [writeFile(join(folder, 'reference-03-layer.png'), options.layerReference)] : []),
      writeJsonAtomic(join(folder, 'layer.json'), {
        fit: 'canvas', width, height, palette, part, count, columns: sheetColumns(count), canvas: doc.canvas, placement
      }),
      ...(part !== 'pattern' ? [writeFile(join(folder, 'reference-02-area.png'), boundsGuide(reference, placement, width, height))] : []),
      ...(guidePng ? [writeFile(join(folder, 'painted-mask.png'), guidePng)] : []),
      ...(sourceSheet ? [writeFile(join(folder, 'source-candidate.png'), sourceSheet)] : [])
    ])
    let generationError: unknown
    try {
      // This direct request has no depth choice. Use the script's default even if the app inherited a draw depth.
      await runPictureProcess(join(options.resourceRoot, 'resources/stages/gen.sh'), [folder, String(CANDIDATES)], {
        env: { ...options.env, AIXEL_DRAW_EFFORT: undefined }, cwd: folder, timeout: 20 * 60_000
      }, signal)
    } catch (error) {
      signal?.throwIfAborted()
      generationError = error
    }
    try {
      await runPictureProcess(options.pythonPath, ['-B', join(options.resourceRoot, 'python/stage.py'), '--layer-candidates', folder], { cwd: folder }, signal)
    } catch (error) {
      signal?.throwIfAborted()
      throw pythonToolsError(error) ?? new Error((error as { stderr?: string }).stderr?.trim() || '받은 그림을 픽셀로 맞추지 못했습니다.', { cause: error })
    }
    const candidates: LayerPictureCandidate[] = []
    const problems: string[] = []
    for (let number = 1; number <= CANDIDATES; number++) {
      try {
        const cuts = await Promise.all(rows.map(async (_, i) => pngUrl(await readFile(join(folder, 'out', `candidate-${number}-cut${i + 1}.png`)))))
        candidates.push({ number, cuts })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        problems.push(await readFile(join(folder, 'out', `candidate-${number}-error.txt`), 'utf8').catch(() => `후보 ${number}의 그림을 받지 못했습니다.`))
      }
    }
    signal?.throwIfAborted()
    if (generationError instanceof Error) {
      const stderr = 'stderr' in generationError && typeof generationError.stderr === 'string' ? generationError.stderr.trim() : ''
      problems.unshift(stderr || generationError.message)
    }
    if (!candidates.length) {
      const message = problems.join(' ')
      throw new Error(message, { cause: generationError })
    }
    return { candidates, problems }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
