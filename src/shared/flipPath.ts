/**
 * W232: a body in the air turns about its own middle, but `root.pitch` turns the model about the hips, so a curled body
 * jumps back and forth between the cuts of a flip. This moves such cuts along `root.z` onto the straight way between the
 * cuts before and after them. The sheet and the game draw the body on lengths measured from the picture, where the
 * middle lies elsewhere than on the 모형, so the caller says how the middle is measured.
 */
import { isFlip, hasHead, turnedBy, wellOver } from './bodySides'
import { bodyPlanFor } from './bodyPlan'
import { defaultView, ROOT_MOVE, type MannequinFit } from './mannequin'
import { partMask } from './mannequinModel'
import { cutInAir, cutStarts, type MotionDoc } from './mannequinMotion'
import { projectMotion } from './motionPoseChecks'

/** Cells per 키 the middle is measured at, and the canvas that holds a body anywhere `root.z` can put it. */
const SCALE = 60
const WIDE = 480
const TALL = 300

/** Where the middle of the body's side view is along the way it faces (키), cut by cut. */
export function bodyMiddles(fit: MannequinFit, doc: MotionDoc): number[] {
  const side: MannequinFit = { ...fit, view: defaultView('side', 'e'), scale: SCALE, ground: { x: WIDE / 2, y: TALL - 60 } }
  return projectMotion(side, doc, 0).map(({ model }) => {
    const { cells } = partMask(side, model, WIDE, TALL)
    let [count, sum] = [0, 0]
    cells.forEach((part, i) => {
      if (!part) return
      count++
      sum += i % WIDE + 0.5
    })
    return count ? (sum / count - WIDE / 2) / SCALE : 0
  })
}

/** Tries this far (키) along `root.z` to see how far the middle goes with it. */
const TRY = 0.5

/** The motion with its well-turned cuts in the air moved onto the way between the others. Cuts the person fixed stay, and lead the way. */
export function smoothFlip(fit: MannequinFit, doc: MotionDoc, middlesOf = (made: MotionDoc): number[] => bodyMiddles(fit, made)): MotionDoc {
  const { turn, cuts } = doc
  if (!isFlip(turn) || !hasHead(bodyPlanFor(fit))) return doc
  const frames = projectMotion(fit, doc, 0)
  const keyed = cuts.flatMap(({ id }, i) => doc.keys[id] ? [i] : [])
  const moves = (i: number): boolean => !cuts[i].held && cutInAir(cuts[i], doc.keys[cuts[i].id].pose) && wellOver(turnedBy(frames[i].model, frames[i].pose, turn))
  const moved = keyed.filter(moves)
  const still = keyed.filter((i) => !moved.includes(i))
  if (!moved.length || !still.length) return doc
  const starts = cutStarts(cuts)
  const at = (by: (i: number, old: number) => number): MotionDoc => ({ ...doc, keys: { ...doc.keys, ...Object.fromEntries(moved.map((i) => {
    const key = doc.keys[cuts[i].id]
    const { 'root.z': old = 0, ...pose } = key.pose
    const z = Math.min(ROOT_MOVE.z[1], Math.max(ROOT_MOVE.z[0], Math.round(by(i, old) * 100) / 100))
    return [cuts[i].id, { ...key, pose: { ...pose, ...(z && { 'root.z': z }) } }]
  })) } })
  const middles = middlesOf(doc)
  const [low, high] = [middlesOf(at(() => 0)), middlesOf(at(() => TRY))]
  return at((i, old) => {
    const [before, after] = [still.findLast((n) => n < i), still.find((n) => n > i)]
    const [from, to] = [before ?? after!, after ?? before!]
    const share = from === to ? 0 : (starts[i] - starts[from]) / (starts[to] - starts[from])
    const goal = middles[from] + (middles[to] - middles[from]) * share
    const step = (high[i] - low[i]) / TRY
    return step > 0 ? (goal - low[i]) / step : old
  })
}
