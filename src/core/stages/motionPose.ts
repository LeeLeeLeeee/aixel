import { join } from 'node:path'
import { defaultMotions, type MotionDoc } from '../../shared/mannequinMotion'
import { motionFileNameBad } from '../../shared/motions'
import { poseDirections, type PoseCopy, type PoseSession, type PoseAction } from '../../shared/motionPose'
import { basisOf, defaultValues, templateMotion, templatesFor } from '../../shared/motionTemplates'
import { characterViewpoint, defaultView, fitFacing } from '../../shared/mannequin'
import type { Direction } from '../../shared/rig'
import exaggeration from '../../../resources/rules/motionExaggerate.json'
import type { AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { actLibraryDoc, addLibraryMotion, openLibraryDoc, readLibraryVersion } from '../mannequinLibrary'
import { directionDefaults, stageAsset } from './character'
import { draftBody } from './motionDraft'
import { graphLock } from './state'
import { motionForBody } from '../../shared/bodyMotion'
import { StageStore } from '../stage'
import type { PixelDocument } from '../methods/pixel/document'
import { latestReference, motionStageId, readMotion, type MotionSettings } from './motions'
import { addModelDirections, createModelMotion, modelMotionNameProblem } from './modelMotion'
import { draftPictures } from './motionDraftPicture'

type Target = { root: string; assetId: string }
type Options = { resourceRoot: string; pythonPath?: string }
interface Look {
  copies: PoseCopy[]
  exaggeration: Partial<Record<Direction, number>>
}
const path = (asset: AssetHandle) => join(asset.dir, 'motion-look.json')
async function lookOf(asset: AssetHandle): Promise<Look> {
  const saved = await exists(path(asset)) ? await readJson(path(asset)) as Partial<Look> : {}
  return { copies: [], exaggeration: {}, ...saved }
}

export function isPoseCopy(settings: MotionSettings, copy: PoseCopy): boolean {
  return settings.model?.motionId === copy.id && settings.model.version === copy.version &&
    (settings.of ?? settings.request.name) === copy.name
}

export async function poseContext(asset: AssetHandle, id?: string): Promise<PoseSession> {
  const { fit, weapon } = await draftBody(asset)
  const defaults = await directionDefaults(asset)
  const { camera, base } = characterViewpoint(defaults, asset.meta)
  const look = await lookOf(asset)
  const copy = look.copies.find(c => c.id === id)
  if (id && !copy) throw new Error('이 캐릭터의 동작 사본이 아닙니다.')
  const dirs = poseDirections(camera, base)
  const registered = async (dir?: Direction) => {
    if (!copy?.version) return false
    const stage = asset.meta.motions[dir ? `${copy.name}-${dir}` : copy.name]
    if (!stage) return false
    const settings = await readMotion(new StageStore<PixelDocument>(asset, motionStageId(stage)))
    return settings.dir === dir && isPoseCopy(settings, copy)
  }
  const directions = await Promise.all(dirs.map(async ({ dir, flip }, i) => ({
    dir, flip, registered: !flip && await registered(i ? dir : undefined),
    ready: !flip && (!i || !!asset.meta.directionParts?.includes(dir)) && !!await latestReference(asset, 'rig', i ? dir : undefined),
    amount: look.exaggeration[flip ?? dir] ?? exaggeration.default
  })))
  return { fit: { ...fit, view: defaultView(camera, dirs[0].dir) }, camera, weapon, directions, copies: look.copies,
    view: id ? await openLibraryDoc(asset.lib, 'motion', id) : undefined }
}

export async function previewDirections(asset: AssetHandle, session: PoseSession, doc: MotionDoc, options: Options) {
  const { fit, directions } = session
  return Promise.all(directions.map(async (direction, i) => {
    if (direction.flip) return direction
    const facing = fitFacing(fit, directions[0].dir, direction.dir)
    try {
      const setup = direction.ready ? (await latestReference(asset, 'rig', i ? direction.dir : undefined))?.document : undefined
      return { ...direction, ...await draftPictures(asset, setup, facing, doc, direction.amount, options) }
    } catch (error) {
      return { ...direction, error: error instanceof Error ? error.message : String(error) }
    }
  }))
}

async function createCopy(asset: AssetHandle, input: Extract<PoseAction, { type: 'create' }>) {
  const name = input.name.trim().normalize('NFC')
  if (motionFileNameBad(name)) throw new Error('PNG 파일 이름으로 쓸 수 있는 동작 이름을 입력해 주세요.')
  const { fit, directions, weapon } = await poseContext(asset)
  const look = await lookOf(asset)
  const taken = [...Object.keys(asset.meta.motions), ...look.copies.map(c => c.name)]
  if (taken.some(n => n.normalize('NFC').toLowerCase() === name.toLowerCase())) throw new Error('같은 이름의 동작이 있습니다.')
  if (directions[0].ready) {
    const problem = await modelMotionNameProblem(asset, name)
    if (problem) throw new Error(problem)
  }
  const template = templatesFor(fit).find(t => input.template ? t.id === input.template : t.name === name)
  const source = input.source && await readLibraryVersion(asset.lib, 'motion', input.source.id, input.source.version)
  if (source && source.kind !== 'motion') throw new Error('몸 틀이 다릅니다.')
  const empty: MotionDoc = {
    kind: 'motion', template: fit.template, templateVersion: fit.templateVersion, name, travel: 0, loop: false, hit: null,
    cuts: ['c1', 'c2'].map(id => ({ id, label: '', ms: 100 })),
    keys: { c1: { pose: {}, ease: 'linear' }, c2: { pose: {}, ease: 'step' } }
  }
  const doc = source ? motionForBody(source, fit) : defaultMotions(fit.template).find(p => p.id === input.preset)?.doc ?? (template ? templateMotion(template, input.values ?? defaultValues(template, weapon), basisOf(fit), true) : empty)
  const { id } = await addLibraryMotion(asset.lib, 'motion-pose', { ...doc, name }, false)
  look.copies.push({ name, id, request: input.request.trim() })
  await writeJsonAtomic(path(asset), look)
  return id
}

export async function poseSession(target: Target, action: PoseAction, options: Options): Promise<PoseSession> {
  const asset = await stageAsset(target)
  if (action.type === 'list') return poseContext(asset)
  if (action.type === 'create') {
    const id = await graphLock(asset, async () => createCopy(await stageAsset(target), action))
    return poseContext(asset, id)
  }
  const session = await poseContext(asset, action.id)
  const view = session.view!
  if (view.document.kind !== 'motion') throw new Error('동작 사본을 열 수 없습니다.')
  if (action.type === 'preview') session.directions = await previewDirections(asset, session, view.document, options)
  if (action.type === 'look') {
    if (!Number.isFinite(action.amount) || action.amount < 0 || action.amount > 1 || !session.directions.some(d => !d.flip && d.dir === action.dir)) throw new Error('그리는 방향의 과장은 0~1입니다.')
    await graphLock(asset, async () => {
      const look = await lookOf(asset)
      look.exaggeration[action.dir] = action.amount
      await writeJsonAtomic(path(asset), look)
    })
    return poseContext(asset, action.id)
  }
  if (action.type !== 'confirm') return session
  const copy = session.copies.find(c => c.id === action.id)!
  if (action.hash !== view.hash) throw new Error('사본이 바뀌었습니다. 다시 열어 주세요.')
  if (copy.version && !view.confirmWhy) throw new Error('이미 등록한 동작입니다. 새 사본에서 고쳐 주세요.')
  const confirmed = view.confirmWhy ? view : await actLibraryDoc(asset.lib, 'motion', action.id, { type: 'confirm', hash: action.hash })
  if (session.directions[0].ready) {
    if (!asset.meta.motions[copy.name]) {
      await createModelMotion(target, { name: copy.name, motionId: copy.id, version: confirmed.version!, picture: 'parts' }, options)
    } else if (session.directions[0].registered) {
      await addModelDirections(target, copy.name, session.directions.slice(1).filter(d => d.ready && !d.registered).map(d => d.dir), options)
    } else throw new Error('같은 이름의 동작이 있습니다.')
  }
  await graphLock(asset, async () => {
    const look = await lookOf(asset)
    look.copies.find(c => c.id === action.id)!.version = confirmed.version!
    await writeJsonAtomic(path(asset), look)
  })
  return poseContext(await stageAsset(target), action.id)
}
