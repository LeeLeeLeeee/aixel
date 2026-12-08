/**
 * M10d: what the motion screen needs to know about library 모형 동작 without building anything: the character's
 * 모형 the rig was jointed from, the confirmed motions it can take, and whether a motion has a newer 판.
 */
import { motionMatch } from '../../shared/bodyMotion'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../shared/mannequin'
import { DIRECTIONS_STAGE, partsStageDirection } from '../../shared/rig'
import type { ModelMotionOption, ModelSource } from '../../shared/motions'
import type { AssetHandle } from '../asset'
import { libraryVersions, listMannequinLibrary, readLibraryVersion } from '../mannequinLibrary'
import type { PixelDocument } from '../methods/pixel/document'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { StageStore, type InputRef } from '../stage'
import { JOINTS, PARTS } from './character'
import { readPinned, versionRef } from './state'

/**
 * The 모형 판 the rig was jointed from: the one the 05 behind this 06 pinned, else (an old rig jointed by hand) the
 * newest confirmed 모형. M10f: a direction's 08 pins the 모형 itself, and its fit comes turned to that direction.
 */
export async function characterModel(asset: AssetHandle, rig: { stageId?: string; inputs: InputRef[] }): Promise<{ ref: InputRef; fit: MannequinFit }> {
  const joints = rig.inputs.find((input) => input.stageId === JOINTS)
  const pinned = rig.inputs.find((input) => input.stageId === MANNEQUIN_STAGE) ??
    (joints ? (await readPinned(asset, joints)).inputs.find((input) => input.stageId === MANNEQUIN_STAGE) : undefined)
  const version = pinned ? await readPinned(asset, pinned) : await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
  const fit = version && mannequinLayer(version.document)?.layer.mannequin
  if (!version || !fit) throw new Error('모형 단계를 먼저 확정해 주세요. 모형 동작은 캐릭터의 모형으로 옮깁니다')
  const direction = rig.stageId ? partsStageDirection(rig.stageId) : null
  const pictures = rig.inputs.find((input) => input.stageId === DIRECTIONS_STAGE)
  const base = direction && pictures ? (await readPinned(asset, pictures)).document.directions?.base : undefined
  return { ref: versionRef(asset, version), fit: direction && base ? fitFacing(fit, base, direction) : fit }
}

/** Confirmed library motions of the character's 모형 template, or why there are none to offer. */
export async function modelOptions(asset: AssetHandle): Promise<{ options: ModelMotionOption[]; why: string | null }> {
  const rig = await new StageStore<PixelDocument>(asset, PARTS).latestVersion()
  if (!rig) return { options: [], why: '06 부위를 확정하면 모형 동작에서 만들 수 있습니다' }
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
    const option: ModelMotionOption = { id: item.id, name: doc.name, template: doc.template, version: item.version!, cuts: doc.cuts.length,
      ...(match.problem ? { problem: match.problem } : {}),
      ...(!match.same && match.total ? { match: `맞음 ${match.matched}/${match.total} 부위` } : {}) }
    const score = match.problem ? -1 : match.same ? 2 : match.matched / Math.max(1, match.total)
    return [{ option, score }]
  }))
  const options = matches.flat().sort((a, b) => b.score - a.score).map(({ option }) => option)
  return { options, why: options.length ? null : '확정한 모형 동작이 없습니다. 라이브러리의 「자세와 동작」에서 동작을 판으로 확정해 주세요' }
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
