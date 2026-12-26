/**
 * M51 「들고 있는 팔」 of a character: the person's choice (meta `heldArm`), or the app's guess from the 06 `equip` part
 * or the design request (「횃불을 든 …」), on the arm drawn nearer the camera.
 */
import { hasArms, heldInRequest, heldSideInRequest, type HeldArm, type HeldArmChoice } from '../../shared/heldArm'
import type { DrawnHeldArm } from '../../shared/drawMotion'
import type { Direction } from '../../shared/rig'
import { latestReference } from './motions'
import { bodyPlanFor } from '../../shared/bodyPlan'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import type { PixelDocument, RigPartLayer } from '../methods/pixel/document'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { saveAssetMeta, type AssetHandle } from '../asset'
import { StageStore } from '../stage'
import { readCharacterSpec } from './character'
import { heldPart } from './directionParts'
import { weaponBoneOf } from '../methods/pixel/modelPose'

/** The arm the item hangs on: the equip part's arm, else the one the request says, else the near arm (오른팔 when the sides are not known). */
function guessSide(layer: RigPartLayer, equip: RigPartLayer['parts'][number] | undefined, request: string): HeldArm {
  const skeleton = layer.skeleton!
  const parentOf = new Map(skeleton.bones.map((b) => [b.id, b.parent]))
  const jointOf = new Map(layer.parts.map((p) => [p.id, p.joint ?? p.id]))
  for (let bone = equip ? jointOf.get(equip.parent ?? '') ?? equip.parent : null; bone; bone = parentOf.get(bone) ?? null) {
    if (skeleton.ik.arm_l.bones.includes(bone)) return 'left'
    if (skeleton.ik.arm_r.bones.includes(bone)) return 'right'
  }
  return heldSideInRequest(request) ?? (skeleton.bones.find((b) => b.id === skeleton.ik.arm_l.bones[0])?.side === 'near' ? 'left' : 'right')
}

/** The character's held arm on this 06 (or 08), or null for a body without two arms. */
export async function heldArmOf(asset: AssetHandle, layer: RigPartLayer | undefined): Promise<HeldArmChoice | null> {
  if (!layer?.skeleton || !hasArms(layer.skeleton)) return null
  const equip = heldPart(layer)
  const request = asset.meta.kind === 'character' ? (await readCharacterSpec(asset).catch(() => null))?.request ?? '' : ''
  const item = equip ? equip.name || equip.id : heldInRequest(request)
  if (asset.meta.heldArm) return { arm: asset.meta.heldArm, guessed: false, item }
  return item ? { arm: guessSide(layer, equip, request), guessed: true, item } : { arm: 'none', guessed: true, item: null }
}

/**
 * W134: the held arm of a character with only a confirmed 모형 (no 부위), or null for a body without two arms. With no parts to read,
 * the app's guess is the arm the request says, else the right one. What is sent to the game and a new 공격 both follow it.
 */
export async function modelHeldArm(asset: AssetHandle): Promise<HeldArmChoice | null> {
  const version = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
  const fit = version && mannequinLayer(version.document)?.layer.mannequin
  if (!fit || !hasArms({ ik: bodyPlanFor(fit).chains })) return null
  const request = asset.meta.kind === 'character' ? (await readCharacterSpec(asset).catch(() => null))?.request ?? '' : ''
  const item = heldInRequest(request)
  return asset.meta.heldArm ? { arm: asset.meta.heldArm, guessed: false, item } : { arm: item ? heldSideInRequest(request) ?? 'right' : 'none', guessed: true, item }
}

export async function saveHeldArm(asset: AssetHandle, arm: HeldArm): Promise<void> {
  asset.meta.heldArm = arm
  await saveAssetMeta(asset)
}

/** The part rig can identify the grip even when the character request does not name a hand. */
export async function drawnHeldArm(asset: AssetHandle, dir?: Direction): Promise<DrawnHeldArm> {
  const rig = await latestReference(asset, 'rig', dir)
  const layer = rig?.document.layers.find((layer): layer is RigPartLayer => layer.kind === 'rig-part' && layer.visible)
  const choice = await heldArmOf(asset, layer) ?? await modelHeldArm(asset)
  const skeleton = layer?.skeleton
  return { arm: choice?.arm ?? 'none', ...(skeleton && { skeleton, grip: weaponBoneOf(skeleton, layer.parts) }) }
}
