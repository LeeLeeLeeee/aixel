import { preserveCharacterComposition } from '../../shared/initialPose'
import { drawingLimit } from '../ai/drawingLimit'
import type { SkippedCuts } from '../../shared/motionPlan'
import { assetBodyTemplate, motionBodyNames } from '../../shared/bodyWords'
import type { PartNames } from '../../shared/partNames'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { MOTION_REVIEW_KINDS, type MotionKind, type MotionMeasurement, type MotionPose, type MotionReviewIssue, type RigMotionIssue } from '../../shared/motions'
import type { RigMotionPlan, RigPose } from '../../shared/rig'
import { frontHeldArm } from '../../shared/heldArm'
import { AGY_NO_MOTION, PoseRefusedError, type RunStartRequest, type RunTask } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import type { BlobStore } from '../blobs'
import { applyValueChange, isValueChange, type EditChange } from '../edits'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { sheetColumns as columnsFor, writeDrawSheet } from '../kinds/draw'
import { pixelMethod } from '../methods/pixel'
import type { PixelDocument } from '../methods/pixel/document'
import { changedCuts, newCutId, restoreCut } from '../methods/pixel/frameChanges'
import { findRigLayer } from '../methods/pixel/rigChanges'
import { rigScope, scopeProblem } from '../methods/pixel/rigScope'
import type { JsonValue } from '../json'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, decodePng, encodePng, paste } from '../png'
import { documentHash, type DraftFile, type StageStore } from '../stage'
import {
  drawnTool, motionContext, motionReference, motionSourceKind, motionGeneration, motionProducer, motionReferenceImage, motionSourceLabel, producerPath, readMotion,
  poseNotePath, poseOverridesPath, poseReviewPath, readPoseOverrides, recordMotionReview, recordRigMotionChecks, retryPath, sameSource, validatePlan,
  type MotionSettings, type MotionTool, type PoseRejection
} from './motions'
import type { PoseReview } from '../../shared/motions'
import { agyDrawSteps } from './agyDraw'
import { pixelDocument, pngUrl } from './pictures'
import { acceptShortDraw, drawableGroups, prepareShortDraw } from './shortShapes'
import { buildRigMotion, MODEL_MOTION_NOTICES, planRigMotion, rigMotionSkip } from './rigMotion'
import { validatePainted, type PixelStageResult, type PixelStageOptions, type PrepareStageOptions } from './runs'
import { graphLock, readPinned, versionRef, type SkippedCheck } from './state'
import { heldArmOf } from './heldArm'
import { pythonToolsError } from '../pythonTools'
import { templateMade } from './modelMotion'
import { carryHandPaint, handPaint, pendingHand, writeHandCarry } from './handCarry'
import {
  acceptDrawnRun, cutKinds, drawnJob, drawnPath, drawnPrompt, drawnReferences, isDrawn, missingCuts, newDrawnDraft, prepareDrawnRun, readDrawn,
  readDrawnResult, writeDrawnFiles, type DrawnRun
} from './drawnCuts'
import { checkMotionCuts } from './motionCheck'
import { polishPlan, shadeMotionCut } from './motionPolishPlan'
import { runMotionPolish, type PolishOptions, type PolishPlan } from './motionPolish'
import { measurePolish, outdatedCuts, polishProducers, readPolish, recordPolish, savePolish, type PolishState } from './motionPolishState'
import { wideOf, widened } from './planCanvas'
import { writeOutfits } from './directDraw'
import { drawsWithCode } from './drawCode'
import { handEditedCuts, isPlanned, readPlanRules } from './plannedMotion'
import { acceptPlannedRun, completePlannedCli, preparePlannedCli, preparePlannedDraw, recordPlannedNotes, type PlannedCli, type PlannedLive, type PlannedRun, type RunPicturePixels } from './plannedRuns'

interface MotionRunSnapshot {
  polishReview?: boolean
  polish?: PolishPlan
  motion: true
  settings: MotionSettings
  target: RunStartRequest['target']
  task: RunTask
  worker: RunStartRequest['worker']
  draft: DraftFile<PixelDocument> | null
  inputs: MotionSettings['source'][]
  latestAtStart?: MotionSettings['source']
  generationKind?: MotionKind
  selectedRows?: (MotionPose & { number: number })[]
  /** W56a 「poseNote」: the cuts as planned, for the pose sheet only (the run changes no draft). */
  sheetDocument?: PixelDocument
  aiDraft: { from: 'draft' } | { from: 'document'; document: PixelDocument; inputs: MotionSettings['source'][] } | null
  /** W71: a drawn motion's 「컷 그리기」 (or its 「고른 컷만 다시 요청」): the cuts sent and what they were when sent. */
  drawn?: DrawnRun
  /** W99 k4: an AI-planned motion's 「그림 만들기」 or 「다시 그리기」: the cuts sent (the plan is frozen in `settings`). */
  planned?: PlannedRun
  prompt: string
  resourceRoot: string
  pythonPath: string
}

export interface PreparedMotionRun extends MotionRunSnapshot {
  asset: AssetHandle
  stage: StageStore<PixelDocument>
}

const runProcess = promisify(execFile)
const cutIds = (task: RunTask): string[] => task.kind === 'redo' && task.redo.kind === 'cuts' ? task.redo.frameIds : []
/** M10e: the parts whose 「새로 그릴 모양」 a drawing run paints, or null for other runs. */
const shortParts = (task: RunTask): string[] | null => task.kind === 'stage' && task.rig?.job === 'draw-short' ? task.rig.parts : null
const workerTool = (worker: RunStartRequest['worker']): MotionTool | null =>
  worker.type === 'cli' && (worker.choice.tool === 'claude' || worker.choice.tool === 'codex') ? worker.choice.tool : null

export function serializeMotionRun({ asset: _asset, stage: _stage, ...snapshot }: PreparedMotionRun): MotionRunSnapshot {
  return snapshot
}

export async function restoreMotionRun(snapshot: MotionRunSnapshot): Promise<PreparedMotionRun> {
  return { ...snapshot, ...await motionContext(snapshot.target) }
}

async function protectHumanCuts(stage: StageStore<PixelDocument>, asset: AssetHandle, draft: DraftFile<PixelDocument>, selected: string[]) {
  let after = draft.document
  for (const id of [...draft.history.done].reverse()) {
    const edit = await stage.readEdit(id)
    let before = after
    for (const change of [...edit.changes].reverse()) {
      before = isValueChange(change) ? applyValueChange(before, change, 'backward') :
        (await pixelMethod.applyChange(before, change, { blobs: asset.blobs }, 'backward')).doc
    }
    const { changed, added } = changedCuts(before, after)
    if (edit.author === 'human' && [...changed, ...added].some((frame) => selected.includes(frame))) {
      throw new Error('고른 컷에 손수정이 있습니다. 편집기에서 그 컷을 직접 고쳐 주세요.')
    }
    after = before
  }
}

/** The empty cuts a first build fills: the plan's cuts on the chosen source's size (and rig layer, for a rig motion). */
async function plannedDocument(
  asset: AssetHandle, settings: MotionSettings, plan: MotionSettings['plan'], draft: DraftFile<PixelDocument> | null,
  generation: Awaited<ReturnType<typeof motionGeneration>>
): Promise<PixelDocument> {
  const source = (await readPinned(asset, settings.source)).document
  const document = pixelDocument(source.width + 2 * wideOf(settings), source.height, source.palette)
  const sameOrder = draft && generation?.frameIds && generation.frameIds.length === plan.rows.length &&
    draft.document.frames.length === plan.rows.length &&
    draft.document.frames.every(({ id }, i) => id === generation.frameIds![i]) &&
    plan.rows.every(({ pose }, i) => pose === generation.poses?.[i])
  // A model motion's cuts keep the motion's cut ids, so a new 판 of the motion is matched by id (design 5-4).
  document.frames = plan.rows.map(({ durationMs }, i) => ({
    id: settings.aiPlan?.cuts[i]?.cutId ?? settings.model?.cutIds[i] ?? ((sameOrder || plan.kind === 'rig') && draft?.document.frames[i]?.id || (plan.kind === 'rig' ? `cut-${i + 1}` : newCutId())),
    durationMs
  }))
  if (plan.kind === 'rig') {
    const layer = findRigLayer(source)
    if (!layer?.skeleton || !layer.parts.length) throw new Error('부위에서 리그 그림을 확정해 주세요.')
    document.layers = [{ ...structuredClone(layer), frames: {}, poses: {} }]
    document.ramps = source.ramps
  }
  document.tags = [{
    name: settings.request.name, from: document.frames[0].id, to: document.frames.at(-1)!.id,
    direction: 'forward', repeat: settings.request.loop ? 0 : 1
  }]
  return document
}

export async function prepareMotionRun(request: RunStartRequest, options: PrepareStageOptions): Promise<PreparedMotionRun> {
  const { task, target, worker } = request
  const { asset, stage } = await motionContext(target)
  return graphLock(asset, async () => {
    const settings = await readMotion(stage)
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    const latest = await motionReference(asset, settings)
    const tool = workerTool(worker)
    if (worker.type === 'cli' && worker.choice.tool === 'agy' && !options.agyDraw) throw new Error('설정에서 「그림 요청에 agy 쓰기」를 켠 뒤 다시 실행해 주세요')
    if (settings.aiPlan?.pose && worker.type === 'cli' && !drawsWithCode(worker)) throw new Error(`${AGY_NO_MOTION} Codex나 Claude를 골라 주세요.`)
    const resourceRoot = options.resourceRoot ?? process.cwd()
    if (!latest) throw new Error(`${motionSourceLabel(motionSourceKind(settings), settings.dir)}에서 기준 그림을 먼저 확정해 주세요.`)
    const latestAtStart = versionRef(asset, latest)
    const used = draft?.origin?.inputs[0] ?? settings.source
    // A model motion also pins the character's 모형 판 it was projected with (design 5-4: inputs[1]).
    const inputs = [task.kind === 'stage' ? settings.source : used, ...(settings.model ? [settings.model.mannequin] : [])]
    if (!sameSource(inputs[0], latestAtStart) && !sameSource(settings.keptThrough, latestAtStart)) {
      throw new Error('앞이 바뀌었습니다. 옛 기준을 계속 쓰거나 새 기준을 골라 주세요.')
    }
    if (task.kind !== 'stage' && !sameSource(used, settings.source)) {
      throw new Error('새 기준으로 만들거나 옛 기준을 그대로 쓸지 골라 주세요.')
    }
    if (request.seenDraftHash !== (draft ? documentHash(draft.document) : null)) {
      throw new Error('보고 있던 작업본이 바뀌었습니다. 다시 보고 실행해 주세요.')
    }
    const { composition } = asset.meta
    const guide = (await readFile(join(resourceRoot, 'resources', 'stages', 'motion.md'), 'utf8')).replace(
      '{{visibleFeatures}}', composition && composition.face !== 'visible'
        ? '가슴의 핵이나 문장처럼 요청에서 꼭 보여야 하는' : '눈, 가슴의 핵, 문장처럼 꼭 보일'
    )
    const generation = await motionGeneration(stage, draft)
    const generationKind = generation?.kind ?? settings.plan.kind
    const snapshot: PreparedMotionRun = {
      motion: true, asset, stage, settings, target, task, worker, draft, inputs, latestAtStart, generationKind,
      aiDraft: null, prompt: [guide, preserveCharacterComposition(composition)].filter(Boolean).join('\n\n'), resourceRoot, pythonPath: options.pythonPath ?? 'python3'
    }
    if (task.kind === 'stage' && task.polish) {
      if (!tool || !settings.model) throw new Error('키를 확정한 동작에서 Claude 또는 Codex를 골라 주세요.')
      const { cuts, overwriteHand } = task.polish
      if (draft && !await readPolish(stage)) throw new Error('기존 작업본을 다듬기 초안으로 바꿀 수 없습니다.')
      if (draft && !overwriteHand && (await handEditedCuts(stage, draft, cuts)).some(id => cuts.includes(id))) {
        throw new Error('손질한 컷이 있습니다. 다시 다듬으려면 「손질한 컷도」를 켜 주세요.')
      }
      const plan = await polishPlan(asset, settings, snapshot)
      if (!cuts.length || plan.cuts.filter(c => cuts.includes(c.id)).length !== cuts.length) throw new Error('다듬을 컷을 다시 골라 주세요.')
      if (!draft) await savePolish(stage, recordPolish(null, plan, [], plan.raw, plan.shaded, undefined))
      const initial = draft ?? await stage.createDraft(plan.shaded, 'human', { inputs, startedFrom: inputs[0] })
      return { ...snapshot, polish: plan, draft: initial, aiDraft: { from: 'draft' } }
    }
    if (task.kind === 'motionPlan') {
      if (!settings.aiPlan || settings.aiPlan.state !== 'planning') throw new Error('계획을 기다리는 동작이 아닙니다. 컷 줄에서 계획을 고쳐 주세요.')
      // The plan is words only: agy may answer it too (its words are read the same way).
      if (!tool && !(worker.type === 'cli' && worker.choice.tool === 'agy')) throw new Error('계획할 모델을 골라 주세요.')
      return snapshot
    }
    if (task.kind === 'check') {
      const polished = draft && settings.model && await readPolish(stage)
      if (polished && polished.plan.cuts.some(c => !polished.received[c.id])) throw new Error('다듬은 컷을 모두 받은 뒤 검토해 주세요.')
      if (polished) snapshot.polishReview = true
      if (worker.type === 'app') {
        // W99 k4: an AI-planned motion is checked on its pictures (missing, colors, footing), not by the rig's checks.
        if (draft && isPlanned(settings)) return snapshot
        if (!draft || generationKind !== 'rig') throw new Error('검사할 리그 동작 작업본이 없습니다.')
        return snapshot
      }
      if (!draft || !tool) throw new Error('동작 작업본과 검토 모델이 필요합니다.')
      if (polished ? polishProducers(polished).includes(tool) : await motionProducer(stage, draft) === tool) throw new Error('그림을 만든 쪽과 다른 모델을 골라 주세요.')
      const missing = isDrawn(settings) ? missingCuts(draft.document, await readDrawn(stage)) : []
      if (missing.length) throw new Error(`아직 안 그린 컷 ${missing.map((n) => `${n}번`).join(', ')}이 있습니다. 컷을 그린 뒤 검토합니다.`)
      return snapshot
    }
    if (task.kind === 'poseNote') {
      if (!draft?.origin?.runId || !tool || generationKind !== 'rig') throw new Error('지은 리그 동작과 검토 모델이 있어야 자세 검토를 돌립니다.')
      const plan = validatePlan(settings, settings.plan)
      return { ...snapshot, sheetDocument: await plannedDocument(asset, settings, plan, draft, generation) }
    }
    const short = shortParts(task)
    if (short) {
      if (!draft || !tool) throw new Error('꺾여서 다시 그릴 부위는 지은 작업본에서 모델을 골라 그립니다.')
      drawableGroups(settings, draft.document, short)
      return { ...snapshot, aiDraft: { from: 'document', document: draft.document, inputs } }
    }
    if (task.kind === 'redo' && task.fillFrom !== undefined && !isPlanned(settings)) throw new Error('AI 계획 동작에만 저장한 시트를 씁니다.')
    if (isPlanned(settings)) {
      if (!tool && !(worker.type === 'cli' && worker.choice.tool === 'agy')) throw new Error('시트를 그릴 모델을 골라 주세요.')
      const planned = await preparePlannedDraw(snapshot)
      const document = draft && !planned.rebase ? draft.document : await plannedDocument(asset, settings, validatePlan(settings, settings.plan), null, null)
      return { ...snapshot, generationKind: 'draw', aiDraft: { from: 'document', document, inputs }, planned }
    }
    if (task.kind === 'stage' && task.drawCuts && !isDrawn(settings)) throw new Error('새로 그리는 동작에서만 컷을 그립니다.')
    const drawJob = isDrawn(settings) ? drawnJob(task) : null
    const requestedCuts = drawJob?.cuts ?? cutIds(task)
    if (draft && findRigLayer(draft.document)?.needsRebuild?.some((id) => requestedCuts.includes(id))) {
      throw new Error('바뀐 자세 그림을 다시 지은 뒤 요청해 주세요.')
    }
    if (drawJob) {
      if (!tool && !(worker.type === 'cli' && worker.choice.tool === 'agy')) throw new Error('컷을 그릴 모델을 골라 주세요.')
      if (!draft || !sameSource(used, settings.source)) throw new Error('지금 기준 그림으로 자세 그림을 먼저 지어 주세요.')
      const drawn = await prepareDrawnRun(stage, draft, drawJob)
      return { ...snapshot, aiDraft: { from: 'document', document: draft.document, inputs }, drawn }
    }
    if (task.kind === 'redo' && task.redo.kind === 'painted') {
      const { cells, reason } = task.redo
      if (!draft || !tool || !request.editorSelection || !reason.trim()) {
        throw new Error('동작 편집기에서 고칠 칸을 고르고 이유를 적어 주세요.')
      }
      validatePainted(cells, draft.document)
      return {
        ...snapshot, aiDraft: { from: 'draft' },
        prompt: `aixel MCP 도구로 동작 「${settings.request.name}」에서 고른 칸을 고칩니다.
요청: ${reason.trim()}`
      }
    }
    if (task.kind === 'redo' && task.redo.kind === 'cuts') {
      if (!draft || !tool) throw new Error('동작 편집기에서 컷을 골라 다시 요청해 주세요.')
      const { frameIds, reason } = task.redo
      if (!frameIds.length || new Set(frameIds).size !== frameIds.length || frameIds.some((id) => !draft.document.frames.some((frame) => frame.id === id)) || (generationKind !== 'rig' && !reason.trim())) {
        throw new Error(generationKind === 'rig' ? '다시 지을 컷을 골라 주세요.' : '고칠 컷과 이유를 지정해 주세요.')
      }
      await protectHumanCuts(stage, asset, draft, frameIds)
      const selectedRows = generationKind === 'draw' ? draft.document.frames.flatMap(({ id, durationMs }, i) => {
        if (!frameIds.includes(id)) return []
        const original = generation?.frameIds?.indexOf(id) ?? i
        const pose = generation?.poses?.[original] ?? settings.plan.rows[original]?.pose ?? ''
        return [{ number: i + 1, pose, durationMs, x: 0, y: 0 }]
      }) : undefined
      return {
        ...snapshot, aiDraft: { from: 'document', document: draft.document, inputs }, selectedRows,
        prompt: `${guide}\n\n선택한 컷만 aixel MCP 도구로 고칩니다. 컷 ID: ${frameIds.join(', ')}. 요청: ${reason.trim()}`
      }
    }
    const plan = validatePlan(settings, settings.plan)
    if (task.kind === 'redo') {
      if (task.redo.kind !== 'restart' || !draft || !tool || generationKind !== 'draw' || plan.kind !== 'draw' || !task.redo.reason?.trim()) {
        throw new Error('새로 그린 동작의 전체 컷을 다시 받으려면 동작이 틀린 이유를 적어 주세요.')
      }
      if (await exists(retryPath(stage, used))) throw new Error('이 기준에서 동작 전체를 이미 한 번 다시 받았습니다.')
    } else if (draft && sameSource(used, settings.source)) {
      throw new Error('이미 만든 동작입니다. 편집기에서 손질하거나 필요한 컷만 다시 요청해 주세요.')
    }
    // W56a: a 기본 동작's first build is the app's own (no AI): nothing in its plan waits on a pose review.
    const appRig = plan.kind === 'rig' && worker.type === 'app' && task.kind === 'stage' && !task.rig && await templateMade(asset, settings.model)
    if (plan.kind === 'hold' && worker.type !== 'app' || plan.kind !== 'hold' && !tool && !appRig) {
      throw new Error('한 장 움직이기는 앱 스크립트, 리그 계획 검토와 새로 그리기는 모델을 골라 실행해 주세요.')
    }
    const document = await plannedDocument(asset, settings, plan, draft, generation)
    return { ...snapshot, generationKind: plan.kind, aiDraft: { from: 'document', document, inputs } }
  })
}

/** W55a: a designed motion (not a model's) draws the character's held arm over the body, as a basic walk does. */
async function withHeldArmInFront(asset: AssetHandle, setup: PixelDocument, rig: RigMotionPlan): Promise<RigMotionPlan> {
  const layer = findRigLayer(setup)
  const held = layer?.skeleton ? await heldArmOf(asset, layer) : null
  return held && held.arm !== 'none' ? frontHeldArm(rig, layer!.skeleton!, layer!.parts, held.arm) : rig
}

async function rigBuildInput(prepared: PreparedMotionRun) {
  const { asset, settings, task, stage } = prepared
  const plan = validatePlan(settings, settings.plan)
  const document = prepared.aiDraft?.from === 'document' ? prepared.aiDraft.document : prepared.sheetDocument
  if (!plan.rig || !document) throw new Error('리그 자세와 컷을 먼저 준비해 주세요.')
  const cuts = cutIds(prepared.task)
  const setup = (await readPinned(asset, prepared.inputs[0])).document
  return {
    asset, setup,
    plan: { ...plan, rig: settings.model ? plan.rig : await withHeldArmInFront(asset, setup, plan.rig) }, document, cuts: cuts.length ? cuts : document.frames.map(({ id }) => id),
    skip: await rigMotionSkip(asset, stage.stageId, !!settings.model),
    ...(settings.model ? {
      notices: MODEL_MOTION_NOTICES, skipCutCleanup: (task.kind === 'stage' || task.kind === 'redo') && task.skipCutCleanup === true
    } : {})
  }
}

async function checkRigDraft(prepared: PreparedMotionRun, document: PixelDocument, folder: string) {
  const { asset, settings, stage, draft } = prepared
  const generation = await motionGeneration(stage, draft)
  const { rows } = settings.plan
  // A model motion's plan follows the motion's newest taken 판, so the plan itself is what the cuts were built from.
  const rig = settings.model ? settings.plan.rig : generation?.rig ?? settings.plan.rig
  const layer = findRigLayer(document)
  if (!rig || !layer) throw new Error('검사할 리그 자세와 그림이 없습니다.')
  const originalIds = settings.model?.cutIds ?? generation?.frameIds ?? rows.map((_, i) => `cut-${i + 1}`)
  const cuts = document.frames.map(({ id }) => id)
  const indices = cuts.map((id) => originalIds.indexOf(id))
  const neutral: RigPose = { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }
  const hit = rig.hit && cuts.includes(rig.hit.cutId) ? rig.hit : null
  return checkMotionCuts({
    picture: settings.picture, ...(isDrawn(settings) && { record: await readDrawn(stage) }),
    asset, setup: (await readPinned(asset, prepared.inputs[0])).document, document, cuts,
    skip: await rigMotionSkip(asset, stage.stageId, !!settings.model),
    ...(settings.model ? { notices: MODEL_MOTION_NOTICES } : {}),
    plan: {
      ...settings.plan,
      rows: document.frames.map(({ durationMs }, i) => ({ pose: (settings.model ? undefined : generation?.poses?.[indices[i]]) ?? rows[indices[i]]?.pose ?? '', durationMs, x: 0, y: 0 })),
      rig: {
        ...rig, hit,
        cuts: indices.map((index) => rig.cuts[index] ?? {}),
        poses: cuts.map((id, i) => layer.poses?.[id] ?? rig.poses[indices[i]] ?? neutral)
      }
    }
  }, folder, prepared, (await stage.latestVersion())?.document)
}

/**
 * W71 3-2: a drawn motion's pose pictures are not its result, so the checks of their build are not written; the drawn
 * cuts are checked when they are taken (`recordDrawnChecks`).
 */
async function recordPoseChecks(prepared: PreparedMotionRun, document: PixelDocument, failures: RigMotionIssue[], skipped: SkippedCheck[]): Promise<void> {
  if (isDrawn(prepared.settings)) return
  await recordRigMotionChecks(prepared.stage, document, prepared.inputs[0], failures, skipped)
}

/**
 * W71 3-2 (W74f): the cuts a drawing run gave are checked as soon as they are taken, so 「할 일」 shows what to fix
 * before the 그림 검토. A check that cannot run leaves nothing written: the 그림 검토 runs it again and says why.
 */
async function recordDrawnChecks(prepared: PreparedMotionRun): Promise<void> {
  const { document } = await prepared.stage.readDraft()
  const folder = await mkdtemp(join(tmpdir(), 'aixel-drawn-check-'))
  try {
    const { failures, skipped } = await checkRigDraft(prepared, document, folder)
    await recordRigMotionChecks(prepared.stage, document, prepared.inputs[0], failures, skipped)
  } catch {
    // Left to the 그림 검토 (see above).
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

async function preparePngs(prepared: PreparedMotionRun, folder: string) {
  const source = (await readPinned(prepared.asset, prepared.inputs[0])).document
  await mkdir(folder, { recursive: true })
  const reference = encodePng(await motionReferenceImage(prepared.asset, source, prepared.settings.dir))
  if (prepared.task.kind === 'check') {
    await writeFile(join(folder, 'reference-01.png'), reference)
    return
  }
  const { plan, request } = prepared.settings
  await writeDrawSheet(folder, reference, source.palette, {
    source: prepared.inputs[0], firstCut: 'draw', rows: plan.rows, maxCuts: 24, request
  }, prepared.selectedRows ?? plan.rows)
}

async function python(prepared: PreparedMotionRun, folder: string, mode: 'hold' | 'guide' | 'import' | 'look' | 'review' | 'draw-sheet' | 'draw-fit', signal?: AbortSignal) {
  try {
    const { stdout } = await runProcess(prepared.pythonPath, ['-B', join(prepared.resourceRoot, 'python', 'motion.py'), mode, folder, ...(mode === 'import' ? ['--fit'] : [])], { cwd: folder, signal })
    return stdout
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n').filter(Boolean).at(-1) : String(error)
    throw pythonToolsError(error) ?? new Error(detail || '동작 Python 스크립트를 실행하지 못했습니다.', { cause: error })
  }
}

async function readMotionFrames(prepared: PreparedMotionRun, folder: string): Promise<PixelDocument> {
  const base = prepared.aiDraft?.from === 'document' ? prepared.aiDraft.document : undefined
  if (!base) throw new Error('그림을 넣을 동작 작업본을 찾을 수 없습니다.')
  const document = structuredClone(base)
  const layer = document.layers.find((item) => item.kind === 'pixel' && item.visible)
  if (!layer || layer.kind !== 'pixel') throw new Error('그림을 넣을 보이는 픽셀 레이어가 없습니다.')
  const selected = cutIds(prepared.task)
  const frames = selected.length ? document.frames.filter(({ id }) => selected.includes(id)) : document.frames
  for (const [i, frame] of frames.entries()) {
    const bytes = await readFile(join(folder, `frame-${i + 1}.png`))
    const image = decodePng(bytes)
    if (image.width !== document.width || image.height !== document.height || !image.data.some((alpha, i) => i % 4 === 3 && alpha)) {
      throw new Error(`${i + 1}번 컷이 비었거나 캔버스 크기와 다릅니다.`)
    }
    for (const item of document.layers) {
      if (!item.visible) continue
      if (item.kind === 'pixel') delete item.cels[frame.id]
      if (item.kind === 'rig-part') delete item.frames[frame.id]
    }
    layer.cels[frame.id] = { image: await prepared.asset.blobs.put(bytes, 'png'), x: 0, y: 0, z: 0 }
  }
  return document
}

export async function runHoldMotion(prepared: PreparedMotionRun, folder: string, options: PixelStageOptions): Promise<PixelStageResult> {
  if (prepared.task.kind === 'check' && prepared.polishReview) {
    const document = prepared.draft!.document
    const state = await readPolish(prepared.stage)
    if (!state) throw new Error('다듬은 작업본을 다시 열어 주세요.')
    await measurePolish(prepared.stage, state.plan, document)
    return { document, checks: [], proposals: [] }
  }
  if (prepared.task.kind === 'check' && isPlanned(prepared.settings)) {
    const { document } = prepared.draft!
    options.progress?.('계획한 컷을 검사하는 중', 0, document.frames.length)
    await recordPlannedNotes(prepared.asset, prepared.stage, readPlanRules(prepared.resourceRoot))
    options.progress?.('계획한 컷을 검사했습니다', document.frames.length, document.frames.length)
    return { document, checks: [], proposals: [] }
  }
  if (prepared.task.kind === 'check') {
    const { document } = prepared.draft!
    options.progress?.('동작 컷을 검사하는 중', 0, document.frames.length)
    const { failures, skipped } = await checkRigDraft(prepared, document, join(folder, 'rig'))
    await graphLock(prepared.asset, async () => {
      options.signal?.throwIfAborted()
      await assertMotionStart(prepared)
      options.signal?.throwIfAborted()
      await recordRigMotionChecks(prepared.stage, document, prepared.inputs[0], failures, skipped)
    })
    options.progress?.('동작 컷을 검사했습니다', document.frames.length, document.frames.length)
    return { document, checks: [], proposals: [] }
  }
  if (prepared.generationKind === 'rig') return buildTemplateMotion(prepared, folder, options)
  await preparePngs(prepared, folder)
  options.progress?.('기준 그림을 계획대로 옮기는 중', 0, prepared.settings.request.frameCount)
  await python(prepared, folder, 'hold', options.signal)
  const document = await readMotionFrames(prepared, folder)
  options.progress?.('동작 컷을 만들었습니다', document.frames.length, document.frames.length)
  return { document, checks: [], proposals: [] }
}

/**
 * W56a: a 기본 동작's first build, by the app (no AI): the plan check, then the cuts, as a pose review that said yes
 * would build them. The 자세 검토 runs after the cuts are taken (`poseNote`) and only notes.
 */
async function buildTemplateMotion(prepared: PreparedMotionRun, folder: string, options: PixelStageOptions): Promise<PixelStageResult> {
  const total = prepared.settings.plan.rows.length
  options.progress?.('기본 동작의 계획을 검사하는 중', 0, total)
  const build = await rigBuildInput(prepared)
  await planRigMotion(build, join(folder, 'rig'), prepared)
  options.progress?.('부위 모양으로 컷을 짓는 중', 0, total)
  const { document, failures, skipped } = await buildRigMotion(build, join(folder, 'rig'), prepared, (await prepared.stage.latestVersion())?.document)
  await assertMotionStart(prepared)
  await recordPoseChecks(prepared, document, failures, skipped)
  options.progress?.('동작 컷을 지었습니다', document.frames.length, document.frames.length)
  return { document, checks: [], proposals: [] }
}

/**
 * M51: a basic motion that left the held arm as drawn says so in its notes (`heldArmNote`, added only when the arm was
 * really held: not in an attack, a hand-keyed motion or an AI draft).
 */
export const heldStill = (settings: Pick<MotionSettings, 'model'>): boolean => !!settings.model?.notes.some((note) => note.includes('그린 자세 그대로 두고 흔들지 않습니다'))

/**
 * The 자세 검토 before a rig motion's first build. The pictures first: the reviewer says what each cut shows before it
 * reads what was asked (흠 24). W55b: it refuses only a motion that does not read as asked; drawing flaws are fixed after
 * the cuts are built (손질, 새로 그릴 모양), so they go in the note and do not stop the build.
 */
export function poseReviewPrompt(request: Pick<MotionSettings['request'], 'name' | 'description'>, held: boolean, cuts: string[] = []): string {
  const named = cuts.filter((label) => label.trim())
  return [
    '먼저 자세 그림(sheet.png)과 기준 그림(base.png)을 열어, 요청을 읽기 전에 컷마다 무엇이 보이는지 판단하세요. 팔다리와 실루엣이 읽히는지, 기준 그림의 부위 모양이 그대로인지 봅니다.',
    `그다음 요청한 동작과 맞는지 견줍니다. 요청: 「${request.name}」 ${request.description}`,
    ...(named.length === cuts.length && named.length ? [`컷 차례: ${named.map((label, i) => `${i + 1} ${label}`).join(', ')}`] : []),
    ...(held ? ['물건을 든 팔은 일부러 그린 자세 그대로 둡니다. 그 팔이 흔들리지 않는 것은 문제가 아닙니다.'] : []),
    'ok는 컷을 이어 보았을 때 요청한 동작으로 읽히는지만 판단합니다. 이럴 때 false입니다: 자세가 요청과 다름, 컷 사이 움직임이 거의 없어 멈춰 보임, 팔다리가 몸에서 크게 떨어지거나 뒤집혀 자세를 알아볼 수 없음.',
    '부위 모양이 조금 깨짐, 각진 조각이 튀어나옴, 가는 다리가 뭉쳐 보임, 윤곽선이 끊김처럼 컷을 지은 뒤 손질로 고칠 그림 흠은 ok를 false로 하지 말고 note에 적으세요.',
    'JSON 객체 하나로 답하세요. 형식은 {"ok":true,"note":"그림에서 본 것과 판단한 이유"}입니다.'
  ].join('\n')
}

/** W71 「컷 그리기」: the reference sheets and the prompt (design 2); the launchers are those of a drawn sheet. */
async function prepareDrawnCli(prepared: PreparedMotionRun, run: DrawnRun, folder: string): Promise<{ prompt: string; references: string[] }> {
  const { asset, settings, stage } = prepared
  await mkdir(join(folder, 'out'), { recursive: true })
  const source = (await readPinned(asset, prepared.inputs[0])).document
  const document = prepared.draft!.document
  const held = heldStill(settings)
  const files = await writeDrawnFiles(asset, settings, source, document, await readDrawn(stage), run, folder, held)
  await python(prepared, folder, 'draw-sheet')
  const guide = await readFile(join(prepared.resourceRoot, 'resources', 'stages', 'motion-draw.md'), 'utf8')
  const prompt = `${[guide, preserveCharacterComposition(asset.meta.composition)].filter(Boolean).join("\n\n")}\n\n${await drawnPrompt(asset, settings, document, run, files, held)}\n\n${drawingLimit(1)}`
  await writeFile(join(folder, 'prompt.txt'), prompt)
  return { prompt, references: await drawnReferences(folder) }
}

type MotionCli = PlannedCli & {
  reviewRetry?: 1 | 2
  saveFirstReview?(answer: string | null, guard: () => void): Promise<void>
}

export async function prepareMotionCli(prepared: PreparedMotionRun, folder: string): Promise<MotionCli | null> {
  if (prepared.aiDraft?.from === 'draft') return null
  if (prepared.task.kind === 'motionPlan' || prepared.planned) return preparePlannedCli(prepared, folder)
  if (prepared.drawn) {
    const { prompt, references } = await prepareDrawnCli(prepared, prepared.drawn, folder)
    const command = [join(prepared.resourceRoot, 'resources', 'stages', 'gen.sh'), folder, '1']
    const tool = workerTool(prepared.worker)
    if (prepared.worker.type === 'cli' && prepared.worker.choice.tool === 'agy') {
      return { imagesOnly: false, write: true, draws: 1, prompt: `${prompt}\n\n${agyDrawSteps(1, references)}` }
    }
    return {
      imagesOnly: false,
      write: true, draws: 1,
      images: tool === 'codex' ? references : undefined,
      command: tool === 'claude' ? command : undefined,
      prompt: tool === 'claude' ? `${prompt}\n이번 실행에서는 "${command[0]}" "${folder}" 1 명령을 한 번 실행하세요.` :
        `${prompt}\n내장 image_gen을 사용해 첨부 참조로 직접 그립니다.`
    }
  }
  const short = shortParts(prepared.task)
  if (short) {
    if (!prepared.draft) throw new Error('새 모양을 그릴 작업본이 없습니다.')
    const { prompt, images } = await prepareShortDraw(prepared.asset, prepared.settings, prepared.draft.document, short, folder)
    // Only the shape prompt: the common motion guide asks to build cuts again, which the drawing run must not do.
    return { prompt, images, withMcp: true }
  }
  if (prepared.task.kind === 'poseNote') {
    const images = await planRigMotion(await rigBuildInput(prepared), join(folder, 'rig'), prepared)
    return {
      images, imagesOnly: true,
      prompt: poseReviewPrompt(prepared.settings.request, heldStill(prepared.settings), prepared.settings.plan.rows.map(({ pose }) => pose))
    }
  }
  if (prepared.task.kind !== 'check' && prepared.generationKind === 'rig') {
    const images = await planRigMotion(await rigBuildInput(prepared), join(folder, 'rig'), prepared)
    return {
      images, imagesOnly: true,
      prompt: poseReviewPrompt(prepared.settings.request, heldStill(prepared.settings), prepared.settings.plan.rows.map(({ pose }) => pose))
    }
  }
  if (cutIds(prepared.task).length && !prepared.selectedRows) return null
  await preparePngs(prepared, folder)
  if (prepared.task.kind === 'check') {
    const doc = prepared.draft!.document
    for (const [i, frame] of doc.frames.entries()) {
      const png = encodePng(await renderFrame(doc, { blobs: prepared.asset.blobs }, frame.id, cutKinds(prepared.settings)))
      await writeFile(join(folder, `frame-${String(i + 1).padStart(4, '0')}.png`), png)
    }
    await python(prepared, folder, 'look')
    const columns = columnsFor(doc.frames.length)
    const { request } = prepared.settings
    // W65: both reviews name a part from the character's own list, so the same spot is grouped across the two answers.
    const partWords = reviewPartWords(doc, motionBodyNames(assetBodyTemplate(prepared.asset.meta)))
    const outfits = prepared.settings.aiPlan?.pose ? await writeOutfits(folder,
      widened(await motionReferenceImage(prepared.asset, (await readPinned(prepared.asset, prepared.inputs[0])).document, prepared.settings.dir), wideOf(prepared.settings)),
      await Promise.all(doc.frames.map(({ id }) => renderFrame(doc, { blobs: prepared.asset.blobs }, id, cutKinds(prepared.settings))))) : null
    const saved = await readReviewAnswer(prepared)
    const reviewRetry: 1 | 2 | undefined = saved ? (saved.number === 1 ? 2 : 1) : undefined
    return {
      imagesOnly: true,
      repeatOnce: !reviewRetry,
      reviewRetry,
      saveFirstReview: (answer: string | null, guard: () => void) => saveReviewAnswer(prepared, 1, parseReview(answer, doc.frames.length), guard),
      images: [...['review.png', 'onion.png', 'review-reference.png'].map((file) => join(folder, file)), ...outfits?.files ?? []],
      prompt: `요청한 동작은 「${request.name}」입니다. ${request.description}
방식: ${prepared.polishReview ? '자세 초안을 픽셀로 다듬기' : prepared.generationKind === 'hold' ? '기준 그림 한 장 움직이기' : prepared.generationKind === 'rig' ? isDrawn(prepared.settings) ? '부위 리그 자세 그림을 보고 컷마다 새로 그리기' : '부위 리그 자세' : '컷마다 새로 그리기'}. ${request.loop ? '반복' : '한 번 재생'}.
컷별 시간: ${doc.frames.map(({ durationMs }, i) => `${i + 1}번 ${durationMs}ms`).join(', ')}.
review.png, onion.png, review-reference.png 세 그림을 보세요. 한 줄에 ${columns}컷, 왼쪽부터 읽습니다. 요청대로 보이는지, 무게·리듬·실루엣이 자연스러운지, 방향·색·특징이 기준 그림과 같은지 답하세요.
컷 재생 시간이나 박자는 rhythm, 두 컷의 자세가 이어지는 방식에만 해당하는 지적은 transition으로 표시하세요.
${outfits ? `${outfits.words}\n` : ''}지적마다 frame을 반드시 적으세요. 한 컷에 해당하면 1~${doc.frames.length}의 정수로, 동작 전체에 해당하면 null로 적습니다. 0은 컷 번호가 아닙니다.
한국어로 답하고 JSON 객체 하나만 출력하세요. 형식은 {"requested": true, "natural": true, "summary": "첫인상", "issues": [{"kind": "${MOTION_REVIEW_KINDS.join('|')} 중 하나", "part": "${partWords}", "frame": 1, "obvious": true, "note": "그림으로 확인한 지적"}]}입니다. 문제가 없으면 issues는 빈 배열입니다.`
    }
  }
  await python(prepared, folder, 'guide')
  await mkdir(join(folder, 'out'), { recursive: true })
  const { request, plan } = prepared.settings
  const cuts = prepared.selectedRows ?? plan.rows.map((row, i) => ({ ...row, number: i + 1 }))
  const columns = columnsFor(cuts.length)
  const rows = Math.ceil(cuts.length / columns)
  const table = cuts.map(({ pose, durationMs, number }, i) => `${i + 1} | ${number} | ${pose} | ${durationMs}ms`).join('\n')
  const redo = prepared.task.kind === 'redo' ? prepared.task.redo : null
  const reason = redo && (redo.kind === 'cuts' || redo.kind === 'restart') ? redo.reason : null
  const correction = reason ? `\n고칠 까닭: ${reason.trim()}. ${prepared.selectedRows ? '표에 적힌 컷만 시트에 넣습니다.' : '동작 전체를 고칩니다.'}` : ''
  const work = `동작 「${request.name}」: ${request.description}\n반복: ${request.loop ? '예' : '아니요'}${correction}\n\n시트 순서 | 동작 컷 | 자세와 변화 | 시간\n${table}\n\nreference-01.png는 캐릭터 외형입니다. reference-02-guide.png의 회색 실루엣은 위치와 크기만 나타냅니다. 같은 칸 크기로 ${columns}열 × ${rows}행의 투명 가로 시트 PNG를 한 장 생성합니다. 왼쪽 위부터 행 단위로 ${cuts.length}컷을 넣고 남는 마지막 슬롯은 투명하게 비워 주세요. 모든 컷에서 시점·옷·색은 기준과 같고, 들어 올린 발을 제외한 디딘 발의 바닥 높이는 같습니다. 테두리, 글자, 숫자, 배경 없이 그림만 둡니다. 생성한 파일을 out/candidate-1.png에 저장합니다.`
  const prompt = `${prepared.prompt}\n\n${work}\n\n${drawingLimit(1)}`
  await writeFile(join(folder, 'prompt.txt'), prompt)
  const command = [join(prepared.resourceRoot, 'resources', 'stages', 'gen.sh'), folder, '1']
  const tool = workerTool(prepared.worker)
  if (prepared.worker.type === 'cli' && prepared.worker.choice.tool === 'agy') {
    const references = ['reference-01.png', 'reference-02-guide.png'].map((file) => join(folder, file))
    return { imagesOnly: false, write: true, draws: 1, prompt: `${prompt}\n\n${agyDrawSteps(1, references)}` }
  }
  return {
    imagesOnly: false,
    write: true, draws: 1,
    images: tool === 'codex' ? ['reference-01.png', 'reference-02-guide.png'].map((file) => join(folder, file)) : undefined,
    command: tool === 'claude' ? command : undefined,
    prompt: tool === 'claude' ? `${prompt}\n이번 실행에서는 "${command[0]}" "${folder}" 1 명령을 한 번 실행하세요.` :
      `${prompt}\n내장 image_gen을 사용해 첨부 참조로 직접 그립니다.`
  }
}

function poseAnswer(message: string | null): { ok: boolean; note: string } {
  const answer = JSON.parse((message ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) as { ok?: unknown; note?: unknown }
  if (typeof answer.ok !== 'boolean' || typeof answer.note !== 'string' || !answer.note.trim()) throw new Error('모델의 자세 검토 결과를 읽지 못했습니다.')
  return { ok: answer.ok, note: answer.note }
}

export async function completeMotionCli(
  prepared: PreparedMotionRun, folder: string, message: string | null, guard: () => void, first?: string | null, runId?: string,
  pixels?: RunPicturePixels, live?: PlannedLive
) {
  // The drawing run painted its shapes through the tools: the AI draft is the result.
  if (prepared.aiDraft?.from === 'draft' || shortParts(prepared.task)) return null
  if (prepared.task.kind === 'motionPlan' || prepared.planned) return completePlannedCli(prepared, folder, message, guard, runId, pixels, live)
  if (prepared.drawn) {
    await python(prepared, folder, 'draw-fit')
    guard()
    return readDrawnResult(prepared.asset, prepared.stage, prepared.drawn, folder, runId)
  }
  if (prepared.task.kind === 'poseNote') {
    // W56a: said only as a note on the built cuts (yes or no); the draft is not touched and nothing waits on it.
    const answer = poseAnswer(message)
    const tool = workerTool(prepared.worker)
    const of = prepared.draft?.origin?.runId
    if (runId && tool && of) {
      const note: PoseReview = { runId, at: new Date().toISOString(), tool, note: answer.note.trim(), ok: answer.ok, of }
      await writeJsonAtomic(poseNotePath(prepared.stage, runId), note)
    }
    return null
  }
  if (prepared.task.kind !== 'check' && prepared.generationKind === 'rig') {
    const answer = poseAnswer(message)
    await writeJsonAtomic(join(folder, 'rig-plan-review.json'), answer)
    if (!answer.ok) {
      // Kept with the motion so a person can read it and still build (「그래도 짓기」, the app screen only).
      const tool = workerTool(prepared.worker)
      if (runId && tool) {
        const rejection: PoseRejection = {
          runId, at: new Date().toISOString(), tool, note: answer.note.trim(), task: prepared.task.kind,
          settingsHash: hashJson(prepared.settings), draftHash: prepared.draft ? documentHash(prepared.draft.document) : null
        }
        await writeJsonAtomic(poseReviewPath(prepared.stage, runId), rejection)
      }
      throw new PoseRefusedError(answer.note.trim())
    }
    const tool = workerTool(prepared.worker)
    if (runId && tool) {
      const passed: PoseReview = { runId, at: new Date().toISOString(), tool, note: answer.note.trim() }
      await writeJsonAtomic(poseNotePath(prepared.stage, runId), passed)
    }
    await assertMotionStart(prepared)
    guard()
    const { document, failures, skipped } = await buildRigMotion(await rigBuildInput(prepared), join(folder, 'rig'), prepared, (await prepared.stage.latestVersion())?.document)
    guard()
    await recordPoseChecks(prepared, document, failures, skipped)
    return document
  }
  if (cutIds(prepared.task).length && !prepared.selectedRows) return null
  if (prepared.task.kind !== 'check') {
    await python(prepared, folder, 'import')
    const document = await readMotionFrames(prepared, folder)
    if (prepared.task.kind === 'redo' && prepared.task.redo.kind === 'restart') {
      await graphLock(prepared.asset, async () => {
        guard()
        await assertMotionStart(prepared)
        const path = retryPath(prepared.stage, prepared.inputs[0])
        if (await exists(path)) throw new Error('이 기준에서 동작 전체를 이미 한 번 다시 받았습니다.')
        await writeJsonAtomic(path, { reason: prepared.task.kind === 'redo' && prepared.task.redo.kind === 'restart' ? prepared.task.redo.reason : null })
      })
    }
    return document
  }
  const document = prepared.draft!.document
  const count = document.frames.length
  const saved = first === undefined ? await readReviewAnswer(prepared) : null
  const answer = parseReview(message, count)
  const tool = workerTool(prepared.worker)!
  const firstReview = saved?.number === 1 ? saved.review
    : saved?.number === 2 ? answer : parseReview(first, count)
  const secondReview = saved?.number === 2 ? saved.review : answer
  if (!firstReview || !secondReview) {
    if (firstReview) await saveReviewAnswer(prepared, 1, firstReview, guard, saved?.tool)
    if (secondReview) await saveReviewAnswer(prepared, 2, secondReview, guard, saved?.tool)
    const failed = firstReview ? '두 번째' : secondReview ? '첫 번째' : '두 번 모두'
    const kept = firstReview || secondReview ? ' 읽은 답변은 보관했습니다.' : ''
    throw new MotionReviewReadError(`두 그림 검토 중 ${failed} 답변을 읽지 못했습니다.${kept}`)
  }
  const report = compareReviews(firstReview, secondReview)
  const reviewer = saved && saved.tool !== tool ? `\n\n${saved.number}번째 답변 · ${saved.tool}` : ''
  const issues = [...firstReview.issues, ...secondReview.issues]
  const measurements = JSON.parse(await python(prepared, folder, 'review')) as MotionMeasurement[]
  const rigFailures = !prepared.polishReview && prepared.generationKind === 'rig' ? await checkRigDraft(prepared, document, join(folder, 'rig')) : null
  await graphLock(prepared.asset, async () => {
    guard()
    await assertMotionStart(prepared)
    if (rigFailures) await recordRigMotionChecks(prepared.stage, document, prepared.inputs[0], rigFailures.failures, rigFailures.skipped)
    await recordMotionReview(prepared.stage, documentHash(document), prepared.inputs[0], tool, report + reviewer, measurements, issues)
    await rm(reviewAnswerPath(prepared), { force: true })
  })
  return null
}

export class MotionReviewReadError extends Error {}

type Review = { requested: boolean; natural: boolean; summary: string; issues: MotionReviewIssue[] }

type ReviewAnswer = { number: 1 | 2; tool: MotionTool; review: Review }

function reviewAnswerPath(prepared: PreparedMotionRun): string {
  const { draft, inputs, settings, generationKind, polishReview } = prepared
  const key = hashJson([documentHash(draft!.document), inputs, settings.request, generationKind, polishReview])
  return join(prepared.stage.dir, 'review-answers', `${key}.json`)
}

async function readReviewAnswer(prepared: PreparedMotionRun): Promise<ReviewAnswer | null> {
  const path = reviewAnswerPath(prepared)
  return await exists(path) ? await readJson(path) as ReviewAnswer : null
}

async function saveReviewAnswer(prepared: PreparedMotionRun, number: 1 | 2, review: Review | null,
  guard: () => void, tool = workerTool(prepared.worker)!): Promise<void> {
  if (!review) return
  await graphLock(prepared.asset, async () => {
    guard()
    await assertMotionStart(prepared)
    await writeJsonAtomic(reviewAnswerPath(prepared), { number, tool, review })
  })
}

function parseReview(message: string | null | undefined, count: number): Review | null {
  try {
    const raw = JSON.parse((message ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) as Partial<Review>
    const hasText = (value: unknown): boolean => typeof value === 'string' && !!value.trim()
    if (typeof raw.requested === 'boolean' && typeof raw.natural === 'boolean' && hasText(raw.summary) &&
      Array.isArray(raw.issues) && raw.issues.every((issue) => issue && MOTION_REVIEW_KINDS.includes(issue.kind) && hasText(issue.part) &&
        (issue.frame === null || Number.isInteger(issue.frame) && issue.frame >= 1 && issue.frame <= count) && typeof issue.obvious === 'boolean' && hasText(issue.note))) {
      return raw as Review
    }
  } catch {
    // The run log retains the model's original answer.
  }
  return null
}

/** W65: the part names a picture review picks from: the character's rig parts and 전체, or the old free words without a rig. */
export function reviewPartWords(doc: PixelDocument, labels?: PartNames): string {
  const layer = doc.layers.find((item) => item.kind === 'rig-part')
  const names = layer?.kind === 'rig-part' ? [...new Set(layer.parts.filter(({ role }) => role !== 'fx').map(({ id, name }) => labels?.[id] ?? name))] : []
  return names.length ? `다음 중 하나를 글자 그대로: ${[...names, '전체'].join(', ')}` : '몸통, 앞팔, 전체 등'
}

function compareReviews(first: Review, second: Review): string {
  const describe = ({ frame, part, note }: MotionReviewIssue): string => `${frame === null ? '동작 전체' : `${frame}번 컷`} · ${part} · ${note}`
  const describeReview = (review: Review, index: number): string => [
    `${index}번째 보기 · 요청대로 보임 ${review.requested ? '예' : '아니요'} · 자연스러움 ${review.natural ? '예' : '아니요'}`,
    review.summary,
    ...review.issues.map((issue) => `- ${describe(issue)} (${issue.obvious ? '바로 보임' : '작은 문제'})`)
  ].join('\n')
  const part = (issue: MotionReviewIssue): string => issue.part.normalize('NFC').trim().toLowerCase().replace(/\s+/g, '')
  const repeated = first.issues.flatMap((issue) => {
    const match = second.issues.find((other) => other.kind === issue.kind && part(other) === part(issue) &&
      (other.frame === null || issue.frame === null ? other.frame === issue.frame : Math.abs(other.frame - issue.frame) <= 1))
    return match ? [`- ${describe(issue)} / ${describe(match)}`] : []
  })
  return [
    // W65: grouped by kind, part name and cut ±1; when the two answers name a part differently nothing is grouped.
    ['자동으로 묶은 같은 지적', ...(repeated.length ? repeated : ['없음 · 부위 이름이 달라 못 묶었을 수 있습니다'])].join('\n'),
    describeReview(first, 1), describeReview(second, 2)
  ].join('\n\n')
}

async function assertMotionInputs(prepared: PreparedMotionRun): Promise<void> {
  const { asset, stage, settings } = prepared
  const latest = await motionReference(asset, settings)
  if (!latest || !sameSource(prepared.latestAtStart ?? prepared.inputs[0], versionRef(asset, latest)) ||
      hashJson(await readMotion(stage)) !== hashJson(settings)) {
    throw new Error('실행 중에 기준 그림이나 동작 계획이 바뀌었습니다.')
  }
}

async function assertMotionStart(prepared: PreparedMotionRun): Promise<void> {
  await assertMotionInputs(prepared)
  const { stage } = prepared
  const current = await stage.hasDraft() ? await stage.readDraft() : null
  if (hashJson(current) !== hashJson(prepared.draft)) throw new Error('실행 중에 손질본이 바뀌어 결과를 넣지 않았습니다.')
}

export async function polishMotion(prepared: PreparedMotionRun, options: Pick<PolishOptions, 'keys' | 'runId' | 'folder' | 'signal' | 'progress' | 'edit'>) {
  const { asset, stage, task, polish, draft, resourceRoot, worker } = prepared
  if (!polish || !draft || task.kind !== 'stage' || !task.polish) throw new Error('다듬을 동작을 다시 열어 주세요.')
  const previous = await readPolish(stage)
  const stale = previous ? outdatedCuts(previous, polish, draft.document) : []
  const readyKeys = polish.cuts.filter(c => c.key && previous?.received[c.id] && !stale.includes(c.id)).map(c => c.id)
  const tool = workerTool(worker) ?? undefined
  const { raw, result, shadeSkipped, producers } = await runMotionPolish(polish, draft.document, task.polish, {
    ...options, readyKeys, tool, asset, resourceRoot, stageId: stage.stageId, shade: (doc, cut) => shadeMotionCut(asset, polish.info, doc, cut, polish.allowed)
  })
  const state = recordPolish(previous, polish, task.polish.cuts, raw, result, tool, shadeSkipped, producers)
  await writeJsonAtomic(join(options.folder, 'polish-result.json'), state)
  return result
}

export async function withMotionAcceptance<T>(prepared: PreparedMotionRun, accept: (linked?: import('../aiDraft').TakeRunInput['linked']) => Promise<T>, guard?: () => void, runId?: string): Promise<T> {
  if (prepared.aiDraft?.from !== 'draft') throw new Error('동작 결과를 가져오는 방법을 찾을 수 없습니다')
  return graphLock(prepared.asset, async () => {
    guard?.()
    await assertMotionInputs(prepared)
    const current = await prepared.stage.hasDraft() ? await prepared.stage.readDraft() : null
    if (hashJson(current?.origin ?? null) !== hashJson(prepared.draft?.origin ?? null)) {
      throw new Error('작업본의 시작 판이 바뀌었습니다. 다시 실행해 주세요')
    }
    if (prepared.polish && runId && prepared.task.kind === 'stage' && prepared.task.polish) {
      const state = await readJson(join(prepared.asset.dir, 'runs', runId, 'work', 'polish-result.json')) as PolishState
      // Keep protection for hand edits made while the worker held its own copy.
      const touched = current && prepared.draft ? changedCuts(prepared.draft.document, current.document).changed : []
      const taken = prepared.task.polish.cuts.filter(id => !touched.includes(id))
      await writeJsonAtomic(producerPath(prepared.stage, runId), { tool: workerTool(prepared.worker), taken })
      return accept([{ name: 'polish.json', after: state as unknown as JsonValue }])
    }
    // The draft's original generator still owns the cut plan and review provenance after a cell edit.
    return accept()
  })
}

export async function acceptMotion(
  prepared: PreparedMotionRun, document: PixelDocument, runId: string, guard?: () => void
): Promise<void | SkippedCuts> {
  if (prepared.planned) return acceptPlannedRun(prepared, document, runId, guard)
  let drew = false
  await graphLock(prepared.asset, async () => {
    guard?.()
    if (prepared.drawn) {
      // 4-4 7: a person may paint other cuts while the AI draws; only the sent cuts must be as they were.
      await assertMotionInputs(prepared)
      const current = await prepared.stage.hasDraft() ? await prepared.stage.readDraft() : null
      if (hashJson(current?.origin ?? null) !== hashJson(prepared.draft?.origin ?? null)) throw new Error('작업본의 시작 판이 바뀌었습니다. 다시 그려 주세요.')
      await writeJsonAtomic(producerPath(prepared.stage, runId), { tool: drawnTool(prepared.worker) })
      drew = await acceptDrawnRun(prepared.asset, prepared.stage, prepared.drawn, document, runId, guard)
      return
    }
    await assertMotionStart(prepared)
    const selected = cutIds(prepared.task)
    const { stage, draft } = prepared
    const short = shortParts(prepared.task)
    if (short) {
      if (!draft) throw new Error('새 모양을 넣을 작업본이 없습니다.')
      await acceptShortDraw(prepared.asset, stage, prepared.settings, draft.document, document, short, runId, prepared, guard, prepared.task.kind === 'stage' && prepared.task.skipCutCleanup === true)
      return
    }
    if (selected.length) {
      if (!draft) throw new Error('고칠 작업본을 찾을 수 없습니다.')
      if (prepared.generationKind === 'rig') {
        const layer = findRigLayer(draft.document)
        const index = draft.document.layers.findIndex(({ id }) => id === layer?.id)
        const replacement = document.layers[index]
        if (!layer || replacement?.kind !== 'rig-part' || replacement.id !== layer.id) throw new Error('다시 지을 리그 레이어가 없습니다.')
        const problem = scopeProblem(document, rigScope(draft.document, document), { cuts: selected })
        if (problem) throw new Error(problem)
        const change: EditChange = { type: 'value', path: ['layers', index], before: layer as unknown as JsonValue, after: replacement as unknown as JsonValue }
        if (!isValueChange(change) || documentHash(applyValueChange(draft.document, change, 'forward')) !== documentHash(document)) {
          throw new Error('리그 레이어 밖의 작업본이 바뀌어 결과를 넣지 않았습니다.')
        }
        if (documentHash(draft.document) === documentHash(document)) return
        await writeJsonAtomic(producerPath(stage, runId), { ...await motionGeneration(stage, draft), tool: workerTool(prepared.worker), kind: 'rig' })
        await stage.saveEdit({ author: `run:${runId}`, reason: '고른 리그 컷 다시 짓기', baseHash: documentHash(draft.document), changes: [change], guard })
        return
      }
      const diff = changedCuts(draft.document, document)
      if (diff.added.length || diff.removed.length || diff.reordered || diff.changed.some((id) => !selected.includes(id))) {
        throw new Error('고른 컷 밖의 그림이나 시간이 바뀌어 결과를 넣지 않았습니다.')
      }
      let expected = draft.document
      const changes: EditChange[] = []
      for (const frame of selected) {
        for (const change of restoreCut(expected, document, frame)) {
          if (!isValueChange(change)) throw new Error('지원하지 않는 컷 변경입니다.')
          expected = applyValueChange(expected, change, 'forward')
          changes.push(change)
        }
      }
      if (documentHash(expected) !== documentHash(document)) {
        throw new Error('고른 컷 밖의 그림, 시간 또는 문서가 바뀌어 결과를 넣지 않았습니다.')
      }
      if (!changes.length) return
      await writeJsonAtomic(producerPath(stage, runId), { tool: prepared.selectedRows ? 'codex' : workerTool(prepared.worker) })
      await stage.saveEdit({ author: `run:${runId}`, reason: '고른 컷만 다시 요청', baseHash: documentHash(draft.document), changes, guard })
      return
    }
    // Both launchers generate the fitted sheet with Codex image generation.
    const kind = prepared.settings.plan.kind
    await writeJsonAtomic(producerPath(stage, runId), {
      tool: kind === 'draw' ? 'codex' : kind === 'rig' ? workerTool(prepared.worker) : null, kind, frameIds: document.frames.map(({ id }) => id),
      poses: prepared.settings.plan.rows.map(({ pose }) => pose), rig: prepared.settings.plan.rig
    })
    const replacement = structuredClone(document)
    if (draft) {
      const reference = draft.document
      for (const [i, { id }] of reference.frames.entries()) {
        const image = await renderFrame(reference, { blobs: prepared.asset.blobs }, id, PREVIEW_KINDS)
        replacement.layers.unshift({
          id: `previous-motion-${i + 1}`, name: `이전 손질본 · ${i + 1}번 컷`, visible: false, kind: 'reference',
          image: await prepared.asset.blobs.put(encodePng(image), 'png'),
          x: Math.floor((replacement.width - reference.width) / 2), y: replacement.height - reference.height
        })
      }
    }
    // W60m (상 3): the cells a person painted on the old cuts go back on the new ones (one edit of theirs, undoable).
    // W60m 리뷰 2: with the 손질 of conflicts not chosen yet, which the new build's record would otherwise replace.
    const hand = draft && findRigLayer(replacement) ? [...await handPaint(stage, prepared.asset, draft), ...await pendingHand(stage, draft)] : []
    // W71: a drawn motion's new draft keeps the rig layer hidden, an empty 「그린 컷」 layer and the 기준 cuts filled.
    const drawnDraft = isDrawn(prepared.settings) ? await newDrawnDraft(prepared.asset, (await readPinned(prepared.asset, prepared.inputs[0])).document, replacement) : null
    const made = await stage.replaceDraft(drawnDraft?.document ?? replacement, `run:${runId}`, { inputs: prepared.inputs, startedFrom: prepared.inputs[0], runId }, draft, guard)
    if (drawnDraft) await writeJsonAtomic(drawnPath(stage), drawnDraft.record as unknown as JsonValue)
    const carry = await carryHandPaint(prepared.asset, made.document, hand)
    if (carry.changes.length) {
      await stage.saveEdit({ author: 'human', reason: '손질 다시 얹기', baseHash: documentHash(made.document), changes: carry.changes, guard })
    }
    await writeHandCarry(stage, made, carry)
  })
  if (drew) await recordDrawnChecks(prepared)
}

/**
 * 「그래도 짓기」: a person read a rejected pose review and builds the rig cuts anyway. Only for the first build of the
 * plan and draft the review saw; the plan check still runs and its failures (reach, ground) still stop the build.
 * Called from the app screen only (not an AI tool or the CLI). The person's choice is kept in `pose-overrides.json`.
 */
export async function buildPastPoseReview(
  target: RunStartRequest['target'], input: { runId: string; seenDraftHash: string | null; skipCutCleanup?: boolean },
  options: PrepareStageOptions, onProgress?: (phase: string) => void
): Promise<void> {
  const { stage } = await motionContext(target)
  if (!/^[\w-]+$/.test(input.runId) || !(await exists(poseReviewPath(stage, input.runId)))) throw new Error('넘길 자세 검토 거절이 없습니다.')
  const rejection = await readJson(poseReviewPath(stage, input.runId)) as PoseRejection
  const prepared = await prepareMotionRun({
    target, task: { kind: 'stage', skipCutCleanup: input.skipCutCleanup }, seenDraftHash: input.seenDraftHash,
    worker: { type: 'cli', choice: { tool: rejection.tool, account: null, model: null, effort: null } }
  }, options)
  if (prepared.generationKind !== 'rig') throw new Error('리그로 짓는 캐릭터 동작만 자세 검토를 넘길 수 있습니다.')
  if (rejection.task !== 'stage' || rejection.settingsHash !== hashJson(prepared.settings) ||
      rejection.draftHash !== (prepared.draft ? documentHash(prepared.draft.document) : null)) {
    throw new Error('검토한 뒤에 계획이나 작업본이 바뀌었습니다. 자세 검토를 다시 받아 주세요.')
  }
  if (prepared.settings.model?.blocks?.length) throw new Error('계획 검사에서 막힌 곳(팔다리 닿음, 바닥 줄)은 넘길 수 없습니다.')
  const folder = await mkdtemp(join(tmpdir(), 'aixel-pose-override-'))
  let cutCleanup: { id: string; cells: number }[] | undefined
  try {
    const build = await rigBuildInput(prepared)
    onProgress?.('자세 그림 검사 중')
    await planRigMotion(build, join(folder, 'plan'), prepared)
    onProgress?.(`자세 그림 짓는 중(${build.cuts.length}컷)`)
    const result = await buildRigMotion(build, join(folder, 'rig'), prepared, (await prepared.stage.latestVersion())?.document)
    const { document, failures, skipped } = result
    cutCleanup = result.cutCleanup
    await recordPoseChecks(prepared, document, failures, skipped)
    await acceptMotion(prepared, document, rejection.runId)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  const record = {
    runId: rejection.runId, at: rejection.at, tool: rejection.tool, note: rejection.note, by: 'human' as const,
    builtAt: new Date().toISOString(), ...(cutCleanup && { cutCleanup })
  }
  await writeJsonAtomic(poseOverridesPath(stage), [...await readPoseOverrides(stage), record])
}

export async function motionPreview(document: PixelDocument, ctx: { blobs: BlobStore }): Promise<string> {
  const columns = columnsFor(document.frames.length)
  const grid = blankImage(document.width * columns, document.height * Math.ceil(document.frames.length / columns))
  for (const [i, frame] of document.frames.entries()) {
    const image = await renderFrame(document, ctx, frame.id, PREVIEW_KINDS)
    paste(grid, image, i % columns * document.width, Math.floor(i / columns) * document.height)
  }
  return pngUrl(encodePng(grid))
}
