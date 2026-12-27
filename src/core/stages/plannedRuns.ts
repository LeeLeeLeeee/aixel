import { initialPoseBase, preserveCharacterComposition } from '../../shared/initialPose'
/**
 * The runs of a motion whose poses are set: 「그림 만들기」 (the first `stage` run) and 「다시 그리기」 (`redo` cuts) paint the
 * cuts sent cell by cell on the grid (W166).
 * A result is taken only for cuts whose plan picture side and picture are still as they were when it was asked; the
 * latest times are kept (a time change never waits on a drawing).
 */
import type { SkippedCuts } from '../../shared/motionPlan'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import type { PictureFeature } from '../../shared/picturePixels'
import { planKeys, planProblems, POSE_FIRST, type AiPlanCut, type PlanPose, type PlanCheck } from '../../shared/motionPlan'
import type { RunStartRequest } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { isGameMotionName } from '../../shared/gameMotionNames'
import { opaqueBox } from '../../shared/mannequinHandles'
import { cameraFor } from '../../shared/mannequinModel'
import type { MotionDoc } from '../../shared/mannequinMotion'
import { templateById } from '../../shared/motionTemplates'
import type { JsonValue } from '../../shared/json'
import type { PixelDocument } from '../methods/pixel/document'
import { refuseWholeCuts } from '../methods/pixel/layerChanges'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { shortBody } from '../../shared/placeOnPicture'
import { decodePng, encodePng, pixelAt, type Rgba } from '../png'
import { documentHash, StageStore, type DraftFile } from '../stage'
import { pinnedMotionFeatures } from './designRedraw'
import {
  drawnTool, motionReference, motionReferenceImage, producerPath, readMotion, sameSource, type MotionSettings
} from './motions'
import {
  celKey, currentPlanItems, cutPictureChecks, draftForPlan, drawnKeys, heldArmLine, paintedBox, planChecksPath, planGround, planNeighbours,
  readPlanChecks, readPlanRules, handEditedCuts, sheetLayout, type PlanCheckFile, type PlanRules
} from './plannedMotion'
import { DIRECTION_WORDS } from '../../shared/rig'
import { isGait, isSideView } from './poseMotion'
import { cutAreas, directPoseZoom, drawingHead, drawPoses, headTilt, limbDepthPairs, poseFrames, poseSheet, sheetZoom, type CutArea, type HiddenFar } from './poseSheet'
import { fill, readWords } from './drawCode'
import { AREA_SPARE, directRequest, feetRow, fileNames, measureDirect, motionExamples, placeDirect, readDirectHands, rotatedHead, wrongLines, type DirectCut, type DirectJob } from './directDraw'
import { runRecordPath, type RunRecord } from './planRecord'
import { grown, roomOf, widened } from './planCanvas'
import { referenceHead } from './referenceHead'
import { correctLimbDepth, limbDepthFailed, limbDepthNote } from './directPartLayers'
import { keepDrawnLayers } from './cutLayers'
import { referenceLimbMaterials, referenceParts } from './directPartReferences'
import { referenceWeapon, weaponArea, weaponGuides, weaponLines } from './directWeapon'
import { drawnHeldArm } from './heldArm'
import { jointNotes, limbModels, readVerdicts, type LookAt } from './jointCheck'
import { graphLock, readPinned, versionRef } from './state'

/**
 * What a planned drawing run sends. `rebase`: 「새 기준으로 만들기」 — the cuts drawn again from the new 기준 그림, the
 * draft started over on it (a cut a person painted is kept as it is unless 「손질한 컷도」 was asked).
 */
export interface PlannedRun {
  send: string[]
  features?: PictureFeature[]
  rebase?: true
  headSource?: Awaited<ReturnType<typeof referenceHead>>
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

async function checkKeptCuts(asset: AssetHandle, draft: PixelDocument, size: { width: number; height: number }, kept: string[]): Promise<void> {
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
  if (!plan?.pose) throw new Error(POSE_FIRST)
  const rules = readPlanRules(prepared.resourceRoot)
  const problems = planProblems(plan.cuts, rules)
  if (problems.length) {
    const where = (id: string | null) => id ? `${plan.cuts.findIndex(({ cutId }) => cutId === id) + 1}번 컷 · ` : ''
    throw new Error(`계획을 고친 뒤 그림을 만듭니다: ${problems.map((p) => `${where(p.cutId)}${p.text}`).join(' / ')}`)
  }
  const { asset, settings: { dir }, inputs: [source] } = prepared
  const room = roomOf(settings)
  const { document } = await readPinned(asset, source)
  const [features, headSource] = await Promise.all([
    pinnedMotionFeatures(asset, prepared.inputs),
    referenceHead(asset, source, grown(document, room), dir, room)
  ])
  if (task.kind === 'stage') {
    const all = plan.cuts.map(({ cutId }) => cutId)
    if (!draft) return { send: all, features, headSource }
    if (!draft.origin?.inputs[0] || sameSource(draft.origin.inputs[0], settings.source)) throw new Error('이미 그린 동작입니다. 바뀐 컷은 「다시 그리기」로 보냅니다.')
    // The draft was drawn on an older 기준 그림 and the new one was picked (「새 기준 고르기」): one new sheet. A cut a
    // person painted is painted over only when they asked (「손질한 컷도」); else it stays as it is.
    const hand = task.overwriteHand ? [] : await handEditedCuts(stage, draft, all)
    const send = all.filter((id) => !hand.includes(id))
    if (!send.length) throw new Error('모든 컷을 손질했습니다. 「손질한 컷도」를 켜야 새 기준으로 다시 그립니다.')
    refuseWholeCuts(draft.document, send)
    if (hand.length) await checkKeptCuts(prepared.asset, draft.document, grown((await readPinned(prepared.asset, settings.source)).document, room), hand)
    return { send, features, rebase: true, headSource }
  }
  if (task.kind !== 'redo' || task.redo.kind !== 'cuts' || !draft) throw new Error('다시 그릴 컷을 골라 주세요.')
  const { frameIds } = task.redo
  if (!frameIds.length || new Set(frameIds).size !== frameIds.length || frameIds.some((id) => !plan.cuts.some(({ cutId }) => cutId === id))) {
    throw new Error('다시 그릴 컷을 계획에서 골라 주세요.')
  }
  // Before 「손질한 컷도」: turning that on would not let these through.
  refuseWholeCuts(draft.document, frameIds)
  if (!task.redo.overwriteHand) {
    const hand = await handEditedCuts(stage, draft, frameIds)
    if (hand.length) throw new Error(`손질한 컷 ${hand.map((id) => `${plan.cuts.findIndex(({ cutId }) => cutId === id) + 1}번`).join(', ')}이 들어 있습니다. 「손질한 컷도」를 켜야 덮어씁니다.`)
  }
  // The stored cuts follow the plan even when the person selects them in reverse order.
  return { send: plan.cuts.map(({ cutId }) => cutId).filter((id) => frameIds.includes(id)), features, headSource }
}

/** The 기준 그림 on the motion's canvas. `own`: on its own canvas, where its parts and features are told. */
async function baseImage(prepared: PlannedPrepared): Promise<{ document: PixelDocument; image: Rgba; png: Buffer; own: Rgba }> {
  const document = (await readPinned(prepared.asset, prepared.inputs[0])).document
  const own = await motionReferenceImage(prepared.asset, document, prepared.settings.dir)
  const image = widened(own, roomOf(prepared.settings))
  return { document: { ...document, width: image.width, height: image.height }, image, png: encodePng(image), own }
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
  return directCli(prepared, plan.pose!, folder, base.image, { targets, neighbours, reason: redo?.reason.trim() ?? '' })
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

/**
 * W166: a motion that hardly moves (대기) is painted over one picture, or the whole body would tremble: the 기준 그림,
 * or for one drawn in a T자 or the like the motion's first cut (null: not drawn yet).
 */
async function stillPicture({ settings, asset, aiDraft }: PlannedPrepared, base: Rgba, doc: MotionDoc, send: string[]): Promise<DirectJob['still']> {
  const names = [settings.of ?? settings.request.name, doc.from && templateById(doc.from.template)?.name]
  if (doc.cuts.length < 2 || !names.some((name) => name && isGameMotionName(name, 'idle'))) return undefined
  const { initialPose } = asset.meta
  if (!initialPose || initialPoseBase(initialPose) === 'down') return { picture: base }
  const [{ id }] = doc.cuts
  const drawn = !send.includes(id) && aiDraft?.from === 'document' && !!celKey(aiDraft.document, id)
  return { picture: drawn ? await renderFrame(aiDraft.document, { blobs: asset.blobs }, id, PREVIEW_KINDS) : null }
}

/** What the request says of a pose motion's view, its cuts and its steps. `words`: `motion-direct.md`. */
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
  const { send, headSource } = prepared.planned!
  const { size: _size, ...drawnPose } = pose
  const posed = await poseFrames(asset, drawnPose, await drawnHeldArm(asset, settings.dir))
  const { doc, frames } = posed
  const cuts = settings.aiPlan!.cuts.filter(({ cutId }) => send.includes(cutId))
  // A small model's limbs are a cell or two wide: at the game's size its outline hides which one is near.
  const poseZoom = directPoseZoom(base)
  const hidden: HiddenFar[] = []
  const { pose: headPose, reference } = drawingHead(drawnPose, frames[0], base, headSource ??
    await referenceHead(asset, prepared.inputs[0], base, settings.dir, roomOf(settings)))
  const still = await stillPicture(prepared, base, doc, send)
  const parts = still ? [] : await referenceParts(asset, prepared.inputs[0], base, drawnPose.fit, frames[0].model, settings.dir, roomOf(settings))
  const [{ areas, head }, poses] = await Promise.all([
    cutAreas(drawnPose, frames, base, AREA_SPARE, doc.loop, reference?.box, headPose.drawHeadSize),
    drawPoses(drawnPose, frames, base, poseZoom, undefined, hidden)
  ])
  const document = (await readPinned(asset, prepared.inputs[0])).document
  const shadeRamps = document.ramps?.map(({ colors }) => colors)
  const limbReferences = referenceLimbMaterials(drawnPose, parts, document.palette, shadeRamps)
  const weaponSource = await referenceWeapon(asset, prepared.inputs[0], parts, settings.dir, roomOf(settings))
  const weapons = weaponGuides(drawnPose, frames, base, weaponSource, doc)
  weaponLines(poses, weapons, poseZoom)
  const headReference = head && !still ? rotatedHead(base, head, 0, reference?.mask).image : undefined
  // Its cuts are where the still picture is, not where the 모형 breathes to.
  const box = still?.picture && opaqueBox(still.picture)
  const areaOf = (area: CutArea): CutArea => {
    if (!still) return area
    const { limit } = area
    return { ...area, headTop: null, ...(box && { aim: box, limit: {
      left: Math.min(limit.left, box.left), top: Math.min(limit.top, box.top), right: Math.max(limit.right, box.right), bottom: Math.max(limit.bottom, box.bottom)
    } }) }
  }
  const joints = still ? null : limbModels(drawnPose, frames, base)
  const job: DirectJob = { base, palette: document.palette, limbReferences, parts, headReference, weaponReference: weapons.length ? weaponSource?.image : undefined, head, poseZoom, ...(still && { still }), cuts: cuts.map(({ cutId }, i) => {
    const at = doc.cuts.findIndex(({ id }) => id === cutId)
    if (at < 0) throw new Error('자세에 없는 컷이 있습니다. 자세 화면에서 다시 확정해 주세요.')
    const tilt = headTilt(pose, frames[at].model) * (pose.mirror ? -1 : 1)
    const headGuide = head && Math.abs(tilt) >= Math.PI / 4 && !still ? rotatedHead(base, head, tilt, reference?.mask) : undefined
    const weapon = weapons[at]
    return { cutId, number: i + 1, area: weaponArea(areaOf(areas[at]), weapon, base), weapon, pose: poses[at],
      ...(!still && { hidden: hidden[at], depthPairs: limbDepthPairs(drawnPose.fit, frames[at].model) }), ...(joints && { joints: joints[at] }), headGuide }
  }) }
  // The rows of the feet on the picture, when its legs are too short to tell apart by where they stand.
  const shortFeet = isGait(doc.loop, frames.map(({ support }) => support)) ? shortBody(pose.fit, base)?.feet ?? 0 : 0
  return { job, cuts, posed, drawnPose, shortFeet }
}

/** W166: the run folder and the words of a motion drawn cell by cell on the game's grid. */
async function directCli(prepared: PlannedPrepared, pose: PlanPose, folder: string, base: Rgba,
  { targets, neighbours, reason }: { targets: string[]; neighbours: string[]; reason: string }): Promise<PlannedCli> {
  const { settings, resourceRoot, asset } = prepared
  const { job, cuts, posed, shortFeet } = await directJob(prepared, pose, base)
  const { other, direction } = await motionExamples(asset, prepared.stage.stageId, settings)
  if (direction) await writeFile(join(folder, 'first-direction.png'), direction.picture)
  if (other) await writeFile(join(folder, 'other.png'), other.picture)
  const words = await readWords(resourceRoot, 'motion-direct.md')
  const { kind, ...told } = poseWords(prepared, pose, words, cuts, posed)
  const { features } = prepared.planned!
  return directRequest(prepared, folder, job, words, {
    ...told, name: (settings.dir && settings.of) || settings.request.name, floor: String(pose.floor),
    motion: job.still ? fill(words['대기 움직임'], { still: words[job.still.picture ? '대기 그림' : '대기 첫 컷'], feet: String(feetRow(base)) }) : words[`${kind} 움직임`],
    poseGiven: words['인형'], poseRule: words['인형 따르기'],
    given: [
      direction ? fill(words['첫 방향'], { direction: direction.dir ? DIRECTION_WORDS[direction.dir] : '기준 방향' }) : '',
      other ? fill(words['다른 동작'], { other: other.name }) : '',
      targets.length ? fill(words['지금 컷'], { targets: fileNames(targets) }) : '',
      neighbours.length ? fill(words['이웃 컷'], { neighbours: fileNames(neighbours) }) : ''
    ]
  }, [
    features?.length ? `이 캐릭터의 특징(옷차림 목록에 넣습니다): ${features.map(({ name, note }) => note ? `${name}(${note})` : name).join(', ')}` : '',
    shortFeet ? '다리가 짧습니다. 먼 쪽 발을 한 단계 어둡게 그리세요. 디디는 발이 바뀔 때 앞뒤 어느 발이 가까운지 색으로도 보여 주세요.' : '',
    memoLine(settings),
    preserveCharacterComposition(asset.meta.composition),
    await heldArmLine(asset) ?? '',
    reason ? `고칠 점: ${reason}` : ''
  ])
}

/** The 모형's arms and legs in every cut of the motion, by cut; null when there is nothing to hold a drawing against. */
export async function motionLimbs(asset: AssetHandle, { aiPlan, dir }: MotionSettings, canvas: { width: number; height: number }) {
  if (!aiPlan?.pose) return null
  const { size: _size, ...pose } = aiPlan.pose
  const { doc, frames } = await poseFrames(asset, pose, await drawnHeldArm(asset, dir))
  const models = limbModels(pose, frames, canvas)
  return models && { scale: pose.fit.scale, cuts: new Map(doc.cuts.map(({ id }, i) => [id, models[i]])) }
}

/** Cuts whose joints are read at the same time. */
const READERS = 6

// Compare opposite steps in the original cycle. A partial redraw can renumber the returned cuts.
function checkStepFeet(plan: AiPlanCut[], cuts: DirectCut[], rows: number): void {
  const half = plan.length / 2
  if (!plan[0]?.supportFoot || !plan[half]?.supportFoot || plan[0].supportFoot === plan[half].supportFoot) return
  const first = cuts.find(({ cutId }) => cutId === plan[0].cutId)
  const other = cuts.find(({ cutId }) => cutId === plan[half].cutId)
  if (!first?.png || !first.box || !other?.png || !other.box) return
  const a = decodePng(first.png), b = decodePng(other.png)
  const bottom = Math.max(first.box.bottom, other.box.bottom)
  let visible = 0, changed = 0
  for (let y = Math.max(0, bottom - rows + 1); y <= bottom; y++) for (let x = 0; x < a.width; x++) {
    const one = pixelAt(a, x, y), two = pixelAt(b, x, y)
    if (!one && !two) continue
    visible++
    if (one !== two) changed++
  }
  if (changed > visible * 0.1) return
  const note = `1컷과 ${half + 1}컷의 발이 거의 같습니다. 먼 쪽 발을 한 단계 어둡게 그리면 디디는 발을 구별하기 쉽습니다`
  first.notes.push(note)
  other.notes.push(note)
}

/** The cuts as the AI left them, measured again and put on the run's document. */
export async function completePlannedCli(prepared: PlannedPrepared, folder: string, guard: () => void, runId: string | undefined, live?: PlannedLive): Promise<PixelDocument> {
  if (prepared.aiDraft?.from !== 'document') throw new Error('그림을 넣을 동작 작업본을 찾을 수 없습니다.')
  live?.progress?.('그린 컷을 재는 중')
  const pose = prepared.settings.aiPlan!.pose!
  const { image } = await baseImage(prepared)
  const { job, drawnPose, shortFeet, posed: { doc, frames } } = await directJob(prepared, pose, image)
  guard()
  const depth = await correctLimbDepth(folder, job)
  await keepDrawnLayers(prepared.asset, prepared.stage, folder, job)
  const cuts = await measureDirect(folder, job, { path: prepared.pythonPath, root: prepared.resourceRoot })
  if (shortFeet) checkStepFeet(prepared.settings.aiPlan!.cuts, cuts, shortFeet)
  for (const issue of depth) {
    const cut = cuts.find(({ number }) => number === issue.number)
    if (!cut) continue
    const messages = limbDepthFailed(issue) ? (cut.failures ??= []) : cut.notes
    messages.push(limbDepthNote(issue))
  }
  if (cuts.every(({ png }) => !png)) throw new Error(`그린 컷이 없습니다. ${wrongLines(cuts)}`)
  const hands = await readDirectHands(folder, job)
  guard()
  const { document, checks, drawn } = await placeDirect(prepared.asset, prepared.aiDraft.document, cuts)
  const { look } = live ?? {}
  if (look) {
    live?.progress?.('그린 컷의 관절을 확인하는 중')
    for (let i = 0; i < cuts.length; i += READERS) {
      await Promise.all(cuts.slice(i, i + READERS).map(async ({ cutId, number, png, notes }) => {
        const models = job.cuts.find((cut) => cut.cutId === cutId)?.joints
        if (!png || !models) return
        const items = jointNotes(cutId, await readVerdicts(prepared, join(folder, 'joints', String(number)), png, models, drawnPose.fit.scale, look))
        checks[cutId].items.push(...items)
        notes.push(...items.filter(({ joints }) => joints).map(({ text }) => text))
      }))
      guard()
    }
  }
  if (runId) await writeJsonAtomic(runRecordPath(prepared.stage, runId), {
    checks, drawn, hands: Object.fromEntries(Object.entries(hands).filter(([id]) => drawn.includes(id)))
  } satisfies RunRecord as unknown as JsonValue)
  const layout = sheetLayout(cuts.length, true)
  const poses = await drawPoses(drawnPose, frames, image, sheetZoom(image, layout))
  await writeFile(join(folder, 'reference-02.png'), encodePng(poseSheet(cuts.map(({ cutId }) => poses[doc.cuts.findIndex(({ id }) => id === cutId)]), layout.columns)))
  await writeJsonAtomic(join(folder, POSE_SHEET), {
    ...layout, cutIds: cuts.map(({ cutId }) => cutId), notes: Object.fromEntries(cuts.map(({ cutId, wrong, notes, failures = [] }) => [cutId, [...wrong, ...notes, ...failures]]))
  } satisfies PoseSheetRecord)
  return document
}

export interface PlannedLive { signal?: AbortSignal; progress?: (text: string) => void; look?: LookAt }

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
    if (!equal(roomOf(settings), roomOf(prepared.settings))) throw new Error('실행 중에 캔버스 크기가 바뀌었습니다. 다시 그려 주세요.')
    const nowKeys = planKeys(settings.aiPlan.cuts, settings.request.loop)
    const thenKeys = planKeys(frozen.cuts, prepared.settings.request.loop)
    const current = await stage.hasDraft() ? await stage.readDraft() : null
    if (!!current !== !!prepared.draft) throw new Error('실행 중에 작업본이 바뀌었습니다. 다시 그려 주세요.')
    const take = run.send.filter((id) => nowKeys[id] && nowKeys[id] === thenKeys[id] && celKey(current?.document, id) === celKey(prepared.draft?.document, id))
    if (!take.length) throw new Error('보낸 뒤 계획이나 그림이 바뀌어 받을 컷이 없습니다. 바뀐 컷을 다시 그려 주세요.')
    const previousChecks = await readPlanChecks(stage)
    const rules = readPlanRules(prepared.resourceRoot)
    const left = run.send.filter(id => !take.includes(id))
    const record = await exists(runRecordPath(stage, runId)) ? await readJson(runRecordPath(stage, runId)) as RunRecord : null
    const drew = new Set(record?.drawn ?? take)
    const numbers = (ids: string[]) => frozen.cuts.flatMap(({ cutId }, i) => ids.includes(cutId) ? [i + 1] : [])
    skipped.changed = numbers(left)
    skipped.empty = numbers(take.filter((id) => !drew.has(id)))
    const hand = run.rebase && current ? await handEditedCuts(stage, current, current.document.frames.map(({ id }) => id)) : []
    const start = current?.document ?? document
    const next = draftForPlan(start, settings.aiPlan.cuts, settings.request.name, settings.request.loop, current ? 'draft' : 'plan')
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
    const { handKept: _old, hands: earlierHands = {}, ...plan } = settings.aiPlan
    const hands = Object.fromEntries([
      ...Object.entries(earlierHands).filter(([id]) => !taken.includes(id) && (!run.rebase || handKept.includes(id))),
      ...Object.entries(record?.hands ?? {}).filter(([id]) => taken.includes(id))
    ])
    const nextSettings: MotionSettings = { ...settings, aiPlan: {
      ...plan, drawn: drawnKeys({ ...plan, drawn: earlier }, settings.request.loop, taken),
      ...(Object.keys(hands).length > 0 && { hands }),
      ...(handKept.length > 0 && { handKept }),
    } }
    if (current && run.rebase) {
      await checkKeptCuts(asset, current.document, document, next.frames.map(({ id }) => id).filter((id) => !taken.includes(id)))
      next.width = document.width
      next.height = document.height
      next.palette = [...new Set([...document.palette, ...current.document.palette])]
    }
    const saved = { ...previousChecks }
    for (const id of take) if (record?.checks[id]) saved[id] = record.checks[id]
    const used = run.rebase ? prepared.inputs[0] : current?.origin?.inputs[0] ?? prepared.inputs[0]
    const notes = await plannedNotes(asset, settings, next, used, saved, rules)
    const linked = [
      { name: 'motion.json', after: nextSettings as unknown as JsonValue },
      { name: 'plan-checks.json', after: notes as unknown as JsonValue }
    ]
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
              !equal(await readMotion(stage), settings) || !equal(await readPlanChecks(stage), previousChecks)) {
            throw new Error('받기 직전에 계획이나 작업본이 바뀌었습니다. 다시 확인해 주세요.')
          }
          return documentHash(next) === documentHash(current.document) ? [] : changesBetween(current.document, next)
        }
      })
    }
  })
  return skipped
}

export function changesBetween(before: PixelDocument, after: PixelDocument) {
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
 * palette, missing), written per cel so a cut painted later is checked again. `found`: what a run made of the cuts' new pictures.
 */
export async function recordPlannedNotes(asset: AssetHandle, stage: StageStore<PixelDocument>, rules: Pick<PlanRules, 'heightTolerance' | 'footTolerance'>,
  found: readonly PlanCheck[] = []): Promise<void> {
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    if (!settings.aiPlan || !(await stage.hasDraft())) return
    const draft = await stage.readDraft()
    const used = draft.origin?.inputs[0] ?? settings.source
    const notes = await plannedNotes(asset, settings, draft.document, used, await readPlanChecks(stage), rules)
    for (const item of found) notes[item.cutId]?.items.push(item)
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
