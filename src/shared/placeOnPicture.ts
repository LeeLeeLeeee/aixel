/**
 * M50 자리 맞춤 (m50-design 2판 3번): where a model whose pose stays as it is stands on a picture. The 모형 stage's first
 * draft, 「그리기 자세에서 다시」 and the editor's 「손질 그림에 맞추기」 all use it, so the three agree.
 */
import { bodyPlanFor } from './bodyPlan'
import { plantChainShares } from './drawPose'
import type { MannequinFit } from './mannequin'
import { fitToPicture, insideCanvas, opaqueBox } from './mannequinHandles'
import { partMask, posedModel, screenBounds } from './mannequinModel'

type Picture = { width: number; height: number; data: ArrayLike<number> }

/** 자리 맞춤 size range: the model's height over the picture's painted height. Wider let a 차렷 model shrink onto one leg. */
const PLACE_HEIGHT = [0.85, 1.15] as const
const PLACE_SIZE_COST = 0.6
const PLACE_MOVE_COST = 0.01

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
  // A smaller model always lies more on paint (a thin figure under the clothes), so each try pays for leaving the
  // painted height and the body's middle: a few points of cover do not shrink the model off the head line.
  const tryAt = (k: number, dx: number): void => {
    const s = score(k, dx) - PLACE_SIZE_COST * Math.abs(k - 1) - PLACE_MOVE_COST * Math.abs(dx) / step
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
  const placed = { ...fit, scale: Math.round(start.scale * best.k * 1000) / 1000, ground: { x: Math.round((start.ground.x + best.dx) * 1000) / 1000, y: box.bottom + 1 } }
  return insideCanvas(placed, picture.width, picture.height)
}
