/**
 * M50 자리 맞춤 (m50-design 2판 3번): where a model whose pose stays as it is stands on a picture. The 모형 stage's first
 * draft, 「그리기 자세에서 다시」 and the editor's 「손질 그림에 맞추기」 all use it, so the three agree.
 */
import { bodyPlanFor } from './bodyPlan'
import { drawPose, plantChainShares } from './drawPose'
import type { MannequinFit } from './mannequin'
import { fitToPicture, insideCanvas, opaqueBox } from './mannequinHandles'
import { bodyValues, partMask, posedModel, screenBounds } from './mannequinModel'

type Picture = { width: number; height: number; data: ArrayLike<number> }

/** A broad head, a neck below it and two feet that meet the belly just above the floor.
 * Only infer proportions on a level side view where all three can be measured. */
export function shortBody(fit: MannequinFit, picture: Picture, box = opaqueBox(picture)) {
  if (fit.template !== 'humanoid' || fit.view.elevation !== 0 || Math.abs(fit.view.azimuth % 180) !== 90 || !box) return null
  const { left, right, top, bottom } = box
  const height = bottom - top + 1
  const row = (y: number) => {
    let width = 0, runs = 0, painted = false
    for (let x = left; x <= right; x++) {
      const on = picture.data[(y * picture.width + x) * 4 + 3] > 0
      if (on && !painted) runs++
      if (on) width++
      painted = on
    }
    return { width, runs }
  }
  if (row(bottom).runs !== 2) return null
  let feet = 0
  while (feet < height && row(bottom - feet).runs >= 2) feet++
  if (feet < 2 || feet > height * 0.16 || row(bottom - feet).runs !== 1) return null
  let widest = 0, neck = 0, narrowest = Infinity
  const solid: { y: number; width: number }[] = []
  for (let y = 0; y < height * 0.65; y++) {
    const { width, runs } = row(top + y)
    if (runs !== 1) continue
    solid.push({ y, width })
    if (y < height * 0.45) widest = Math.max(widest, width)
    else if (width < narrowest) {
      narrowest = width
      neck = y
    }
  }
  if (widest < height * 0.67 || narrowest > widest * 0.9) return null
  // A hat brim, a held weapon or a wing is broad for a few rows only; a big head is broad for most rows below its ears.
  const head = solid.filter(({ y }) => y < neck)
  if (head.filter(({ width }) => width >= height * 0.5).length < head.length / 2) return null
  // Include the thigh inside the belly. Neck and pelvis together take 0.1 of the standing height.
  const leg = Math.min(0.19, feet / height + 0.1)
  const headShare = Math.min(neck / height, 0.75 - leg)
  return { body: { head: headShare, leg, torso: 0.9 - headShare - leg, arm: 0.22, depth: 0.3 }, feet }
}

/** Whether the model's head and legs take about the share of its height they take on the picture. */
export function bodyMatches(fit: MannequinFit, target: { head: number; leg: number }): boolean {
  const { head, torso, leg } = bodyValues(bodyPlanFor(fit), fit.body)
  const height = head + torso + leg + 0.1
  return Math.abs(head / height - target.head) < 0.12 && Math.abs(leg / height - target.leg) < 0.12
}

export function fitBodyToPicture(fit: MannequinFit, picture: Picture): MannequinFit {
  const body = shortBody(fit, picture)?.body
  // Proportions that already match stay as the person set them.
  if (!body || bodyMatches(fit, body)) return { ...fit, ...placeOnPicture(fit, picture) }
  const rest = { ...fit.rest }
  // Keep the feet apart when the default drawing stride would hide one under the belly.
  const standard = drawPose(bodyPlanFor(fit), fit.view)
  const legKeys = new Set([...Object.keys(standard), ...Object.keys(rest)])
  const defaultLegs = [...legKeys].every((key) => !/^(leg|foot)_/.test(key) || (rest[key] ?? 0) === (standard[key] ?? 0))
  if (defaultLegs) {
    for (const [side, angle] of [['l', 40], ['r', -40]] as const) {
      rest[`leg_${side}_up.raise`] = angle
      rest[`leg_${side}_lo.bend`] = 0
      rest[`foot_${side}.bend`] = -angle
    }
  }
  const next = { ...fit, body: { ...fit.body, ...body }, rest }
  return { ...next, ...placeOnPicture(next, picture) }
}

/** 자리 맞춤 size range: the model's height over the picture's painted height. Wider let a 차렷 model shrink onto one leg. */
const PLACE_HEIGHT = [0.85, 1.15] as const
const PLACE_SIZE_COST = 0.6
const PLACE_MOVE_COST = 0.01
/** Below this share of a 디딤 chain on the picture the 모형 stage stops confirming (`legChecks`, 그림 밖 다리). */
export const LEG_ON_PICTURE_MIN = 50

/**
 * M50 리뷰 1: whether every shown 디딤 chain of the model, placed as it is, lies at least LEG_ON_PICTURE_MIN % on paint,
 * counted cell for cell as the 모형 checks count it (the search above samples one mask for every try).
 */
function legsOnPicture(fit: MannequinFit, picture: Picture): boolean {
  const mask = partMask(fit, posedModel(fit), picture.width, picture.height)
  const shown = mask.parts.map(() => 0), on = mask.parts.map(() => 0)
  mask.cells.forEach((cell, i) => {
    if (!cell) return
    shown[cell - 1]++
    if (picture.data[i * 4 + 3] > 0) on[cell - 1]++
  })
  return plantChainShares(bodyPlanFor(fit), { parts: mask.parts, shown, on }).every((c) => c.hidden || c.share >= LEG_ON_PICTURE_MIN)
}

/**
 * M50 자리 맞춤: the scale and ground for a model whose pose stays as it is. The feet stand on the picture's lowest
 * painted row; the height (0.85–1.15 of the painted height) and the place across are searched coarse then fine (34
 * tries) for the most model cells on paint, the 디딤 chains weighing half. Kept on the canvas like every new model.
 */
export function placeOnPicture(given: MannequinFit, picture: Picture): Pick<MannequinFit, 'scale' | 'ground'> {
  // From a fixed start, not the model's scale and ground now: the same pose on the same picture always lands alike.
  const fit = { ...given, scale: 40, ground: { x: picture.width / 2, y: picture.height } }
  const start = fitToPicture(fit, picture)
  const box = opaqueBox(picture)
  if (!start || !box) return { scale: given.scale, ground: given.ground }
  const step = Math.max(1, Math.round((box.right - box.left + 1) / 12))
  // The camera is orthographic, so a try only scales and moves the same silhouette: one mask at the largest try's
  // scale is sampled for every try instead of drawing 34 masks.
  const [lo, hi] = PLACE_HEIGHT
  const model = posedModel(fit)
  const plan = bodyPlanFor(fit)
  const refScale = start.scale * hi
  const bounds = screenBounds({ ...fit, scale: refScale, ground: { x: 0, y: 0 } }, model)
  const ref = { x: 1 - Math.floor(bounds.left), y: 1 - Math.floor(bounds.top) }
  const mask = partMask({ ...fit, scale: refScale, ground: ref }, model, Math.ceil(bounds.right) + ref.x + 1, Math.ceil(bounds.bottom) + ref.y + 1)
  const score = (k: number, dx: number): number => {
    const scale = start.scale * k
    const ground = { x: start.ground.x + dx, y: box.bottom + 1 }
    const shown = mask.parts.map(() => 0), on = mask.parts.map(() => 0)
    let modelCells = 0, covered = 0
    for (let y = 0; y < picture.height; y++) {
      const my = Math.floor(ref.y + ((y + 0.5 - ground.y) / scale) * refScale)
      if (my < 0 || my >= mask.height) continue
      for (let x = 0; x < picture.width; x++) {
        const mx = Math.floor(ref.x + ((x + 0.5 - ground.x) / scale) * refScale)
        if (mx < 0 || mx >= mask.width) continue
        const part = mask.cells[my * mask.width + mx] - 1
        if (part < 0) continue
        modelCells++
        shown[part]++
        if (picture.data[(y * picture.width + x) * 4 + 3] > 0) {
          on[part]++
          covered++
        }
      }
    }
    const total = modelCells ? covered / modelCells : 0
    const chains = plantChainShares(plan, { parts: mask.parts, shown, on })
    if (!chains.length) return total
    const legs = chains.reduce((sum, c) => sum + (c.hidden ? 0 : c.share), 0) / chains.length / 100
    return total / 2 + legs / 2
  }
  let best = { k: 1, dx: 0, score: -1 }
  const tried: { k: number; dx: number; score: number }[] = []
  // A smaller model always lies more on paint (a thin figure under the clothes), so each try pays for leaving the
  // painted height and the body's middle: a few points of cover do not shrink the model off the head line.
  const tryAt = (k: number, dx: number): void => {
    const s = score(k, dx) - PLACE_SIZE_COST * Math.abs(k - 1) - PLACE_MOVE_COST * Math.abs(dx) / step
    tried.push({ k, dx, score: s })
    if (s > best.score + 1e-9) best = { k, dx, score: s }
  }
  const ks = [lo, (lo + 1) / 2, 1, (1 + hi) / 2, hi]
  for (const k of ks) for (const dx of [-2 * step, -step, 0, step, 2 * step]) tryAt(k, dx)
  const coarse = best
  const dk = (hi - lo) / 8
  for (const k of [coarse.k - dk, coarse.k, coarse.k + dk]) {
    for (const dx of [coarse.dx - step / 2, coarse.dx, coarse.dx + step / 2]) {
      if ((k === coarse.k && dx === coarse.dx) || k < lo || k > hi) continue
      tryAt(k, dx)
    }
  }
  const placeAt = ({ k, dx }: { k: number; dx: number }): Pick<MannequinFit, 'scale' | 'ground'> => insideCanvas({
    ...fit, scale: Math.round(start.scale * k * 1000) / 1000, ground: { x: Math.round((start.ground.x + dx) * 1000) / 1000, y: box.bottom + 1 }
  }, picture.width, picture.height)
  // M50 리뷰 1: the best try whose legs pass the 모형 stage's own leg check, so a picture drawn in the 그리기 자세 never
  // opens on a blocked first draft; when no try passes, the best one (the person or the AI fits it from there).
  const ranked = tried.sort((a, b) => b.score - a.score)
  for (const at of ranked) {
    const placed = placeAt(at)
    if (legsOnPicture({ ...fit, ...placed }, picture)) return placed
  }
  return placeAt(best)
}
