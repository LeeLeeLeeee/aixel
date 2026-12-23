/**
 * W166: one picture the AI paints cell by cell from a 기준 그림 on the same canvas: a direction, a prop's state. It works as
 * a motion's cuts do (directDraw.ts); here the lowest row has to be the floor row, and a direction has its own height.
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AGY_NO_STILL, type RunWorker } from '../../shared/runs'
import { decodePng, encodePng, type Rgba } from '../png'
import { resize } from '../methods/paint/runPixels'
import { measureDirect, onGrey, wrongLines, writeDirectJob, type DirectCut, type DirectJob } from './directDraw'
import { drawsWithCode, fill, lookCommand, readWords } from './drawCode'
import type { Edges } from './poseSheet'

/** How far (%) the top of a direction may be off its height. */
const HEIGHT_OFF = 6

export interface Still {
  id: string
  /** What the prompt calls it. */
  name: string
  /** Its bottom is the floor row. */
  limit: Edges
  /** The row the picture starts at, when its height is set. */
  top?: number
  /** W174: it stands on no floor (an item in the middle of its canvas). */
  floats?: boolean
  /** What else is off in the picture, in words the AI can mend it by. */
  check?(image: Rgba): string[]
  /** Shown beside the drawing, `zoom` times the game's size. */
  guide: Rgba
}
export interface StillJob { base: Rgba; palette: string[]; zoom: number; stills: Still[] }

type Tools = { resourceRoot: string; pythonPath?: string }

export const stillZoom = ({ width, height }: { width: number; height: number }): number =>
  Math.max(2, Math.min(8, Math.floor(640 / Math.max(width, height) / 2) * 2))

/** A picture for the AI to look at, enlarged on grey. */
export const writeLook = (folder: string, name: string, image: Rgba, zoom: number): Promise<void> =>
  writeFile(join(folder, name), encodePng(onGrey(resize(image, image.width * zoom, image.height * zoom, true))))

const directJob = ({ base, palette, zoom, stills }: StillJob): DirectJob => ({
  base, palette, head: null, poseZoom: zoom,
  cuts: stills.map(({ id, limit, guide }, i) => ({ cutId: id, number: i + 1, pose: guide, area: { aim: limit, limit, headTop: null } }))
})

export async function measureStills(folder: string, job: StillJob, tools: Tools): Promise<DirectCut[]> {
  const cuts = await measureDirect(folder, directJob(job), { path: tools.pythonPath ?? 'python3', root: tools.resourceRoot })
  return cuts.map((cut, i) => {
    const { limit, top, floats, check } = job.stills[i]
    if (!cut.box || !cut.png) return cut
    const above = floats ? 0 : limit.bottom - cut.box.bottom
    const lower = top === undefined ? 0 : cut.box.top - top
    return { ...cut, wrong: [
      ...cut.wrong,
      ...(above > 0 ? [`바닥 줄(${limit.bottom})보다 ${above}줄 떠 있음`] : []),
      ...(Math.abs(lower) > Math.max(2, (limit.bottom - top! + 1) * HEIGHT_OFF / 100) ? [`맨 위가 정한 줄(${top})보다 ${Math.abs(lower)}줄 ${lower > 0 ? '낮음' : '높음'}`] : []),
      ...(check?.(decodePng(cut.png)) ?? [])
    ] }
  })
}

export async function prepareStills(folder: string, job: StillJob, tools: Tools & { worker: RunWorker }, told: {
  /** What base.png is, the rules' section, what to compare, the request itself and the lines on the other files given. */
  base: string; rules: '방향' | '상태' | '무기 자세'; compare: string; request: string; given: string[]
}) {
  if (!drawsWithCode(tools.worker)) throw new Error(AGY_NO_STILL)
  const { zoom, box } = await writeDirectJob(folder, directJob(job))
  const words = await readWords(tools.resourceRoot, 'still-direct.md')
  const command = lookCommand({ ...tools, pythonPath: tools.pythonPath ?? 'python3' }, folder, 'direct_look', tools.worker)
  const codex = tools.worker.type === 'cli' && tools.worker.choice.tool === 'codex'
  const prompt = `${told.request}\n\n${fill(words['본문'], {
    width: String(job.base.width), height: String(job.base.height), base: told.base, zoom: String(zoom),
    left: String(box.left), right: String(box.right), top: String(box.top), bottom: String(box.bottom),
    given: told.given.map((line) => `- ${line}`).join('\n'), look: command.map((word) => `"${word}"`).join(' '),
    rules: words[told.rules], floor: job.stills.every(({ floats }) => floats) ? '' : ' 가장 낮은 칸은 바닥 줄에 놓습니다.', compare: told.compare,
    pictures: job.stills.map(({ name, limit, top, floats }, i) => `- out/cut-${i + 1}.png · ${name}: ${top === undefined ? '' : `맨 위 ${top}줄, `}${floats ? '' : `바닥 줄 ${limit.bottom} · `}한계 x ${limit.left}~${limit.right}, y ${limit.top}~${limit.bottom}`).join('\n')
  })}`
  await writeFile(join(folder, 'prompt.txt'), prompt)
  return {
    prompt, direct: true as const, write: true, command, images: codex ? [join(folder, 'base-big.png')] : undefined,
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

/** The canvas down to the floor row without its outermost cells, unless `box` already fills them. */
export const insideCanvas = ({ width }: { width: number }, floor: number, box?: Edges): Edges => ({
  left: Math.min(1, box?.left ?? 1), right: Math.max(width - 2, box?.right ?? 0), top: Math.min(1, box?.top ?? 1), bottom: floor
})
