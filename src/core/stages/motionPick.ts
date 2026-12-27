/**
 * What the character's motion screen needs to start a motion, and the record (`pick.json`) of an old press that turned
 * 부위 into cuts. A press that stopped can still go on; a new motion is drawn from its poses instead (W166). The runs
 * themselves are started by the main process (`src/main/motionPick.ts`).
 */
import { dirname, join } from 'node:path'
import { DIRECTION_WORDS, DIRECTIONS_STAGE, directionPartsLabel, directionPartsStage, RIG_STAGE_LABELS, type Direction, type RigStageId } from '../../shared/rig'
import { characterViewpoint, fitFacing, MANNEQUIN_STAGE, MANNEQUIN_STAGE_LABEL, type MannequinFit } from '../../shared/mannequin'
import { motionFit, motionMatch } from '../../shared/bodyMotion'
import { bodyDefaultsFor } from '../../shared/bodyMotionDefaults'
import { cutPose, motionLength, MS_LIMIT, type MotionDoc } from '../../shared/mannequinMotion'
import { followsValues } from '../../shared/motionTemplates'
import { MODEL_FIRST, type PickInfo, type PickJob, type PickReplan, type PickReplanCut, type PickStep } from '../../shared/motions'
import { HELD_ARMS, type HeldArm } from '../../shared/heldArm'
import { RUN_TOOL_LABELS } from '../../shared/runs'
import type { CharacterGoal } from '../../shared/characterTasks'
import { saveAssetGoal, type AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { addLibraryMotion, dropNewLibraryMotion, libraryVersionInfo, parseLibraryDoc, readLibraryVersion, sameLibraryMotion } from '../mannequinLibrary'
import type { PixelDocument } from '../methods/pixel/document'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { StageStore } from '../stage'
import { withStageLock } from '../stageLock'
import { directionDefaults, JOINTS, PARTS, stageAsset } from './character'
import { isDrawn, missingCuts, readDrawn } from './drawnCuts'
import { addModelDirections, motionSourceLine, planFromModel, savedLoopPictures, templateMade } from './modelMotion'
import { characterModel, modelOptions, rigRefreshStage } from './modelOffer'
import { basisReference, currentRejection, latestReference, motionStageId, poseNoteView, readMotion, sameSource, settingsPath } from './motions'
import { heldArmOf, saveHeldArm } from './heldArm'
import { readMotionDrafts } from './motionDraft'
import { rigLayer } from './rigStages'
import { graphLock, readPinned } from './state'
import { curlingNow } from './taskInputs'

type PythonOptions = { resourceRoot: string; pythonPath?: string }
type AssetTarget = { root: string; assetId: string }

const pickPath = (stage: StageStore<PixelDocument>): string => join(dirname(settingsPath(stage)), 'pick.json')

/** The base motion stage of a name (its direction motions are `<name>-<dir>`), or null when there is none. */
function baseStage(asset: AssetHandle, name: string): StageStore<PixelDocument> | null {
  const id = Object.entries(asset.meta.motions).find(([other]) => other.toLowerCase() === name.toLowerCase())?.[1]
  return id ? new StageStore<PixelDocument>(asset, motionStageId(id)) : null
}

async function readJob(asset: AssetHandle, name: string): Promise<PickJob | null> {
  const stage = baseStage(asset, name)
  return stage && await exists(pickPath(stage)) ? await readJson(pickPath(stage)) as PickJob : null
}

/** The 모형 the screen shows: the one the 06 was jointed from, else the newest confirmed 모형. */
async function screenModel(asset: AssetHandle): Promise<{ fit: MannequinFit; canvas: { width: number; height: number }; rigRefresh?: RigStageId } | null> {
  const rig = await new StageStore<PixelDocument>(asset, PARTS).latestVersion()
  const model = rig ? await characterModel(asset, rig).catch(() => null) : null
  const version = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
  const fit = model?.fit ?? (version && mannequinLayer(version.document)?.layer.mannequin)
  if (!fit || !version) return null
  const rigRefresh = rig && model ? await rigRefreshStage(asset, rig, model.fit).catch(() => undefined) : undefined
  return { fit: motionFit(await curlingNow(asset, fit), asset.meta.initialPose), canvas: { width: version.document.width, height: version.document.height }, ...(rigRefresh && { rigRefresh }) }
}

/** What runs a step through: 05, 06 and each drawn direction's 08, with their confirmed 판. */
async function readySteps(asset: AssetHandle): Promise<PickInfo['ready']> {
  const latest = async (stageId: string) => (await new StageStore<PixelDocument>(asset, stageId).latestVersion())?.version ?? null
  const steps: PickInfo['ready'] = [
    { stageId: MANNEQUIN_STAGE, label: MANNEQUIN_STAGE_LABEL, version: await latest(MANNEQUIN_STAGE) },
    { stageId: JOINTS, label: RIG_STAGE_LABELS[JOINTS], version: await latest(JOINTS) },
    { stageId: PARTS, label: RIG_STAGE_LABELS[PARTS], version: await latest(PARTS) }
  ]
  for (const dir of asset.meta.directionParts ?? []) {
    steps.push({ stageId: directionPartsStage(dir), label: directionPartsLabel(dir), version: await latest(directionPartsStage(dir)) })
  }
  return steps
}

/**
 * Each step of a press: built (its cuts are there for the inputs fixed at the start), or what it waits on. The run
 * state (queued, running) is added by the main process, which knows the queue.
 */
const replanCuts = (doc: MotionDoc): PickReplanCut[] => doc.cuts.map(({ id, label }) => ({ id, label, pose: !!doc.keys[id], hit: doc.hit?.cutId === id }))

async function jobSteps(asset: AssetHandle, job: PickJob, options?: PythonOptions): Promise<PickStep[]> {
  return Promise.all(job.stages.map(async ({ stageId, dir }) => {
    const stage = new StageStore<PixelDocument>(asset, stageId)
    const label = dir ? DIRECTION_WORDS[dir] : '기준 방향'
    if (!(await exists(settingsPath(stage)))) return { stageId, dir, label, state: 'stopped' as const, text: '동작이 지워졌습니다' }
    const settings = await readMotion(stage)
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    if (draft && sameSource(draft.origin?.inputs[0] ?? settings.source, settings.source) && isDrawn(settings)) {
      // W71: a drawn direction is built when every cut is drawn; with pose pictures only, 「이어서 짓기」 draws the rest.
      const record = await readDrawn(stage)
      const total = draft.document.frames.length
      const missing = missingCuts(draft.document, record).length
      if (missing) {
        const done = total - missing
        const what = done === 0 || draft.document.frames.every(({ id }) => record.cuts[id]?.by !== 'ai') ? '자세 그림만 지음' : `일부 컷 비어 있음 · ${done}/${total}컷 그림`
        const why = job.stop?.stageId === stageId ? ` · 컷 그리기 멈춤: ${job.stop.text}` : ''
        return { stageId, dir, label, state: 'stopped' as const, text: `${what}${why}`, retry: true, drawn: { done, total } }
      }
    }
    if (draft && sameSource(draft.origin?.inputs[0] ?? settings.source, settings.source)) {
      // W56a: a 기본 동작's after-review that did not read it as asked is said beside 「지음」; it stops nothing.
      const note = await poseNoteView(stage, draft)
      return { stageId, dir, label, state: 'built' as const, text: note?.ok === false ? '자세 검토 알림 있음' : '지음' }
    }
    const model = settings.model
    const blocks = model?.blocks
    if (model && blocks?.length) {
      const loop = await savedLoopPictures(asset, settings, options).catch(() => undefined)
      const doc = loop && !draft && !(await stage.latestVersion())
        ? await readLibraryVersion(asset.lib, 'motion', model.motionId, model.version).catch(() => null) : null
      return { stageId, dir, label, state: 'stopped' as const, planBlocked: true, loop,
        ...(doc?.kind === 'motion' && { replan: { hash: model.hash, cuts: replanCuts(doc) } }),
        text: `계획 검사에서 막힘: ${blocks.join(' / ')}` }
    }
    // A refused pose review waits on a person (the motion's 「그래도 짓기」 or 「다시 검토」), not on 「이어서 짓기」.
    // W56a: a 기본 동작 is built by the app without one, so an old refusal of it does not stop the press.
    const refused = await templateMade(asset, settings.model) ? null : await currentRejection(stage, settings, draft)
    if (refused) return { stageId, dir, label, state: 'stopped' as const, refused: true, text: `${RUN_TOOL_LABELS[refused.tool]} 자세 검토가 짓기를 거절했습니다. 이 방향을 열어 까닭을 보고 「그래도 짓기」나 다시 검토를 골라 주세요. 까닭: ${refused.note}` }
    // 리뷰 5: the direction where the press stopped says so (and why), not 「짓기 전」; pressing again runs it again.
    if (job.stop?.stageId === stageId) return { stageId, dir, label, state: 'stopped' as const, text: job.stop.text, retry: true }
    return { stageId, dir, label, state: 'waiting' as const, text: '짓기 전' }
  }))
}

export async function pickStatus(asset: AssetHandle, job: PickJob, options?: PythonOptions): Promise<PickJob & { steps: PickStep[] }> {
  const steps = await jobSteps(asset, job, options)
  const stop = job.stop?.stageId && steps.some((step) => step.stageId === job.stop!.stageId && step.state === 'built') ? null : job.stop
  return { ...job, stop, later: pendingDirections(asset, job), steps }
}

/** Include directions added after this job was started, without changing its pinned motion or built stages. */
function pendingDirections(asset: AssetHandle, job: PickJob): Direction[] {
  const existing = new Set(job.stages.map(({ dir }) => dir))
  return [...new Set([...job.later, ...(asset.meta.directionParts ?? [])])].filter((dir) => !existing.has(dir))
}

/** Without a confirmed 모형 the 새 동작 place still opens once there is a 기준 그림; it sends the person to 「모형 맞추기」. */
const planOnly = async (asset: AssetHandle): Promise<Pick<PickInfo, 'planOnly'>> => await basisReference(asset) ? { planOnly: true } : {}

/** The 「동작 고르기」 part of the motion list, or undefined for a character without a 모형. */
export async function pickInfo(asset: AssetHandle, python?: PythonOptions): Promise<PickInfo | undefined> {
  if (!asset.meta.partRig || !asset.meta.mannequin) {
    const plan = await planOnly(asset)
    return plan.planOnly ? { fit: null, canvas: null, directions: [], ready: [], options: [], why: MODEL_FIRST, jobs: [], ...plan } : undefined
  }
  const ready = await readySteps(asset)
  const model = await screenModel(asset)
  if (!model) return { fit: null, canvas: null, directions: [], ready, options: [], why: '모형 단계를 먼저 확정해 주세요. 동작은 캐릭터의 모형으로 미리 봅니다', jobs: [], ...await planOnly(asset) }
  const { fit } = model
  const defaults = pickDefaults(fit)
  // M10f: the drawn directions turn the model from the direction 07 drew first (its base).
  const pictures = await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion()
  const base = pictures?.document.directions?.base
  const directions: PickInfo['directions'] = [{ dir: null, label: '기준 방향', fit }]
  for (const dir of asset.meta.directionParts ?? []) {
    const rig = await latestReference(asset, 'rig', dir)
    const placed = rig ? (await characterModel(asset, rig)).fit : pictures?.document.directions?.placements?.[dir]?.fit
    if (placed || base) directions.push({ dir, label: DIRECTION_WORDS[dir], fit: placed ? await curlingNow(asset, placed) : fitFacing(fit, base!, dir) })
  }
  const offered = await modelOptions(asset)
  const options = await Promise.all(offered.options.map(async (option) => {
    const doc = await readLibraryVersion(asset.lib, 'motion', option.id, option.version) as MotionDoc
    const { matched, total } = motionMatch(doc, fit)
    const info = await libraryVersionInfo(asset.lib, 'motion', option.id, option.version).catch(() => null)
    return { ...option, doc, totalMs: motionLength(doc.cuts), parts: { match: matched, total }, fromTemplate: !!doc.from && followsValues(doc),
      ...(info?.confirmedAt ? { confirmedAt: info.confirmedAt } : {}), ...(info?.madeFor ? { madeFor: info.madeFor } : {}) }
  }))
  const jobs: PickInfo['jobs'] = []
  for (const name of Object.keys(asset.meta.motions)) {
    const job = await readJob(asset, name)
    if (job && job.name === name) jobs.push(await pickStatus(asset, job, python))
  }
  const parts = await new StageStore<PixelDocument>(asset, PARTS).latestVersion()
  const layer = parts ? rigLayer(parts.document) : undefined
  const held = await heldArmOf(asset, layer)
  const drafts = await readMotionDrafts(asset)
  const drafted = new Set(drafts.map((d) => d.libraryId))
  const defaultDocuments = new Set(defaults.map(({ doc }) => hashJson({ ...parseLibraryDoc(doc, doc.name), name: '' })))
  const libraryOptions = options.filter(({ id, doc }) => drafted.has(id) || !defaultDocuments.has(hashJson({ ...doc, name: '' })))
  return { ...model, directions, ready, options: libraryOptions.map((o) => drafted.has(o.id) ? { ...o, aiDraft: true as const } : o),
    why: ready[2].version === null ? '부위를 확정하면 이 캐릭터에 지을 수 있습니다' : null, jobs,
    ...(held ? { held } : {}), ...(drafts.length ? { drafts } : {}),
    // W99 k4 리뷰 12: before the 자세 is first confirmed, the AI plan opens on the 기준 판 alone. A confirmed 자세 being
    // edited holds 새 동작 until it is worked out again (W81 리뷰 1), as before.
    ...(ready[2].version === null ? await planOnly(asset) : {}) }
}

/**
 * 「이어서 짓기」 (리뷰 1): the press `name` again, its inputs as fixed at the start; built directions are kept and only
 * the rest run. 리뷰 3: a drawn direction whose 08 was confirmed since then is added now, from the same motion 판.
 */
export async function resumePick(target: AssetTarget, name: string, options: PythonOptions): Promise<{ job: PickJob; resumed: boolean }> {
  const asset = await stageAsset(target)
  const job = await readJob(asset, name)
  const base = baseStage(asset, name)
  if (!job || !base) throw new Error(`이어서 지을 동작이 없습니다: ${name}`)
  const pending = pendingDirections(asset, job)
  if (!pending.length) return { job, resumed: true }
  const { added, later } = await addModelDirections(target, job.name, pending, options)
  const next: PickJob = { ...job, stages: [...job.stages, ...added], later }
  await writeJsonAtomic(pickPath(base), next)
  return { job: next, resumed: true }
}

export async function replanPick(target: AssetTarget, name: string, change: PickReplan, options: PythonOptions,
  confirmLoss: (removed: (PickReplanCut & { number: number })[]) => Promise<boolean>
): Promise<boolean> {
  const asset = await stageAsset(target)
  const job = await readJob(asset, name)
  const item = job?.stages.find(({ stageId }) => stageId === change.stageId)
  if (!job || !item) throw new Error('다시 계획할 반복 동작이 없습니다')
  const stage = new StageStore<PixelDocument>(asset, item.stageId)
  if (await stage.hasDraft() || await stage.latestVersion()) throw new Error('이미 그림이 있는 방향은 컷 수를 바꿀 수 없습니다')
  const settings = await readMotion(stage)
  const model = settings.model
  if (!model || model.hash !== change.hash) throw new Error('동작 계획이 바뀌었습니다. 다시 확인해 주세요')
  if (!(await savedLoopPictures(asset, settings, options))) throw new Error('다시 계획할 반복 동작이 없습니다')
  const original = await readLibraryVersion(asset.lib, 'motion', model.motionId, model.version)
  if (original.kind !== 'motion') throw new Error('모형 동작이 아닙니다')
  const keep = new Set(change.keep)
  const kept = original.cuts.filter(({ id }) => keep.has(id))
  if (kept.length !== keep.size || kept.length < 2 || kept.length >= original.cuts.length) throw new Error('남길 컷을 두 개 이상 골라 주세요')
  const removed = replanCuts(original).map((cut, i) => ({ ...cut, number: i + 1 }))
    .filter(({ id, pose, hit }) => !keep.has(id) && (pose || hit))
  if (removed.length && !await confirmLoss(removed)) return false

  return graphLock(asset, () => withStageLock(join(asset.dir, '.export-lock'), async () => {
    if (await stage.hasDraft() || await stage.latestVersion()) throw new Error('이미 그림이 있는 방향은 컷 수를 바꿀 수 없습니다')
    if (!(await exists(settingsPath(stage))) || hashJson(await readMotion(stage)) !== hashJson(settings)) {
      throw new Error('동작 계획이 바뀌었습니다. 다시 확인해 주세요')
    }
    const cuts = kept.map((cut) => ({ ...cut }))
    let recipient = cuts[0]
    const byId = new Map(cuts.map((cut) => [cut.id, cut]))
    for (const cut of original.cuts) {
      const keptCut = byId.get(cut.id)
      if (keptCut) recipient = keptCut
      else recipient.ms = Math.min(MS_LIMIT.max, recipient.ms + cut.ms)
    }
    const keys = Object.fromEntries(cuts.filter(({ id }) => original.keys[id]).map(({ id }) => [id, original.keys[id]]))
    const firstId = cuts[0].id
    keys[firstId] ??= { pose: cutPose(original, original.cuts.findIndex(({ id }) => id === firstId)), ease: 'linear' }
    const edited: MotionDoc = { ...original, cuts, keys, hit: original.hit && keep.has(original.hit.cutId) ? original.hit : null, from: undefined }
    const source = await readPinned(asset, settings.source)
    const { fit } = await characterModel(asset, { stageId: source.stageId, inputs: [model.mannequin, ...source.inputs] })
    const planned = await planFromModel(asset, source.document, { ...fit, motionRest: model.motionRest, newWalk: model.newWalk }, edited, options)
    const same = await sameLibraryMotion(asset.lib, 'shorter-motion', edited)
    const saved = same ?? await addLibraryMotion(asset.lib, 'shorter-motion', edited, true, [characterViewpoint(await directionDefaults(asset), asset.meta).camera], asset.meta.name)
    const version = saved.version!
    const { dir } = item
    try {
      const doc = await readLibraryVersion(asset.lib, 'motion', saved.id, version) as MotionDoc
      await writeJsonAtomic(settingsPath(stage), {
        ...settings, plan: planned.plan,
        request: { ...settings.request, frameCount: cuts.length, description: `${motionSourceLine(doc, version, job.name)}${dir ? ` 「${job.name}」의 ${DIRECTION_WORDS[dir]} 방향 동작입니다.` : ''}` },
        model: { ...model, motionId: saved.id, version, hash: hashJson(doc), cutIds: cuts.map(({ id }) => id), notes: planned.notes, cutNotes: planned.cutNotes, blocks: planned.blocks,
          loop: planned.loop, shapes: planned.shapes, shortBase: undefined, shortDrawn: undefined }
      })
    } catch (error) {
      if (!same) await dropNewLibraryMotion(asset.lib, saved.id)
      throw error
    }
    return true
  }))
}

/** Writes why the press stopped (or null when it goes on), so the screen says it after the app opens again. */
export async function notePickStop(target: AssetTarget, name: string, stop: PickJob['stop']): Promise<void> {
  const asset = await stageAsset(target)
  const job = await readJob(asset, name)
  const stage = baseStage(asset, name)
  if (!job || !stage) return
  await writeJsonAtomic(pickPath(stage), { ...job, stop })
}

export async function readPick(target: AssetTarget, name: string, options?: PythonOptions): Promise<(PickJob & { steps: PickStep[] }) | null> {
  const asset = await stageAsset(target)
  const job = await readJob(asset, name)
  return job ? pickStatus(asset, job, options) : null
}

function pickDefaults(fit: MannequinFit) {
  return fit.template === 'humanoid' || fit.template === 'quadruped' ? [] : bodyDefaultsFor(fit)
}

export async function setGoal(target: AssetTarget, goal: CharacterGoal): Promise<void> {
  if (goal !== 'stand' && goal !== 'move') throw new Error('알 수 없는 캐릭터 목표입니다.')
  const first = await stageAsset(target)
  if (first.meta.kind !== 'character' || first.meta.method !== 'pixel') throw new Error('픽셀 캐릭터만 목표를 고를 수 있습니다.')
  await graphLock(first, () => saveAssetGoal(first.dir, goal))
}

/** M51 「들고 있는 팔」: the person's choice, kept on the character for every motion built from now on. */
export async function setHeldArm(target: AssetTarget, arm: HeldArm): Promise<void> {
  if (!HELD_ARMS.includes(arm)) throw new Error(`모르는 팔입니다: ${String(arm)}`)
  // M51 리뷰 1: through the graph lock, so a build that read the meta earlier cannot write the old choice back over it.
  const first = await stageAsset(target)
  await graphLock(first, async () => saveHeldArm(await stageAsset(target), arm))
}
