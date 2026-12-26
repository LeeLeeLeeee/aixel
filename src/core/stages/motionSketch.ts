/**
 * W228 「AI 그림 8컷으로 시작」: one AI picture of a motion and what the person marked on it, kept beside the character.
 *
 *   motion-sketches/<runId>/reference.json, sheet.png
 *
 * A sketch is only a reference to read poses from: a motion read from it opens without it.
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { TURN_WORDS, BODY_TURNS, wrapTurn, type BodyTurn } from '../../shared/bodyTurn'
import { bodyPlanFor, type BodyPlanRef } from '../../shared/bodyPlan'
import { isFlip, hasHead, sidesWords, turnedBy, upright, wellOver, type FlipTurn } from '../../shared/bodySides'
import { defaultView, poseKeys, type MannequinFit, type MannequinPose, type MannequinTemplate } from '../../shared/mannequin'
import { cameraFor, posedModel, screenBounds } from '../../shared/mannequinModel'
import { curlGuide } from '../../shared/partCurl'
import type { MotionDoc } from '../../shared/mannequinMotion'
import { cutRgba } from '../../shared/mannequinSheet'
import { projectMotion } from '../../shared/motionPoseChecks'
import { asArray, asRecord, asString } from '../../shared/json'
import { canFill, shareTime, sketchAskProblem, sketchMotion, SKETCH, type MotionSketch, type MotionSketchAction, type MotionSketchAsk, type MotionSketchView, type SketchCut } from '../../shared/motionSketch'
import { drawingLimit } from '../ai/drawingLimit'
import { configurationRoot, type AssetHandle } from '../asset'
import { exists, readJson, writeFileAtomic, writeJsonAtomic } from '../fsx'
import { blankImage, decodePng, encodePng, paste, type Rgba } from '../png'

const SKETCH_ID = /^[0-9]{14}-[0-9a-f]{8}$/
/** One cell of the picture the AI is asked for, and where the floor is in it. */
const CELL = { width: 384, height: 512, floor: 480 }
const BACK: Paint = [230, 230, 230]
const LINE: Paint = [160, 160, 160]
const FLOOR: Paint = [90, 90, 90]
const HIDDEN: Paint = [128, 128, 128]
type Paint = readonly [number, number, number]

const root = (asset: AssetHandle): string => join(configurationRoot(asset), 'motion-sketches')
function folder(asset: AssetHandle, id: string): string {
  if (!SKETCH_ID.test(id)) throw new Error('시안 id가 올바르지 않습니다')
  return join(root(asset), id)
}

function fill(image: Rgba, x0: number, y0: number, width: number, height: number, [r, g, b]: Paint): void {
  for (let y = y0; y < y0 + height; y++) for (let x = x0; x < x0 + width; x++) image.data.set([r, g, b, 255], (y * image.width + x) * 4)
}

const isTurned = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 360

function parseSketch(value: unknown): MotionSketch {
  const raw = asRecord(value, '시안')
  const turn = BODY_TURNS.find((name) => name === raw.turn) ?? 'none'
  const cuts = asArray(raw.cuts, '시안 컷').map((item): SketchCut => {
    const cut = asRecord(item, '시안 컷')
    return { id: asString(cut.id, '컷 id'), label: typeof cut.label === 'string' ? cut.label : '', ms: Number(cut.ms),
      ...(cut.air === true && { air: true }), ...(isTurned(cut.turned) && { turned: cut.turned }), ...(cut.star === true && { star: true }), ...(cut.between === true && { between: true }) }
  })
  if (cuts.length !== SKETCH.cuts) throw new Error('시안은 여덟 컷입니다')
  return { schemaVersion: 1, id: asString(raw.id, '시안 id'), name: asString(raw.name, '시안 이름'), request: asString(raw.request, '시안 요청'),
    ms: Number(raw.ms), turn, createdAt: asString(raw.createdAt, '시안 시각'), cuts }
}

/** The sketch and its picture, or null when either is gone or cannot be read. */
export async function readSketch(asset: AssetHandle, id: string): Promise<{ sketch: MotionSketch; sheet: Buffer } | null> {
  const dir = folder(asset, id)
  try {
    return { sketch: parseSketch(await readJson(join(dir, 'reference.json'))), sheet: await readFile(join(dir, 'sheet.png')) }
  } catch {
    return null
  }
}

export async function sketchAction(asset: AssetHandle, copies: readonly { id: string; sketch?: string }[], action: MotionSketchAction): Promise<MotionSketchView[]> {
  if (action.type === 'discard') await rm(folder(asset, action.id), { recursive: true, force: true })
  if (action.type === 'save') {
    const saved = await readSketch(asset, action.id)
    if (!saved) throw new Error('시안을 찾지 못했습니다')
    const { name, turn, cuts } = action.sketch
    const next: MotionSketch = { ...saved.sketch, name, turn, cuts: saved.sketch.cuts.map(({ star: _star, between: _between, ...cut }, i) => ({
      ...cut, ...(cuts[i]?.star && { star: true as const }), ...(cuts[i]?.between && canFill(i) && { between: true as const }) })) }
    const problem = sketchAskProblem(next)
    if (problem) throw new Error(problem)
    await writeJsonAtomic(join(folder(asset, action.id), 'reference.json'), next)
  }
  const ids = await exists(root(asset)) ? (await readdir(root(asset))).filter((id) => SKETCH_ID.test(id)).sort().reverse() : []
  const views = await Promise.all(ids.map(async (id): Promise<MotionSketchView | null> => {
    const saved = await readSketch(asset, id)
    if (!saved) return null
    const poseId = copies.findLast((copy) => copy.sketch === id)?.id
    return { ...saved.sketch, sheet: `data:image/png;base64,${saved.sheet.toString('base64')}`, ...(poseId && { poseId }) }
  }))
  return views.filter((view) => view !== null)
}

// ── 그림 요청 ───────────────────────────────────────────────

/** Cells of the motion on the character's own body, seen from its right side as the sketch shows it. */
function sideCells(fit: MannequinFit, doc: MotionDoc, share: number): Rgba[] {
  const [width, height] = [CELL.width * share, CELL.height * share]
  const side: MannequinFit = { ...fit, view: defaultView('side', 'e'), scale: 350 * share, ground: { x: width / 2, y: CELL.floor * share } }
  return projectMotion(side, doc).map(({ pose, model }) => ({ width, height, data: cutRgba(side, pose, width, height, false, 'floor', model) }))
}

/** The empty sheet: the cells' borders and the floor in each. */
function emptySheet(share = 1, rows: number = SKETCH.rows): Rgba {
  const [width, height, floor] = [CELL.width * share, CELL.height * share, CELL.floor * share]
  const sheet = blankImage(width * SKETCH.columns, height * rows)
  fill(sheet, 0, 0, sheet.width, sheet.height, BACK)
  for (let row = 0; row < rows; row++) {
    fill(sheet, 0, row * height + floor, sheet.width, 2, FLOOR)
    if (row) fill(sheet, 0, row * height - 1, sheet.width, 2, LINE)
  }
  for (let column = 1; column < SKETCH.columns; column++) fill(sheet, column * width - 1, 0, 2, sheet.height, LINE)
  return sheet
}

/** The motion's poses laid out as the sketch is, for the AI to compare the two. */
export function sideSheet(fit: MannequinFit, doc: MotionDoc): Rgba {
  const share = 0.5
  // W233: a cut added to the sketch's eight goes on a row below.
  const sheet = emptySheet(share, Math.max(SKETCH.rows, Math.ceil(doc.cuts.length / SKETCH.columns)))
  for (const [i, cell] of sideCells(fit, doc, share).entries()) {
    paste(sheet, cell, (i % SKETCH.columns) * cell.width, Math.floor(i / SKETCH.columns) * cell.height)
  }
  return sheet
}

const SPIN: Record<BodyTurn, string> = {
  none: '몸 전체는 돌지 않는다. 인물은 늘 화면 오른쪽을 본다.',
  forward: '몸 전체가 앞으로 한 바퀴 돈다. 화면에서 시계 방향이다.',
  back: '몸 전체가 뒤로 한 바퀴 돈다. 화면에서 시계 반대 방향이다.',
  left: '인물이 선 채로 자기 왼쪽으로 돈다. 보이는 쪽은 오른쪽 옆모습 → 뒷모습 → 왼쪽 옆모습 → 앞모습 → 오른쪽 옆모습 순서다.',
  right: '인물이 선 채로 자기 오른쪽으로 돈다. 보이는 쪽은 오른쪽 옆모습 → 앞모습 → 왼쪽 옆모습 → 뒷모습 → 오른쪽 옆모습 순서다.'
}

/** How the body turns, and for a person going over, the way the head goes round. */
function spinWords(plan: MannequinTemplate, turn: BodyTurn): string {
  if (!isFlip(turn) || !upright(plan)) return SPIN[turn]
  return `${SPIN[turn]} 머리는 위 → ${turn === 'forward' ? '오른쪽 → 아래 → 왼쪽' : '왼쪽 → 아래 → 오른쪽'} → 위 순서로 간다.`
}

/** The sketch always looks at the character's right side. */
const SIDE = cameraFor(defaultView('side', 'e'))
const EIGHTHS = [45, 90, 135, 180, 225, 270, 315]
/** The turns the curled body is shown at beside the request. */
const QUARTERS = [90, 180, 270]
/** A read turn this close (°) to the planned one is left alone. */
const TURN_SLACK = 25

/** Which way a body going over points, for the turns a cell may show. */
function flipGuide(plan: MannequinTemplate, turn: BodyTurn): string[] {
  if (!isFlip(turn) || !hasHead(plan)) return []
  return [
    '- 돈 각도는 엉덩이에서 머리로 이은 선이 선 자세에서 고른 방향으로 돈 만큼이다. 각도마다 몸이 향하는 쪽은 정해져 있다. 웅크려도 같다.',
    ...EIGHTHS.map((angle) => `  - ${angle}°: ${sidesWords(plan, turn, angle, SIDE)}`),
    '- 270° 칸은 90° 칸을 좌우로 뒤집은 그림이 아니다. 90° 칸을 종이째 반 바퀴 돌린 모습이라 등과 배의 위아래도 바뀐다. 180° 칸도 비스듬히 숙인 모습이 아니라 머리가 엉덩이 바로 아래에 온 모습이다.'
  ]
}

/** The curled body at each quarter of the picked turn, in the middle of its own cell. */
function curledTurn(fit: MannequinFit, turn: FlipTurn, curled: MannequinPose): Rgba {
  const side: MannequinFit = { ...fit, view: defaultView('side', 'e'), scale: 350, ground: { x: 0, y: 0 } }
  const own = turnedBy(posedModel(side, curled), curled, turn)
  const sheet = blankImage(CELL.width * QUARTERS.length, CELL.height)
  fill(sheet, 0, 0, sheet.width, sheet.height, [255, 255, 255])
  for (const [i, turned] of QUARTERS.entries()) {
    const pose = { ...curled, 'root.pitch': wrapTurn((turned - own) * (turn === 'forward' ? 1 : -1)) }
    const model = posedModel(side, pose)
    const { left, right, top, bottom } = screenBounds(side, model)
    const at: MannequinFit = { ...side, ground: { x: (CELL.width - left - right) / 2, y: (CELL.height - top - bottom) / 2 } }
    paste(sheet, { width: CELL.width, height: CELL.height, data: cutRgba(at, pose, CELL.width, CELL.height, false, 'floor', model) }, i * CELL.width, 0)
  }
  return sheet
}

/**
 * W232: the character curled up and leaning back, side by side as the sketch sees it, or null when its body does not
 * curl. The standing body alone made the drawing AI keep a flat back. For a motion that goes over it is curled up at
 * each quarter of the turn instead.
 */
function curledExample(fit: MannequinFit, turn: BodyTurn): Rgba | null {
  const plan = bodyPlanFor(fit)
  const curls = plan.parts.filter(({ curl }) => curl)
  if (!curls.length) return null
  const known = new Set(poseKeys(plan).map(({ key }) => key))
  const both = (part: string, value: number) => ({ [part.replace('*', 'l')]: value, [part.replace('*', 'r')]: value })
  const limbs = { ...both('leg_*_up.raise', 95), ...both('leg_*_lo.bend', 110), ...both('arm_*_up.raise', 65), ...both('arm_*_lo.bend', 60) }
  const poses = [{ ...limbs, 'head.nod': 25 }, { ...both('arm_*_up.raise', 130), 'head.nod': -15 }].map((pose, i) => ({
    ...Object.fromEntries(Object.entries(pose).filter(([key]) => known.has(key))),
    ...Object.fromEntries(curls.map(({ id }) => [`${id}.curl`, i ? -55 : 120]))
  }))
  if (isFlip(turn) && hasHead(plan)) return curledTurn(fit, turn, poses[0])
  const cells = sideCells(fit, { ...sketchMotion({ name: '', turn: 'none', cuts: poses.map((_, i) => ({ id: `c${i + 1}`, label: '', ms: 100 })) }, fit),
    keys: Object.fromEntries(poses.map((pose, i) => [`c${i + 1}`, { pose, ease: 'step' as const }])) }, 1)
  const sheet = blankImage(CELL.width * cells.length, CELL.height)
  fill(sheet, 0, 0, sheet.width, sheet.height, [255, 255, 255])
  cells.forEach((cell, i) => paste(sheet, cell, i * CELL.width, 0))
  return sheet
}

/** What a run that draws the sketch gets: the character's own proportions, the empty sheet, and where to leave its files. */
export async function prepareSketchDraw(fit: MannequinFit, ask: MotionSketchAsk, resourceRoot: string, workDir: string) {
  const dir = resolve(workDir)
  const out = join(dir, 'out')
  await mkdir(out, { recursive: true })
  const standing = blankImage(CELL.width, CELL.height)
  fill(standing, 0, 0, CELL.width, CELL.height, [255, 255, 255])
  paste(standing, sideCells(fit, sketchMotion({ ...ask, cuts: [{ id: 'c1', label: '', ms: 100 }] }, fit), 1)[0], 0, 0)
  const images = [join(dir, 'body.png'), join(dir, 'grid.png')]
  await writeFile(images[0], encodePng(standing))
  await writeFile(images[1], encodePng(emptySheet()))
  const curled = curledExample(fit, ask.turn)
  const guide = flipGuide(bodyPlanFor(fit), ask.turn)
  if (curled) {
    images.push(join(dir, 'curled.png'))
    await writeFile(images[2], encodePng(curled))
  }
  const prompt = [
    (await readFile(join(resourceRoot, 'resources/stages/motion-sketch.md'), 'utf8')).trim(),
    ...(curled ? [
      guide.length
        ? `- 첨부 3은 같은 인물이 웅크린 채 도는 모습이다. 왼쪽부터 ${QUARTERS.map((angle) => `${angle}°`).join(', ')} 돌았다. 칸마다 돈 각도가 가장 가까운 모습의 머리, 등, 배 방향을 따른다. 첨부 3도 image_gen의 참조로 준다.`
        : '- 첨부 3은 같은 인물의 몸통이 휘는 모습이다. 왼쪽은 등을 둥글게 말아 웅크렸고, 오른쪽은 뒤로 젖혔다. 첨부 3도 image_gen의 참조로 준다.',
      '- 첨부 1의 곧은 몸통은 서 있을 때의 모습이다. 숙이거나 웅크리거나 도는 칸에서는 첨부 3처럼 등을 목부터 엉덩이까지 끊기지 않는 둥근 곡선으로 그린다. 어깨, 목, 머리, 팔은 휜 등을 따라간다. 몸통을 곧은 상자나 판으로 그리지 않는다.',
      `- 첨부 3에서는 휘는 방식${guide.length ? '과 도는 방향' : ''}만 본다. 팔다리 자세를 그대로 베끼지 않는다.`
    ] : []),
    '## 이번 요청',
    `- 동작: ${ask.name}`,
    `- 설명: ${ask.request}`,
    `- 전체 시간: ${ask.ms}ms`,
    `- 도는 방향: ${TURN_WORDS[ask.turn]}. ${spinWords(bodyPlanFor(fit), ask.turn)} 이 방향은 사람이 골랐으니 바꾸지 않는다.`,
    ...guide,
    `- ${drawingLimit(1)}`,
    '## 순서',
    `1. 여덟 순간을 정해 "${join(out, 'moments.json')}"에 쓴다. 형식은 [{"label":"무릎을 깊이 굽힌다","time":130,"air":false}, …] 여덟 개다. label은 20자 안팎의 한국어, time은 머문 시간의 비율, air는 두 발이 모두 떴으면 true다.${guide.length ? ' 각 항목에 "turned"도 넣는다. 그 순간까지 돈 각도이며 0에서 360 사이의 수다. 1번은 0, 8번은 360이다.' : ''}`,
    `2. 내장 이미지 생성 도구 image_gen으로 여덟 순간을 한 장에 그린다. 주문에는 위 「그림」 규칙과 도는 방향, 칸 번호마다 몸과 팔다리의 자세를 자세히 적는다. ${curled ? '등이 얼마나 둥글게 말렸는지도 칸마다 적는다. ' : ''}돌고 있는 칸에는 머리가 화면 어느 쪽에 있고 얼굴이 어디를 보는지도 적는다.${guide.length ? ' 그 칸의 돈 각도에 맞는 위 목록의 머리, 배와 무릎, 등의 방향 세 가지를 모두 적는다.' : ''}${guide.length && curled ? ' 첨부 3의 몇 번째 모습과 같은 방향인지도 적는다.' : ''}`,
    `3. 생성한 PNG를 원본 크기 그대로 "${join(out, 'candidate-1.png')}"에 복사하고 끝낸다. 마음에 들지 않아도 다시 그리지 않는다.`
  ].join('\n')
  return { prompt, images, write: true, draws: 1, design: true as const }
}

/** The AI's words and times for the cuts. An unreadable file leaves the picture usable, with even times. */
async function readMoments(file: string): Promise<{ label: string; time: number; air: boolean; turned?: number }[]> {
  const even = Array.from({ length: SKETCH.cuts }, () => ({ label: '', time: 1, air: false }))
  const raw = await readJson(file).catch(() => null)
  if (!Array.isArray(raw) || raw.length !== SKETCH.cuts) return even
  const moments = raw.map((item: unknown) => {
    const { label, time, air, turned } = item !== null && typeof item === 'object' ? item as Record<string, unknown> : {}
    return { label: typeof label === 'string' ? label.trim().slice(0, 80) : '', time: Number(time), air: air === true, ...(isTurned(turned) && { turned }) }
  })
  const timed = moments.every(({ time }) => Number.isFinite(time) && time > 0)
  return timed ? moments : moments.map((moment) => ({ ...moment, time: 1 }))
}

/** Keeps what the run drew as a new sketch. Nothing of the character's motions changes. */
export async function saveDrawnSketch(asset: AssetHandle, { name, request, ms, turn }: MotionSketchAsk, workDir: string, runId: string, guard: () => void): Promise<void> {
  const picture = join(workDir, 'out', 'candidate-1.png')
  if (!await exists(picture)) throw new Error('AI가 8컷 그림을 남기지 않았습니다. 다시 요청해 주세요.')
  const bytes = await readFile(picture)
  const { width, height } = decodePng(bytes)
  if (width <= height) throw new Error('AI가 네 칸씩 두 줄로 그리지 않았습니다. 다시 요청해 주세요.')
  const moments = await readMoments(join(workDir, 'out', 'moments.json'))
  const times = shareTime(moments.map(({ time }) => time), ms)
  const sketch: MotionSketch = { schemaVersion: 1, id: runId, name: name.trim(), request: request.trim(), ms, turn, createdAt: new Date().toISOString(),
    cuts: moments.map(({ label, air, turned }, i) => ({ id: `c${i + 1}`, label, ms: times[i], ...(air && { air: true as const }), ...(turned !== undefined && isFlip(turn) && { turned }) })) }
  guard()
  const dir = folder(asset, runId)
  await mkdir(dir, { recursive: true })
  await writeFileAtomic(join(dir, 'sheet.png'), bytes)
  await writeJsonAtomic(join(dir, 'reference.json'), sketch)
}

// ── 자세 읽기 ───────────────────────────────────────────────

/** W232: how the round backs of the sketch are read, for a body that curls. */
const curlRead = (plan: MannequinTemplate): string[] => curlGuide(plan).flatMap((line) => [`- ${line}`,
  '- 4번의 몸통을 맞출 때 등의 윤곽을 먼저 본다. 둥근 등은 벤드로 곡선을 맞춘 뒤 남는 기울기만 굽히기로 맞춘다. 곧은 등은 벤드를 0으로 둔다. 미리보기에서 등의 둥근 정도도 견준다.'])

/** W232: the turn comes from the person's pick and the plan; the picture may show a cell mirrored. */
function flipRead(plan: MannequinTemplate, turn: BodyTurn, cuts: readonly { number: number; turned?: number }[]): string[] {
  if (!isFlip(turn) || !hasHead(plan)) return []
  const planned = cuts.filter((cut): cut is { number: number; turned: number } => cut.turned !== undefined && wellOver(cut.turned))
  return [
    '- 돈 각도는 엉덩이에서 머리로 이은 선이 선 자세에서 고른 방향으로 돈 만큼이다. 아래 컷에서 몸 전체의 회전은 시안의 그림이 아니라 이 각도를 따른다. 나머지 컷의 기울기는 시안에서 읽는다.',
    ...(planned.length ? planned.map(({ number, turned }) => `  - 컷 ${number}: ${turned}° 돎. ${sidesWords(plan, turn, turned, SIDE)}`)
      : EIGHTHS.map((angle) => `  - ${angle}° 돈 컷: ${sidesWords(plan, turn, angle, SIDE)}`)),
    '- 시안에서 머리, 배, 등 가운데 하나라도 위와 다른 쪽에 있으면 그 칸은 방향이 틀리게 그려진 것이다. 그 칸에서는 등이 말린 정도, 허벅지와 위팔이 몸통에 붙은 정도, 무릎과 팔꿈치가 접힌 정도만 가져온다. 배 쪽으로 말린 등은 그림이 어느 쪽을 보든 앞으로 만 것이다.',
    '- 방향이 틀리게 그려진 칸은 모형의 윤곽이 시안과 겹치지 않는 것이 맞다. 7번에서 견줄 때 윤곽을 맞추려고 벤드를 줄이거나 굽히기로 바꾸거나 팔다리를 펴지 않는다.',
    '- 굽히기와 벤드도 머리를 돌린다. 돈 각도를 맞출 때는 굽히기와 벤드를 먼저 정한 뒤 남는 만큼만 root.pitch에 적는다. mannequin_preview가 컷마다 모형이 돈 각도를 알려 준다.'
  ]
}

/** Said with every preview of a read: how far each cut's model has gone over, and by how much that misses the plan. */
export function flipNotes(fit: MannequinFit, doc: MotionDoc, cuts: readonly SketchCut[]): string[] {
  const { turn } = doc
  const plan = bodyPlanFor(fit)
  if (!isFlip(turn) || !hasHead(plan)) return []
  return projectMotion({ ...fit, view: defaultView('side', 'e') }, doc).flatMap(({ model, pose }, i) => {
    if (!i || !doc.keys[doc.cuts[i].id]) return []
    const turned = Math.round(turnedBy(model, pose, turn))
    const planned = cuts.find(({ id }) => id === doc.cuts[i].id)?.turned
    const off = planned === undefined || !wellOver(planned) ? 0 : wrapTurn(planned - turned)
    const fix = Math.abs(off) > TURN_SLACK ? ` · 정한 ${planned}°와 다릅니다. root.pitch를 ${Math.abs(off)}만큼 ${(off > 0) === (turn === 'forward') ? '더하세요' : '빼세요'}` : ''
    if (!fix && !wellOver(turned)) return []
    return [`${doc.cuts[i].id} ${turned}° 돎 · ${sidesWords(plan, turn, turned, SIDE)}${fix}`]
  })
}

/** What a run that reads the poses gets: the picture with the cells of the filled cuts covered, and the person's choices. */
export async function prepareSketchRead(asset: AssetHandle, id: string, doc: MotionDoc, request: string, resourceRoot: string, workDir: string, body: BodyPlanRef = doc): Promise<{ prompt: string; images: string[] } | null> {
  const saved = await readSketch(asset, id)
  if (!saved) return null
  const image = decodePng(saved.sheet)
  const cells = doc.cuts.map(({ id: cutId }) => saved.sketch.cuts.findIndex((cut) => cut.id === cutId))
  for (const [i, cell] of cells.entries()) {
    if (doc.keys[doc.cuts[i].id] || cell < 0) continue
    const [column, row] = [cell % SKETCH.columns, Math.floor(cell / SKETCH.columns)]
    const [x0, x1] = [column, column + 1].map((n) => Math.round(n * image.width / SKETCH.columns))
    const [y0, y1] = [row, row + 1].map((n) => Math.round(n * image.height / SKETCH.rows))
    fill(image, x0, y0, x1 - x0, y1 - y0, HIDDEN)
  }
  const file = join(resolve(workDir), 'sketch.png')
  await writeFile(file, encodePng(image))
  const turn = doc.turn ?? 'none'
  const numbers = (list: number[]): string => list.length ? list.map((i) => i + 1).join(', ') : '없음'
  const starred = saved.sketch.cuts.flatMap(({ star }, i) => star ? [i] : [])
  const added = doc.cuts.some((_, i) => cells[i] !== i)
  const filled = doc.cuts.flatMap((cut, i) => doc.keys[cut.id] ? [] : [i])
  return { images: [file], prompt: [
    (await readFile(join(resourceRoot, 'resources/stages/motion-sketch-read.md'), 'utf8')).trim(),
    '## 이번 요청',
    `- 시안: ${file}`,
    `- 동작: ${saved.sketch.request}`,
    ...(request.trim() && request.trim() !== saved.sketch.request ? [`- 덧붙인 요청: ${request.trim()}`] : []),
    `- 사람이 고른 방향: ${TURN_WORDS[turn]}. ${spinWords(bodyPlanFor(body), turn)}`,
    ...flipRead(bodyPlanFor(body), turn, doc.cuts.flatMap((cut, i) => i && doc.keys[cut.id] ? [{ number: i + 1, turned: saved.sketch.cuts[cells[i]]?.turned }] : [])),
    ...(added ? [`- 시안을 받은 뒤 컷을 더하거나 뺐다. 컷과 시안 칸의 짝: ${doc.cuts.map((_, i) => `컷 ${i + 1}=${cells[i] < 0 ? '시안에 없음(앞뒤 컷 사이로 맞춘다)' : `${cells[i] + 1}번 칸`}`).join(', ')}`] : []),
    `- 별표 ${added ? '칸' : '컷'}: ${numbers(starred)}`,
    `- 앱이 채우는 사이 컷: ${numbers(filled)}`,
    ...curlRead(bodyPlanFor(body))
  ].join('\n') }
}
