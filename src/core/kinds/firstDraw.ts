/**
 * W174: the first picture of an item, a prop, an effect or a portrait. The AI paints it on the asset's own grid from the
 * 시안, which is not shrunk; the app moves the answer to its place on the canvas and never scales it.
 */
import { itemMargin, type EffectPlacement } from '../../shared/kinds'
import type { AssetViewpoint } from '../../shared/mannequin'
import { opaqueBox } from '../../shared/mannequinHandles'
import type { RunWorker } from '../../shared/runs'
import type { KindPixelizationSize } from '../../shared/styles'
import { blankImage, decodePng, encodePng, paste, type Rgba } from '../png'
import { validatePixelization } from '../stages/pixelization'
import { insideCanvas, prepareStills, readStills, stillZoom, type StillJob } from '../stages/stillDraw'

/** Up to `side` cells (the canvas's longer side): the rules for that size and how many colours it may use. */
const SIZES = [
  { side: 16, name: '작은', colors: 10 },
  { side: 32, name: '중간', colors: 16 },
  { side: Infinity, name: '큰', colors: Infinity }
]
/** The longer side fills this much of the room inside the empty border: the canvas is the size asked for, with nothing above it to spare. */
const FILLS = 0.85

/** `sized`: the size has rules of its own. `floor`: the empty rows under a picture that stands on its lowest one. */
const KINDS: Record<KindPixelizationSize['kind'], { name: string; compare: string; sized?: true; floor?: number }> = {
  item: { name: '아이템', sized: true, compare: '무엇인지 바로 알아보이는지, 비율, 남길 특징, 빛의 방향, 울퉁불퉁하거나 끊긴 선, 뜻 없는 한 칸' },
  prop: { name: '소품', sized: true, floor: 0, compare: '무엇인지 바로 알아보이는지, 비율, 남길 특징, 빛의 방향, 울퉁불퉁하거나 끊긴 선, 뜻 없는 한 칸' },
  effect: { name: '이펙트', compare: '무엇인지 바로 알아보이는지, 흐름의 방향, 밝은 속에서 가장자리로 가는 색의 차례, 떨어진 조각의 자리와 크기, 울퉁불퉁하거나 끊긴 선' },
  character: { name: '초상', floor: 1, compare: '누구인지 바로 알아보이는지, 머리와 어깨의 비율, 빛의 방향, 끊긴 선, 뜻 없는 한 칸' }
}

export function effectPlacementPrompt(placement?: EffectPlacement, view?: AssetViewpoint): string {
  if (!placement) return ''
  if (placement === 'rise') return '바닥에서 솟음. 첫 컷은 아래 가운데의 바닥 선에서 시작하고 위로 솟습니다. 기준점은 아래 가운데입니다.'
  if (placement === 'hit') return '맞은 자리. 첫 컷부터 각 컷의 한가운데를 맞은 점으로 삼아 그립니다. 기준점은 가운데입니다.'
  if (view === 'side') return '바닥에 깔림. 첫 컷부터 아래 가운데의 바닥 선 바로 위에 가로로 납작하게 그립니다. 기준점은 아래 가운데입니다.'
  const shape = view === 'quarter' ? '가로가 세로의 두 배인 타원' : '위에서 본 원'
  return `바닥에 깔림. 첫 컷부터 바닥에 누운 ${shape}으로 그립니다. 기준점은 가운데입니다.`
}

export function effectOpening(request: string): string {
  return `${request}\n\n이번 그림은 한 번 재생하는 이펙트의 첫 순간만 그립니다. 뒤에 커지는 부분은 비워 두고 시작 위치와 작은 크기를 지킵니다. 뒤 컷이나 전체 동작을 한 장에 그리지 마세요.`
}

export interface FirstPicture {
  opening?: boolean
  size: KindPixelizationSize
  design: Uint8Array
  palette: string[] | null
  maxColors: number
  /** A character holds it: 06 자세 turns it. */
  turned?: boolean
  /** A portrait whose eyes and mouth show: a covered or empty face gets no rules about them. */
  face?: boolean
  /** The asset's name, its request, the 화풍 rules and the features to keep. */
  request: string
}
type Tools = { resourceRoot: string; pythonPath: string }

const sizeRules = ({ width, height }: { width: number; height: number }) => SIZES.find(({ side }) => Math.max(width, height) <= side)!

function firstJob({ size, design, palette, maxColors, turned, opening }: FirstPicture): StillJob {
  const { name, floor } = KINDS[size.kind]
  const base = blankImage(size.width, size.height)
  const edge = itemMargin(size.width, !!turned)
  const limit = turned ? { left: edge, right: size.width - 1 - edge, top: edge, bottom: size.height - 1 - edge }
    : insideCanvas(base, size.height - 1 - (floor ?? 1))
  const least = opening ? undefined : Math.floor(Math.min(limit.right - limit.left + 1, limit.bottom - limit.top + 1) * FILLS)
  return { base, design, palette, maxColors: Math.min(maxColors, sizeRules(size).colors), zoom: stillZoom(base), stills: [{
    id: size.kind, name, limit, least, ...(floor === undefined && { floats: true })
  }] }
}

export function prepareFirstPicture(folder: string, picture: FirstPicture, tools: Tools & { worker: RunWorker }) {
  const { name, sized, compare } = KINDS[picture.size.kind]
  return prepareStills(folder, firstJob(picture), tools, {
    request: picture.request, rules: [name, ...(sized ? [`${sizeRules(picture.size).name} 물건`] : []), ...(picture.face ? ['보이는 얼굴'] : [])],
    compare: picture.face ? `눈의 높이와 간격, 표정, ${compare}` : compare, given: []
  })
}

/** The drawn picture in its place: on its floor row, or in the middle. */
export async function readFirstPicture(folder: string, picture: FirstPicture, tools: Tools) {
  const { size } = picture
  const warnings: string[] = []
  const [png] = await readStills(folder, firstJob(picture), tools, (text) => warnings.push(text))
  const drawn = decodePng(png)
  const image = picture.opening ? drawn : inPlace(drawn, KINDS[size.kind].floor)
  const palette = picture.palette ?? usedColors(image)
  validatePixelization(image, size, palette)
  return { png: encodePng(image), palette, warnings }
}

function inPlace(drawn: Rgba, floor?: number): Rgba {
  const box = opaqueBox(drawn)
  if (!box) return drawn
  const middle = (size: number, from: number, to: number) => Math.floor((size - (to - from + 1)) / 2) - from
  const image = blankImage(drawn.width, drawn.height)
  paste(image, drawn, middle(drawn.width, box.left, box.right), floor === undefined ? middle(drawn.height, box.top, box.bottom) : drawn.height - 1 - floor - box.bottom, undefined, true)
  return image
}

export function usedColors({ data }: Rgba): string[] {
  const colors = new Set<string>()
  for (let i = 0; i < data.length; i += 4) if (data[i + 3]) colors.add(`#${Buffer.from(data.subarray(i, i + 3)).toString('hex')}`)
  return [...colors].sort()
}
