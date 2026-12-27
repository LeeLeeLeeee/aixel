/**
 * M10d: what the motion screen needs to know about library 모형 동작 without building anything: the character's
 * 모형 the rig was jointed from, the confirmed motions it can take, and whether a motion has a newer 판.
 */
import { motionMatch } from '../../shared/bodyMotion'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../shared/mannequin'
import { posedModel } from '../../shared/mannequinModel'
import { DIRECTIONS_STAGE, partsStageDirection, type RigStageId } from '../../shared/rig'
import type { ModelMotionOption, ModelSource } from '../../shared/motions'
import type { AssetHandle } from '../asset'
import { libraryVersions, listMannequinLibrary, readLibraryVersion } from '../mannequinLibrary'
import type { PixelDocument } from '../methods/pixel/document'
import { separatedSideLegs } from '../methods/pixel/drawnSideLegs'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { skeletonFromModel, usesDrawnSideLegs } from '../methods/pixel/mannequinRig'
import { findRigLayer } from '../methods/pixel/rigChanges'
import { decodePng } from '../png'
import { StageStore, type InputRef, type VersionFile } from '../stage'
import { JOINTS, PARTS } from './character'
import { readPinned, versionRef } from './state'
import { directionRigPlacement } from './directionParts'

/**
 * The 모형 판 the rig was jointed from: the one the 05 behind this 06 pinned, else (an old rig jointed by hand) the
 * newest confirmed 모형. M10f: a direction's 08 pins the 모형 itself, and its fit comes turned to that direction.
 */
type RigModel = { ref: InputRef; fit: MannequinFit }
type RigInput = { stageId?: string; inputs: InputRef[] }

export function characterModel(asset: AssetHandle, rig: RigInput): Promise<RigModel>
export function characterModel(asset: AssetHandle, rig: RigInput, pinnedOnly: boolean): Promise<RigModel | null>
export async function characterModel(asset: AssetHandle, rig: RigInput, pinnedOnly = false): Promise<RigModel | null> {
  const joints = rig.inputs.find((input) => input.stageId === JOINTS)
  const pinned = rig.inputs.find((input) => input.stageId === MANNEQUIN_STAGE) ??
    (joints ? (await readPinned(asset, joints)).inputs.find((input) => input.stageId === MANNEQUIN_STAGE) : undefined)
  if (!pinned && pinnedOnly) return null
  const version = pinned ? await readPinned(asset, pinned) : await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
  const fit = version && mannequinLayer(version.document)?.layer.mannequin
  if (!version || !fit) throw new Error('모형 단계를 먼저 확정해 주세요. 동작은 캐릭터의 모형으로 옮깁니다')
  const direction = rig.stageId ? partsStageDirection(rig.stageId) : null
  const pictures = rig.inputs.find((input) => input.stageId === DIRECTIONS_STAGE)
  const placement = direction && pictures ? await directionRigPlacement(asset, await readPinned(asset, pictures), direction) : null
  return { ref: versionRef(asset, version), fit: placement?.fit ?? fit }
}

/** Which stage to redo when an older 06 still overlaps legs that the source drawing can separate. */
export async function rigRefreshStage(asset: AssetHandle, rig: VersionFile<PixelDocument>, knownFit?: MannequinFit): Promise<RigStageId | undefined> {
  if (rig.stageId !== PARTS) return
  const skeleton = findRigLayer(rig.document)?.skeleton
  if (skeleton?.body !== 'custom') return
  const base = rig.document.layers.find((layer) => layer.id === 'base-reference')
  if (base?.kind !== 'reference') return
  const fit = knownFit ?? (await characterModel(asset, rig)).fit
  if (separatedSideLegs(fit, posedModel(fit), skeleton).length) return
  const picture = decodePng(await asset.blobs.get(base.image))
  if (!usesDrawnSideLegs(fit, picture, skeletonFromModel(fit, 'custom', picture))) return

  const joints = await new StageStore<PixelDocument>(asset, JOINTS).latestVersion()
  if (!joints || joints.version === rig.inputs.find((input) => input.stageId === JOINTS)?.version) return JOINTS
  const newSkeleton = findRigLayer(joints.document)?.skeleton
  if (!newSkeleton) return JOINTS
  const newFit = (await characterModel(asset, joints).catch(() => null))?.fit
  return newFit && separatedSideLegs(newFit, posedModel(newFit), newSkeleton).length ? PARTS : JOINTS
}

/** Confirmed library motions ranked by compatibility with the character's 모형. */
export async function modelOptions(asset: AssetHandle): Promise<{ options: ModelMotionOption[]; why: string | null }> {
  const rig = await new StageStore<PixelDocument>(asset, PARTS).latestVersion()
  if (!rig) return { options: [], why: '부위를 확정하면 내 동작에서 만들 수 있습니다' }
  let fit: MannequinFit
  try {
    fit = (await characterModel(asset, rig)).fit
  } catch (error) {
    return { options: [], why: error instanceof Error ? error.message : String(error) }
  }
  const items = (await listMannequinLibrary(asset.lib)).filter((item) => item.kind === 'motion' && item.version !== null)
  const matches = await Promise.all(items.map(async (item) => {
    const doc = await readLibraryVersion(asset.lib, 'motion', item.id, item.version!)
    if (doc.kind !== 'motion') return []
    const match = motionMatch(doc, fit)
    const option: ModelMotionOption = { id: item.id, viewpoints: item.viewpoints, name: doc.name, template: doc.template, version: item.version!, cuts: doc.cuts.length,
      ...(match.problem ? { problem: match.problem } : {}),
      ...(!match.same && match.total ? { match: `맞음 ${match.matched}/${match.total} 부위` } : {}) }
    const score = match.problem ? -1 : match.same ? 2 : match.matched / Math.max(1, match.total)
    return [{ option, score }]
  }))
  const options = matches.flat().sort((a, b) => b.score - a.score).map(({ option }) => option)
  return { options, why: options.length ? null : '확정한 내 동작이 없습니다. 라이브러리의 「몸, 자세, 동작」에서 동작을 판으로 확정해 주세요' }
}

/** The library motion's newest 판 when it is newer than the one the rig motion was made from. */
export async function modelUpdate(asset: AssetHandle, model: ModelSource): Promise<{ name: string; latest: number } | null> {
  try {
    const latest = (await libraryVersions(asset.lib, 'motion', model.motionId)).at(-1)
    if (latest === undefined || latest <= model.version) return null
    const doc = await readLibraryVersion(asset.lib, 'motion', model.motionId, latest)
    return { name: doc.name, latest }
  } catch {
    return null
  }
}
