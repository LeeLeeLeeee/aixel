/**
 * W240: whether the arms and legs of a drawn cut bend as its 모형 does. A new AI run that sees only the picture says where
 * the joints are; the comparing is code. A crouch whose two elbows bent the wrong way reached the person before this.
 */
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { Vector3 } from 'three'
import { z } from 'zod'
import { judgeJoints, JOINT_LIMBS, type JointPoint, type JointReads, type JointVerdict, type LimbModel, type LimbRead } from '../../shared/drawnJoints'
import { cameraFor } from '../../shared/mannequinModel'
import type { PlanCheck, PlanPose } from '../../shared/motionPlan'
import { readWords } from './drawCode'
import { jointAt, limbsOf, posePlacer, type PosedFrame } from './poseSheet'

/** Asks a new AI run that sees only `images` and answers in words. */
export type LookAt = (folder: string, ask: { prompt: string; images: string[] }) => Promise<string>

/** A shoulder this much nearer than the other (키 단위) makes a near and a far side; from the front there is none. */
const APART = 0.06
/** Of a bend, the least share that must show on the screen for its side to be told. */
const FACED = 0.35

/**
 * The arms and legs of each cut where the model sheet puts them. null: not a person's body (two arms and two legs that bend one way).
 * A cut without a near and a far side has none.
 */
export function limbModels(pose: PlanPose, frames: PosedFrame[], canvas: { width: number; height: number }): LimbModel[][] | null {
  const { template } = frames[0].model
  const limbs = [...limbsOf(template).values()].flatMap(({ parts, leg, side }) => {
    const bend = template.parts.find(({ id }) => id === parts[1])?.angles.find(({ name }) => name === 'bend')
    return parts.length >= 3 && bend && bend.min > -45 ? [{ parts, leg, side, bend }] : []
  })
  if (limbs.length !== 4 || limbs.filter(({ leg }) => leg).length !== 2) return null
  const place = posePlacer(pose, frames, canvas)
  const { r, u } = cameraFor(pose.fit.view)
  return frames.map(({ model }, cut) => {
    const depth = (id: string): number => jointAt(pose.fit, model, id).depth
    return limbs.flatMap(({ parts, leg, side, bend }): LimbModel[] => {
      const other = limbs.find((limb) => limb.leg === leg && limb.side !== side)!
      const nearer = depth(parts[0]) - depth(other.parts[0])
      if (Math.abs(nearer) < APART) return []
      const points = parts.slice(0, 3).map((id): JointPoint => {
        const { x, y } = jointAt(place(cut, id), model, id)
        return { x: pose.mirror ? 2 * pose.fit.ground.x - x : x, y }
      }) as LimbModel['points']
      // The upper part and the way the lower one goes from straight, both as long as 1, on the screen.
      const upper = model.world.get(parts[0])!
      const down = model.parts.find(({ id }) => id === parts[1])!.joint.clone().normalize()
      const axis = new Vector3(bend.axis === 'x' ? 1 : 0, bend.axis === 'y' ? 1 : 0, bend.axis === 'z' ? 1 : 0)
        .multiplyScalar(bend.sign * (side === 'r' && bend.axis !== 'x' ? -1 : 1))
      const way = axis.cross(down)
      const [a, b] = [down, way].map((v) => { const at = v.clone().transformDirection(upper); return { x: at.dot(r), y: -at.dot(u) } })
      const faced = (b.x * a.y - b.y * a.x) * (pose.mirror ? -1 : 1)
      return [{ limb: `${nearer > 0 ? 'near' : 'far'}_${leg ? 'leg' : 'arm'}`, points, side: Math.abs(faced) < FACED ? 0 : faced > 0 ? 1 : -1 }]
    })
  })
}

const joint = z.object({ see: z.enum(['seen', 'hidden']), x: z.number().nullish(), y: z.number().nullish() })
const arm = z.object({ shoulder: joint, elbow: joint, wrist: joint })
const leg = z.object({ hip: joint, knee: joint, ankle: joint })
const answer = z.object({ near_arm: arm, far_arm: arm, near_leg: leg, far_leg: leg })

export function parseJoints(message: string): JointReads {
  const found = answer.parse(JSON.parse(/\{[\s\S]*\}/.exec(message)?.[0] ?? ''))
  const at = ({ see, x, y }: z.infer<typeof joint>): JointPoint | null => see === 'seen' && x != null && y != null ? { x, y } : null
  const three = (limb: z.infer<typeof arm> | z.infer<typeof leg>): LimbRead =>
    'hip' in limb ? [at(limb.hip), at(limb.knee), at(limb.ankle)] : [at(limb.shoulder), at(limb.elbow), at(limb.wrist)]
  return { near_arm: three(found.near_arm), far_arm: three(found.far_arm), near_leg: three(found.near_leg), far_leg: three(found.far_leg) }
}

/** Reads the joints of one picture. Its folder holds that picture alone: the reader is shown neither the 모형 nor what was asked. */
export async function readJoints(tools: { resourceRoot: string; pythonPath: string }, folder: string, png: Buffer, look: LookAt): Promise<JointReads> {
  await mkdir(folder, { recursive: true })
  const child = promisify(execFile)(tools.pythonPath, ['-B', join(tools.resourceRoot, 'python/joint_look.py'), folder])
  await Promise.all([child, pipeline([png], child.child.stdin!)])
  const prompt = (await readWords(tools.resourceRoot, 'motion-joints.md'))['본문']
  return parseJoints(await look(folder, { prompt, images: ['big.png', 'grid.png'].map((name) => join(folder, name)) }))
}

/**
 * What a new AI run makes of one drawn cut; null: it could not be read. A limb is off only when a second new run reads it so
 * too: Codex took the near and far arms for each other in one reading of three, never in two (W240).
 */
export async function readVerdicts(tools: { resourceRoot: string; pythonPath: string }, folder: string, png: Buffer,
  models: LimbModel[], scale: number, look: LookAt): Promise<JointVerdict[] | null> {
  if (!models.length) return []
  const judge = async (name: string): Promise<JointVerdict[]> => judgeJoints(models, await readJoints(tools, join(folder, name), png, look), scale)
  try {
    const first = await judge('1')
    if (first.every(({ result }) => result !== 'off')) return first
    const again = await judge('2')
    return first.map((one, i) => one.result !== 'off' || again[i].result === 'off' ? one : { ...one, result: 'unsure', why: '읽을 때마다 다름' })
  } catch {
    return null
  }
}

/** The notes on one drawn cut. A picture that could not be read is said so and stops nothing. */
export function jointNotes(cutId: string, verdicts: JointVerdict[] | null): PlanCheck[] {
  const note = (text: string): PlanCheck => ({ cutId, level: 'note', text })
  if (!verdicts) return [note('관절 미확인 · AI가 읽지 못함')]
  if (!verdicts.length) return [note('관절 미확인 · 앞뒤가 겹치는 방향')]
  return verdicts.flatMap((one) => one.result === 'right' ? []
    : one.result === 'unsure' ? [note(`관절 미확인 · ${JOINT_LIMBS[one.limb]} ${one.why}`)]
    : [{ ...note(`${JOINT_LIMBS[one.limb]} · ${one.why}`), joints: one.lines }])
}
