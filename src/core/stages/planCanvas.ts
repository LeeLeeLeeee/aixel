/**
 * W137: a motion whose weapon reaches past the 기준 그림's canvas gets a wider one of its own. The same number of cells
 * goes on both sides and none above or below: the game puts such a sheet's middle on the 기준 그림's.
 */
import type { AiMotionPlan, PlanCheck, PlanPose } from '../../shared/motionPlan'
import type { PictureBox } from '../../shared/picturePixels'
import type { StageTarget } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import type { ValueChange } from '../edits'
import { writeJsonAtomic } from '../fsx'
import type { JsonValue } from '../json'
import { blankImage, type Rgba } from '../png'
import { documentHash } from '../stage'
import { motionContext, readMotion, settingsPath, type MotionSettings } from './motions'
import { celKey, readPlanChecks, WIDEN_EDIT } from './plannedMotion'
import { cutsOutside, poseFrames, type PosedFrame } from './poseSheet'
import { graphLock, readPinned } from './state'

type Size = { width: number; height: number }

export const wideOf = (settings: Pick<MotionSettings, 'aiPlan'> | null): number => settings?.aiPlan?.wide ?? 0

/** `image` with `by` empty cells more on each side. */
export function widened(image: Rgba, by: number): Rgba {
  if (!by) return image
  const wide = blankImage(image.width + 2 * by, image.height)
  for (let y = 0; y < image.height; y++) {
    wide.data.set(image.data.subarray(4 * y * image.width, 4 * (y + 1) * image.width), 4 * (y * wide.width + by))
  }
  return wide
}

/** A box told in shares of a canvas `from` cells wide, in shares of one `to` cells wide with the same middle. */
export const recentred = (box: PictureBox, from: number, to: number): PictureBox =>
  ({ ...box, x: (box.x * from + (to - from) / 2) / to, width: box.width * from / to })

export const movedPose = (pose: PlanPose, by: number): PlanPose =>
  ({ ...pose, fit: { ...pose.fit, ground: { ...pose.fit.ground, x: pose.fit.ground.x + by } } })

/** Cells the canvas lacks on each side for the bodies of `pose`; 0 when they fit, or when only their height does not. */
function poseLack(pose: PlanPose, frames: PosedFrame[], canvas: Size): number {
  const outside = (by: number): number =>
    cutsOutside(movedPose(pose, by), frames, { width: canvas.width + 2 * by, height: canvas.height }).filter(Boolean).length
  const now = outside(0)
  const least = now && outside(canvas.width)
  if (now === least) return 0
  let by = 1
  while (outside(by) > least) by++
  return by
}

/** Before anything is drawn: the `wide` the confirmed poses ask for, or null when they fit. A weapon is not in them. */
export async function poseWide(asset: AssetHandle, settings: MotionSettings): Promise<number | null> {
  const pose = settings.aiPlan?.pose
  if (!pose) return null
  const { width, height } = (await readPinned(asset, settings.source)).document
  const by = poseLack(pose, (await poseFrames(asset, pose)).frames, { width: width + 2 * wideOf(settings), height })
  return by ? wideOf(settings) + by : null
}

/** The width the checks of the draft's cuts ask for, or null when the canvas is that wide. */
export function wideAsked(plan: AiMotionPlan, checks: readonly PlanCheck[]): number | null {
  const wide = Math.max(0, ...checks.map((check) => check.wide ?? 0))
  return wide > (plan.wide ?? 0) ? wide : null
}

/** 「캔버스 넓히기」: one undoable step. Pictures, hands and feet keep their place on the body, whose middle stays the middle. */
export async function widenPlan(target: StageTarget, wide: number): Promise<void> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    const plan = settings.aiPlan
    const by = wide - wideOf(settings)
    if (!plan || !Number.isInteger(wide) || by <= 0) throw new Error('이미 넓힌 캔버스입니다. 동작을 다시 열어 주세요.')
    const next = (hands: AiMotionPlan['hands']): MotionSettings => ({
      ...settings, aiPlan: { ...plan, wide, ...(plan.pose && { pose: movedPose(plan.pose, by) }), ...(hands && { hands }) }
    })
    if (!await stage.hasDraft()) {
      await writeJsonAtomic(settingsPath(stage), next(undefined) as unknown as JsonValue)
      return
    }
    const { document } = await stage.readDraft()
    const checks = await readPlanChecks(stage)
    // A cut moved aside to fit the narrow canvas goes back to where it was drawn, unless a person painted it since.
    const shift = (id: string): number => {
      const check = checks[id]
      return by - (check?.image && check.image === celKey(document, id) ? check.pulled ?? 0 : 0)
    }
    const wider = structuredClone(document)
    wider.width += 2 * by
    const changes: ValueChange[] = [{ type: 'value', path: ['width'], before: document.width, after: wider.width }]
    wider.layers.forEach((layer, i) => {
      if (layer.kind === 'reference') {
        layer.x += by
        changes.push({ type: 'value', path: ['layers', i, 'x'], before: layer.x - by, after: layer.x })
      }
      if (!('cels' in layer)) return
      const before = structuredClone(layer.cels)
      for (const [id, cel] of Object.entries(layer.cels)) cel.x += shift(id)
      changes.push({ type: 'value', path: ['layers', i, 'cels'], before: before as unknown as JsonValue, after: layer.cels as unknown as JsonValue })
    })
    const moved = Object.fromEntries(Object.entries(checks).map(([id, { pulled: _pulled, ...check }]) => [id, {
      ...check, items: check.items.filter(({ level, wide: asked }) => level === 'block' || !asked), ...(check.image && check.image === celKey(document, id) && { image: celKey(wider, id) }),
      ...(check.feet && { feet: check.feet.map((foot) => ({ ...foot, x: foot.x + shift(id) })) })
    }]))
    const hands = plan.hands && Object.fromEntries(Object.entries(plan.hands).map(([id, points]) =>
      [id, points.map((point) => ({ ...point, x: point.x + shift(id) }))]))
    await stage.saveEdit({
      author: 'human', reason: WIDEN_EDIT, baseHash: documentHash(document), changes,
      linked: [{ name: 'motion.json', after: next(hands) as unknown as JsonValue }, { name: 'plan-checks.json', after: moved as unknown as JsonValue }]
    })
  })
}
