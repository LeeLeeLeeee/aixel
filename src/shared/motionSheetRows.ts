/**
 * W125: the directions of a motion's 모형 sheet. On a character they are the ones its 자세 screen makes, each with that
 * direction's own model; on a plan's own body, the ones of the picked camera.
 */
import { sheetFrame } from './mannequinSheet'
import { motionGround, motionPose } from './bodyMotion'
import type { BodyPlanRef } from './bodyPlan'
import { characterViewpoint, defaultView, type CharacterCamera, type MannequinFit } from './mannequin'
import { posedModel } from './mannequinModel'
import { previewFit, type MotionDoc } from './mannequinMotion'
import { newWalkLook, poseDirectionFit, poseDirections, type PoseSession } from './motionPose'
import { projectMotion } from './motionPoseChecks'
import type { Direction } from './rig'

export interface SheetRow {
  dir: Direction
  /** The direction whose cuts are mirrored for this one. */
  flip?: Direction
  fit: MannequinFit
  /** 과장 of a character's direction. Without it the row is a plan's own body, which has no standing picture to follow. */
  amount?: number
}

export function bodyRows(ref: BodyPlanRef, camera: CharacterCamera): SheetRow[] {
  return poseDirections(camera, characterViewpoint({ camera }, {}).base)
    .map(({ dir, flip }) => ({ dir, flip, fit: previewFit(ref, defaultView(camera, flip ?? dir)) }))
}

/** `id`: the library motion. The character's own copy keeps its look; any other shows as a copy made now would. */
export function characterRows(session: PoseSession, motion: MotionDoc, id?: string): SheetRow[] {
  const look = session.copies.find((copy) => copy.id === id) ?? newWalkLook(motion)
  return session.directions.map(({ dir, flip, amount }) => {
    const drawn = session.directions.find((d) => d.dir === (flip ?? dir))!
    return { dir, flip, amount, fit: poseDirectionFit(session, drawn, look) }
  })
}

/** Every cut of one row, on the one box that holds them all (the 자세 screen and its drafts are not cut to the 04 canvas). */
export function rowCuts(motion: MotionDoc, { fit, amount }: SheetRow) {
  const ground = motionGround(motion)
  const cuts = amount !== undefined ? projectMotion(fit, motion, amount) : motion.cuts.map((_, i) => {
    const pose = motionPose(fit, motion, i)
    return { pose, model: posedModel(fit, pose, ground) }
  })
  return { cuts, ground, frame: sheetFrame(fit, cuts.map((c) => c.pose), null, ground, cuts.map((c) => c.model)) }
}
