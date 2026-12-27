/**
 * W166: one picture the AI paints cell by cell from a 기준 그림 on the same canvas (a direction, a prop's state), or a first
 * picture from its 시안. It works as a motion's cuts do (directDraw.ts); here the lowest row has to be the floor row, and a
 * direction or a first picture has its own height.
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { designBox } from '../../shared/designBox'
import { AGY_NO_STILL, type RunWorker } from '../../shared/runs'
import { decodePng, encodePng, type Rgba } from '../png'
import { resize } from '../methods/paint/runPixels'
import { AREA_SPARE, measureDirect, onGrey, wrongLines, writeDirectJob, type DirectCut, type DirectJob } from './directDraw'
import { drawsWithCode, fill, lookCommand, readWords } from './drawCode'
import type { Edges } from './poseSheet'

/** How far (%) the top of a direction may be off its height. */
const HEIGHT_OFF = 6

export interface Still {
  id: string
  /** What the prompt calls it. */
  name: string
  /** Its bottom is the floor row, unless it floats (an item in the middle of its canvas). */
  limit: Edges
  floats?: boolean
  /** The fewest cells its longer side may take. */
  least?: number
  /** The row the picture starts at, when its height is set. */
  top?: number
  /** About how many columns it takes, by the 시안's proportions. */
  wide?: number
  /** What else is off in the picture, in words the AI can mend it by. */
  check?(image: Rgba, cuts: readonly DirectCut[]): string[]
  /** Shown beside the drawing, `zoom` times the game's size; a first picture is shown beside its 시안. */
  guide?: Rgba
}
export interface StillJob {
  /** Empty when `design` is given, and for a picture made from its request alone. */
  base: Rgba
  /** The 시안 PNG a first picture is painted from. */
  design?: Uint8Array
  /** Share one measurement with the width hint and the comparison preview. */
  designBounds?: Edges | null
  /** null: the AI picks the colours from the 시안. */
  palette: string[] | null
  /** How many colours one picture may use. */
  maxColors?: number
  zoom: number
  /** Its left and right ends meet in the game; the AI is shown the join. */
  repeat?: boolean
  stills: Still[]
}

type Tools = { resourceRoot: string; pythonPath?: string }

export const stillZoom = ({ width, height }: { width: number; height: number }): number =>
  Math.max(2, Math.min(8, Math.floor(640 / Math.max(width, height) / 2) * 2))

/** A picture for the AI to look at, enlarged on grey. */
export const writeLook = (folder: string, name: string, image: Rgba, zoom: number): Promise<void> =>
  writeFile(join(folder, name), encodePng(onGrey(resize(image, image.width * zoom, image.height * zoom, true))))

const directJob = ({ base, design, palette, zoom, repeat, stills }: StillJob): DirectJob => ({
  base, design, palette, head: null, poseZoom: zoom, repeat,
  cuts: stills.map(({ id, limit, guide }, i) => ({ cutId: id, number: i + 1, pose: guide, area: { aim: limit, limit, headTop: null } }))
})

export async function measureStills(folder: string, job: StillJob, tools: Tools): Promise<DirectCut[]> {
  const cuts = await measureDirect(folder, directJob(job), { path: tools.pythonPath ?? 'python3', root: tools.resourceRoot })
  return cuts.map((cut, i) => {
    const { limit, top, floats, least = 0, check } = job.stills[i]
    if (!cut.box || !cut.png) return cut
    const above = floats ? 0 : limit.bottom - cut.box.bottom
    const long = Math.max(cut.box.right - cut.box.left, cut.box.bottom - cut.box.top) + 1
    const lower = top === undefined ? 0 : cut.box.top - top
    return { ...cut, wrong: [
      ...cut.wrong,
      ...(above > 0 ? [`바닥 줄(${limit.bottom})보다 ${above}줄 떠 있음`] : []),
      ...(Math.abs(lower) > (job.design ? 0 : Math.max(2, (limit.bottom - top! + 1) * HEIGHT_OFF / 100))
        ? [`맨 위가 정한 줄(${top})보다 ${Math.abs(lower)}줄 ${lower > 0 ? '낮음' : `높음${job.design ? '(머리 위로 솟은 무기 때문이면 그대로 둡니다)' : ''}`}`] : []),
      ...(long < least ? [`긴 변 ${long}칸(${least}칸 이상이어야 함)`] : []),
      ...(job.maxColors && cut.used > job.maxColors ? [`쓴 색 ${cut.used}개(${job.maxColors}개까지)`] : []),
      ...(check?.(decodePng(cut.png), cuts) ?? [])
    ] }
  })
}

export async function prepareStills(folder: string, job: StillJob, tools: Tools & { worker: RunWorker }, told: {
  /** What base.png is (a first picture has none), a request text of its own, the rules' sections, what to compare, the request itself and the lines on the other files given. */
  base?: string; words?: string; rules: string[]; compare: string; request: string; given: string[]
}) {
  if (!drawsWithCode(tools.worker)) throw new Error(AGY_NO_STILL)
  const big = await writeDirectJob(folder, directJob(job), job.designBounds)
  const words = await readWords(tools.resourceRoot, 'still-direct.md')
  const command = lookCommand({ ...tools, pythonPath: tools.pythonPath ?? 'python3' }, folder, 'direct_look', tools.worker)
  const codex = tools.worker.type === 'cli' && tools.worker.choice.tool === 'codex'
  const prompt = `${told.request}\n\n${fill(words[told.words ?? (big ? '본문' : job.design ? '첫 그림' : '새 그림')], {
    width: String(job.base.width), height: String(job.base.height), base: told.base ?? '',
    zoom: String(big?.zoom), left: String(big?.box.left), right: String(big?.box.right), top: String(big?.box.top), bottom: String(big?.box.bottom),
    colors: `${job.palette ? 'palette.json에 쓸 수 있는 색이 모두 있습니다. 이 가운데' : '시안에서 재질마다 대표색을 골라'} ${job.maxColors ?? 24}색까지만 씁니다.`,
    given: told.given.map((line) => `- ${line}`).join('\n'), look: command.map((word) => `"${word}"`).join(' '),
    rules: told.rules.map((name) => words[name]).join('\n'), floor: job.stills.every(({ floats }) => floats) ? '' : ' 가장 낮은 칸은 바닥 줄에 놓습니다.', compare: told.compare,
    pictures: job.stills.map(({ name, limit, top, wide, floats, least }, i) => `- out/cut-${i + 1}.png · ${name}: ${[[
      top !== undefined && `맨 위 ${top}줄`, !floats && `바닥 줄 ${limit.bottom}`, wide && `가장 넓은 곳이 약 ${wide}칸`, least && `긴 변 ${least}칸 이상`
    ].filter(Boolean).join(', '), `한계 x ${limit.left}~${limit.right}, y ${limit.top}~${limit.bottom}`].filter(Boolean).join(' · ')}`).join('\n')
  })}`
  await writeFile(join(folder, 'prompt.txt'), prompt)
  return {
    prompt, direct: true as const, write: true, command, images: codex ? [join(folder, big ? 'base-big.png' : job.design ? 'design.png' : 'pose-1.png')] : undefined,
    async followUp() {
      const wrong = wrongLines(await measureStills(folder, job, tools))
      return wrong ? fill(words['고쳐 그리기'], { wrong }) : null
    }
  }
}

/** The pictures the AI left; what is still off after its second look is noted for the person who confirms it. */
export async function readStills(folder: string, job: StillJob, tools: Tools, note?: (text: string) => void): Promise<Buffer[]> {
  const cuts = await measureStills(folder, job, tools)
  return cuts.map(({ png, wrong }, i) => {
    const { name } = job.stills[i]
    if (!png) throw new Error(`${name} 그림을 받지 못했습니다(${wrong.join(', ')}). 다시 그려 주세요.`)
    if (wrong.length) note?.(`${name} 그림 · ${wrong.join(' / ')}. 확정하기 전에 봐 주세요.`)
    return png
  })
}

/**
 * Where a first picture of `tall` rows goes: as wide as the 시안 is at that height, in the middle, with some room to spare.
 * A 시안 without a clear background says nothing of the width.
 */
export function firstArea(design: Rgba, canvas: { width: number; height: number }, tall: number, floor: number, box = designBox(design)): Required<Pick<Still, 'limit' | 'top'>> & Pick<Still, 'wide'> {
  const inside = insideCanvas(canvas, floor)
  const top = floor - tall + 1
  const limit = { ...inside, top: Math.max(inside.top, top - Math.ceil(tall * AREA_SPARE)) }
  if (!box || box.includes(0)) return { limit, top }
  const wide = tall * (box.right - box.left + 1) / (box.bottom - box.top + 1)
  const half = wide * (0.5 + AREA_SPARE)
  return { top, wide: Math.round(wide), limit: { ...limit, left: Math.max(inside.left, Math.floor(canvas.width / 2 - half)), right: Math.min(inside.right, Math.ceil(canvas.width / 2 + half)) } }
}

/** The canvas down to the floor row without its outermost cells, unless `box` already fills them. */
export const insideCanvas = ({ width }: { width: number }, floor: number, box?: Edges): Edges => ({
  left: Math.min(1, box?.left ?? 1), right: Math.max(width - 2, box?.right ?? 0), top: Math.min(1, box?.top ?? 1), bottom: floor
})
