/**
 * M10b 모형 PNG 시트, the part both the editor (playback guide) and the main process (saved PNGs) use: one canvas
 * and ground for every cut of a motion, and each cut's guide cells.
 */
import type { MannequinFit, MannequinPose } from './mannequin'
import { motionForBody } from './bodyMotion'
import { guideRgba, partMask, posedModel, projectJoints, screenBounds } from './mannequinModel'
import type { MotionDoc } from './mannequinMotion'

const MARGIN = 2
const FLOOR: readonly number[] = [110, 110, 110, 255]

/** A character's PNG and its preview both keep the model's rest values for joints the motion leaves alone. */
export function motionForSheet(motion: MotionDoc, fit: MannequinFit, canvas: { width: number; height: number } | null): MotionDoc {
  return canvas ? motionForBody(motion, fit) : motion
}

/**
 * The canvas every cut is drawn on. A character's 모형 keeps its 04 canvas and ground in every view (설계 6-3, 7-1):
 * `outside` lists the cuts (0-based) that reach past it and are cut off there. Without a canvas, one box that holds
 * every cut, worked out once (cuts are never cropped one by one), with whole-cell ground.
 */
export function sheetFrame(fit: MannequinFit, poses: readonly MannequinPose[], canvas: { width: number; height: number } | null, ground: 'floor' | 'none' = 'floor'): { fit: MannequinFit; width: number; height: number; outside: number[] } {
  if (canvas) {
    const outside = poses.flatMap((pose, i) => {
      const model = posedModel(fit, pose, ground)
      const bounds = screenBounds(fit, model)
      // partMask samples cell centres. Cast only the rows and columns outside the canvas.
      const left = Math.ceil(bounds.left - 0.5), right = Math.floor(bounds.right - 0.5) + 1
      const top = Math.ceil(bounds.top - 0.5), bottom = Math.floor(bounds.bottom - 0.5) + 1
      const hasCells = (x0: number, y0: number, x1: number, y1: number): boolean =>
        x1 > x0 && y1 > y0 && partMask({
          ...fit, ground: { x: fit.ground.x - x0, y: fit.ground.y - y0 }
        }, model, x1 - x0, y1 - y0).cells.some((id) => id !== 0)
      const rowStart = Math.min(bottom, Math.max(top, 0))
      const rowEnd = Math.max(top, Math.min(bottom, canvas.height))
      const clipped = hasCells(left, top, right, rowStart)
        || hasCells(left, rowEnd, right, bottom)
        || hasCells(left, rowStart, Math.min(right, 0), rowEnd)
        || hasCells(Math.max(left, canvas.width), rowStart, right, rowEnd)
      return clipped ? [i] : []
    })
    return { fit, ...canvas, outside }
  }
  const zero = { ...fit, ground: { x: 0, y: 0 } }
  let left = Infinity, top = Infinity, right = -Infinity, bottom = 0
  for (const pose of poses) {
    const b = screenBounds(zero, posedModel(zero, pose, ground))
    left = Math.min(left, b.left)
    top = Math.min(top, b.top)
    right = Math.max(right, b.right)
    bottom = Math.max(bottom, b.bottom)
  }
  const x0 = Math.floor(left) - MARGIN
  const y0 = Math.floor(top) - MARGIN
  // One row under the floor for the floor line.
  return { fit: { ...fit, ground: { x: -x0, y: -y0 } }, width: Math.ceil(right) + MARGIN - x0, height: Math.ceil(bottom) + 1 + MARGIN - y0, outside: [] }
}

/**
 * One cut's guide: part colours, optional joint dots, and a floor line for level views.
 * The floor line follows the joint-dot setting unless `showFloor` is given.
 */
export function cutRgba(fit: MannequinFit, pose: MannequinPose, width: number, height: number, joints: boolean, ground: 'floor' | 'none' = 'floor', model = posedModel(fit, pose, ground), showFloor = joints): Uint8Array {
  const rgba = guideRgba(partMask(fit, model, width, height), joints ? projectJoints(fit, model) : null)
  const floor = Math.round(fit.ground.y)
  if (ground === 'floor' && showFloor && fit.view.elevation === 0 && floor >= 0 && floor < height) {
    for (let x = 0; x < width; x++) if (rgba[(floor * width + x) * 4 + 3] === 0) rgba.set(FLOOR, (floor * width + x) * 4)
  }
  return rgba
}

/** Reflect each row around the middle of the same canvas. */
export function mirrorSheetCut(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const flipped = new Uint8Array(rgba.length)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4
    flipped.set(rgba.subarray(at, at + 4), (y * width + width - 1 - x) * 4)
  }
  return flipped
}
