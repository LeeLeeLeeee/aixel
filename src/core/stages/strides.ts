/**
 * W201 발 맞추기: the distance the body goes while each cut of a walk is shown (`asset.json` `motions[name].strides`),
 * read from the drawn feet, and the cuts of a jump that stand (`grounded`). What the app reads is never saved: only a
 * person's own values are (`motion.json` `strides`), and only for the picture they were set on.
 */
import { join } from 'node:path'
import { bodyPlanFor } from '../../shared/bodyPlan'
import { motionForBody, motionGround } from '../../shared/bodyMotion'
import { cameraFor } from '../../shared/mannequinModel'
import type { AiMotionPlan } from '../../shared/motionPlan'
import { evenStrides, filledStrides, standingSoles, stepBetween, strideCycle, type Sole } from '../../shared/stride'
import type { AssetHandle } from '../asset'
import { exists, readJson } from '../fsx'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { documentHash, StageStore } from '../stage'
import { findMotions, type MotionSettings } from './motions'
import { poseFrames } from './poseSheet'

/** A person's values, by cut id. Another picture (`documentHash`) does not take them. */
export interface SavedStrides { documentHash: string; cuts: Record<string, number> }

/**
 * `picture`: read from the drawn feet. `model`: the feet could not be read, so the 모형's distance is spread evenly.
 * `side`: a view without sideways steps takes the turn of the same motion seen from the side.
 */
export type StrideSource = 'picture' | 'model' | 'side'

export interface MeasuredStrides {
  strides: number[]
  source: StrideSource
  /** Per cut, the standing feet found in the picture. */
  feet: Record<string, Sole>[]
  /** Per cut, the distance read from its own feet; null: taken from the other cuts. */
  steps: (number | null)[]
  forward: 1 | -1
}

/** Seen this much from the side, a step is as long in the picture as it is on the floor. */
const SIDE_VIEW = 0.9
/** The AI draws steps up to a third longer than the 모형; past these the feet found are not the 모형's. */
const [SHORTEST, LONGEST] = [0.5, 2]

/** The plan a 판 was drawn from. The plan being edited now can have other poses. */
async function planOf(stage: StageStore<PixelDocument>, settings: MotionSettings, version?: number): Promise<AiMotionPlan | undefined> {
  const path = version !== undefined && join(stage.dir, 'plans', `${version}.json`)
  return path && await exists(path) ? await readJson(path) as unknown as AiMotionPlan : settings.aiPlan
}

/** The app's own reading of a walk's distances, or null for a motion that does not go forward on feet. */
export async function measureStrides(asset: AssetHandle, stage: StageStore<PixelDocument>, settings: MotionSettings, document: PixelDocument, version?: number): Promise<MeasuredStrides | null> {
  const pose = (await planOf(stage, settings, version))?.pose
  if (!pose || !settings.request.loop) return null
  const { doc, frames } = await poseFrames(asset, pose)
  const { fit } = pose
  const plan = bodyPlanFor(fit)
  const body = motionForBody(doc, fit)
  const cuts = document.frames.map(({ id }) => frames[doc.cuts.findIndex((cut) => cut.id === id)])
  if (!(body.travel > 0) || !plan.contacts.length || motionGround(doc) === 'none' || plan.chainKinds?.some(({ kind }) => kind === 'wheel') || !cuts.length || cuts.some((cut) => !cut)) return null

  const across = cameraFor(fit.view).r.z
  const forward = across < 0 ? -1 : 1
  const even = (cycle: number, source: StrideSource): MeasuredStrides =>
    ({ strides: evenStrides(cycle, cuts.length), source, feet: cuts.map(() => ({})), steps: cuts.map(() => null), forward })
  const modelCycle = body.travel * fit.scale * cuts.length
  if (Math.abs(across) < SIDE_VIEW) {
    const side = await sideCycle(asset, settings)
    return side === null ? even(modelCycle, 'model') : even(side, 'side')
  }
  const model = even(modelCycle * Math.abs(across), 'model')
  // Which of four feet is which cannot be told from the picture.
  if (plan.contacts.length !== 2) return model
  const pictures = await Promise.all(document.frames.map(({ id }) => renderFrame(document, { blobs: asset.blobs }, id, PREVIEW_KINDS)))
  const feet = cuts.map(({ support, feet: at }, i) =>
    standingSoles(pictures[i], pose.floor, Object.fromEntries(support.filter((id) => at[id]).map((id) => [id, at[id].screen.x]))))
  const steps = feet.map((from, i) => stepBetween(from, feet[(i + 1) % feet.length], forward))
  const strides = filledStrides(steps)
  if (!strides) return model
  const share = strideCycle(strides) / strideCycle(model.strides)
  return share < SHORTEST || share > LONGEST ? model : { strides, source: 'picture', feet, steps, forward }
}

/** One turn of the same motion seen from the side, so every direction steps as fast; null when none is confirmed. */
async function sideCycle(asset: AssetHandle, settings: MotionSettings): Promise<number | null> {
  const name = settings.of ?? settings.request.name
  for (const other of await findMotions(asset)) {
    const pose = other.settings.aiPlan?.pose
    if (!other.latest || !pose || (other.settings.of ?? other.settings.request.name) !== name) continue
    if (Math.abs(cameraFor(pose.fit.view).r.z) < SIDE_VIEW) continue
    const { document, version } = other.latest
    const strides = savedFor(other.settings, document) ?? (await measureStrides(asset, other.stage, other.settings, document, version))?.strides
    if (strides) return strideCycle(strides)
  }
  return null
}

/** The person's values for this very picture, in its cut order. */
export function savedFor({ strides }: Pick<MotionSettings, 'strides'>, document: PixelDocument): number[] | null {
  if (!strides || strides.documentHash !== documentHash(document)) return null
  const values = document.frames.map(({ id }) => strides.cuts[id])
  return values.every((value) => typeof value === 'number' && value >= 1) ? values : null
}

/** What goes with a motion's sheet to the game. A motion with neither is turned by time, as before. */
export async function strideFields(asset: AssetHandle, stage: StageStore<PixelDocument>, settings: MotionSettings, latest: { version: number; document: PixelDocument }): Promise<{ strides?: number[]; grounded?: boolean[] }> {
  const { document, version } = latest
  if (settings.request.loop) {
    const strides = savedFor(settings, document) ?? (await measureStrides(asset, stage, settings, document, version))?.strides
    return strides ? { strides } : {}
  }
  if (!JUMP_NAMES.includes((settings.of ?? settings.request.name).normalize('NFC').trim().toLowerCase())) return {}
  const cuts = (await planOf(stage, settings, version))?.cuts ?? []
  const grounded = document.frames.map(({ id }) => cuts.find(({ cutId }) => cutId === id)?.grounded)
  return grounded.every((value) => value !== undefined) && grounded.includes(false) ? { grounded: grounded as boolean[] } : {}
}

/** The names game-workbench looks a jump up by (`characterStage.ts`). */
const JUMP_NAMES = ['점프', 'jump']
