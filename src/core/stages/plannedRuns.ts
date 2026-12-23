import { preserveCharacterComposition } from '../../shared/initialPose'
/**
 * W99 k4 ②안: the runs of an AI-planned motion. 「계획 요청」 (`motionPlan`) answers words only; 「그림 만들기」 (the first
 * `stage` run) and 「다시 그리기」 (`redo` cuts) draw one sheet of the cuts sent and hand it to the shared pixel step.
 * A result is taken only for cuts whose plan picture side and picture are still as they were when it was asked; the
 * latest times are kept (a time change never waits on a drawing).
 */
import type { SkippedCuts } from '../../shared/motionPlan'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { isDeepStrictEqual as equal, promisify } from 'node:util'
import type { PictureBox, PicturePixelsInput, PicturePixelsResult, PicturePixelsServices, RedrawTarget } from '../../shared/picturePixels'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { PLAN_PIXEL_PHASE, planKeys, planProblems, type AiPlanCut, type PlanPose } from '../../shared/motionPlan'
import type { RunChoice, RunStartRequest } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { bodyPlanFor, type BodyPlanRef } from '../../shared/bodyPlan'
import { cameraFor } from '../../shared/mannequinModel'
import { hashJson, sha256 } from '../hash'
import type { JsonValue } from '../json'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { resize } from '../methods/paint/runPixels'
import { encodePng, type Rgba } from '../png'
import { documentHash, StageStore, type DraftFile } from '../stage'
import { agyDrawSteps } from './agyDraw'
import { pinnedMotionFeatures } from './designRedraw'
import {
  drawnTool, motionReference, motionReferenceImage, producerPath, readMotion, sameSource, type MotionSettings
} from './motions'
import {
  celKey, currentPlanItems, cutPictureChecks, draftForPlan, drawnKeys, heldArmLine, paintedBox, placePlannedResult, planChecksPath, planGround, planNeighbours, planPixelInput, planPrompt,
  readPlanChecks, readPlanRules, handEditedCuts, savePlanAnswer, sheetLayout, sheetTable, type PlanCheckFile, type PlanRules
} from './plannedMotion'
import { DIRECTION_WORDS } from '../../shared/rig'
import { isGait, isSideView } from './poseMotion'
import { cutAreas, drawPoses, headBoxes, poseFrames, poseSheet, sheetZoom } from './poseSheet'
import { drawsWithCode, lookCommand } from './drawCode'
import { AREA_SPARE, fileNames, measureDirect, otherMotion, placeDirect, readDirectHands, writeDirectJob, wrongLines, type DirectJob } from './directDraw'
import { emptyCuts, floorReferences, plannedFill, readSheet, runRecordPath, samePicturePlan, scalePath, type RunRecord, type SavedSheet } from './plannedFill'
import { recentred, wideOf, widened } from './planCanvas'
import { areaTargets, redrawTargets } from './redrawFit'
import { walkName } from './walkChecks'
import { graphLock, readPinned, versionRef } from './state'

/** main's shared pixel step, bound per run (`src/main/picturePixels.runPicturePixels`). */
export type RunPicturePixels = (asset: AssetHandle, stageId: string, choice: RunChoice, input: PicturePixelsInput, services: PicturePixelsServices, signal: AbortSignal) => Promise<PicturePixelsResult>

/**
 * What a planned drawing run sends: the cuts, and the scale of the sheet the draft's other cuts came from. `rebase`:
 * 「새 기준으로 만들기」 — the cuts drawn again from the new 기준 그림, the draft started over on it (a cut a person
 * painted is kept as it is unless 「손질한 컷도」 was asked).
 */
export interface PlannedRun {
  send: string[]
  fill?: SavedSheet
  features?: PicturePixelsInput['features']
  previousScale?: PicturePixelsInput['previousScale']
  redrawTargets?: Record<string, RedrawTarget>
  rebase?: true
}

interface PlannedPrepared {
  asset: AssetHandle
  stage: StageStore<PixelDocument>
  settings: MotionSettings
  task: RunStartRequest['task']
  worker: RunStartRequest['worker']
  draft: DraftFile<PixelDocument> | null
  inputs: MotionSettings['source'][]
  latestAtStart?: MotionSettings['source']
  aiDraft: { from: 'draft' } | { from: 'document'; document: PixelDocument; inputs: MotionSettings['source'][] } | null
  planned?: PlannedRun
  resourceRoot: string
  pythonPath: string
}

async function checkKeptCuts(asset: AssetHandle, draft: PixelDocument, size: PixelDocument, kept: string[]): Promise<void> {
  if (size.width >= draft.width && size.height >= draft.height) return
  for (const id of kept) {
    const box = paintedBox(await renderFrame(draft, { blobs: asset.blobs }, id, PREVIEW_KINDS))
    if (!box || (box.right < size.width && box.bottom < size.height)) continue
    const index = draft.frames.findIndex((frame) => frame.id === id)
    throw new Error(`새 기준에서 남겨 둘 ${index + 1}번 컷이 잘립니다. 그림을 옮기거나 「손질한 컷도」를 켜고 다시 그려 주세요.`)
  }
}

/** The cuts a 「그림 만들기」 or 「다시 그리기」 sends, checked against the plan (nothing is drawn from a plan with problems). */
export async function preparePlannedDraw(prepared: PlannedPrepared): Promise<PlannedRun> {
  const { settings, task, draft, stage } = prepared
  const plan = settings.aiPlan
  if (!plan || plan.state !== 'ready') throw new Error('AI 계획을 받은 뒤 그림을 만듭니다.')
  const rules = readPlanRules(prepared.resourceRoot)
  const problems = planProblems(plan.cuts, rules)
  if (problems.length) {
    const where = (id: string | null) => id ? `${plan.cuts.findIndex(({ cutId }) => cutId === id) + 1}번 컷 · ` : ''
    throw new Error(`계획을 고친 뒤 그림을 만듭니다: ${problems.map((p) => `${where(p.cutId)}${p.text}`).join(' / ')}`)
  }
  const features = await pinnedMotionFeatures(prepared.asset, prepared.inputs)
  if (task.kind === 'redo' && task.fillFrom !== undefined) {
    if (!draft || task.redo.kind !== 'cuts' || task.redo.overwriteHand) throw new Error('비어 있는 컷만 채울 수 있습니다.')
    const saved = await plannedFill(prepared.asset, stage, settings, draft)
    if (!saved) throw new Error('채울 빈 컷이 없습니다.')
    if ('reason' in saved) throw new Error(saved.reason)
    if (saved.fill.runId !== task.fillFrom || !equal(saved.send, task.redo.frameIds)) throw new Error('채울 컷이 바뀌었습니다.')
    return { send: saved.send, features, fill: saved.fill, previousScale: saved.previousScale,
      ...(saved.fill.resize && { redrawTargets: await areaTargets(prepared.asset, draft.document, settings, await readPlanChecks(stage), saved.send) }) }
  }
  const previousScale = await exists(scalePath(stage)) ? await readJson(scalePath(stage)) as { step: number; cellStep: number } : undefined
  if (task.kind === 'stage') {
    const all = plan.cuts.map(({ cutId }) => cutId)
    if (!draft) return { send: all, features }
    if (!draft.origin?.inputs[0] || sameSource(draft.origin.inputs[0], settings.source)) throw new Error('이미 그린 동작입니다. 바뀐 컷은 「다시 그리기」로 보냅니다.')
    // The draft was drawn on an older 기준 그림 and the new one was picked (「새 기준 고르기」): one new sheet. A cut a
    // person painted is painted over only when they asked (「손질한 컷도」); else it stays as it is.
    const hand = task.overwriteHand ? [] : await handEditedCuts(stage, draft, all)
    const send = all.filter((id) => !hand.includes(id))
    if (!send.length) throw new Error('모든 컷을 손질했습니다. 「손질한 컷도」를 켜야 새 기준으로 다시 그립니다.')
    if (hand.length) await checkKeptCuts(prepared.asset, draft.document, (await readPinned(prepared.asset, settings.source)).document, hand)
    return { send, features, rebase: true }
  }
  if (task.kind !== 'redo' || task.redo.kind !== 'cuts' || !draft) throw new Error('다시 그릴 컷을 골라 주세요.')
  const { frameIds } = task.redo
  if (!frameIds.length || new Set(frameIds).size !== frameIds.length || frameIds.some((id) => !plan.cuts.some(({ cutId }) => cutId === id))) {
    throw new Error('다시 그릴 컷을 계획에서 골라 주세요.')
  }
  if (!task.redo.overwriteHand) {
    const hand = await handEditedCuts(stage, draft, frameIds)
    if (hand.length) throw new Error(`손질한 컷 ${hand.map((id) => `${plan.cuts.findIndex(({ cutId }) => cutId === id) + 1}번`).join(', ')}이 들어 있습니다. 「손질한 컷도」를 켜야 덮어씁니다.`)
  }
  const run: PlannedRun = { send: frameIds, features, ...(previousScale && { previousScale }) }
  const walking = walkName.test(settings.request.name) || walkName.test(plan.reference.name)
  if ((walking || plan.pose) && frameIds.length < plan.cuts.length) {
    // The stored cells follow the plan even when the user selects the cuts in reverse order.
    run.send = plan.cuts.map(({ cutId }) => cutId).filter(id => frameIds.includes(id))
    const checks = await readPlanChecks(stage)
    run.redrawTargets = walking ? await redrawTargets(prepared.asset, draft, settings, checks, frameIds, rules.footTolerance)
      : await areaTargets(prepared.asset, draft.document, settings, checks, frameIds)
  }
  return run
}

/** The character's confirmed 모형 as a picture, or null without one. */
async function modelPicture(asset: AssetHandle): Promise<Uint8Array | null> {
  if (!asset.meta.mannequin) return null
  const model = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
  if (!model?.document.frames.length) return null
  return encodePng(await renderFrame(model.document, { blobs: asset.blobs }, model.document.frames[0].id, PREVIEW_KINDS))
}

/** The 기준 그림 on the motion's canvas. `own`: on its own canvas, where its parts and features are told. */
async function baseImage(prepared: PlannedPrepared): Promise<{ document: PixelDocument; image: Rgba; png: Buffer; own: Rgba }> {
  const document = (await readPinned(prepared.asset, prepared.inputs[0])).document
  const own = await motionReferenceImage(prepared.asset, document, prepared.settings.dir)
  const image = widened(own, wideOf(prepared.settings))
  return { document: { ...document, width: image.width }, image, png: encodePng(image), own }
}

// The pixel step needs the full image, including when resuming an older run. Keep the sheet attachment intact.
async function writeMotionReference(resourceRoot: string, folder: string, image: Rgba) {
  const { motionReferenceMinSide } = JSON.parse(await readFile(join(resourceRoot, 'resources/stages/picture-pixels.json'), 'utf8'))
  const scale = Math.max(1, Math.ceil(motionReferenceMinSide / Math.max(image.width, image.height)))
  const path = join(folder, 'pixel-reference.png')
  await writeFile(path, encodePng(resize(image, image.width * scale, image.height * scale, true)))
  return { path, scale }
}

/** The person's words for the whole motion (「자세 메모」), or '' when only the name or the direction was filled in. */
function memoLine({ request, dir, of }: MotionSettings): string {
  const turned = dir ? ` · ${DIRECTION_WORDS[dir]} 방향` : ''
  const memo = (turned && request.description.endsWith(turned) ? request.description.slice(0, -turned.length) : request.description).trim()
  return !memo || memo === request.name || memo === of ? '' : `자세 메모: ${memo.replace(/\s*\n\s*/g, ' ')}`
}

/** The CLI request a planned run makes (the runner's `prepareStageCli` answer). */
export interface PlannedCli { direct?: true; followUp?(): Promise<string | null>; prompt: string; write?: boolean; imagesOnly?: boolean; images?: string[]; command?: string[]; draws?: number; generationLimit?: number; repeatOnce?: boolean; withMcp?: boolean }

export async function preparePlannedCli(prepared: PlannedPrepared, folder: string): Promise<PlannedCli> {
  const { settings } = prepared
  const plan = settings.aiPlan!
  await mkdir(join(folder, 'out'), { recursive: true })
  const base = await baseImage(prepared)
  if (prepared.task.kind === 'motionPlan') {
    await writeFile(join(folder, 'base.png'), base.png)
    // A confirmed 모형, when the character has one, goes along as a reference for the body's proportions.
    const model = await modelPicture(prepared.asset)
    if (model) await writeFile(join(folder, 'model.png'), model)
    const rules = await planPrompt(prepared.resourceRoot, settings, plan.reference.name, readPlanRules(prepared.resourceRoot), !!model, await heldArmLine(prepared.asset))
    const prompt = [rules, preserveCharacterComposition(prepared.asset.meta.composition)].filter(Boolean).join('\n\n')
    await writeFile(join(folder, 'prompt.txt'), prompt)
    return { images: [join(folder, 'base.png'), ...(model ? [join(folder, 'model.png')] : [])], imagesOnly: true, prompt }
  }
  const run = prepared.planned!
  const ids = plan.cuts.map(({ cutId }) => cutId)
  const render = async (id: string, name: string): Promise<string | null> => {
    if (!prepared.draft || !celKey(prepared.draft.document, id)) return null
    const file = join(folder, `${name}-${ids.indexOf(id) + 1}.png`)
    await writeFile(file, encodePng(await renderFrame(prepared.draft.document, { blobs: prepared.asset.blobs }, id, PREVIEW_KINDS)))
    return file
  }
  // A redraw shows each sent cut as it is now (what to fix) with the person's words.
  const redo = prepared.task.kind === 'redo' && prepared.task.redo.kind === 'cuts' ? prepared.task.redo : null
  const targets: string[] = []
  if (redo) for (const id of run.send) { const file = await render(id, 'target'); if (file) targets.push(file) }
  // The cuts around the ones sent that are not sent with them (a loop's last and first are neighbours), read only.
  const neighbours: string[] = []
  const around = planNeighbours(plan, run.send, settings.request.loop)
  const near = new Set(Object.values(around).flatMap(({ before, after }) => [before, after]).filter((id): id is string => !!id && id !== 'sent'))
  for (const id of ids.filter((cut) => near.has(cut))) { const file = await render(id, 'neighbor'); if (file) neighbours.push(file) }
  if (run.fill) {
    const bytes = await readSheet(prepared.asset, run.fill.runId)
    if (sha256(bytes) !== run.fill.sheetHash) throw new Error('저장한 시트가 바뀌었습니다.')
    await writeFile(join(folder, 'out', 'candidate-1.png'), bytes)
    return { prompt: '' }
  }
  if (plan.pose && drawsWithCode(prepared.worker)) return directCli(prepared, plan.pose, folder, base.image, { targets, neighbours, reason: redo?.reason.trim() ?? '' })
  if (plan.pose) return poseCli(prepared, plan.pose, folder, base, { targets, neighbours, reason: redo?.reason.trim() ?? '' })
  const template = await readFile(join(prepared.resourceRoot, 'resources', 'stages', 'motion-sheet.md'), 'utf8')
  const [guide, config] = template.split('<!-- feature-board')
  if (!config) throw new Error('동작 시트의 부분 그림판 규칙이 없습니다.')
  const rules = JSON.parse(config.split('-->')[0])
  const { generationLimit } = readPlanRules(prepared.resourceRoot)
  const board = join(folder, 'reference-01.png')
  const rig = base.document.layers.find((layer) => layer.kind === 'rig-part')
  const parts = rig?.parts.map(({ id, anchor }) => ({ id, anchor })) ?? []
  // Feed the source through stdin so only the detail board is available to the sheet worker.
  const drawing = promisify(execFile)(prepared.pythonPath, ['-B', join(prepared.resourceRoot, 'python/motion_board.py'), board])
  const input = JSON.stringify({ png: encodePng(base.own).toString('base64'), parts, features: run.features ?? [], rules })
  try {
    await Promise.all([drawing, pipeline([input], drawing.child.stdin!)])
  } catch (error) {
    // Show the empty slot's name without execFile's command and local paths.
    if (error instanceof Error && 'stderr' in error && typeof error.stderr === 'string' && error.stderr.trim()) {
      throw new Error(error.stderr.trim(), { cause: error })
    }
    throw error
  }
  const references = [board, ...targets, ...neighbours]
  const { request } = settings
  const names = (files: string[]): string => files.map((file) => basename(file)).join(', ')
  const prompt = [
    guide.trim().replace('{{generationLimit}}', String(generationLimit)),
    preserveCharacterComposition(prepared.asset.meta.composition),
    `확정한 기준 그림 ${base.image.width}×${base.image.height} · 부분 그림판에 특징별로 확대`,
    `등록 색 ${base.document.palette.join(', ')}`,
    run.features?.length ? `남길 특징(참고) ${JSON.stringify(run.features)}` : '',
    `동작: 「${request.name}」 · 반복 ${request.loop ? '예' : '아니요'}${plan.loopText && request.loop ? ` · 끝에서 처음으로: ${plan.loopText}` : ''}`,
    memoLine(settings),
    await heldArmLine(prepared.asset) ?? '',
    sheetTable(plan, run.send),
    redo?.reason.trim() ? `고칠 점: ${redo.reason.trim()}` : '',
    targets.length ? `다시 그릴 컷의 지금 그림(고칠 대상): ${names(targets)}` : '',
    neighbours.length ? `이웃 컷(읽기만): ${names(neighbours)}` : '',
    '생성한 시트를 out/candidate-1.png에 저장합니다.'
  ].filter(Boolean).join('\n')
  return sheetCli(prepared, folder, prompt, references, generationLimit)
}

/** The drawing request for the picked tool: one sheet, from the references alone. */
async function sheetCli(prepared: PlannedPrepared, folder: string, prompt: string, references: string[], generationLimit: number): Promise<PlannedCli> {
  await writeFile(join(folder, 'prompt.txt'), prompt)
  const command = [join(prepared.resourceRoot, 'resources', 'stages', 'gen.sh'), folder, '1']
  const { worker } = prepared
  const tool = worker.type === 'cli' ? worker.choice.tool : null
  if (tool === 'claude') {
    await writeFile(join(folder, 'generation-references.txt'), references.map((file) => basename(file)).join('\n') + '\n')
  }
  if (tool === 'agy') return { imagesOnly: false, write: true, generationLimit, draws: 1, prompt: `${prompt}\n\n${agyDrawSteps(1, references)}` }
  return {
    imagesOnly: false, write: true, generationLimit,
    images: tool === 'codex' ? references : undefined,
    command: tool === 'claude' ? command : undefined,
    prompt: tool === 'claude' ? `${prompt}\n이번 실행에서는 "${command[0]}" "${folder}" 1 명령을 ${generationLimit}번까지 실행하세요.` : `${prompt}\n내장 image_gen을 사용해 첨부 참조로 직접 그립니다.`
  }
}

const POSE_SHEET = 'pose-sheet.json'
/** `notes`: W166, cuts drawn cell by cell have no picture but their pixels; what the app measured is told with each. */
interface PoseSheetRecord { columns: number; rows: number; cutIds: string[]; notes?: Record<string, string[]> }

/** What a pose motion's run was asked with and answered, or null for any other run. */
export async function readPoseSheet(folder: string): Promise<PoseSheetRecord & { model: Buffer; picture?: Buffer } | null> {
  const record = join(folder, POSE_SHEET)
  if (!await exists(record)) return null
  const saved = await readJson(record) as PoseSheetRecord
  const model = await readFile(join(folder, 'reference-02.png'))
  return saved.notes ? { ...saved, model } : { ...saved, model, picture: await readFile(join(folder, 'out', 'candidate-1.png')) }
}

/** What a far limb's colour is told by (W132): the face, the near hand when no face is seen, or the near limb of another body. */
export const farSide = (fit: BodyPlanRef, faceShown: boolean): string =>
  bodyPlanFor(fit).geometry !== 'humanoid-v1' ? '다른 몸' : faceShown ? '얼굴 보임' : '얼굴 안 보임'

const fill = (text: string, values: Record<string, string>): string => text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key])

const readWords = async (resourceRoot: string, file: string): Promise<Record<string, string>> =>
  Object.fromEntries((await readFile(join(resourceRoot, 'resources', 'stages', file), 'utf8'))
    .split(/^<!-- /m).slice(1).map((part) => part.split(/ -->\r?\n/)).map(([key, text]) => [key, text.trim()]))

/** What both ways to draw a pose motion say of its view, its cuts and its steps. `words`: `motion-pose-sheet.md`. */
function poseWords(prepared: PlannedPrepared, pose: PlanPose, words: Record<string, string>, cuts: AiPlanCut[], { doc, frames }: Awaited<ReturnType<typeof poseFrames>>) {
  const kind = isGait(doc.loop, frames.map(({ support }) => support)) ? '발 순서' : '큰 자세'
  const half = cuts.length / 2
  // The body's left foot is on the right of a front view. A first half on one foot and a second on the other is said as such (W140).
  const feet = cuts.map(({ grounded, supportFoot }) => grounded && supportFoot ? { left: '오른쪽', right: '왼쪽' }[supportFoot] : null)
  const halves = kind === '발 순서' && cuts.length === prepared.settings.aiPlan!.cuts.length && !!feet[0] && !!feet[half] && feet[0] !== feet[half] && feet.every((foot, i) => foot === feet[i < half ? 0 : half])
  const { d } = cameraFor(pose.fit.view)
  const view = pose.mirror || d.z < -0.3 ? '뒷모습' : isSideView(d) ? '옆모습' : '앞모습'
  return {
    kind, view: words[view], face: view === '뒷모습' ? `${words['뒷모습 얼굴']} ` : '',
    // W142: from behind, a pouch changed sides with the feet. From the front it stayed.
    carried: view === '뒷모습' && kind === '발 순서' ? `${words['뒷모습 걸음 물건']} ` : '',
    cuts: cuts.map(({ poseText }, i) => `${i + 1} ${poseText.trim()}`).join('\n'),
    halves: halves && view === '앞모습' ? `${fill(words['앞모습 두 걸음'], {
      half: String(half), next: String(half + 1), count: String(cuts.length), one: feet[0]!, other: feet[half]!,
      first: cuts.slice(0, half).map((_, i) => i + 1).join(', '), second: cuts.slice(half).map((_, i) => half + i + 1).join(', ')
    })}\n` : ''
  }
}

async function directJob(prepared: PlannedPrepared, pose: PlanPose, base: Rgba) {
  const { settings, asset } = prepared
  const { send } = prepared.planned!
  const posed = await poseFrames(asset, pose)
  const { doc, frames } = posed
  const cuts = settings.aiPlan!.cuts.filter(({ cutId }) => send.includes(cutId))
  const [{ areas, head }, poses] = await Promise.all([cutAreas(pose, frames, base, AREA_SPARE, doc.loop), drawPoses(pose, frames, base, 2)])
  const document = (await readPinned(asset, prepared.inputs[0])).document
  const job: DirectJob = { base, palette: document.palette, head, cuts: cuts.map(({ cutId }, i) => {
    const at = doc.cuts.findIndex(({ id }) => id === cutId)
    if (at < 0) throw new Error('자세에 없는 컷이 있습니다. 자세 화면에서 다시 확정해 주세요.')
    return { cutId, number: i + 1, area: areas[at], pose: resize(poses[at], base.width, base.height, true) }
  }) }
  return { job, cuts, posed }
}

/** W166: the run folder and the words of a motion drawn cell by cell on the game's grid. */
async function directCli(prepared: PlannedPrepared, pose: PlanPose, folder: string, base: Rgba,
  { targets, neighbours, reason }: { targets: string[]; neighbours: string[]; reason: string }): Promise<PlannedCli> {
  const { settings, resourceRoot, asset, worker } = prepared
  const { job, cuts, posed } = await directJob(prepared, pose, base)
  const { zoom, box } = await writeDirectJob(folder, job)
  const other = await otherMotion(asset, prepared.stage.stageId, settings)
  if (other) await writeFile(join(folder, 'other.png'), other.picture)
  const words = await readWords(resourceRoot, 'motion-direct.md')
  const { kind, ...told } = poseWords(prepared, pose, await readWords(resourceRoot, 'motion-pose-sheet.md'), cuts, posed)
  const codex = worker.type === 'cli' && worker.choice.tool === 'codex'
  const command = lookCommand(prepared, folder, 'direct_look', worker)
  const range = (left: number, right: number, top: number, bottom: number): string => `x ${left}~${right}, y ${top}~${bottom}`
  const { features } = prepared.planned!
  const prompt = [
    fill(words['본문'], {
      ...told, name: (settings.dir && settings.of) || settings.request.name, count: String(cuts.length), width: String(base.width), height: String(base.height),
      zoom: String(zoom), left: String(box.left), right: String(box.right), top: String(box.top), bottom: String(box.bottom),
      given: [
        other && fill(words['다른 동작'], { other: other.name }),
        targets.length && fill(words['지금 컷'], { targets: fileNames(targets) }),
        neighbours.length && fill(words['이웃 컷'], { neighbours: fileNames(neighbours) })
      ].filter(Boolean).map((line) => `${line}\n`).join(''),
      look: command.map((word) => `"${word}"`).join(' '), files: job.cuts.map(({ number }) => `out/cut-${number}.png`).join(', '),
      head: job.head ? `${fill(words['머리'], { headWidth: String(job.head.right - job.head.left), headHeight: String(job.head.bottom - job.head.top) })} ` : '',
      floor: String(pose.floor), motion: words[`${kind} 움직임`],
      areas: job.cuts.map(({ number, area: { aim, limit } }) => `${number}컷: 목표 ${range(aim.left, aim.right, aim.top, aim.bottom)} · 한계 ${range(limit.left, limit.right, limit.top, limit.bottom)}`).join('\n')
    }),
    features?.length ? `이 캐릭터의 특징(옷차림 목록에 넣습니다): ${features.map(({ name, note }) => note ? `${name}(${note})` : name).join(', ')}` : '',
    memoLine(settings),
    preserveCharacterComposition(asset.meta.composition),
    await heldArmLine(asset) ?? '',
    reason ? `고칠 점: ${reason}` : ''
  ].filter(Boolean).join('\n')
  await writeFile(join(folder, 'prompt.txt'), prompt)
  return {
    prompt, direct: true, write: true, command, images: codex ? [join(folder, 'base-big.png')] : undefined,
    async followUp() {
      const wrong = wrongLines(await measureDirect(folder, job, { path: prepared.pythonPath, root: resourceRoot }))
      return wrong ? fill(words['고쳐 그리기'], { wrong }) : null
    }
  }
}

/** The cuts as the AI left them, measured again and put on the run's document. */
async function completeDirect(prepared: PlannedPrepared, folder: string, guard: () => void, runId: string | undefined, live?: PlannedLive): Promise<PixelDocument> {
  if (prepared.aiDraft?.from !== 'document') throw new Error('그림을 넣을 동작 작업본을 찾을 수 없습니다.')
  live?.progress?.('그린 컷을 재는 중')
  const pose = prepared.settings.aiPlan!.pose!
  const { image } = await baseImage(prepared)
  const { job, posed: { doc, frames } } = await directJob(prepared, pose, image)
  const cuts = await measureDirect(folder, job, { path: prepared.pythonPath, root: prepared.resourceRoot })
  if (cuts.every(({ png }) => !png)) throw new Error(`그린 컷이 없습니다. ${wrongLines(cuts)}`)
  const hands = await readDirectHands(folder, job)
  guard()
  const { document, checks, drawn } = await placeDirect(prepared.asset, prepared.aiDraft.document, cuts)
  if (runId) await writeJsonAtomic(runRecordPath(prepared.stage, runId), {
    checks, drawn, hands: Object.fromEntries(Object.entries(hands).filter(([id]) => drawn.includes(id)))
  } satisfies RunRecord as unknown as JsonValue)
  const layout = sheetLayout(cuts.length, true)
  const poses = await drawPoses(pose, frames, image, sheetZoom(image, layout))
  await writeFile(join(folder, 'reference-02.png'), encodePng(poseSheet(cuts.map(({ cutId }) => poses[doc.cuts.findIndex(({ id }) => id === cutId)]), layout.columns)))
  await writeJsonAtomic(join(folder, POSE_SHEET), {
    ...layout, cutIds: cuts.map(({ cutId }) => cutId), notes: Object.fromEntries(cuts.map(({ cutId, wrong, notes }) => [cutId, [...wrong, ...notes]]))
  } satisfies PoseSheetRecord)
  return document
}

/** W126: the whole picture and the model sheet of the same poses. The character's parts are in neither. */
async function poseCli(prepared: PlannedPrepared, pose: PlanPose, folder: string, base: { document: PixelDocument; image: Rgba },
  { targets, neighbours, reason }: { targets: string[]; neighbours: string[]; reason: string }): Promise<PlannedCli> {
  const { settings, resourceRoot } = prepared
  const plan = settings.aiPlan!
  const { send } = prepared.planned!
  const { doc, frames } = await poseFrames(prepared.asset, pose)
  const cuts = plan.cuts.filter(({ cutId }) => send.includes(cutId))
  const shown = cuts.map(({ cutId }) => {
    const frame = frames[doc.cuts.findIndex(({ id }) => id === cutId)]
    if (!frame) throw new Error('자세에 없는 컷이 있습니다. 자세 화면에서 다시 확정해 주세요.')
    return frame
  })
  const { columns, rows } = sheetLayout(cuts.length, true)
  const [picture, sheet] = [join(folder, 'reference-01.png'), join(folder, 'reference-02.png')]
  const zoom = sheetZoom(base.document, { columns, rows })
  await writeFile(picture, encodePng(resize(base.image, base.image.width * zoom, base.image.height * zoom, true)))
  // All the motion's poses settle on the floor together, so a redrawn cut stands where it did.
  const drawn = await drawPoses(pose, frames, base.document, zoom)
  await writeFile(sheet, encodePng(poseSheet(shown.map((frame) => drawn[frames.indexOf(frame)]), columns)))
  await writeJsonAtomic(join(folder, POSE_SHEET), { columns, rows, cutIds: cuts.map(({ cutId }) => cutId) } satisfies PoseSheetRecord)
  const words = await readWords(resourceRoot, 'motion-pose-sheet.md')
  const { kind, ...told } = poseWords(prepared, pose, words, cuts, { doc, frames })
  const { generationLimit } = readPlanRules(resourceRoot)
  const values: Record<string, string> = {
    name: (settings.dir && settings.of) || settings.request.name, count: String(cuts.length), columns: String(columns), rows: String(rows), generationLimit: String(generationLimit),
    ...told, far: words[`먼 쪽 ${farSide(pose.fit, told.view !== words['뒷모습'] && (prepared.asset.meta.composition?.face ?? 'visible') === 'visible')}`], follow: words[`${kind} 참고`], motion: words[`${kind} 움직임`],
    empty: columns * rows > cuts.length ? `${cuts.length + 1}번 칸부터는 비워 두세요. ` : ''
  }
  const names = (files: string[]): string => files.map((file) => basename(file)).join(', ')
  const prompt = [
    fill(words['본문'], values),
    memoLine(settings),
    preserveCharacterComposition(prepared.asset.meta.composition),
    await heldArmLine(prepared.asset) ?? '',
    reason ? `고칠 점: ${reason}` : '',
    targets.length ? `다시 그릴 컷의 지금 그림(고칠 대상): ${names(targets)}` : '',
    neighbours.length ? `이웃 컷(읽기만): ${names(neighbours)}` : '',
    '생성한 시트를 out/candidate-1.png에 저장합니다.'
  ].filter(Boolean).join('\n')
  return sheetCli(prepared, folder, prompt, [picture, sheet, ...targets, ...neighbours], generationLimit)
}

/**
 * The plan answer saved as the plan, or the sheet through the shared pixel step: its cuts put on the run's document
 * (cut ids, not sheet order) and its checks and scale kept with the run for 받기.
 */
export async function completePlannedCli(
  prepared: PlannedPrepared, folder: string, message: string | null, guard: () => void, runId: string | undefined, pixels: RunPicturePixels | undefined,
  live?: PlannedLive
): Promise<PixelDocument | null> {
  if (prepared.task.kind === 'motionPlan') {
    await savePlanAnswer(prepared.stage, prepared.asset, message, readPlanRules(prepared.resourceRoot), runId ?? '', guard)
    return null
  }
  if (prepared.settings.aiPlan!.pose && !prepared.planned!.fill && drawsWithCode(prepared.worker)) return completeDirect(prepared, folder, guard, runId, live)
  if (!pixels) throw new Error('공통 픽셀 처리를 찾을 수 없습니다.')
  if (prepared.worker.type !== 'cli') throw new Error('시트를 그린 모델이 없습니다.')
  const sheet = join(folder, 'out', 'candidate-1.png')
  if (!(await exists(sheet))) throw new Error('그린 시트(out/candidate-1.png)가 없습니다.')
  const run = prepared.planned!
  const base = await baseImage(prepared)
  const reference = join(folder, 'base.png')
  await writeFile(reference, base.png)
  // Each sent cut's real neighbours: one sent with it is the step's own result; another is its picture now, or none.
  const ids = prepared.settings.aiPlan!.cuts.map(({ cutId }) => cutId)
  const picture = async (id: string | null | 'sent'): Promise<string | undefined> => {
    if (id === 'sent') return undefined
    const file = id && join(folder, `neighbor-${ids.indexOf(id) + 1}.png`)
    return file && await exists(file) ? file : ''
  }
  const near: Record<string, { before?: string; after?: string }> = {}
  for (const [id, { before, after }] of Object.entries(planNeighbours(prepared.settings.aiPlan!, run.send, prepared.settings.request.loop))) {
    const [b, a] = [await picture(before), await picture(after)]
    near[id] = { ...(b !== undefined && { before: b }), ...(a !== undefined && { after: a }) }
  }
  const input = planPixelInput({
    plan: prepared.settings.aiPlan!, send: run.fill?.cells.map(({ cutId }) => cutId) ?? run.send, loop: prepared.settings.request.loop,
    reference: { path: reference, hash: sha256(base.png) }, width: base.document.width, height: base.document.height,
    base: base.image, ground: await planGround(prepared.asset, base.document, base.image, prepared.settings.dir, prepared.settings.aiPlan!.pose), palette: base.document.palette, near,
    ...(run.previousScale && { previousScale: run.previousScale })
  })
  input.aiReference = await writeMotionReference(prepared.resourceRoot, folder, base.image)
  const onWide = (box: PictureBox): PictureBox => recentred(box, base.own.width, base.image.width)
  if (run.features?.length) input.features = run.features.map(({ sample, ...feature }) => ({
    ...feature, ...(sample && { sample: { ...onWide(sample), ...(sample.erase && { erase: sample.erase.map(onWide) }) } })
  }))
  for (const cut of input.cuts) {
    const target = run.redrawTargets?.[cut.cutId]
    if (target) cut.redrawFit = target.height !== undefined && target.floor === undefined && input.groundY !== null ? { ...target, floor: input.groundY } : target
  }
  const { pose } = prepared.settings.aiPlan!
  if (pose) {
    input.steady = await steadyHeads(prepared, pose, folder, input)
    for (const cut of input.cuts) {
      if (cut.grounded && pose.support[cut.cutId]?.length === 0) cut.bodyContact = true
    }
  }
  if (run.fill) {
    input.editCuts = run.send
    const { cells, sheetWidth } = run.fill
    input.cuts.forEach((cut, index) => {
      Object.assign(cut, cells[index])
      if (sheetWidth && cut.head) cut.head = recentred(cut.head, input.width, sheetWidth)
    })
    if (sheetWidth) input.sheetWidth = sheetWidth
    input.groundY = run.fill.floor ?? input.groundY
  }
  const result = await pixels(prepared.asset, prepared.stage.stageId, prepared.worker.choice, input, {
    folder: join(folder, 'pixels'), resourceRoot: prepared.resourceRoot, pythonPath: prepared.pythonPath,
    // The sheet is drawn already: the step reads it, it never asks for another (pxdesign 「실행」).
    picture: async () => sheet,
    progress: (text) => live?.progress?.(`${PLAN_PIXEL_PHASE}${text}`)
  }, live?.signal ?? new AbortController().signal)
  guard()
  if (prepared.aiDraft?.from !== 'document') throw new Error('그림을 넣을 동작 작업본을 찾을 수 없습니다.')
  const placed = await placePlannedResult(prepared.asset, prepared.aiDraft.document, result, run.send, wideOf(prepared.settings), !pose)
  if (run.fill && run.fill.sheetHash !== result.picture.hash) throw new Error('저장한 시트가 바뀌어 채우지 못했습니다. 기존 컷은 그대로 둡니다.')
  const floorWarnings: string[] = []
  if (run.fill) {
    const { floor, guessedFloor } = run.fill
    const grounded = placed.drawn.filter((id) => input.cuts.find((cut) => cut.cutId === id)?.grounded)
    if (guessedFloor && grounded.length) floorWarnings.push('바닥 높이를 추정했습니다. 받은 컷과 발 위치를 비교해 주세요.')
    for (const id of grounded) {
      const row = placed.checks[id].footY
      const number = ids.indexOf(id) + 1
      if (row === undefined && !guessedFloor) floorWarnings.push(`${number}번 발 위치를 확인해 주세요.`)
      if (row !== undefined && floor !== undefined && row !== floor) floorWarnings.push(`${number}번 밑창 ${row}행 · 받은 컷 ${floor}행`)
    }
  }
  const fits = Object.fromEntries(result.cuts.flatMap(c => c.redrawFit ? [[c.cutId, c.redrawFit] as const] : []))
  const hands = Object.fromEntries(result.cuts.flatMap((c) => c.hands && placed.drawn.includes(c.cutId) ? [[c.cutId, c.hands] as const] : []))
  if (runId) await writeJsonAtomic(runRecordPath(prepared.stage, runId), {
    checks: placed.checks, scale: { step: result.step, cellStep: result.cellStep }, drawn: placed.drawn, hands,
    ...(Object.keys(fits).length && { fits }),
    sheetHash: result.picture.hash, inputHash: result.inputHash, ...(floorWarnings.length && { floorWarnings })
  } satisfies RunRecord as unknown as JsonValue)
  return placed.document
}

/** Each cut's head box from the model, and the motion's first drawn cut when this sheet does not have it. */
async function steadyHeads(prepared: PlannedPrepared, pose: PlanPose, folder: string, input: PicturePixelsInput): Promise<NonNullable<PicturePixelsInput['steady']>> {
  const { doc, frames } = await poseFrames(prepared.asset, pose)
  const boxes = headBoxes(pose, frames, input)
  const boxOf = (id: string) => boxes[doc.cuts.findIndex((cut) => cut.id === id)]
  for (const cut of input.cuts) {
    const head = boxOf(cut.cutId)
    if (head) cut.head = head
  }
  const draft = prepared.draft?.document
  const first = prepared.settings.aiPlan!.cuts.find(({ cutId }) => draft && celKey(draft, cutId) && boxOf(cutId))
  const head = first && boxOf(first.cutId)
  if (!draft || !head || input.cuts.some(({ cutId }) => cutId === first.cutId)) return {}
  const path = join(folder, 'first-cut.png')
  await writeFile(path, encodePng(await renderFrame(draft, { blobs: prepared.asset.blobs }, first.cutId, PREVIEW_KINDS)))
  return { first: { path, head } }
}

/** The run's stop and its progress lines (the shared step's phases: 부위 찾기, 격자 복원, 색, 컷별 손질). */
export interface PlannedLive { signal?: AbortSignal; progress?: (text: string) => void }

/**
 * 받기: the sent cuts whose plan picture side and picture (every visible layer) are still as at the start are put on
 * the draft as it is now (its latest times and order); the rest are left as they are and named. A cut the step drew no
 * new picture for keeps its own. The first drawing creates the draft. Later drawings are undoable, including
 * a change of 기준 그림.
 */
export async function acceptPlannedRun(prepared: PlannedPrepared, document: PixelDocument, runId: string, guard?: () => void): Promise<SkippedCuts> {
  const { asset, stage } = prepared
  const run = prepared.planned!
  const frozen = prepared.settings.aiPlan!
  const skipped: SkippedCuts = { changed: [], empty: [] }
  await graphLock(asset, async () => {
    guard?.()
    const settings = await readMotion(stage)
    const latest = await motionReference(asset, settings)
    if (!latest || !sameSource(prepared.latestAtStart ?? prepared.inputs[0], versionRef(asset, latest)) || !sameSource(settings.source, prepared.settings.source)) {
      throw new Error('실행 중에 기준 그림이 바뀌었습니다. 다시 그려 주세요.')
    }
    if (!settings.aiPlan || settings.aiPlan.state !== 'ready') throw new Error('AI 계획이 사라졌습니다.')
    if (wideOf(settings) !== wideOf(prepared.settings)) throw new Error('실행 중에 캔버스 너비가 바뀌었습니다. 다시 그려 주세요.')
    const nowKeys = planKeys(settings.aiPlan.cuts, settings.request.loop)
    const thenKeys = planKeys(frozen.cuts, prepared.settings.request.loop)
    const current = await stage.hasDraft() ? await stage.readDraft() : null
    if (!!current !== !!prepared.draft) throw new Error('실행 중에 작업본이 바뀌었습니다. 다시 그려 주세요.')
    if (run.fill && (!samePicturePlan(settings, prepared.settings) || !current?.origin ||
        (!run.fill.resize && (settings.aiPlan.fillRunId ?? current.origin.runId) !== run.fill.runId) ||
        !sameSource(current.origin.inputs[0], settings.source))) throw new Error('실행 중 기준 그림이나 계획이 바뀌었습니다.')
    if (run.fill && current && (current.document.width !== document.width || current.document.height !== document.height ||
        !equal(current.document.palette, document.palette) || (!run.fill.resize && !equal(run.previousScale, await readJson(scalePath(stage)))))) {
      throw new Error('실행 중 크기, 팔레트 또는 축척이 바뀌었습니다.')
    }
    const empty = run.fill && !run.fill.resize && current ? await emptyCuts(stage, settings, current) : run.send
    const eligible = run.send.filter((id) => empty.includes(id) && nowKeys[id] && nowKeys[id] === thenKeys[id] && celKey(current?.document, id) === celKey(prepared.draft?.document, id))
    if (!eligible.length) throw new Error('보낸 뒤 계획이나 그림이 바뀌어 받을 컷이 없습니다. 바뀐 컷을 다시 그려 주세요.')
    const previousChecks = await readPlanChecks(stage)
    const rules = readPlanRules(prepared.resourceRoot)
    // Reselect and measure neighbours from the live plan and pictures. A finished touch-up cannot be rescaled safely.
    // An area that a neighbour's own redraw changed a little still fits.
    const targets = current && Object.values(run.redrawTargets ?? {}).some(({ height }) => height !== undefined)
      ? await redrawTargets(asset, current, settings, previousChecks, run.send, rules.footTolerance) : undefined
    const held = eligible.filter(id => targets && !equal(targets[id], run.redrawTargets?.[id]))
    const take = eligible.filter(id => !held.includes(id))
    const left = run.send.filter(id => !take.includes(id))
    const record = await exists(runRecordPath(stage, runId)) ? await readJson(runRecordPath(stage, runId)) as RunRecord : null
    if (run.fill && (!record || record.sheetHash !== run.fill.sheetHash)) throw new Error('빈 컷 처리 기록이 다릅니다.')
    const drew = new Set(record?.drawn ?? take)
    const numbers = (ids: string[]) => frozen.cuts.flatMap(({ cutId }, i) => ids.includes(cutId) ? [i + 1] : [])
    skipped.changed = numbers(left)
    skipped.empty = numbers(take.filter((id) => !drew.has(id)))
    const hand = run.rebase && current ? await handEditedCuts(stage, current, current.document.frames.map(({ id }) => id)) : []
    const start = current?.document ?? document
    const next = run.fill ? structuredClone(start) : draftForPlan(start, settings.aiPlan.cuts, settings.request.name, settings.request.loop, current ? 'draft' : 'plan')
    const layer = next.layers.find((item) => item.kind === 'pixel' && item.visible)
    if (!layer || layer.kind !== 'pixel') throw new Error('그림을 넣을 보이는 픽셀 레이어가 없습니다.')
    const clear = (id: string): void => { for (const item of next.layers) if (item.kind === 'pixel' && item.visible) delete item.cels[id] }
    // A first drawing keeps no cut drawn from a plan that changed meanwhile.
    if (!current) left.forEach(clear)
    for (const id of take) {
      if (!drew.has(id)) continue
      clear(id)
      const cel = document.layers.flatMap((item) => item.kind === 'pixel' && item.visible && item.cels[id] ? [item.cels[id]] : [])[0]
      if (cel) layer.cels[id] = structuredClone(cel)
    }
    // A rebase starts the drawn record over but for the painted cuts kept: the others of the old 기준 그림 wait on
    // 「다시 그리기」. A painted cut drawn again (「손질한 컷도」) is no longer kept as painted.
    const taken = take.filter((id) => drew.has(id) && celKey(next, id))
    const handKept = run.rebase ? hand.filter((id) => !taken.includes(id)) : (settings.aiPlan.handKept ?? []).filter((id) => !taken.includes(id))
    const earlier = run.rebase ? Object.fromEntries(Object.entries(settings.aiPlan.drawn ?? {}).filter(([id]) => handKept.includes(id))) : settings.aiPlan.drawn
    const { handKept: _old, fillRunId: previousFill, hands: earlierHands = {}, ...plan } = settings.aiPlan
    const hands = Object.fromEntries([
      ...Object.entries(earlierHands).filter(([id]) => !taken.includes(id) && (!run.rebase || handKept.includes(id))),
      ...Object.entries(record?.hands ?? {}).filter(([id]) => taken.includes(id))
    ])
    const retryFit = take.some(id => record?.fits?.[id] && !drew.has(id) && !celKey(next, id))
    const fillRunId = retryFit ? runId : previousFill
    const nextSettings: MotionSettings = { ...settings, aiPlan: {
      ...plan, drawn: drawnKeys({ ...plan, drawn: earlier }, settings.request.loop, taken),
      ...(Object.keys(hands).length > 0 && { hands }),
      ...(handKept.length > 0 && { handKept }),
      ...(!run.fill && !run.rebase && fillRunId && { fillRunId })
    } }
    if (current && run.rebase) {
      await checkKeptCuts(asset, current.document, document, next.frames.map(({ id }) => id).filter((id) => !taken.includes(id)))
      next.width = document.width
      next.height = document.height
      next.palette = [...new Set([...document.palette, ...current.document.palette])]
    }
    if (run.fill && current && hashJson(floorReferences(prepared.settings, current, previousChecks)) !== run.fill.floorKey) {
      throw new Error('받은 컷의 발 위치가 바뀌었을 수 있습니다. 빈 컷을 다시 채워 주세요.')
    }
    const saved = { ...previousChecks }
    for (const id of take) if (record?.checks[id]) saved[id] = record.checks[id]
    const used = run.rebase ? prepared.inputs[0] : current?.origin?.inputs[0] ?? prepared.inputs[0]
    const notes = await plannedNotes(asset, settings, next, used, saved, rules)
    for (const cutId of held) {
      const text = '이웃 컷이 바뀌어 보정 보류 · 이 컷은 받지 않았습니다. 다시 그려 주세요.'
      if (!notes[cutId].items.some(item => item.text === text)) notes[cutId].items.push({ cutId, level: 'note', text })
    }
    if (run.fill) {
      for (const id of taken) saved[id] = notes[id]
    }
    const linked = [
      { name: 'motion.json', after: nextSettings as unknown as JsonValue },
      { name: 'plan-checks.json', after: (run.fill ? saved : notes) as unknown as JsonValue }
    ]
    if (!run.fill && record?.scale && (taken.length || retryFit)) linked.push({ name: 'plan-scale.json', after: record.scale })
    await writeJsonAtomic(producerPath(stage, runId), { tool: drawnTool(prepared.worker), kind: 'draw', taken, frameIds: next.frames.map(({ id }) => id), poses: settings.aiPlan.cuts.map(({ poseText }) => poseText) })
    const origin = { inputs: prepared.inputs, startedFrom: prepared.inputs[0], runId }
    if (!current) {
      // The first drawing creates the draft. There is no earlier draft history to append to.
      await stage.withLock(async () => {
        const files = await Promise.all(linked.map(async ({ name, after }) => {
          const path = join(stage.dir, name)
          return { path, after, before: await exists(path) ? await readJson(path) : undefined }
        }))
        try {
          for (const file of files) await writeJsonAtomic(file.path, file.after)
          await stage.replaceDraftInLock(next, `run:${runId}`, origin, null, guard)
        } catch (error) {
          for (const file of files) {
            if (file.before === undefined) await rm(file.path, { force: true })
            else await writeJsonAtomic(file.path, file.before)
          }
          throw error
        }
      })
    } else {
      await stage.saveEdit({
        author: `run:${runId}`, reason: '계획한 컷 그리기', baseHash: documentHash(current.document),
        guard, ...(run.rebase && { origin }), linked,
        // Undo and redo take the stage lock, not the graph lock. A linked-only edit leaves the document hash unchanged.
        prepare: async (locked) => {
          if (!equal(locked.history, current.history) || !equal(locked.origin, current.origin) ||
              !equal(await readMotion(stage), settings) || !equal(await readPlanChecks(stage), previousChecks) ||
              (run.fill && !run.fill.resize && !equal(await readJson(scalePath(stage)), run.previousScale))) {
            throw new Error('받기 직전에 계획이나 작업본이 바뀌었습니다. 다시 확인해 주세요.')
          }
          return documentHash(next) === documentHash(current.document) ? [] : changesBetween(current.document, next)
        }
      })
    }
  })
  return skipped
}

function changesBetween(before: PixelDocument, after: PixelDocument) {
  const changes: { type: 'value'; path: (string | number)[]; before: JsonValue; after: JsonValue }[] = []
  const value = (path: (string | number)[], a: unknown, b: unknown): void => {
    if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ type: 'value', path, before: a as JsonValue, after: b as JsonValue })
  }
  value(['width'], before.width, after.width)
  value(['height'], before.height, after.height)
  value(['palette'], before.palette, after.palette)
  value(['frames'], before.frames, after.frames)
  value(['tags'], before.tags, after.tags)
  before.layers.forEach((layer, i) => {
    const other = after.layers[i]
    if (layer.kind === 'pixel' && other?.kind === 'pixel') value(['layers', i, 'cels'], layer.cels, other.cels)
  })
  return changes
}

/**
 * 「다시 검사」 and after 받기: each cut's own picture checks (height and footing against the 기준, colors off the
 * palette, missing), written per cel so a cut painted later is checked again.
 */
export async function recordPlannedNotes(asset: AssetHandle, stage: StageStore<PixelDocument>, rules: Pick<PlanRules, 'heightTolerance' | 'footTolerance'>): Promise<void> {
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    if (!settings.aiPlan || !(await stage.hasDraft())) return
    const draft = await stage.readDraft()
    const used = draft.origin?.inputs[0] ?? settings.source
    const notes = await plannedNotes(asset, settings, draft.document, used, await readPlanChecks(stage), rules)
    await writeJsonAtomic(planChecksPath(stage), notes as unknown as JsonValue)
  })
}

async function plannedNotes(asset: AssetHandle, settings: MotionSettings, document: PixelDocument, used: MotionSettings['source'],
  saved: PlanCheckFile, rules: Pick<PlanRules, 'heightTolerance' | 'footTolerance'>): Promise<PlanCheckFile> {
  const source = (await readPinned(asset, used)).document
  const base = await motionReferenceImage(asset, source, settings.dir)
  const ground = await planGround(asset, source, base, settings.dir, settings.aiPlan?.pose)
  const notes: PlanCheckFile = {}
  for (const cut of settings.aiPlan!.cuts) {
    const image = await renderFrame(document, { blobs: asset.blobs }, cut.cutId, PREVIEW_KINDS)
    const key = celKey(document, cut.cutId)
    const same = saved[cut.cutId]?.image === key
    // The cut's foot row as the shared step found it, while the cut is still that picture.
    const { footY, feet, pulled, unfit } = same ? saved[cut.cutId] : {}
    const own = cutPictureChecks(image, cut, document.palette, base, ground, rules, footY, !settings.aiPlan?.pose).filter(({ level }) => level === 'note')
    const earlier = currentPlanItems(saved[cut.cutId], cut.cutId, key).filter((item) => !own.some((o) => o.text === item.text))
    notes[cut.cutId] = { image: key, items: [...earlier.filter((item) => !isAppNote(item.text)), ...own], ...(footY !== undefined && { footY, feet }), ...(pulled && { pulled }), ...(unfit && { unfit }) }
  }
  return notes
}

const isAppNote = (text: string): boolean => /^(키 \d+칸|발 접점 \d+칸|뜬 컷인데|발을 찾지 못함)/.test(text)
