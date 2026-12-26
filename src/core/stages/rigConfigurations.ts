import { cp, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { characterPlanProblem, assetBodyPlan, bodyPlanFor, type BodyPlanRef } from '../../shared/bodyPlan'
import { isArmPose, readInitialPose } from '../../shared/initialPose'
import { characterViewpoint, MANNEQUIN_STAGE } from '../../shared/mannequin'
import { boardForHeight, type RigConfigurationChange, type RigConfigurationView } from '../../shared/stageSetup'
import {
  assetPaths, configurationNumbers, configurationRoot, openAsset, parseAssetMeta,
  rigConfigurationFields, rigConfigurationNumber, rigConfigurationRevision, withRigConfiguration, type AssetHandle, type RigConfigurationFields
} from '../asset'
import { applyValueChange } from '../edits'
import { loadLibraryBodyPlans } from '../bodyPlanStore'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { refuseHeld } from '../migrationHold'
import { stageClaims, withRunClaims, type RunClaim } from '../runClaims'
import { documentHash, StageStore } from '../stage'
import { withMetaLock, withStageLock, withStageLocks } from '../stageLock'
import { BASE_PICTURE } from '../methods/pixel'
import { deleteFrame } from '../methods/pixel/frameChanges'
import type { PixelDocument } from '../methods/pixel/document'
import { bodyBaseDirection, CLEAN, defaultsFor, DESIGN, directionDefaults, PIXEL, readCharacterSpec, stageAsset, TOUCH, withBodySize } from './character'
import { ASSET_INPUTS_FILE } from '../kinds/tileRegistry'
import { designHandoff } from './designConfirm'
import { graphLock, readCandidates } from './state'
import { PIXEL_HANDOFF_FILE } from './pixelHandoff'
import { hasPendingPixelHandoff } from './taskCleanup'
import { TRAIL_STAGE } from '../../shared/trail'
import { LAYERS_STAGE } from '../../shared/characterLayers'

import type { RunView } from '../../shared/runs'

type StageAssetTarget = { root: string; assetId: string }

async function characterAsset(target: StageAssetTarget): Promise<AssetHandle> {
  const asset = await stageAsset(target)
  if (asset.meta.kind !== 'character' || asset.meta.method !== 'pixel') throw new Error('픽셀 캐릭터에서 몸 설정을 바꿀 수 있습니다.')
  return asset
}

export async function listRigConfigurations(target: StageAssetTarget): Promise<RigConfigurationView> {
  const asset = await characterAsset(target)
  const active = rigConfigurationNumber(asset.meta)
  const touch = await new StageStore<PixelDocument>(asset, TOUCH).latestVersion()
  return {
    active,
    revision: rigConfigurationRevision(asset.meta),
    camera: characterViewpoint(await directionDefaults(asset), asset.meta).camera,
    basis: touch ? await bodyBaseDirection(asset, touch.document) : null,
    configurations: configurationNumbers(asset.meta).sort((a, b) => a - b).map(number => {
      const fields = number === active ? asset.meta : asset.meta.rigConfigurations?.saved[number]
      return { number, partRig: fields?.partRig, bodyPlan: fields?.bodyPlan, initialPose: fields?.initialPose }
    })
  }
}

async function checkRuns(asset: AssetHandle, claimGoing: (claims: RunClaim[]) => Promise<boolean>) {
  if (await claimGoing(await stageClaims(asset.dir))) throw new Error('준비 중인 실행이 끝난 뒤 몸 설정을 바꿔 주세요.')
  const dir = join(asset.dir, 'runs')
  if (!await exists(dir)) return
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const path = join(dir, entry.name, 'run.json')
    if (!await exists(path)) continue
    const { view } = await readJson(path) as { view: RunView }
    if ((view.target.rigConfiguration ?? 1) !== rigConfigurationNumber(asset.meta)) continue
    if (view.state === 'queued' || view.state === 'running' || view.decision === 'waiting') {
      throw new Error('실행을 끝내고 받은 결과를 선택하거나 버린 뒤 몸 설정을 바꿔 주세요.')
    }
  }
}

function pictureWithoutMotions(document: PixelDocument): PixelDocument {
  if (!document.tags.some(tag => tag.name.normalize('NFC') !== BASE_PICTURE)) return document
  const basis = document.tags.find(tag => tag.name.normalize('NFC') === BASE_PICTURE)
  const frameId = basis?.from ?? document.frames[0].id
  let picture = { ...document, tags: basis ? [{ ...basis, to: frameId }] : [] }
  for (const frame of document.frames) {
    if (frame.id !== frameId) {
      picture = deleteFrame(picture, frame.id).reduce((doc, change) => applyValueChange(doc, change, 'forward'), picture)
    }
  }
  return picture
}

/** True when a 손질 version was written anew, so what names it by hash no longer finds it. */
async function keepOnlyBasisPictures(asset: AssetHandle, dir: string): Promise<boolean> {
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  const rewritten = new Map<number, string>()
  for (const number of await touch.listVersions()) {
    const path = join(dir, 'versions', `v${number}.json`)
    const version = await touch.readVersion(number)
    const document = pictureWithoutMotions(version.document)
    if (document === version.document) continue
    const hash = documentHash(document)
    rewritten.set(number, hash)
    await writeJsonAtomic(path, { ...(await readJson(path) as object), document, documentHash: hash })
  }
  if (!await touch.hasDraft()) return rewritten.size > 0
  const path = join(dir, 'draft.json')
  const draft = await touch.readDraft()
  const document = pictureWithoutMotions(draft.document)
  if (document === draft.document && !rewritten.size) return false
  const remap = <T extends { stageId: string; version: number; hash: string }>(ref: T): T => {
    const hash = ref.stageId === TOUCH && rewritten.get(ref.version)
    return hash ? { ...ref, hash } : ref
  }
  const origin = draft.origin && {
    ...draft.origin,
    inputs: draft.origin.inputs.map(remap),
    startedFrom: draft.origin.startedFrom && remap(draft.origin.startedFrom),
    ...(draft.origin.kept && { kept: draft.origin.kept.map(remap) })
  }
  await writeJsonAtomic(path, { ...(await readJson(path) as object), document, origin, history: { done: [], undone: [] } })
  await rm(join(dir, 'edits'), { recursive: true, force: true })
  await rm(join(dir, 'attempts'), { recursive: true, force: true })
  return rewritten.size > 0
}

async function seedConfiguration(asset: AssetHandle, destination: string, reuse: boolean, plan: BodyPlanRef) {
  const source = configurationRoot(asset)
  const spec = await readCharacterSpec(asset)
  const previous = assetBodyPlan(asset.meta)
  let defaults = spec.defaults
  if (previous?.template !== plan.template || previous.templateVersion !== plan.templateVersion) {
    const template = bodyPlanFor(plan)
    const { bodySize, ...base } = defaults
    const gameDefaults = defaultsFor(spec.profile)
    const personHeight = bodySize?.personHeight ?? defaults.characterHeight
    if (bodySize?.measure === 'height') {
      base.characterHeight = personHeight
      if (!base.personSize) base.canvas = boardForHeight(gameDefaults, personHeight)
    }
    defaults = base.personSize && template.gameSize?.measure === 'height' ? base : withBodySize(base, template, undefined, personHeight)
    if (reuse) {
      // The reused picture keeps its board; the new plan defines the game's body measure.
      defaults.canvas = spec.defaults.canvas
    }
  }
  await writeJsonAtomic(join(destination, 'character-request.json'), { ...spec, defaults, mannequinReference: false })
  const files = [ASSET_INPUTS_FILE, ...(reuse ? ['.design-sizes.json', 'design-redraw.json', PIXEL_HANDOFF_FILE] : [])]
  for (const file of files) {
    if (await exists(join(source, file))) await cp(join(source, file), join(destination, file))
  }
  if (!reuse) {
    const candidates = await readCandidates(asset)
    if (candidates.length) await writeJsonAtomic(join(assetPaths.stage(destination, DESIGN), 'candidates.json'), candidates)
    return
  }
  let rewritten = false
  for (const id of [DESIGN, PIXEL, CLEAN, TOUCH, LAYERS_STAGE, TRAIL_STAGE]) {
    if (id === LAYERS_STAGE && rewritten) continue
    const dir = assetPaths.stage(source, id)
    if (await exists(dir)) {
      const copied = assetPaths.stage(destination, id)
      await cp(dir, copied, { recursive: true, filter: path => !['.lock', 'exported'].includes(basename(path)) })
      if (id === TOUCH) rewritten = await keepOnlyBasisPictures(asset, copied)
    }
  }
}

export async function switchRigConfiguration(
  target: StageAssetTarget,
  change: RigConfigurationChange,
  claimGoing: (claims: RunClaim[]) => Promise<boolean> = async claims => claims.length > 0
): Promise<string> {
  const initial = await characterAsset(target)
  return graphLock(initial, () => withStageLock(join(initial.dir, '.export-lock'), () => withRunClaims(initial.dir, async () => {
    const asset = await openAsset(initial.lib, target.assetId)
    const active = rigConfigurationNumber(asset.meta)
    const revision = rigConfigurationRevision(asset.meta)
    if (active !== change.expected || change.expectedRevision !== undefined && revision !== change.expectedRevision) throw new Error('몸 설정이 바뀌었습니다. 다시 열어 확인해 주세요.')
    await refuseHeld(asset.dir, 'edit')
    await checkRuns(asset, claimGoing)
    const root = configurationRoot(asset)
    return withStageLocks(root, async () => {
      if (await designHandoff(root)) throw new Error('확정한 시안을 픽셀 단계에 넘긴 뒤 몸 설정을 바꿔 주세요.')
      if (await hasPendingPixelHandoff(asset)) throw new Error('새 디자인을 손질에 적용할지 고른 뒤 몸 설정을 바꿔 주세요.')
      const stages = join(root, 'stages')
      if (await exists(stages)) {
        for (const entry of await readdir(stages, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const stage = new StageStore(asset, entry.name)
          if (await stage.hasDraft() && (await stage.readDraft()).origin?.pending) {
            throw new Error('받은 결과를 선택하거나 버린 뒤 몸 설정을 바꿔 주세요.')
          }
        }
      }
      const saved: Record<number, RigConfigurationFields> = { ...asset.meta.rigConfigurations?.saved, [active]: rigConfigurationFields(asset.meta) }
      let number: number
      let fields: RigConfigurationFields
      let nextStage: string
      let nextPlan: BodyPlanRef | undefined
      if ('restore' in change) {
        number = change.restore
        if (number === active || !Object.hasOwn(saved, number)) throw new Error('돌아갈 이전 몸 설정을 골라 주세요.')
        fields = saved[number]
        delete saved[number]
        const previous = { ...asset, meta: { ...withRigConfiguration(asset.meta, fields), rigConfigurations: { active: number, revision: revision + 1, saved } } }
        nextStage = await new StageStore(previous, TOUCH).latestVersion() ? TOUCH : DESIGN
      } else {
        const { body } = change
        if (!['biped', 'quadruped', 'custom'].includes(body.partRig) || (body.bodyPlan && body.partRig !== 'custom')) {
          throw new Error('몸 종류를 확인해 주세요.')
        }
        if (body.bodyPlan) {
          await loadLibraryBodyPlans(asset.lib)
          const problem = characterPlanProblem(body.bodyPlan)
          if (problem) throw new Error(problem)
        }
        const initialPose = readInitialPose(change.initialPose)
        if (!initialPose || ((typeof initialPose === 'string' || isArmPose(initialPose)) && body.partRig !== 'biped')) throw new Error('시작 자세를 확인해 주세요.')
        const plan = assetBodyPlan(body)
        if (!plan) throw new Error('직접 구성에 사용할 몸 틀을 골라 주세요.')
        nextPlan = plan
        const activePlan = assetBodyPlan(asset.meta)
        if (body.partRig === asset.meta.partRig && plan.template === activePlan?.template && plan.templateVersion === activePlan.templateVersion &&
            JSON.stringify(initialPose) === JSON.stringify(asset.meta.initialPose)) {
          return await new StageStore(asset, TOUCH).latestVersion() ? TOUCH : DESIGN
        }
        number = Math.max(...configurationNumbers(asset.meta)) + 1
        fields = { partRig: body.partRig, bodyPlan: body.bodyPlan, initialPose, motions: {}, mannequin: true as const }
        nextStage = change.reuseBasis ? MANNEQUIN_STAGE : DESIGN
      }
      const path = assetPaths.meta(asset.dir)
      await withMetaLock(asset.dir, async () => {
        await refuseHeld(asset.dir, 'edit')
        const disk = parseAssetMeta(await readJson(path))
        const current = { ...asset, meta: disk }
        if (!('restore' in change)) {
          fields = { ...fields, directionSet: disk.directionSet, composition: disk.composition, heldArm: fields.partRig === 'biped' ? disk.heldArm : undefined }
          if (change.reuseBasis) {
            const touch = await new StageStore<PixelDocument>(current, TOUCH).latestVersion()
            const nextBase = characterViewpoint(await directionDefaults(current), { ...fields, viewpoint: disk.viewpoint }).base
            if (!touch || await bodyBaseDirection(current, touch.document) !== nextBase) {
              throw new Error('기준 그림의 방향이 새 몸 설정과 다릅니다. 시안부터 시작해 주세요.')
            }
          }
        }
        saved[active] = rigConfigurationFields(disk)
        const next = { ...withRigConfiguration(disk, fields), rigConfigurations: { active: number, revision: revision + 1, saved } }
        if (!nextPlan || 'restore' in change) {
          await writeJsonAtomic(path, next)
          return
        }
        const destination = configurationRoot(asset, number)
        const parent = join(asset.dir, 'rig-configurations')
        await mkdir(parent, { recursive: true })
        const temporary = await mkdtemp(join(parent, '.new-'))
        try {
          await seedConfiguration(current, temporary, change.reuseBasis, nextPlan)
          // Unallocated directories can only be leftovers from a switch interrupted before publishing meta.json.
          await rm(destination, { recursive: true, force: true })
          await rename(temporary, destination)
          await writeJsonAtomic(path, next)
        } finally {
          await rm(temporary, { recursive: true, force: true })
        }
      })
      return nextStage
    })
  })))
}
