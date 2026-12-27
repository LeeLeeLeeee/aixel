import { configurationRoot } from '../asset'
import { join } from 'node:path'
import { presetForView } from '../../shared/basicMotions'
import { defaultMotions, MS_LIMIT, type MotionDoc } from '../../shared/mannequinMotion'
import { motionFileNameBad, type MotionSummary } from '../../shared/motions'
import { isGameMotionName } from '../../shared/gameMotionNames'
import { strikingHand } from '../../shared/heldArm'
import { bodyPlanFor } from '../../shared/bodyPlan'
import { projectMotion } from '../../shared/motionPoseChecks'
import { changedCutOrder, changedCutsMessage, cutFit, drawnWhole, hasWorkedPoseCuts, idleCutsLocked, modelSendNoBase, modelSendRedraw, noIdleTemplate, restoreCutOrder, poseOrigin, poseDirections, poseDirectionFit, newWalkLook, NEW_WALK_DIRECTIONS, remadeDirections, replacesWalk, type PoseCopy, type PoseSession, type PoseAction } from '../../shared/motionPose'
import { sketchMotion } from '../../shared/motionSketch'
import { groundBody } from '../../shared/physicsFix'
import { basisOf, defaultValues, templateById, templateMotion, templatesFor } from '../../shared/motionTemplates'
import { characterViewpoint, defaultView, type MannequinFit } from '../../shared/mannequin'
import { DIRECTIONS_STAGE, type Direction } from '../../shared/rig'
import exaggeration from '../../../resources/rules/motionExaggerate.json'
import physics from '../../../resources/rules/motionPhysics.json'
import type { AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { actLibraryDoc, addLibraryMotion, draftMotion, openLibraryDoc, readLibraryVersion } from '../mannequinLibrary'
import { directionDefaults, stageAsset } from './character'
import { draftBody } from './motionDraft'
import { graphLock } from './state'
import { motionForBody, motionMatch, onPlanOf } from '../../shared/bodyMotion'
import { actionMotions } from '../../shared/actionMotions'
import { bodyDefaultsFor } from '../../shared/bodyMotionDefaults'
import { StageStore } from '../stage'
import type { PixelDocument } from '../methods/pixel/document'
import { drawnReference, latestReference, motionStageId, readMotion, type MotionSettings } from './motions'
import { addModelDirections, modelMotionNameProblem, takeModelVersion, type PoseProjection } from './modelMotion'
import { planWithDraftTimes } from './plannedMotion'
import { widenPlan } from './planCanvas'
import { levelShare, poseRoomOf, poseSheetPictures, savePoseMotions } from './poseMotion'
import { draftPictures } from './motionDraftPicture'
import { characterModel } from './modelOffer'
import { readSketch } from './motionSketch'
import { drawnHeldArm } from './heldArm'
import { curlingNow } from './taskInputs'

type Target = { root: string; assetId: string }
type Options = { resourceRoot: string; pythonPath?: string }
interface Look {
  copies: PoseCopy[]
  exaggeration: Partial<Record<Direction, number>>
}
const path = (asset: AssetHandle) => join(configurationRoot(asset), 'motion-look.json')
export async function lookOf(asset: AssetHandle): Promise<Look> {
  const saved = await exists(path(asset)) ? await readJson(path(asset)) as Partial<Look> : {}
  return { copies: [], exaggeration: {}, ...saved }
}

export function isPoseCopy(settings: MotionSettings, copy: PoseCopy): boolean {
  const made = settings.aiPlan?.pose ?? settings.model
  return made?.motionId === copy.id && made.version === copy.version &&
    (settings.of ?? settings.request.name) === copy.name
}

export async function poseContext(asset: AssetHandle, id?: string): Promise<PoseSession> {
  const { fit, weapon, held } = await draftBody(asset)
  const defaults = await directionDefaults(asset)
  const { camera, base } = characterViewpoint(defaults, asset.meta)
  const look = await lookOf(asset)
  const copy = look.copies.find(c => c.id === id)
  if (id && !copy) throw new Error('이 캐릭터의 동작 사본이 아닙니다.')
  const dirs = poseDirections(camera, base)
  const pictures = dirs.length > 1 && await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion()
  const placements = pictures ? pictures.document.directions?.placements : undefined
  const registration = async (dir?: Direction) => {
    if (!copy?.version) return
    const stage = asset.meta.motions[dir ? `${copy.name}-${dir}` : copy.name]
    if (!stage) return
    const store = new StageStore<PixelDocument>(asset, motionStageId(stage))
    const settings = await readMotion(store)
    if (settings.dir !== dir || !isPoseCopy(settings, copy)) return
    if (settings.aiPlan?.pose) return { registered: true, redrawn: true as const, stageId: store.stageId, ...(await store.hasDraft() && { drawn: true as const }) }
    if (!await exists(join(store.dir, 'polish.json'))) return { registered: true, stageId: store.stageId }
    const polishedIds = (await store.readDraft()).document.frames.map(f => f.id)
    return { registered: true, stageId: store.stageId, polishedStage: store.stageId, polishedIds }
  }
  // A motion made again keeps the directions not asked for with the old copy, and the new copy has the rest.
  const newer = copy && look.copies.slice(look.copies.indexOf(copy) + 1).find(c => c.legacyStage && c.version && c.name === copy.name)
  const keeps = (dir: Direction) => !!copy && !!asset.meta.motions[dir === base ? copy.name : `${copy.name}-${dir}`] &&
    (!!newer || (!!copy.legacyStage && dir !== base && !remadeDirections(copy).includes(dir)))
  const directions = await Promise.all(dirs.map(async ({ dir, flip }, i) => {
    const source = !flip && (!i || asset.meta.directionParts?.includes(dir)) && await latestReference(asset, 'rig', i ? dir : undefined)
    const rigFit = i && source ? (await characterModel(asset, source)).fit : undefined
    const placed = i && !flip ? rigFit ?? placements?.[dir]?.fit : undefined
    const own = flip ? undefined : await registration(i ? dir : undefined)
    return {
      dir, flip, ...own, ...(!flip && !own && keeps(dir) && { kept: true as const }),
      ...(!flip && { carry: await drawnHeldArm(asset, i ? dir : undefined) }),
      ready: !!source, drawable: !flip && !!await drawnReference(asset, i ? dir : undefined), ...(placed && { fit: await curlingNow(asset, placed) }),
      amount: look.exaggeration[flip ?? dir] ?? exaggeration.default
    }
  }))
  let modelSendWhy: string | undefined
  if (!directions[0].drawable) modelSendWhy = modelSendNoBase
  else if (copy) {
    const versions = await Promise.all(directions.map(({ dir, flip }, i) => {
      const stage = !flip && asset.meta.motions[i ? `${copy.name}-${dir}` : copy.name]
      return stage ? new StageStore(asset, motionStageId(stage)).listVersions() : []
    }))
    if (copy.legacyStage || versions.some(list => list.length)) modelSendWhy = modelSendRedraw
  }
  const view = defaultView(camera, dirs[0].dir)
  // W166: a side character's 모형 fitted as if seen from above stands too tall when seen level, so its cuts left the canvas.
  const scale = camera === 'side' && fit.view.elevation ? fit.scale * levelShare({ ...fit, view }, fit.view.elevation) : fit.scale
  const session: PoseSession = { fit: { ...fit, scale, motionRest: copy ? copy.motionRest : fit.motionRest, view }, camera, weapon, ...(held && { held }), directions, copies: look.copies, modelSendWhy,
    view: id ? await openLibraryDoc(asset.lib, 'motion', id) : undefined }
  return session
}

export async function previewDirections(asset: AssetHandle, session: PoseSession, doc: MotionDoc, options: Options) {
  const whole = drawnWhole(session)
  const { directions } = session
  return Promise.all(directions.map(async (direction, i) => {
    if (direction.flip || direction.kept) return direction
    const facing = poseDirectionFit(session, direction)
    try {
      // W126: a motion drawn whole shows the model sheet itself; no picture is put together from the parts.
      if (whole && direction.drawable) return { ...direction, ...await poseSheetPictures(asset, { ...session, view: { ...session.view!, document: doc } }, i ? direction.dir : undefined) }
      const setup = direction.ready ? (await latestReference(asset, 'rig', i ? direction.dir : undefined))?.document : undefined
      return { ...direction, ...await draftPictures(asset, setup, facing, doc, direction.amount, options) }
    } catch (error) {
      return { ...direction, error: error instanceof Error ? error.message : String(error) }
    }
  }))
}

/** On the same body the keys stay as saved: each view fills in this character's own standing pose when it is drawn. */
function motionFor(source: MotionDoc, fit: MannequinFit): MotionDoc {
  const match = motionMatch(source, fit)
  return match.same ? onPlanOf(source, fit) : motionForBody(source, fit, match)
}

async function createCopy(asset: AssetHandle, action: Extract<PoseAction, { type: 'create' | 'migrate' }>) {
  const input = action.type === 'create' ? action : { type: 'create' as const, name: action.name, request: '' }
  const legacyStage = action.type === 'migrate' ? asset.meta.motions[action.name] : undefined
  const sheet = legacyStage ? new StageStore<PixelDocument>(asset, motionStageId(legacyStage)) : undefined
  const legacy = sheet && await readMotion(sheet)
  if (action.type === 'migrate' && !legacy) throw new Error('기준 방향 동작이 없습니다.')
  const name = input.name.trim().normalize('NFC')
  if (motionFileNameBad(name)) throw new Error('PNG 파일 이름으로 쓸 수 있는 동작 이름을 입력해 주세요.')
  const session = await poseContext(asset)
  const { fit, directions, weapon, held } = session
  const look = await lookOf(asset)
  const made = legacy && look.copies.find(c => isPoseCopy(legacy, c))
  const taken = [...Object.keys(asset.meta.motions), ...look.copies.map(c => c.name)].filter(n => !legacy || n !== name)
  if (taken.some(n => n.normalize('NFC').toLowerCase() === name.toLowerCase())) throw new Error('같은 이름의 동작이 있습니다.')
  if (!legacy && directions[0].ready) {
    const problem = await modelMotionNameProblem(asset, name)
    if (problem) throw new Error(problem)
  }
  const viewpoint = legacy ? undefined : session.camera
  const template = templatesFor(fit, viewpoint).find(t => input.template ? t.id === input.template : t.name === name)
  const source = input.source && (input.source.version ? await readLibraryVersion(asset.lib, 'motion', input.source.id, input.source.version) : await draftMotion(asset.lib, input.source.id))
  if (source && source.kind !== 'motion') throw new Error('몸 틀이 다릅니다.')
  const empty: MotionDoc = {
    kind: 'motion', template: fit.template, templateVersion: fit.templateVersion, name, travel: 0, loop: false, hit: null,
    cuts: ['c1', 'c2'].map(id => ({ id, label: '', ms: 100 })),
    keys: { c1: { pose: {}, ease: 'linear' }, c2: { pose: {}, ease: 'step' } }
  }
  const model = legacy?.model && await readLibraryVersion(asset.lib, 'motion', legacy.model.motionId, legacy.model.version).catch(() => null)
  const old = model?.kind === 'motion' ? motionFor(model, fit) : null
  const planned = !!legacy?.aiPlan?.cuts.length
  if (legacy?.aiPlan && planned && sheet) {
    const draft = await sheet.hasDraft() ? (await sheet.readDraft()).document : null
    const body = bodyPlanFor(fit)
    empty.loop = legacy.request.loop
    empty.cuts = planWithDraftTimes(legacy.aiPlan, draft).cuts.map(({ cutId, durationMs, poseText, grounded, supportFoot }) => ({
      id: cutId, ms: durationMs, label: poseText, air: !grounded,
      support: grounded ? body.contacts.filter(id => !supportFoot || body.parts.find(p => p.id === id)?.side === supportFoot[0]) : []
    }))
    empty.keys = Object.fromEntries(empty.cuts.map(c => [c.id, { pose: {}, ease: 'linear' }]))
  } else if (legacy && sheet) {
    // Drawn over turned parts: its library motion has the poses, else its cuts' times and words are kept.
    const frames = await sheet.hasDraft() ? (await sheet.readDraft()).document.frames : []
    const ms = (i: number, planned: number) => Math.max(MS_LIMIT.min, Math.min(MS_LIMIT.max, frames[i]?.durationMs ?? planned))
    if (old && frames.length === old.cuts.length) old.cuts = old.cuts.map((c, i) => ({ ...c, ms: ms(i, c.ms) }))
    const { rows } = legacy.plan
    empty.loop = legacy.request.loop
    if (rows.length) {
      empty.cuts = rows.map(({ pose, durationMs }, i) => ({ id: `c${i + 1}`, label: pose, ms: ms(i, durationMs) }))
      empty.keys = Object.fromEntries(empty.cuts.map(c => [c.id, { pose: {}, ease: 'linear' }]))
    }
  }
  const sketch = input.sketch ? await readSketch(asset, input.sketch) : null
  if (input.sketch && !sketch) throw new Error('시안을 찾지 못했습니다')
  const preset = input.preset && [...defaultMotions(fit.template), ...bodyDefaultsFor(fit), ...actionMotions(fit)].find(p => p.id === input.preset)
  const chosen = sketch ? sketchMotion(sketch.sketch, fit) : old ?? (
    legacy && (planned || legacy.plan.rows.length) ? empty
    : source ? motionFor(source, fit)
    : preset ? presetForView(preset, viewpoint)
    : template ? templateMotion(template, input.values ?? defaultValues(template, weapon), basisOf(fit, strikingHand(input.arm ? { arm: input.arm } : held)), true)
    : empty)
  const draft = onPlanOf(chosen, fit)
  const onBody = !legacy && !sketch && !source && (input.preset === 'humanoid-roll' || draft.from?.template === 'humanoid-fall')
  const doc = onBody ? groundBody(fit, draft, {}) : draft
  const { id } = await addLibraryMotion(asset.lib, 'motion-pose', { ...doc, name }, false, [session.camera])
  look.copies.push({ name, id, motionRest: fit.motionRest, ...(legacy ? made?.frontWalk && { frontWalk: true, sideWalk: made.sideWalk } : newWalkLook(doc)),
    // The words of a motion from a library one only say which it was.
    request: legacy ? legacy.model ? made?.request ?? '' : legacy.request.description : input.request.trim(), origin: legacy ? `sheet:${legacyStage}` : poseOrigin(input), ...(input.sketch && { sketch: input.sketch }), ...(legacy && { legacyStage, redraws: [] }) })
  await writeJsonAtomic(path(asset), look)
  return id
}

/** The copy an older motion is made again from, made when there is none yet. `dir` is made again with it. */
async function openMigration(asset: AssetHandle, action: Extract<PoseAction, { type: 'migrate' }>): Promise<string> {
  const stageId = asset.meta.motions[action.name]
  const id = (await lookOf(asset)).copies.findLast(c => c.name === action.name && !!stageId && c.origin === `sheet:${stageId}`)?.id ?? await createCopy(asset, action)
  if (!action.dir) return id
  const look = await lookOf(asset)
  const copy = look.copies.find(c => c.id === id)!
  copy.redraws = [...new Set([...copy.redraws ?? [], action.dir])]
  await writeJsonAtomic(path(asset), look)
  return id
}

/** W117: the walk `name` when it is from the app's 걷기 틀 on a top-down person and has the look from before W111. */
export async function oldWalk(asset: AssetHandle, name: string) {
  const stageId = asset.meta.motions[name]
  if (!stageId || !asset.meta.partRig) return null
  const stage = new StageStore<PixelDocument>(asset, motionStageId(stageId))
  const settings = await readMotion(stage)
  const { model } = settings
  if (!model || settings.dir) return null
  const { camera, base } = characterViewpoint(await directionDefaults(asset), asset.meta)
  if (camera !== 'top-down' || base !== 's') return null
  const { copies } = await lookOf(asset)
  const copy = copies.find(c => isPoseCopy(settings, c))
  if (copy?.frontWalk) return null
  const doc = await readLibraryVersion(asset.lib, 'motion', model.motionId, model.version).catch(() => null)
  if (doc?.kind !== 'motion' || doc.from?.template !== 'humanoid-walk') return null
  // A copy's own draft also holds what was changed after its last 판.
  const draft = copy && (await openLibraryDoc(asset.lib, 'motion', copy.id)).document
  const shown = draft?.kind === 'motion' ? draft : doc
  return { stageId, stage, doc, shown, copy, pending: copies.findLast(c => replacesWalk(c) && c.legacyStage === stageId) }
}

/** Times and labels are not poses: the new draft keeps the times. */
function posesEdited({ from, keys, cuts }: MotionDoc): boolean {
  const template = from && templateById(from.template, from.version)
  if (!from || !template) return true
  const made = templateMotion(template, from.values, from.basis, true)
  return hashJson(made.keys) !== hashJson(keys) ||
    cuts.some((c, i) => c.support && hashJson(c.support) !== hashJson(made.cuts[i]?.support))
}

export async function rewalkOffer(asset: AssetHandle, name: string): Promise<MotionSummary['rewalk']> {
  const walk = await oldWalk(asset, name)
  if (!walk) return undefined
  return { ...(walk.pending && { poseId: walk.pending.id }), ...(!walk.pending && posesEdited(walk.shown) && { edited: true as const }) }
}

/** A new copy beside the old walk, which stays as it is until this one is confirmed. */
async function createRewalk(asset: AssetHandle, name: string): Promise<string> {
  const walk = await oldWalk(asset, name)
  if (!walk) throw new Error('새 걷기로 다시 만들 수 없는 동작입니다.')
  if (walk.pending) return walk.pending.id
  const { fit, camera } = await poseContext(asset)
  const template = templatesFor(fit).find(t => t.id === 'humanoid-walk')
  if (!template) throw new Error('이 몸에는 걷기 틀이 없습니다.')
  const picture = await walk.stage.hasDraft() ? await walk.stage.readDraft() : await walk.stage.latestVersion()
  const times = picture?.document.frames.map(f => f.durationMs) ?? walk.doc.cuts.map(c => c.ms)
  const speed = times.reduce((sum, ms) => sum + ms, 0)
  const doc = templateMotion(template, { ...walk.doc.from!.values, speed, cuts: times.length }, basisOf(fit), true)
  if (doc.cuts.length === times.length) {
    doc.cuts.forEach((c, i) => { c.ms = Math.max(MS_LIMIT.min, Math.min(MS_LIMIT.max, times[i])) })
  }
  const { id } = await addLibraryMotion(asset.lib, 'motion-pose', { ...onPlanOf(doc, fit), name }, false, [camera])
  const look = await lookOf(asset)
  look.copies.push({ name, id, motionRest: fit.motionRest, frontWalk: true, sideWalk: true, redraws: NEW_WALK_DIRECTIONS.filter(d => d !== 's'), request: walk.copy?.request ?? '',
    origin: poseOrigin({ type: 'create', name, request: '', template: template.id }), legacyStage: walk.stageId })
  await writeJsonAtomic(path(asset), look)
  return id
}

export async function poseSession(target: Target, action: PoseAction, options: Options): Promise<PoseSession> {
  const asset = await stageAsset(target)
  if (action.type === 'list') return poseContext(asset)
  if (action.type === 'create' || action.type === 'migrate') {
    const id = await graphLock(asset, async () => action.type === 'create' ? createCopy(await stageAsset(target), action) : openMigration(await stageAsset(target), action))
    return poseContext(asset, id)
  }
  if (action.type === 'rewalk') {
    const id = await graphLock(asset, async () => createRewalk(await stageAsset(target), action.name))
    return poseContext(await stageAsset(target), id)
  }
  const session = await poseContext(asset, action.id)
  const view = session.view!
  if (view.document.kind !== 'motion') throw new Error('동작 사본을 열 수 없습니다.')
  if (action.type === 'preview') session.directions = await previewDirections(asset, session, view.document, options)
  if (action.type === 'widen') {
    for (const [i, { dir, lack }] of (await previewDirections(asset, session, view.document, options)).entries()) {
      if (!lack) continue
      const at = i ? dir : undefined
      const { room, stage } = await poseRoomOf(asset, session.copies.find(c => c.id === action.id)!, at)
      const next = { wide: room.wide + lack.wide, tall: room.tall + lack.tall }
      if (stage) await widenPlan({ ...target, stageId: stage.stageId }, next)
      else await graphLock(asset, async () => {
        const look = await lookOf(asset)
        const copy = look.copies.find(c => c.id === action.id)!
        copy.rooms = { ...copy.rooms, [at ?? 'base']: next }
        await writeJsonAtomic(path(asset), look)
      })
    }
    return poseContext(await stageAsset(target), action.id)
  }
  if (action.type === 'look') {
    if (!Number.isFinite(action.amount) || action.amount < 0 || action.amount > 1 || !session.directions.some(d => !d.flip && d.dir === action.dir)) throw new Error('그리는 방향의 과장은 0~1입니다.')
    await graphLock(asset, async () => {
      const look = await lookOf(asset)
      look.exaggeration[action.dir] = action.amount
      await writeJsonAtomic(path(asset), look)
    })
    return poseContext(asset, action.id)
  }
  if (action.type === 'feel') {
    if (!Object.hasOwn(physics.feel, action.feel)) throw new Error('움직임 느낌을 골라 주세요.')
    await graphLock(asset, async () => {
      const look = await lookOf(asset)
      look.copies.find(c => c.id === action.id)!.feel = action.feel
      await writeJsonAtomic(path(asset), look)
    })
    return poseContext(asset, action.id)
  }
  const copy = session.copies.find(c => c.id === action.id)!
  const document = view.document
  const restored = (old: MotionDoc): MotionDoc => ({ ...old, cuts: old.cuts.map(c => ({ ...c, ...copy.confirmed?.find(p => p.id === c.id) })) })
  if (action.type === 'discard') {
    if (copy.version && session.directions.some(d => d.registered)) {
      const old = await readLibraryVersion(asset.lib, 'motion', copy.id, copy.version)
      if (old.kind !== 'motion') throw new Error('동작 판을 찾지 못했습니다.')
      await actLibraryDoc(asset.lib, 'motion', copy.id, { type: 'edit', hash: view.hash, reason: '사본 버리기', document: restored(old) })
    } else await graphLock(asset, async () => {
      const look = await lookOf(asset)
      look.copies = look.copies.filter(c => c.id !== action.id)
      await writeJsonAtomic(path(asset), look)
    })
    return poseContext(asset)
  }
  if (action.type === 'resizeIdle') {
    if (action.hash !== view.hash) throw new Error('사본이 바뀌었습니다. 다시 열어 주세요.')
    if (hasWorkedPoseCuts(copy, document)) throw new Error(idleCutsLocked)
    const from = document.from
    const template = templatesFor(session.fit).find(t => t.id === from?.template && isGameMotionName(t.name, 'idle'))
    if (!from || !template) throw new Error(noIdleTemplate)
    if (!template.values.find(v => v.id === 'cuts')?.choices?.includes(action.cuts)) throw new Error('이 틀에서 쓸 수 없는 컷 수입니다.')
    const resized = templateMotion(template, { ...from.values, cuts: action.cuts }, basisOf(session.fit), true)
    await actLibraryDoc(asset.lib, 'motion', copy.id, { type: 'edit', hash: action.hash, reason: '대기 컷 수',
      document: { ...onPlanOf(resized, session.fit), name: document.name } })
    return poseContext(asset, copy.id)
  }
  if (action.type === 'restoreCuts' && copy.version) {
    const old = await readLibraryVersion(asset.lib, 'motion', copy.id, copy.version)
    if (old.kind !== 'motion') throw new Error('동작 판을 찾지 못했습니다.')
    await actLibraryDoc(asset.lib, 'motion', copy.id, { type: 'edit', hash: action.hash, reason: '등록한 컷 구성으로 되돌리기',
      document: restoreCutOrder(restored(old), document) })
    return poseContext(asset, copy.id)
  }
  const redraw = action.type === 'draw'
  if (!redraw && action.type !== 'confirm' && action.type !== 'confirmCuts') return session
  if (action.hash !== view.hash) throw new Error('사본이 바뀌었습니다. 다시 열어 주세요.')
  const base = session.directions[0]
  const project: PoseProjection = (sourceFit, direction, previous) => {
    const dir = direction ?? base.dir
    // The registered plan is on the parts as they were cut. The side walk's changes come with its drafts (`draftPictures`).
    const fit = cutFit(poseDirectionFit(session, { dir, fit: direction ? sourceFit : undefined }))
    const amount = previous ? copy.amounts?.[dir] : session.directions.find(d => d.dir === dir)?.amount
    return { fit, frames: projectMotion(fit, previous ? restored(previous) : document, amount) }
  }
  if (!redraw && drawnWhole(session)) throw new Error('모형을 보고 새로 그리는 동작입니다. 「자세 정하고 그리기」를 눌러 주세요.')
  if (action.type === 'confirm' && changedCutOrder(session.directions, document.cuts)) throw new Error(changedCutsMessage)
  const confirmed = view.confirmWhy ? view : await actLibraryDoc(asset.lib, 'motion', action.id, { type: 'confirm', hash: action.hash })
  const saveConfirmed = () => graphLock(asset, async () => {
    const look = await lookOf(asset)
    const saved = look.copies.find(c => c.id === action.id)!
    saved.version = confirmed.version!
    saved.confirmed = document.cuts.map(({ id, support, held }) => ({ id, support, held }))
    saved.amounts = Object.fromEntries(session.directions.map(d => [d.dir, d.amount]))
    await writeJsonAtomic(path(asset), look)
  })
  if (redraw) {
    if (!base.drawable) throw new Error('손질에서 기준 그림을 먼저 확정해 주세요.')
    if (!drawnWhole(session)) throw new Error('부위로 만든 동작입니다. 동작 화면에서 「자세로 만들기」를 눌러 주세요.')
    await savePoseMotions(target, session, confirmed.version!)
    await saveConfirmed()
    return poseContext(await stageAsset(target), action.id)
  }
  for (const { stageId } of session.directions) {
    if (!stageId) continue
    const result = await takeModelVersion({ ...target, stageId }, [], options, false, project)
    if (result.conflicts.length) throw new Error('손질한 컷이 있습니다. 동작에서 새 판을 확인해 주세요.')
  }
  await addModelDirections(target, copy.name, session.directions.slice(1).filter(d => d.ready && !d.registered && !d.kept).map(d => d.dir), options, project)
  await saveConfirmed()
  return poseContext(await stageAsset(target), action.id)
}
