/**
 * W137: a motion whose weapon reaches past the 기준 그림's canvas gets a larger one of its own. The same number of cells
 * goes on both sides: the game puts such a sheet's middle on the 기준 그림's. W240: cells also go above, never below, so
 * the floor row moves down with the picture and the game still stands it on its feet (`directionGroundY`).
 */
import { movedLines } from '../../shared/drawnJoints'
import { screenBounds } from '../../shared/mannequinModel'
import type { MotionDoc } from '../../shared/mannequinMotion'
import type { AiMotionPlan, CanvasRoom, PlanCheck, PlanPose } from '../../shared/motionPlan'
import type { StageTarget } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import type { ValueChange } from '../edits'
import { writeJsonAtomic } from '../fsx'
import type { JsonValue } from '../../shared/json'
import { blankImage, type Rgba } from '../png'
import { documentHash } from '../stage'
import { referenceParts } from './directPartReferences'
import { referenceWeapon, weaponGuides, type WeaponSource } from './directWeapon'
import { motionContext, motionReferenceImage, readMotion, settingsPath, type MotionSettings } from './motions'
import { celKey, readPlanChecks, WIDEN_EDIT } from './plannedMotion'
import { poseFrames, posePlacer, type PosedFrame } from './poseSheet'
import { drawnHeldArm } from './heldArm'
import { graphLock, readPinned } from './state'

type Size = { width: number; height: number }

export const roomOf = (settings: Pick<MotionSettings, 'aiPlan'> | null): CanvasRoom =>
  ({ wide: settings?.aiPlan?.wide ?? 0, tall: settings?.aiPlan?.tall ?? 0 })

export const grown = ({ width, height }: Size, { wide, tall }: CanvasRoom): Size => ({ width: width + 2 * wide, height: height + tall })

const more = (a: CanvasRoom, b: CanvasRoom): CanvasRoom => ({ wide: a.wide + b.wide, tall: a.tall + b.tall })

/** `image` with the room's empty cells around it. */
export function widened(image: Rgba, room: CanvasRoom): Rgba {
  if (!room.wide && !room.tall) return image
  const { width, height } = grown(image, room)
  const large = blankImage(width, height)
  for (let y = 0; y < image.height; y++) {
    large.data.set(image.data.subarray(4 * y * image.width, 4 * (y + 1) * image.width), 4 * ((y + room.tall) * width + room.wide))
  }
  return large
}

/** `pose` where the picture is once the canvas has the room: its ground point and floor row go down by the cells above. */
export const movedPose = (pose: PlanPose, { wide, tall }: CanvasRoom): PlanPose => ({
  ...pose, floor: pose.floor + tall,
  fit: {
    ...pose.fit, ground: { x: pose.fit.ground.x + wide, y: pose.fit.ground.y + tall },
    ...(pose.fit.chinRow !== undefined && { chinRow: pose.fit.chinRow + tall })
  }
})

/**
 * The cells the canvas lacks for the bodies of `pose` and the weapon they hold, or null when they fit. Measured on a
 * canvas so large that the model sheet neither makes a cut smaller nor moves it in (`posePlacer`).
 */
export function roomLack(pose: PlanPose, frames: PosedFrame[], canvas: Size, weapon: WeaponSource | null, doc: MotionDoc): CanvasRoom | null {
  const far = { wide: canvas.width, tall: canvas.height }
  const [at, large] = [movedPose(pose, far), grown(canvas, far)]
  const place = posePlacer(at, frames, large)
  const weapons = weaponGuides(at, frames, large, weapon, doc).flatMap((guide) => guide ? [{ ...guide.bounds, right: guide.bounds.right + 1 }] : [])
  const boxes = [...frames.map(({ model }, cut) => screenBounds(place(cut, ''), model)), ...weapons]
  const past = (cells: number[]): number => Math.max(0, Math.ceil(Math.max(...cells)))
  const lack = {
    wide: past(boxes.flatMap(({ left, right }) => [far.wide - left, right - far.wide - canvas.width])),
    tall: past(boxes.map(({ top }) => far.tall - top))
  }
  return lack.wide || lack.tall ? lack : null
}

/** Before anything is drawn: the room the confirmed poses ask for, or null when they fit. */
export async function poseRoom(asset: AssetHandle, settings: MotionSettings): Promise<CanvasRoom | null> {
  const saved = settings.aiPlan?.pose
  if (!saved) return null
  const { size: _size, ...pose } = saved
  const { source, dir } = settings
  const room = roomOf(settings)
  const base = widened(await motionReferenceImage(asset, (await readPinned(asset, source)).document, dir), room)
  const { frames, doc } = await poseFrames(asset, pose, await drawnHeldArm(asset, dir))
  const parts = await referenceParts(asset, source, base, pose.fit, frames[0].model, dir, room)
  const lack = roomLack(pose, frames, base, await referenceWeapon(asset, source, parts, dir, room), doc)
  return lack && more(room, lack)
}

/** The room the checks of the draft's cuts ask for, or null when the canvas is that wide. */
export function wideAsked(plan: AiMotionPlan, checks: readonly PlanCheck[]): CanvasRoom | null {
  const wide = Math.max(0, ...checks.map((check) => check.wide ?? 0))
  return wide > (plan.wide ?? 0) ? { wide, tall: plan.tall ?? 0 } : null
}

/** 「캔버스 넓히기」: one undoable step. Pictures, hands and feet keep their place on the body, whose middle stays the middle. */
export async function widenPlan(target: StageTarget, room: CanvasRoom): Promise<void> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    const plan = settings.aiPlan
    const now = roomOf(settings)
    const [by, up] = [room.wide - now.wide, room.tall - now.tall]
    if (!plan || ![by, up].every(Number.isInteger) || by < 0 || up < 0 || !(by || up)) throw new Error('이미 넓힌 캔버스입니다. 동작을 다시 열어 주세요.')
    const next = (hands: AiMotionPlan['hands']): MotionSettings => ({
      ...settings, aiPlan: { ...plan, ...(room.wide && { wide: room.wide }), ...(room.tall && { tall: room.tall }), ...(plan.pose && { pose: movedPose(plan.pose, { wide: by, tall: up }) }), ...(hands && { hands }) }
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
    wider.height += up
    const changes: ValueChange[] = []
    if (by) changes.push({ type: 'value', path: ['width'], before: document.width, after: wider.width })
    if (up) changes.push({ type: 'value', path: ['height'], before: document.height, after: wider.height })
    wider.layers.forEach((layer, i) => {
      if (layer.kind === 'reference') {
        layer.x += by
        layer.y += up
        if (by) changes.push({ type: 'value', path: ['layers', i, 'x'], before: layer.x - by, after: layer.x })
        if (up) changes.push({ type: 'value', path: ['layers', i, 'y'], before: layer.y - up, after: layer.y })
      }
      if (!('cels' in layer)) return
      const before = structuredClone(layer.cels)
      for (const [id, cel] of Object.entries(layer.cels)) {
        cel.x += shift(id)
        cel.y += up
      }
      changes.push({ type: 'value', path: ['layers', i, 'cels'], before: before as unknown as JsonValue, after: layer.cels as unknown as JsonValue })
    })
    const moved = Object.fromEntries(Object.entries(checks).map(([id, { pulled: _pulled, ...check }]) => [id, {
      ...check, items: check.items.filter(({ level, wide: asked }) => level === 'block' || !asked)
        .map((item) => item.joints ? { ...item, joints: movedLines(item.joints, shift(id), up) } : item), ...(check.image && check.image === celKey(document, id) && { image: celKey(wider, id) }),
      ...(check.footY !== undefined && { footY: check.footY + up }),
      ...(check.feet && { feet: check.feet.map((foot) => ({ x: foot.x + shift(id), y: foot.y + up })) })
    }]))
    const hands = plan.hands && Object.fromEntries(Object.entries(plan.hands).map(([id, points]) =>
      [id, points.map((point) => ({ x: point.x + shift(id), y: point.y + up }))]))
    await stage.saveEdit({
      author: 'human', reason: WIDEN_EDIT, baseHash: documentHash(document), changes,
      linked: [{ name: 'motion.json', after: next(hands) as unknown as JsonValue }, { name: 'plan-checks.json', after: moved as unknown as JsonValue }]
    })
  })
}
