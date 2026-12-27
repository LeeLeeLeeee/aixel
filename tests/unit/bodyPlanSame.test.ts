/**
 * M11a 같은 결과 시험: moving the two built-in templates into body-plan documents must preserve the model output.
 * All 440 cases matched the pre-move code (main 9d0d8fd) on main a9fe848. The fixture was regenerated from a9fe848
 * with motion and cut notes compared by count so that changes to their display text do not affect the hashes.
 * `AIXEL_WRITE_BASELINE=1` rewrites the fixture (only when the result is meant to change). M12b rewrote it for the
 * new default walks (worked out from foot paths), the drawn-leg scale of model motions and the new 손 흔들어 인사: only
 * the default-motion list and the walk plans changed, and the wave's plans were added. M12d added the motion plans on a
 * fit with a rest pose (`/keys/plan/`), written on 40fce76, before D6 filled the rest pose in same-plan motions.
 * M29 rewrote it for the first fit kept on the canvas: only the quadruped's side views (e, w) changed, the cases whose
 * first fit ran 986 cells off the 96×96 canvas before. W228 rewrote only the two pose-key lists: the whole body bends ±180°.
 * W233 rewrote only the default motions and the plans of 서 있기, 걷기, 네발 걷기 and 손 흔들어 인사, whose poses changed.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { guideImage, initialFit, mannequinChecks } from '../../src/core/methods/pixel/mannequin'
import { modelFolderJson, skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { modelBoneMap, modelPlan, type ModelRig } from '../../src/core/methods/pixel/modelPose'
import type { RigSkeleton } from '../../src/core/methods/pixel/document'
import { nearSides } from '../../src/core/stages/directionParts'
import { blankImage, setPixel, type Rgba } from '../../src/core/png'
import { poseKeys, type MannequinFit, type MannequinPose } from '../../src/shared/mannequin'
import { defaultMotions, defaultPoseSet } from '../../src/shared/mannequinMotion'
import { guideRgba, partMask, posedModel, projectJoints } from '../../src/shared/mannequinModel'
import { bodyPlanFor } from '../../src/shared/bodyPlan'

const FIXTURE = join(__dirname, '../fixtures/mannequin-same-result.json')
const W = 96
const H = 96

const hash = (value: unknown): string => createHash('sha256')
  .update(value instanceof Uint8Array ? value : JSON.stringify(value, (_, v) => (v instanceof Map ? [...v] : v)))
  .digest('hex').slice(0, 16)

function picture(): Rgba {
  const image = blankImage(W, H)
  for (let y = 10; y < 90; y++) for (let x = 30; x < 66; x++) setPixel(image, x, y, '#c0602e')
  return image
}

/** A pose with non-zero hand, foot, tail and root keys (and a part move), within every range. */
const POSES: Record<'humanoid' | 'quadruped', MannequinPose> = {
  humanoid: {
    'hand_l.bend': 30, 'hand_r.tilt': -20, 'foot_l.bend': 15, 'foot_r.tilt': 10, 'arm_l_up.raise': 40, 'arm_r_up.spread': 25,
    'arm_l_lo.bend': 70, 'leg_r_lo.bend': 60, 'leg_l_up.twist': 12, 'torso.bend': 10, 'neck.turn': 20, 'head.tilt': -8,
    'root.yaw': 15, 'root.y': 0.05, 'hand_l.x': 0.02
  },
  quadruped: {
    'tail_1.raise': 30, 'tail_2.swing': -40, 'tail_3.raise': 20, 'fl_l_lo.bend': 50, 'fl_r_foot.bend': 30, 'hl_l_shin.bend': 40,
    'hl_r_thigh.spread': 10, 'neck.nod': 20, 'head.turn': -15, 'chest.side': 10, 'chest.twist': -6, 'root.pitch': 5, 'tail_2.z': 0.02
  }
}

/** Every body value at its minimum, or at its maximum. */
function bodyEnd(template: 'humanoid' | 'quadruped', end: 'min' | 'max'): Record<string, number> {
  const values = Object.fromEntries(bodyPlanFor({ template, templateVersion: 1 }).body.map((d) => [d.id, d[end]]))
  // Keep the M11a inputs fixed at their original limits even after wider W278 sliders.
  if (template === 'humanoid' && end === 'min') values.leg = 0.2
  if (template === 'humanoid' && end === 'max') values.head = 0.4
  return values
}

/** An old 05 rig (원측·근측 이름): the model's bones renamed `_near`/`_far` by their side, plus a bone the model lacks. */
function oldRig(skeleton: RigSkeleton): RigSkeleton {
  const rename = (id: string, side: RigSkeleton['bones'][number]['side']): string => {
    const word = side === 'near' ? 'near' : 'far'
    return id.replace(/_(l|r)_/, `_${word}_`).replace(/_(l|r)$/, `_${word}`)
  }
  const names = new Map(skeleton.bones.map((b) => [b.id, b.side && b.side !== 'centre' ? rename(b.id, b.side) : b.id]))
  // Two twins on the same side (centre) would collide: keep their own names then.
  if (new Set(names.values()).size !== names.size) for (const b of skeleton.bones) names.set(b.id, b.id)
  const top = skeleton.bones.find((b) => b.parent === null)!
  const bones = skeleton.bones.map((b) => ({ ...b, id: names.get(b.id)!, parent: b.parent && names.get(b.parent)!, partId: names.get(b.partId) ?? b.partId }))
  bones.push({ id: 'shoulder_near', parent: top.id, partId: 'shoulder_near', pivot: { ...top.pivot }, radius: 1, side: 'near' })
  const ik = Object.fromEntries(Object.entries(skeleton.ik).map(([, chain]) => {
    const bones = chain.bones.map((id) => names.get(id)!) as [string, string]
    return [bones[0].replace(/_(up|thigh)$/, ''), { ...chain, bones }]
  }))
  const tips = Object.fromEntries(Object.entries(skeleton.tips).map(([id, p]) => [names.get(id) ?? id, p]))
  return { ...skeleton, bones, ik, tips, slots: skeleton.slots?.map((s) => ({ ...s, id: names.get(s.id) ?? s.id, bone: names.get(s.bone) ?? s.bone, bones: s.bones.map((id) => names.get(id) ?? id) })) }
}

const rigOf = (skeleton: RigSkeleton): ModelRig => ({ skeleton, parts: skeleton.bones.map((b) => ({ id: b.id, parent: b.parent })) })

function cases(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const template of ['humanoid', 'quadruped'] as const) {
    // M11f added `mirror` to each key (its flip, the same signs as before); the fields M11a fixed are compared.
    out[`${template}/poseKeys`] = hash(poseKeys(bodyPlanFor({ template, templateVersion: 1 })).map(({ mirror: _mirror, ...key }) => key))
    out[`${template}/defaultPoseSet`] = hash(defaultPoseSet(template))
    out[`${template}/defaultMotions`] = hash(defaultMotions(template))
    const bodies: [string, Record<string, number>][] = [['default', {}], ['min', bodyEnd(template, 'min')], ['max', bodyEnd(template, 'max')]]
    const views: [string, MannequinFit['view']][] = [['e', { azimuth: 270, elevation: 0 }], ['w', { azimuth: 90, elevation: 0 }], ['se-quarter', { azimuth: 315, elevation: 30 }]]
    for (const [bodyName, values] of bodies) {
      for (const [viewName, view] of views) {
        for (const [poseName, pose] of [['rest', {}], ['keys', POSES[template]]] as const) {
          const name = `${template}/${bodyName}/${viewName}/${poseName}`
          const start = initialFit(template, view, picture())
          const fit: MannequinFit = { ...start, body: values, rest: pose }
          const model = posedModel(fit)
          const mask = partMask(fit, model, W, H)
          const joints = projectJoints(fit, model)
          out[`${name}/mask`] = hash(mask.cells)
          out[`${name}/marks`] = hash(mask.marks)
          out[`${name}/guide`] = hash(guideRgba(mask, joints))
          out[`${name}/guide4x`] = hash(guideImage(fit, fit.rest, W, H, { joints: true, zoom: 4 }).data)
          out[`${name}/joints`] = hash(joints)
          out[`${name}/checks`] = hash(mannequinChecks(fit, picture()))
          out[`${name}/folder`] = hash(modelFolderJson(fit, W, H))
          out[`${name}/near`] = hash(nearSides(fit))
          const skeleton = skeletonFromModel(fit, template === 'humanoid' ? 'biped' : 'quadruped', guideImage(fit, fit.rest, W, H, { joints: false }))
          out[`${name}/skeleton`] = hash(skeleton)
          const old = oldRig(skeleton)
          out[`${name}/oldMap`] = hash(modelBoneMap(old, fit))
          // M12d 리뷰 높음 1: a motion on a fit with a rest pose (the walk leaves the head and tail keys out) too.
          for (const motion of defaultMotions(template)) {
            for (const [rigName, rig] of [['model', skeleton], ['old', old]] as const) {
              try {
                const plan = modelPlan(fit, motion.doc, rigOf(rig))
                out[`${name}/plan/${motion.id}/${rigName}`] = hash({
                  ...plan,
                  notes: plan.notes.length,
                  cuts: plan.cuts.map((cut) => ({ ...cut, notes: cut.notes.length }))
                })
              } catch (e) {
                out[`${name}/plan/${motion.id}/${rigName}`] = `error: ${(e as Error).message}`
              }
            }
          }
        }
      }
    }
  }
  return out
}

describe('M11a 같은 결과 (몸 틀을 데이터로 옮기기 전과 같음)', () => {
  it('마스크, 가이드, 관절 칸, 05 뼈대, 06 모형 폴더, 가까운 쪽, 동작 계획이 바이트까지 같다', () => {
    const now = cases()
    if (process.env.AIXEL_WRITE_BASELINE === '1') {
      writeFileSync(FIXTURE, `${JSON.stringify(now, null, 2)}\n`)
      return
    }
    expect(existsSync(FIXTURE)).toBe(true)
    const before = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, string>
    const changed = Object.keys({ ...before, ...now }).filter((key) => before[key] !== now[key])
    expect(changed).toEqual([])
  }, 120_000)
})
