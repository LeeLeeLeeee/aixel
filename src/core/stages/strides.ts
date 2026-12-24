/**
 * W201 발 맞추기: the distance the body goes while each cut of a walk is shown (`asset.json` `motions[name].strides`),
 * read from the drawn feet, and the cuts of a jump that stand (`grounded`). What the app reads is never saved: only a
 * person's own values are (`motion.json` `strides`), and only for the picture they were set on.
 */
import { basename, join } from 'node:path'
import { bodyPlanFor } from '../../shared/bodyPlan'
import { isGameMotionName } from '../../shared/gameMotionNames'
import type { JsonValue } from '../../shared/json'
import { DIRECTION_AZIMUTH, MANNEQUIN_STAGE } from '../../shared/mannequin'
import type { AiMotionPlan } from '../../shared/motionPlan'
import { poseStrides, walkWay } from '../../shared/poseStride'
import type { MotionStrides } from '../../shared/motions'
import type { StageTarget } from '../../shared/stages'
import { evenStrides, filledStrides, standingSoles, stepBetween, strideCycle, type Sole } from '../../shared/stride'
import type { AssetHandle } from '../asset'
import { exists, readJson } from '../fsx'
import { hashJson } from '../hash'
import type { PixelDocument } from '../methods/pixel/document'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { documentHash, StageStore } from '../stage'
import { findMotions, motionContext, readMotion, settingsPath, type MotionSettings } from './motions'
import { paintedBox } from './plannedMotion'
import { poseFrames } from './poseSheet'
import { graphLock } from './state'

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
  /** Per cut, whether the poses have both feet off the ground. */
  air: boolean[]
  /** Per cut, the distance read from its own feet; null: taken from the other cuts. */
  steps: (number | null)[]
  /** 0: seen from the front or the back. */
  forward: 1 | -1 | 0
  floor: number
}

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
  // A pose that can no longer be read measures nothing; the motion still opens and is sent.
  const posed = await poseFrames(asset, pose).catch(() => null)
  if (!posed) return null
  const { doc, frames } = posed
  const model = poseStrides({ ...doc, loop: true }, pose.fit)
  const cuts = document.frames.map(({ id }) => frames[doc.cuts.findIndex((cut) => cut.id === id)])
  if (!model || !cuts.length || cuts.some((cut) => !cut)) return null

  const forward = walkWay(pose.fit)
  const air = cuts.map(({ support }) => !support.length)
  const even = (cycle: number, source: StrideSource): MeasuredStrides =>
    ({ strides: evenStrides(cycle, cuts.length), source, feet: cuts.map(() => ({})), air, steps: cuts.map(() => null), forward, floor: pose.floor })
  const modelCycle = model[0] * cuts.length
  if (!forward) {
    const side = await sideCycle(asset, settings)
    return side === null ? even(modelCycle, 'model') : even(side, 'side')
  }
  // Which of four feet is which cannot be told from the picture.
  if (bodyPlanFor(pose.fit).contacts.length !== 2) return even(modelCycle, 'model')
  const pictures = await Promise.all(document.frames.map(({ id }) => renderFrame(document, { blobs: asset.blobs }, id, PREVIEW_KINDS)))
  const feet = cuts.map(({ support, feet: at }, i) =>
    standingSoles(pictures[i], pose.floor, Object.fromEntries(support.filter((id) => at[id]).map((id) => [id, at[id].screen.x]))))
  const steps = feet.map((from, i) => stepBetween(from, feet[(i + 1) % feet.length], forward))
  const strides = filledStrides(steps)
  if (!strides) return even(modelCycle, 'model')
  const share = strideCycle(strides) / modelCycle
  return share < SHORTEST || share > LONGEST ? even(modelCycle, 'model') : { strides, source: 'picture', feet, air, steps, forward, floor: pose.floor }
}

/** One turn of the same motion seen from the side, so every direction steps as fast; null when none is confirmed. */
async function sideCycle(asset: AssetHandle, settings: MotionSettings): Promise<number | null> {
  const name = settings.of ?? settings.request.name
  for (const other of await findMotions(asset)) {
    const pose = other.settings.aiPlan?.pose
    if (!other.latest || !pose || (other.settings.of ?? other.settings.request.name) !== name) continue
    if (!walkWay(pose.fit)) continue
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

/** The 발 맞추기 of a motion's draft, or undefined for a motion that stays where it is. */
export async function strideView(asset: AssetHandle, stage: StageStore<PixelDocument>, settings: MotionSettings, document: PixelDocument): Promise<MotionStrides | undefined> {
  if (!settings.request.loop || isGameMotionName(settings.of ?? settings.request.name, 'idle')) return undefined
  const measured = await measureStrides(asset, stage, settings, document)
  if (!measured && settings.aiPlan?.pose) return undefined
  const own = savedFor(settings, document)
  const earlier = !own && settings.strides ? document.frames.map(({ id }) => settings.strides!.cuts[id]) : null
  const count = document.frames.length
  return {
    documentHash: documentHash(document), frameIds: document.frames.map(({ id }) => id),
    strides: own ?? measured?.strides ?? null, own: !!own, source: measured?.source ?? null,
    ...(earlier?.every((value) => value !== undefined) && { earlier }),
    feet: measured?.feet ?? Array.from({ length: count }, () => ({})), air: measured?.air ?? Array.from({ length: count }, () => false), steps: measured?.steps ?? Array.from({ length: count }, () => null),
    floor: measured?.floor ?? await lowestRow(asset, document), forward: measured?.forward ?? await wayWithoutPose(asset, settings)
  }
}

/** Which way a walk goes whose poses are not known: its direction's, else the way the 모형 faces. */
async function wayWithoutPose(asset: AssetHandle, { dir }: MotionSettings): Promise<1 | -1 | 0> {
  if (dir) return walkWay({ view: { azimuth: DIRECTION_AZIMUTH[dir], elevation: 0 } })
  const model = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
  const fit = model && mannequinLayer(model.document)?.layer.mannequin
  return fit ? walkWay(fit) : 1
}

/** Without a 모형, the feet are taken to stand on the lowest painted row. */
async function lowestRow(asset: AssetHandle, document: PixelDocument): Promise<number> {
  const pictures = await Promise.all(document.frames.map(({ id }) => renderFrame(document, { blobs: asset.blobs }, id, PREVIEW_KINDS)))
  return Math.max(...pictures.map((picture) => paintedBox(picture)?.bottom ?? 0)) || document.height - 1
}

/** Longer than any step: a slip of the hand in the number box is refused, not sent. */
const MOST = 1000
export const STRIDE_EDIT = '발 맞추기'

/** A person's distances on the draft as they see it (`hash`), as one step of its undo; null takes them away. */
export async function saveStrides(target: StageTarget, hash: string, cuts: Record<string, number> | null): Promise<void> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const { document } = await stage.readDraft()
    if (documentHash(document) !== hash) throw new Error('그림이 바뀌었습니다. 다시 맞춰 주세요.')
    const { strides: before, ...settings } = await readMotion(stage)
    const values = cuts && document.frames.map(({ id }) => [id, cuts[id]] as const)
    if (values?.some(([, value]) => !(typeof value === 'number' && value >= 1 && value <= MOST))) throw new Error(`컷마다 1~${MOST}px 사이로 정해 주세요`)
    const strides = values ? { documentHash: hash, cuts: Object.fromEntries(values) } : undefined
    if (hashJson({ strides }) === hashJson({ strides: before })) return
    await stage.saveEdit({
      author: 'human', reason: STRIDE_EDIT, baseHash: hash, changes: [],
      linked: [{ name: basename(settingsPath(stage)), after: { ...settings, ...(strides && { strides }) } as unknown as JsonValue }]
    })
  })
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
