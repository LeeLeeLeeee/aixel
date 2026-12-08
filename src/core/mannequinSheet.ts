/**
 * M10b 「PNG로 저장」: a motion played from one direction, saved as a sheet (cuts left to right), one PNG per cut and
 * a JSON of cut order, ms, canvas and ground. A check and scratch picture only: it never goes into the game bundle.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MannequinFit } from '../shared/mannequin'
import { cutPose, type MotionDoc } from '../shared/mannequinMotion'
import type { SheetJson } from '../shared/mannequinLibrary'
import { cutRgba, sheetFrame } from '../shared/mannequinSheet'
import { blankImage, encodePng, type Rgba } from './png'

function zoomed(rgba: Uint8Array, width: number, height: number, zoom: number): Rgba {
  const out = blankImage(width * zoom, height * zoom)
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const from = (Math.floor(y / zoom) * width + Math.floor(x / zoom)) * 4
      out.data.set(rgba.subarray(from, from + 4), (y * out.width + x) * 4)
    }
  }
  return out
}

export interface MotionSheet {
  sheet: Buffer
  cuts: Buffer[]
  json: SheetJson
}

/** `fit.view` is the direction drawn; `canvas` is the character's 04 canvas when `fit` is its own 모형 in its view. */
export function motionSheet(motion: MotionDoc, fit: MannequinFit, direction: string, canvas: { width: number; height: number } | null, options: { zoom: number; joints: boolean }): MotionSheet {
  const poses = motion.cuts.map((_, i) => cutPose(motion, i))
  const frame = sheetFrame(fit, poses, canvas)
  const { zoom } = options
  const fw = frame.width * zoom
  const fh = frame.height * zoom
  const sheet = blankImage(fw * poses.length, fh)
  const cuts = poses.map((pose, i) => {
    const one = zoomed(cutRgba(frame.fit, pose, frame.width, frame.height, options.joints), frame.width, frame.height, zoom)
    for (let y = 0; y < fh; y++) sheet.data.set(one.data.subarray(y * fw * 4, (y + 1) * fw * 4), (y * sheet.width + i * fw) * 4)
    return encodePng(one)
  })
  return {
    sheet: encodePng(sheet),
    cuts,
    json: {
      motion: motion.name, direction, elevation: fit.view.elevation,
      cuts: motion.cuts.map(({ id, label, ms }) => ({ id, label, ms })),
      frameWidth: fw, frameHeight: fh,
      ground: { x: frame.fit.ground.x * zoom, y: frame.fit.ground.y * zoom },
      loop: motion.loop, scale: frame.fit.scale * zoom, zoom
    }
  }
}

/** Writes `<name>-<dir>.png`, `<name>-<dir>/<cut number>.png` and `<name>-<dir>.json` into `folder`. */
export async function writeMotionSheet(folder: string, result: MotionSheet): Promise<string[]> {
  const base = `${result.json.motion.replace(/[\\/:*?"<>|]/g, '_')}-${result.json.direction}`
  await mkdir(join(folder, base), { recursive: true })
  const files = [join(folder, `${base}.png`), ...result.cuts.map((_, i) => join(folder, base, `${i + 1}.png`)), join(folder, `${base}.json`)]
  await writeFile(files[0], result.sheet)
  for (const [i, png] of result.cuts.entries()) await writeFile(files[i + 1], png)
  await writeFile(files.at(-1)!, `${JSON.stringify(result.json, null, 2)}\n`)
  return files
}
