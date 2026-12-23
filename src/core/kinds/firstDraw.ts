/**
 * W174: an item's or a prop's first picture. The AI paints it on the asset's own grid from the 시안, which is not shrunk;
 * the app moves the answer to its place on the canvas and never scales it.
 */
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
/** The picture fills this much of the room inside the empty border, one way or the other: the canvas is the size asked for. */
const FILLS = 0.85

export interface FirstPicture {
  size: KindPixelizationSize & { kind: 'item' | 'prop' }
  design: Uint8Array
  palette: string[] | null
  maxColors: number
  /** The asset's name, its request, the 화풍 rules and the features to keep. */
  request: string
}
type Tools = { resourceRoot: string; pythonPath: string }

const sizeRules = ({ width, height }: { width: number; height: number }) => SIZES.find(({ side }) => Math.max(width, height) <= side)!

function firstJob({ size, design, palette, maxColors }: FirstPicture): StillJob {
  const item = size.kind === 'item'
  const base = blankImage(size.width, size.height)
  const limit = insideCanvas(base, size.height - (item ? 2 : 1))
  const [wide, tall] = [limit.right - limit.left + 1, limit.bottom - limit.top + 1].map((cells) => Math.floor(cells * FILLS))
  return { base, design, palette, maxColors: Math.min(maxColors, sizeRules(size).colors), zoom: stillZoom(base), stills: [{
    id: size.kind, name: `${item ? '아이템' : '소품'} · 가로 ${wide}칸이나 세로 ${tall}칸 이상`, limit, floats: item,
    check(image) {
      const box = opaqueBox(image)
      if (!box) return []
      const [width, height] = [box.right - box.left + 1, box.bottom - box.top + 1]
      return width >= wide || height >= tall ? [] : [`가로 ${width}칸, 세로 ${height}칸이라 작음 · 가로 ${wide}칸이나 세로 ${tall}칸은 되게 칸을 더 써서 그리기`]
    }
  }] }
}

export function prepareFirstPicture(folder: string, picture: FirstPicture, tools: Tools & { worker: RunWorker }) {
  const kind = picture.size.kind === 'item' ? '아이템' : '소품'
  return prepareStills(folder, firstJob(picture), tools, {
    request: picture.request, rules: [kind, `${sizeRules(picture.size).name} 물건`],
    compare: '무엇인지 바로 알아보이는지, 비율, 남길 특징, 빛의 방향, 울퉁불퉁하거나 끊긴 선, 뜻 없는 한 칸', given: []
  })
}

/** The drawn picture in its place: an item in the middle, a prop on the bottom row. */
export async function readFirstPicture(folder: string, picture: FirstPicture, tools: Tools) {
  const { size } = picture
  const warnings: string[] = []
  const [png] = await readStills(folder, firstJob(picture), tools, (text) => warnings.push(text))
  const drawn = decodePng(png)
  const image = inPlace(drawn, size.kind)
  const palette = picture.palette ?? usedColors(image)
  validatePixelization(image, size, palette)
  return { png: encodePng(image), palette, warnings }
}

function inPlace(drawn: Rgba, kind: 'item' | 'prop'): Rgba {
  const box = opaqueBox(drawn)
  if (!box) return drawn
  const middle = (size: number, from: number, to: number) => Math.floor((size - (to - from + 1)) / 2) - from
  const image = blankImage(drawn.width, drawn.height)
  paste(image, drawn, middle(drawn.width, box.left, box.right), kind === 'item' ? middle(drawn.height, box.top, box.bottom) : drawn.height - 1 - box.bottom, undefined, true)
  return image
}

function usedColors({ data }: Rgba): string[] {
  const colors = new Set<string>()
  for (let i = 0; i < data.length; i += 4) if (data[i + 3]) colors.add(`#${Buffer.from(data.subarray(i, i + 3)).toString('hex')}`)
  return [...colors].sort()
}
