/**
 * M10b 「PNG로 저장」: a motion played from one direction, saved as a sheet (cuts left to right), one PNG per cut and
 * a JSON of cut order, ms, canvas and ground. A check and scratch picture only: it never goes into the game bundle.
 */
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { motionGround, motionPose } from '../shared/bodyMotion'
import type { MannequinFit, MannequinPose } from '../shared/mannequin'
import type { PosedModel } from '../shared/mannequinModel'
import type { MotionDoc } from '../shared/mannequinMotion'
import type { SheetJson } from '../shared/mannequinLibrary'
import { cutRgba, mirrorSheetCut, motionForSheet, sheetFrame } from '../shared/mannequinSheet'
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
  /** Cuts (0-based) that reach past the character's 04 canvas and are cut off. */
  outside: number[]
}

/** `fit.view` is the direction drawn; `canvas` is the character's 04 canvas when `fit` is its own 모형 in its view. */
export function motionSheet(motion: MotionDoc, fit: MannequinFit, direction: string, canvas: { width: number; height: number } | null, options: {
  zoom: number
  joints: boolean
  floor?: boolean
  mirror?: boolean
  /** W71: changes each cut's pose before it is drawn (a held arm kept at rest, `holdModelPose`). */
  pose?: (pose: Record<string, number>, cut: number) => Record<string, number>
  /** The cuts already posed (`projectMotion`), drawn as they are. */
  frames?: readonly { pose: MannequinPose; model: PosedModel }[]
}): MotionSheet {
  const { frames } = options
  const onSheet = frames ? motion : motionForSheet(motion, fit, canvas)
  const poses = frames?.map((f) => f.pose) ?? onSheet.cuts.map((_, i) => {
    const pose = motionPose(fit, onSheet, i)
    return options.pose ? options.pose(pose, i) : pose
  })
  const ground = motionGround(motion)
  const frame = sheetFrame(fit, poses, canvas, ground, frames?.map((f) => f.model))
  const { zoom } = options
  const fw = frame.width * zoom
  const fh = frame.height * zoom
  const sheet = blankImage(fw * poses.length, fh)
  const cuts = poses.map((pose, i) => {
    const rgba = cutRgba(frame.fit, pose, frame.width, frame.height, options.joints, ground, frames?.[i].model, options.floor)
    const one = zoomed(options.mirror ? mirrorSheetCut(rgba, frame.width, frame.height) : rgba, frame.width, frame.height, zoom)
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
      ground: { x: (options.mirror ? frame.width - frame.fit.ground.x : frame.fit.ground.x) * zoom, y: frame.fit.ground.y * zoom },
      loop: motion.loop, scale: frame.fit.scale * zoom, zoom
    },
    outside: frame.outside
  }
}

const CUT_FILE = /^\d+\.png$/

function sheetBase(json: SheetJson): string {
  return `${json.motion.replace(/[\\/:*?"<>|]/g, '_')}-${json.direction}`
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

/**
 * Earlier sheet files that saving `result` would overwrite or remove, relative to `folder`.
 */
export async function sheetClashes(folder: string, result: MotionSheet): Promise<{ overwrite: string[]; remove: string[] }> {
  const base = sheetBase(result.json)
  const found = (await Promise.all([`${base}.png`, `${base}.json`].map(async (name) => ((await exists(join(folder, name))) ? [name] : [])))).flat()
  const cuts = await readdir(join(folder, base)).catch(() => [] as string[])
  const numbered = cuts.filter((f) => CUT_FILE.test(f)).sort((a, b) => parseInt(a) - parseInt(b))
  const next = new Set(result.cuts.map((_, i) => `${i + 1}.png`))
  return {
    overwrite: [...found, ...numbered.filter((name) => next.has(name)).map((name) => `${base}/${name}`)],
    remove: numbered.filter((name) => !next.has(name)).map((name) => `${base}/${name}`)
  }
}

/**
 * Writes `<name>-<dir>.png`, `<name>-<dir>/<cut number>.png` and `<name>-<dir>.json` into `folder` as one set: the new
 * files are written beside it first, then every numbered cut PNG of an earlier sheet goes (so no old cut stays among
 * the new ones) and the new files take their names. Other files in the cut folder are left alone.
 */
export async function writeMotionSheet(folder: string, result: MotionSheet): Promise<string[]> {
  const base = sheetBase(result.json)
  const staging = join(folder, `.${base}.saving-${process.pid}-${Date.now()}`)
  await mkdir(staging, { recursive: true })
  try {
    await writeFile(join(staging, 'sheet.png'), result.sheet)
    for (const [i, png] of result.cuts.entries()) await writeFile(join(staging, `${i + 1}.png`), png)
    await writeFile(join(staging, 'sheet.json'), `${JSON.stringify(result.json, null, 2)}\n`)
    const cutDir = join(folder, base)
    await mkdir(cutDir, { recursive: true })
    for (const old of (await readdir(cutDir)).filter((f) => CUT_FILE.test(f))) await rm(join(cutDir, old))
    const files = [join(folder, `${base}.png`), ...result.cuts.map((_, i) => join(cutDir, `${i + 1}.png`)), join(folder, `${base}.json`)]
    for (const [i] of result.cuts.entries()) await rename(join(staging, `${i + 1}.png`), files[i + 1])
    await rename(join(staging, 'sheet.png'), files[0])
    await rename(join(staging, 'sheet.json'), files.at(-1)!)
    return files
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
