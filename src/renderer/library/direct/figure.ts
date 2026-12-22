import { bodyPlan, latestBodyPlan, readBodyPlan, registerBodyPlans, type BodyExample } from '../../../shared/bodyPlan'
import type { CharacterComposition } from '../../../shared/initialPose'
import type { MannequinFit, MannequinPose, MannequinTemplate } from '../../../shared/mannequin'
import { cameraFor, guideRgba, partMask, posedModel, toScreen } from '../../../shared/mannequinModel'
import { reachPosition } from '../../../shared/mannequinReach'
import { guideFit, SIZE } from '../BodyPlanEditor'

export const CELLS = SIZE
export interface Bounds { left: number; top: number; right: number; bottom: number }
export interface Figure {
  fit: MannequinFit
  pose: MannequinPose
  mask: ReturnType<typeof partMask>
}

/** 화면에 그릴 몸 틀. 읽지 못하는 몸 틀은 null이고, 그 까닭은 몸 틀 편집기가 말합니다. */
export function figurePlan(plan: { id: string; version: number | null } | null, example?: BodyExample): MannequinTemplate | null {
  try {
    if (example) return readBodyPlan({ ...example.plan, id: `~example-${example.id}`, version: 1 }, example.label)
    if (!plan) return null
    return (plan.version === null ? latestBodyPlan(plan.id) : bodyPlan(plan.id, plan.version)) ?? null
  } catch {
    return null
  }
}

/** `held`: 끄는 동안 쓰는 배율과 바닥점. 자세가 바뀌어도 모형의 크기가 흔들리지 않습니다. */
export function drawFigure(plan: MannequinTemplate, view: MannequinFit['view'], pose: MannequinPose, held?: MannequinFit): Figure {
  const fit = held ?? guideFit(plan, pose, view)
  registerBodyPlans([plan])
  return { fit, pose, mask: partMask(fit, posedModel(fit, pose), SIZE, SIZE) }
}

export function partBounds({ mask }: Figure, test: (id: string) => boolean): Bounds | null {
  const wanted = mask.parts.map(test)
  const bounds = { left: SIZE, top: SIZE, right: -1, bottom: -1 }
  mask.cells.forEach((part: number, i: number) => {
    if (!part || !wanted[part - 1]) return
    const x = i % SIZE, y = Math.floor(i / SIZE)
    bounds.left = Math.min(bounds.left, x)
    bounds.right = Math.max(bounds.right, x + 1)
    bounds.top = Math.min(bounds.top, y)
    bounds.bottom = Math.max(bounds.bottom, y + 1)
  })
  return bounds.right < 0 ? null : bounds
}

const SLIT = [24, 26, 32], BROW = [196, 202, 214], COVER = [128, 136, 152]

/** 모형 그림. 가린 얼굴은 가림막을, 얼굴 없음은 눈 자리 없는 머리를 보입니다. */
export function paintFigure(figure: Figure, face: CharacterComposition['face']): string {
  // 시험이 화면 없이 그릴 때는 그림을 만들지 않습니다.
  if (typeof document === 'undefined') return ''
  const { mask } = figure
  const rgba = guideRgba(mask, null)
  const head = partBounds(figure, (id) => /^(head|muzzle|snout)$/.test(id))
  const facial = mask.parts.map((id) => /^(head|muzzle|snout|ear|eye|jaw|beak|horn)(_|$)/.test(id))
  if (face !== 'visible' && head) mask.cells.forEach((part: number, i: number) => {
    if (!part || !facial[part - 1]) return
    if (mask.marks[i]) for (let k = 0; k < 3; k++) rgba[i * 4 + k] = Math.min(255, rgba[i * 4 + k] * 2)
    const at = (Math.floor(i / SIZE) - head.top) / Math.max(1, head.bottom - head.top)
    if (face !== 'covered' || at < 0.3 || at > 0.92) return
    const color = at > 0.46 && at < 0.56 && i % SIZE % 4 !== 0 ? SLIT : at < 0.36 ? BROW : COVER
    for (let k = 0; k < 3; k++) rgba[i * 4 + k] = color[k]
  })
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const image = new ImageData(SIZE, SIZE)
  image.data.set(rgba)
  canvas.getContext('2d')?.putImageData(image, 0, 0)
  return canvas.toDataURL()
}

/** 손끝이 그림의 어디에 오는지(모형 칸). */
export function handSpot({ fit }: Figure, pose: MannequinPose, hand: string): { x: number; y: number } | null {
  const at = reachPosition(posedModel(fit, pose), { part: hand, at: 'tip' })
  return at ? toScreen(fit, cameraFor(fit.view), at) : null
}
