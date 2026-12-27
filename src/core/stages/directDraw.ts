/**
 * W166: a pose motion's cuts drawn cell by cell on the game's own grid. The AI writes code that paints them, looks at them
 * enlarged and mends them (`resources/stages/look.sh` runs that code, without a network and writing only in the run
 * folder). The app reads the pictures, never the code: it measures each cut, and sends what is off back once.
 */
import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { z } from 'zod'
import { designBox } from '../../shared/designBox'
import { jointWords, JOINT_LIMBS, type LimbModel } from '../../shared/drawnJoints'
import type { PlanCheck } from '../../shared/motionPlan'
import type { RunWorker } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import { writeJsonAtomic } from '../fsx'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { resize } from '../methods/paint/runPixels'
import { opaqueBox } from '../../shared/mannequinHandles'
import { blankImage, decodePng, encodePng, paste, pixelAt, setPixel, type Rgba } from '../png'
import { fill, lookCommand } from './drawCode'
import type { LimbMaterialReference } from './limbMaterials'
import { findMotions, sameSource, type MotionSettings } from './motions'
import { celKey, PLAN_RESULT_TEXT, type PlanCheckFile } from './plannedMotion'
import type { PartReference } from './directPartReferences'
import type { WeaponGuide } from './directWeapon'
import type { CutArea, Edges, HiddenFar, LimbDepthPair } from './poseSheet'
import { walkName } from './walkChecks'

/** Room beside the model's box, as a share of the 기준 그림's size. */
export const AREA_SPARE = 0.15
/** Rows the top of the head may be off the model's. */
const HEAD_ROWS = 2
/** How far (%) a head may be off the 기준 그림's. Under this match the head is hidden too much to be measured. */
const HEAD_SIZE = 8
const HEAD_MATCH = 0.6
/** A motion that hardly moves (대기) keeps this share of the body above the floor as it is, and most of the rest. */
const STILL_FEET = 0.12
const STILL_CHANGED = 0.35

export interface DirectJob {
  /** An empty canvas for a first picture, which is painted from `design`. */
  base: Rgba
  design?: Uint8Array
  /** null: the AI picks the colours itself. */
  palette: string[] | null
  limbReferences?: LimbMaterialReference[]
  parts?: PartReference[]
  weaponReference?: Rgba
  headReference?: Rgba
  /** The head's box in the 기준 그림, or null for a body with no measured head. */
  head: Edges | null
  /** How many times the game's size the pose pictures are. */
  poseZoom: number
  repeat?: boolean
  /** A motion that hardly moves: every cut is `picture` (null: the first cut drawn) but for the cells that breathe. */
  still?: { picture: Rgba | null }
  /** `number`: the cut's place among the ones sent, which names its files. */
  cuts: { cutId: string; number: number; area: CutArea; pose?: Rgba; hidden?: HiddenFar; headGuide?: HeadGuide; weapon?: WeaponGuide; depthPairs?: LimbDepthPair[]; joints?: LimbModel[] }[]
}

interface HeadGuide { image: Rgba; angle: number; residual: number }

export function rotatedHead(base: Rgba, box: Edges, tilt: number, mask?: Rgba): HeadGuide {
  const angle = Math.round(tilt / (Math.PI / 2)) * 90
  const quarter = ((angle / 90) % 4 + 4) % 4
  const { left, top, right, bottom } = box
  const w = right - left, h = bottom - top
  const image = quarter % 2 ? blankImage(h, w) : blankImage(w, h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const from = ((top + y) * base.width + left + x) * 4
    if (mask && !mask.data[from + 3]) continue
    const dx = [x, h - 1 - y, w - 1 - x, y][quarter]
    const dy = [y, x, h - 1 - y, w - 1 - x][quarter]
    image.data.set(base.data.subarray(from, from + 4), (dy * image.width + dx) * 4)
  }
  return { image, angle, residual: Math.round(tilt * 180 / Math.PI - angle) }
}

/** The first row of the feet, which no cut of a still motion moves. */
export function feetRow(base: Rgba): number {
  const box = opaqueBox(base)
  return box ? box.bottom + 1 - Math.round((box.bottom - box.top + 1) * STILL_FEET) : base.height
}

const hex = (color: string): string => color.toLowerCase().slice(0, 7)
const cutFile = (folder: string, number: number): string => join(folder, 'out', `cut-${number}.png`)

/** The palette, each cut's area and either the 시안 or the 기준 그림. null: there is no 기준 그림 to look at. */
export async function writeDirectJob(folder: string, job: DirectJob, seen: Edges | null | undefined = job.design && designBox(decodePng(job.design))): Promise<{ zoom: number; box: Edges } | null> {
  const { base, palette, design } = job
  const edges = ({ left, top, right, bottom }: Edges): number[] => [left, top, right, bottom]
  await writeJsonAtomic(join(folder, 'job.json'), {
    ...(seen && { designBox: [seen.left, seen.top, seen.right + 1, seen.bottom + 1] }),
    width: base.width, height: base.height, palette: palette && palette.map(hex), head: job.head && edges(job.head), poseZoom: job.poseZoom, repeat: job.repeat,
    ...(job.still && { still: { picture: !!job.still.picture, feet: feetRow(base), most: STILL_CHANGED } }),
    cuts: job.cuts.map(({ number, area, weapon }) => ({ number, ...(weapon && { weapon: { grip: weapon.grip, tip: weapon.tip, length: weapon.length, thickness: weapon.thickness } }), limit: edges(area.limit), headTop: area.headTop, ...(area.turnedHead && { turnedHead: area.turnedHead }) }))
  })
  if (palette) await writeJsonAtomic(join(folder, 'palette.json'), palette.map(hex))
  for (const { number, pose } of job.cuts) if (pose) await writeFile(join(folder, `pose-${number}.png`), encodePng(pose))
  for (const { number, headGuide } of job.cuts) {
    if (!headGuide) continue
    const { image } = headGuide
    await writeFile(join(folder, `head-${number}.png`), encodePng(onGrey(resize(image, image.width * 12, image.height * 12, true))))
    await writeFile(join(folder, `head-${number}.txt`), asLetters(image, { left: 0, top: 0, right: image.width - 1, bottom: image.height - 1 }))
  }
  if (job.parts?.length) {
    const dir = join(folder, 'part-reference')
    await mkdir(dir, { recursive: true })
    const samples = []
    for (const { id, label, image, skin } of job.parts) {
      const weapon = image === job.weaponReference
      const file = weapon ? '../weapon-reference.png' : image.data.some((alpha, i) => i % 4 === 3 && alpha) ? `${id}.png` : null
      if (file && !weapon) await writeFile(join(dir, file), encodePng(image))
      samples.push({ id, label, file, ...(skin.length && { skin }) })
    }
    await writeJsonAtomic(join(dir, 'parts.json'), {
      samples, cuts: job.cuts.map(({ number, depthPairs }) => ({ number, depthPairs }))
    })
  }
  if (job.weaponReference) await writeFile(join(folder, 'weapon-reference.png'), encodePng(job.weaponReference))
  if (job.headReference) await writeFile(join(folder, 'head-reference.png'), encodePng(job.headReference))
  if (job.still?.picture) await writeFile(join(folder, 'still.png'), encodePng(job.still.picture))
  if (!design) return writeBase(folder, base)
  await writeFile(join(folder, 'design.png'), design)
  return null
}

/** The 기준 그림 for the AI to read: as it is, enlarged, and as letters. */
async function writeBase(folder: string, base: Rgba): Promise<{ zoom: number; box: Edges } | null> {
  await writeFile(join(folder, 'base.png'), encodePng(base))
  const own = opaqueBox(base)
  if (!own) return null
  const box = { left: Math.max(0, own.left - 2), right: Math.min(base.width - 1, own.right + 2), top: Math.max(0, own.top - 2), bottom: Math.min(base.height - 1, own.bottom + 2) }
  const crop = blankImage(box.right - box.left + 1, box.bottom - box.top + 1)
  paste(crop, base, -box.left, -box.top)
  const zoom = Math.max(4, Math.min(20, Math.floor(1000 / Math.max(crop.width, crop.height))))
  await writeFile(join(folder, 'base-big.png'), encodePng(onGrey(resize(crop, crop.width * zoom, crop.height * zoom, true))))
  await writeFile(join(folder, 'base.txt'), asLetters(base, box))
  return { zoom, box }
}

/** The picture cell by cell, a letter for each colour. `mark`: the sign of a cell that is something else than its colour. */
export function asLetters(image: Rgba, box: Edges, mark?: (x: number, y: number) => string | undefined): string {
  const colors = new Map<string, string>()
  const lines: string[] = []
  for (let y = box.top; y <= box.bottom; y++) {
    let line = ''
    for (let x = box.left; x <= box.right; x++) {
      const cell = pixelAt(image, x, y)
      const color = cell && hex(cell)
      const sign = mark?.(x, y)
      if (sign || !color) { line += sign ?? '.'; continue }
      if (!colors.has(color)) colors.set(color, String.fromCodePoint((colors.size < 26 ? 97 : 65 - 26) + colors.size))
      line += colors.get(color)
    }
    lines.push(`${String(y).padStart(3)} ${line}`)
  }
  return `첫 글자 열은 x=${box.left}\n${[...colors].map(([color, letter]) => `${letter} ${color}`).join('\n')}\n\n${lines.join('\n')}\n`
}

const GREY = [200, 200, 208, 255] as const
export function onGrey(image: Rgba): Rgba {
  for (let i = 0; i < image.data.length; i += 4) if (!image.data[i + 3]) image.data.set(GREY, i)
  return image
}

/** Use confirmed cuts from another action in this direction and the first direction of this action. */
export async function motionExamples(asset: AssetHandle, stageId: string, settings: MotionSettings) {
  const motions = (await findMotions(asset)).filter(({ stage, latest }) => stage.stageId !== stageId && latest?.inputs[0])
  const same = motions.filter(({ settings: other, latest }) =>
    other.dir === settings.dir && sameSource(latest!.inputs[0], settings.source))
  const found = same.find(({ settings: { of, request } }) => walkName.test(of ?? request.name)) ?? same[0]
  const pose = settings.aiPlan?.pose
  const directions = motions.filter(({ settings: other, latest }) => pose && other.dir !== settings.dir &&
    other.aiPlan?.pose?.motionId === pose.motionId && sameSource(latest!.inputs[0], other.source))
  const ordered = await Promise.all(directions.map(async m => ({
    ...m, first: (m.latest!.version === 1 ? m.latest! : await m.stage.readVersion(1)).committedAt
  })))
  const first = ordered.sort((a, b) => a.first.localeCompare(b.first))[0]
  async function picture(motion: typeof motions[number]) {
    const { document } = motion.latest!
    const cuts = await Promise.all(document.frames.slice(0, 6).map(({ id }) => renderFrame(document, { blobs: asset.blobs }, id, PREVIEW_KINDS)))
    return inRow(cuts, 2000)
  }
  return {
    other: found && { name: found.settings.of ?? found.settings.request.name, picture: await picture(found) },
    direction: first && { dir: first.settings.dir, picture: await picture(first) }
  }
}

/** Pictures side by side without the empty canvas around them all, enlarged to about `wide` dots. */
function inRow(pictures: readonly Rgba[], wide: number): Buffer {
  const boxes = pictures.flatMap((picture) => opaqueBox(picture) ?? [])
  const [left, right, top, bottom] = [Math.min(...boxes.map((b) => b.left)), Math.max(...boxes.map((b) => b.right)), Math.min(...boxes.map((b) => b.top)), Math.max(...boxes.map((b) => b.bottom))]
  const width = right - left + 3
  const row = blankImage(width * pictures.length, bottom - top + 3)
  pictures.forEach((picture, i) => {
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const cell = x < picture.width && y < picture.height ? pixelAt(picture, x, y) : null
      if (cell) setPixel(row, i * width + x - left + 1, y - top + 1, cell)
    }
  })
  const zoom = Math.max(1, Math.min(10, Math.floor(wide / row.width)))
  return encodePng(onGrey(resize(row, row.width * zoom, row.height * zoom, true)))
}

/**
 * What a picture review is shown to tell whether the clothes stayed: the 기준 그림 beside the cuts, two at a time. No measure
 * finds a pouch that was not there or a coat turned into trousers.
 */
export async function writeOutfits(folder: string, base: Rgba, cuts: readonly Rgba[]): Promise<{ files: string[]; words: string }> {
  const files: string[] = []
  const lines: string[] = []
  for (let i = 0; i < cuts.length; i += 2) {
    const pair = cuts.slice(i, i + 2)
    const file = join(folder, `outfit-${i / 2 + 1}.png`)
    await writeFile(file, inRow([base, ...pair], 1600))
    files.push(file)
    lines.push(`${basename(file)}: 왼쪽부터 기준 그림, ${pair.map((_, k) => `${i + k + 1}번 컷`).join(', ')}`)
  }
  return { files, words: `옷차림도 봅니다. ${lines.join(' / ')}.
이 그림들에서는 세 가지만 찾으세요. 기준 그림에 없던 물건이나 장식이 생긴 것, 기준 그림에 있던 것이 사라진 것(몸이나 팔에 가려진 것은 빼고), 옷이나 신발의 모양이 바뀐 것. 자세가 달라 접히거나 날리는 것은 바뀐 것이 아닙니다.
찾은 것은 컷마다 issues에 kind "features"로 적고 무엇이 어떻게 다른지 note에 씁니다. 이것 때문에 requested와 natural을 false로 하지 않습니다. 고칠지는 사람이 정합니다.` }
}

/**
 * W231: the turned-over cuts whose far leg the model hides, and what the rules on far limbs say of them. Without it an AI told to
 * draw both legs in every cut stretches the hidden one out. A motion without such a cut is asked in the words it always was.
 */
function hiddenWords(cuts: DirectJob['cuts'], words: Record<string, string>): Record<'hiddenCuts' | 'hiddenList' | 'hiddenShade', string> {
  const legs = cuts.filter(({ hidden }) => hidden?.legs)
  if (!legs.length) return { hiddenCuts: '', hiddenList: '', hiddenShade: '' }
  const line = (arms: boolean, limbs: string): string[] => {
    const numbers = legs.filter(({ hidden }) => hidden!.arms === arms).map(({ number }) => number)
    return numbers.length ? [`${numbers.join(', ')}컷 ${limbs}`] : []
  }
  return {
    hiddenCuts: `${fill(words['가려진 컷'], { limbs: [...line(true, '팔과 다리'), ...line(false, '다리')].join(' / ') })}\n`,
    hiddenList: ` ${words['가려진 컷 목록']}`, hiddenShade: ` ${words['가려진 컷 색']}`
  }
}

/**
 * The request of a motion painted cell by cell: its files in the run folder, its words and the one look at what is off.
 * `told`: what a motion with poses and one without say differently in `motion-direct.md`.
 */
export async function directRequest(tools: { resourceRoot: string; pythonPath: string; worker: RunWorker }, folder: string, job: DirectJob, words: Record<string, string>,
  { given, ...told }: { given: string[] } & Record<'name' | 'view' | 'face' | 'carried' | 'halves' | 'motion' | 'poseGiven' | 'poseRule' | 'floor' | 'cuts', string>, more: string[]) {
  const { zoom, box } = (await writeDirectJob(folder, job))!
  const command = lookCommand(tools, folder, 'direct_look', tools.worker)
  const range = ({ left, right, top, bottom }: Edges): string => `x ${left}~${right}, y ${top}~${bottom}`
  const { base, head } = job
  const guided = job.cuts.flatMap(({ number, headGuide }) => headGuide
    ? [fill(words['도는 머리 컷'], { cut: String(number), angle: String(headGuide.angle), residual: String(headGuide.residual) })] : [])
  const jointed = job.cuts.flatMap(({ number, joints = [] }) => joints.map((limb) => `${number}컷 ${JOINT_LIMBS[limb.limb]}: ${jointWords(limb)}`))
  const values = {
    joints: jointed.length ? `${words['관절']}\n${jointed.join('\n')}\n` : '',
    headCuts: guided.length ? `${guided.join('\n')}\n` : '',
    ...told, ...hiddenWords(job.cuts, words), count: String(job.cuts.length), width: String(base.width), height: String(base.height), zoom: String(zoom), poseZoom: String(job.poseZoom),
    left: String(box.left), right: String(box.right), top: String(box.top), bottom: String(box.bottom),
    headRule: job.headReference ? ` ${words['서 있는 머리']}` : '',
    given: [...given, job.parts?.length ? words['부위 견본'] : '', job.weaponReference ? words['무기 견본'] : ''].filter(Boolean).map((line) => `${line}\n`).join(''),
    look: command.map((word) => `"${word}"`).join(' '), files: job.cuts.map(({ number }) => `out/cut-${number}.png`).join(', '),
    head: head ? `${fill(words['머리'], { headWidth: String(head.right - head.left), headHeight: String(head.bottom - head.top) })} ` : '',
    areas: job.cuts.map(({ number, area: { aim, limit } }) => `${number}컷: 목표 ${range(aim)} · 한계 ${range(limit)}`).join('\n')
  }
  const prompt = [fill(words['본문'], { ...values, poseGiven: fill(told.poseGiven, values) }), ...more].filter(Boolean).join('\n')
  await writeFile(join(folder, 'prompt.txt'), prompt)
  return {
    prompt, direct: true as const, write: true, command,
    images: tools.worker.type === 'cli' && tools.worker.choice.tool === 'codex' ? [join(folder, 'base-big.png')] : undefined,
    async followUp() {
      const wrong = wrongLines(await measureDirect(folder, job, { path: tools.pythonPath, root: tools.resourceRoot }))
      return wrong ? fill(words['고쳐 그리기'], { wrong }) : null
    }
  }
}

const headSizes = z.array(z.object({ scale: z.number(), tilt: z.number(), match: z.number(), top: z.number() }).nullable())

export interface DirectCut { cutId: string; number: number; png: Buffer | null; box: Edges | null; used: number; wrong: string[]; notes: string[]; failures?: string[] }

/** Reads and measures the cuts the AI left. `wrong`: what it is asked to mend, `notes`: what only a person can judge. */
export async function measureDirect(folder: string, job: DirectJob, python: { path: string; root: string }): Promise<DirectCut[]> {
  const colors = job.palette && new Set(job.palette.map(hex))
  const cuts = await Promise.all(job.cuts.map(async ({ cutId, number, area: { limit } }): Promise<DirectCut> => {
    const cut: DirectCut = { cutId, number, png: null, box: null, used: 0, wrong: [], notes: [] }
    const file = cutFile(folder, number)
    // The AI's code wrote this name: a link in its place is not followed.
    if (!await lstat(file).then((stat) => stat.isFile(), () => false)) return { ...cut, wrong: [`out/cut-${number}.png가 없음`] }
    let image: Rgba
    try { image = decodePng(await readFile(file)) } catch { return { ...cut, wrong: [`out/cut-${number}.png를 읽을 수 없음`] } }
    if (image.width !== job.base.width || image.height !== job.base.height) {
      return { ...cut, wrong: [`그림 크기 ${image.width}×${image.height} (${job.base.width}×${job.base.height}여야 함)`] }
    }
    const box = opaqueBox(image)
    if (!box) return { ...cut, wrong: ['빈 그림'] }
    const over = ([['왼쪽', limit.left - box.left], ['위', limit.top - box.top], ['오른쪽', box.right - limit.right], ['아래', box.bottom - limit.bottom]] as const)
      .filter(([, cells]) => cells > 0)
    let off = 0
    const used = new Set<string>()
    for (let y = box.top; y <= box.bottom; y++) for (let x = box.left; x <= box.right; x++) {
      const cell = pixelAt(image, x, y)
      if (!cell) continue
      used.add(cell)
      if (!(colors ? colors.has(cell.toLowerCase()) : cell.length === 7)) off++
    }
    return { ...cut, png: encodePng(image), box, used: used.size, wrong: [
      ...(over.length ? [`그릴 영역을 넘음 · ${over.map(([side, cells]) => `${side} ${cells}칸`).join(', ')}`] : []),
      ...(off ? [PLAN_RESULT_TEXT.palette(off)] : [])
    ] }
  }))
  const drawn = cuts.filter(({ png }) => png)
  if (job.still && drawn.length) measureStill(job, drawn)
  if (!job.head || !drawn.length) return cuts
  const child = promisify(execFile)(python.path, ['-B', join(python.root, 'python/head_size.py')], { maxBuffer: 1 << 24 })
  const { left, top, right, bottom } = job.head
  const areas = drawn.map(({ cutId }) => job.cuts.find((cut) => cut.cutId === cutId)!.area)
  const input = JSON.stringify({
    base: encodePng(job.base).toString('base64'), head: [left, top, right, bottom],
    cuts: drawn.map(({ png }) => png!.toString('base64')), turnedHeads: areas.map(({ turnedHead }) => turnedHead)
  })
  const [{ stdout }] = await Promise.all([child, pipeline([input], child.child.stdin!)])
  headSizes.parse(JSON.parse(stdout)).forEach((head, i) => {
    const cut = drawn[i]
    const { headTop } = areas[i]
    if (!head || head.match < HEAD_MATCH) {
      cut.notes.push('머리가 가려져 크기를 재지 못함 · 기준 그림과 견주어 봐 주세요')
      return
    }
    const size = Math.round(head.scale * 100)
    if (Math.abs(size - 100) > HEAD_SIZE) cut.wrong.push(`머리 크기 ${size}%(기준 그림이 100%)`)
    const rows = headTop === null ? 0 : head.top - headTop
    if (Math.abs(rows) > HEAD_ROWS) cut.wrong.push(`머리끝이 ${Math.abs(rows)}줄 ${rows < 0 ? '높음' : '낮음'}`)
  })
  return cuts
}

/** Where the cuts of a motion that hardly moves are not the still picture: cells drawn again a little off tremble. */
function measureStill({ base, head, still }: DirectJob, cuts: DirectCut[]): void {
  const same = still!.picture ?? decodePng(cuts[0].png!)
  const feet = feetRow(base)
  let body = 0
  for (let i = 3; i < same.data.length; i += 4) if (same.data[i]) body++
  for (const cut of cuts) {
    const image = decodePng(cut.png!)
    let [all, inHead, inFeet, top, bottom] = [0, 0, 0, base.height, 0]
    for (let y = 0; y < base.height; y++) for (let x = 0; x < base.width; x++) {
      if (pixelAt(image, x, y) === pixelAt(same, x, y)) continue
      all++
      top = Math.min(top, y)
      bottom = y
      // The chin's rows breathe with the shoulders.
      if (head && x >= head.left && x < head.right && y >= head.top && y < head.bottom - 2) inHead++
      if (y >= feet) inFeet++
    }
    if (!all) continue
    const share = all / Math.max(1, body)
    cut.notes.push(`바뀐 칸 ${all}개 · ${top}~${bottom}줄`)
    if (inFeet) cut.wrong.push(`발이 ${inFeet}칸 바뀜(${feet}줄 아래는 모든 컷이 같아야 함)`)
    if (inHead) cut.wrong.push(`머리와 얼굴이 ${inHead}칸 바뀜(모든 컷이 같아야 함)`)
    if (share > STILL_CHANGED) cut.wrong.push(`몸의 ${Math.round(share * 100)}%가 바뀜(숨 쉬는 곳만 다시 칠해야 함)`)
  }
}

const handList = z.record(z.string(), z.array(z.tuple([z.number(), z.number()])).max(2))

/** The middle of each hand as the AI wrote it down, the near hand first; a place off the picture is left out. */
export async function readDirectHands(folder: string, job: DirectJob): Promise<Record<string, { x: number; y: number }[]>> {
  const file = join(folder, 'out', 'hands.json')
  if (!await lstat(file).then((stat) => stat.isFile(), () => false)) return {}
  let hands: z.infer<typeof handList>
  try { hands = handList.parse(JSON.parse(await readFile(file, 'utf8'))) } catch { return {} }
  return Object.fromEntries(job.cuts.flatMap(({ cutId, number }) => {
    const points = (hands[number] ?? []).map(([x, y]) => ({ x, y })).filter(({ x, y }) => x >= 0 && y >= 0 && x < job.base.width && y < job.base.height)
    return points.length ? [[cutId, points] as const] : []
  }))
}

/** The cuts on the run's document. A cut that could not be read keeps the picture it had. */
export async function placeDirect(asset: AssetHandle, base: PixelDocument, cuts: readonly DirectCut[]): Promise<{ document: PixelDocument; checks: PlanCheckFile; drawn: string[] }> {
  const document = structuredClone(base)
  const layer = document.layers.find((item) => item.kind === 'pixel' && item.visible)
  if (!layer || layer.kind !== 'pixel') throw new Error('그림을 넣을 보이는 픽셀 레이어가 없습니다.')
  const checks: PlanCheckFile = {}
  const drawn: string[] = []
  for (const { cutId, png, box, wrong, notes, failures = [] } of cuts) {
    const note = (text: string): PlanCheck => ({ cutId, level: 'note', text })
    const items = [...[...wrong, ...notes].map(note), ...failures.map((text): PlanCheck => ({ cutId, level: 'block', text }))]
    if (!png || !box) {
      const kept = celKey(document, cutId)
      checks[cutId] = { image: kept, items: [kept ? note(PLAN_RESULT_TEXT.kept) : { cutId, level: 'block', text: PLAN_RESULT_TEXT.missing }, ...items] }
      continue
    }
    for (const item of document.layers) if (item.kind === 'pixel' && item.visible) delete item.cels[cutId]
    layer.cels[cutId] = { image: await asset.blobs.put(png, 'png'), x: 0, y: 0, z: 0 }
    drawn.push(cutId)
    checks[cutId] = { image: celKey(document, cutId), items, footY: box.bottom }
  }
  return { document, checks, drawn }
}

export const wrongLines = (cuts: readonly DirectCut[]): string =>
  cuts.filter(({ wrong }) => wrong.length).map(({ number, wrong }) => `${number}컷: ${wrong.join(' / ')}`).join('\n')

export const fileNames = (files: readonly string[]): string => files.map((file) => basename(file)).join(', ')
