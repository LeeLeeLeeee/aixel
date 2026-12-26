/**
 * W232: which way the head, the back and the belly of a body going over (앞돌기, 뒤돌기) point on the screen. A picture of
 * a turn that names only the head can be drawn mirrored, with the back on the wrong side.
 */
import { Vector3 } from 'three'
import type { BodyTurn } from './bodyTurn'
import type { MannequinPose, MannequinTemplate } from './mannequin'
import type { Camera, PosedModel } from './mannequinModel'

export type FlipTurn = Extract<BodyTurn, 'forward' | 'back'>
export const isFlip = (turn: BodyTurn | undefined): turn is FlipTurn => turn === 'forward' || turn === 'back'

const DEGREE = Math.PI / 180
const SIDES = ['오른쪽', '오른쪽 위', '위', '왼쪽 위', '왼쪽', '왼쪽 아래', '아래', '오른쪽 아래'] as const

/** A person's head is above the hips; the head of a body on four feet, or on none, is ahead of them. */
export const upright = ({ contacts }: MannequinTemplate): boolean => contacts.length === 2

export const hasHead = ({ parts }: MannequinTemplate): boolean => parts.some(({ id }) => id === 'head')

/** Gone over far enough (°) that the head and the back show it. Nearer to upright it is a lean, as in a crouch or a landing. */
export const wellOver = (turned: number): boolean => turned >= 60 && turned <= 300

/** Within 0…360°. */
export const fullTurn = (angle: number): number => ((angle % 360) + 360) % 360

/** How far (0…360°) the line from the hips to the head has gone over the picked way, a curled trunk counted in. */
export function turnedBy({ template, world }: PosedModel, pose: MannequinPose, turn: FlipTurn): number {
  const at = (id: string): Vector3 => new Vector3().setFromMatrixPosition(world.get(id)!)
  const line = at('head').sub(at(template.parts.find(({ parent }) => !parent)!.id)).applyAxisAngle(new Vector3(0, 1, 0), -(pose['root.yaw'] ?? 0) * DEGREE)
  const forward = Math.atan2(line.z, line.y) / DEGREE - (upright(template) ? 0 : 90)
  return fullTurn(turn === 'forward' ? forward : -forward)
}

/** 「머리는 화면 왼쪽, 배와 무릎은 위, 등은 아래」 for a body gone `turned`° over, as `camera` sees it. */
export function sidesWords(template: MannequinTemplate, turn: FlipTurn, turned: number, camera: Camera, mirror = false): string {
  const over = (turn === 'forward' ? turned : -turned) * DEGREE
  const [up, front] = [new Vector3(0, Math.cos(over), Math.sin(over)), new Vector3(0, -Math.sin(over), Math.cos(over))]
  const side = (to: Vector3): string => {
    const angle = Math.atan2(to.dot(camera.u), to.dot(camera.r) * (mirror ? -1 : 1)) / DEGREE
    return SIDES[Math.round(fullTurn(angle) / 45) % SIDES.length]
  }
  const [head, back, belly] = upright(template) ? [up, front.clone().negate(), front] : [front, up, up.clone().negate()]
  return `머리는 화면 ${side(head)}, 배와 ${upright(template) ? '무릎' : '발'}은 ${side(belly)}, 등은 ${side(back)}`
}
