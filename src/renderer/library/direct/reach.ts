import { GUESSED_UP, type BodyReach } from '../../../shared/characterRole'
import type { MannequinFit, MannequinPose, MannequinTemplate } from '../../../shared/mannequin'
import { cameraFor, posedModel, screenBounds } from '../../../shared/mannequinModel'
import { createMannequinReach } from '../../../shared/mannequinReach'
import { ARM_ENDS } from '../../../shared/initialPose'
import { guideFit } from '../BodyPlanEditor'

/** 들어 볼 끝: 손, 없으면 날개 끝. */
function raisedEnds(plan: MannequinTemplate): string[] {
  const hands = ARM_ENDS.filter((id) => plan.parts.some((part) => part.id === id))
  if (hands.length) return hands
  return plan.chainKinds?.flatMap((chain) => (chain.kind === 'wing' ? chain.parts.slice(-1) : [])) ?? []
}

/** 팔을 뺀 몸의 부위. 얼굴이 보이면 픽셀 처리는 든 팔이 아니라 머리끝을 키에 맞춥니다(picture_pixels.above_head). */
export const NOT_ARM = /^(?!arm_|hand_)/

/** 처음 자세의 키를 1로 두고, 팔이나 날개를 위와 양옆으로 뻗었을 때까지의 범위를 잽니다. */
export function measureReach(plan: MannequinTemplate, view: MannequinFit['view'], pose: MannequinPose, faceShown = true): BodyReach {
  const fit = guideFit(plan, pose, view), model = posedModel(fit, pose), body = screenBounds(fit, model)
  const standing = faceShown ? model.parts.filter((part) => NOT_ARM.test(part.id)) : []
  const height = body.bottom - (standing.length ? screenBounds(fit, { ...model, parts: standing }).top : body.top)
  const ends = raisedEnds(plan), { r, u } = cameraFor(view)
  const all = { ...body }
  const stretch = (toward: (origin: { x: number }) => { right: number; up: number }): void => {
    const next = ends.reduce((now, part) => {
      const reach = createMannequinReach(fit, now, { part, at: 'tip' })
      if (!reach) return now
      const { right, up } = toward({ x: reach.origin.dot(r) })
      return reach.aim(reach.origin.clone().addScaledVector(r, right).addScaledVector(u, up)).pose
    }, pose)
    const at = screenBounds(fit, posedModel(fit, next))
    all.left = Math.min(all.left, at.left)
    all.right = Math.max(all.right, at.right)
    all.top = Math.min(all.top, at.top)
  }
  if (ends.length) {
    stretch(() => ({ right: 0, up: 4 }))
    stretch(({ x }) => ({ right: x < 0 ? -4 : 4, up: 0 }))
  }
  return { up: ends.length ? (body.bottom - all.top) / height : GUESSED_UP, wide: (all.right - all.left) / height, measured: ends.length > 0 }
}
