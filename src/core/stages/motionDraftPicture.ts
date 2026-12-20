import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MannequinFit } from '../../shared/mannequin'
import { partMask } from '../../shared/mannequinModel'
import { motionGround } from '../../shared/bodyMotion'
import { cutRgba, sheetFrame } from '../../shared/mannequinSheet'
import type { MotionDoc } from '../../shared/mannequinMotion'
import { expectedOcclusions, projectMotion, redrawWarning, visibleChecks, type VisibleCut } from '../../shared/motionPoseChecks'
import { writeJsonAtomic } from '../fsx'
import { variantOf } from '../methods/pixel/rigFolderIo'
import type { AssetHandle } from '../asset'
import { blankImage, decodePng, encodePng, paste, pixelAt } from '../png'
import { applyDepthShade, depthShade, limbRoles, orderLimbEnds } from '../methods/pixel/depthShade'
import { hiddenPartGuides } from '../methods/pixel/rigOverlay'
import type { PixelDocument, Point } from '../methods/pixel/document'
import { modelBoneMap } from '../methods/pixel/modelPose'
import { rigDrawOrder } from '../methods/pixel/render'
import { draftModelPlan, probeDocument } from './modelMotion'
import { buildRigMotion, MODEL_MOTION_NOTICES } from './rigMotion'
import { rigLayer } from './rigStages'
import { motionAllowed, type PlacedPart } from './motionLayers'

export interface DraftPlacement {
  frames: ReturnType<typeof projectMotion>
  document: PixelDocument
  placements: Map<string, PlacedPart[]>
  allowed: Record<string, string[]>
  dy: number
}

/** Use the turned tile's own cells after foot snapping, clipping and overdraw. */
export function exposedFill(hidden: [number, number][], layers: string[], id: string, width: number, at: Point): number {
  let count = 0
  for (const [x, y] of hidden) {
    const col = x + at.x
    if (col >= 0 && col < width && layers[(y + at.y) * width + col] === id) count++
  }
  return count
}

export async function draftPictures(asset: AssetHandle, setup: PixelDocument | undefined, fit: MannequinFit, doc: MotionDoc, amount: number, options: { resourceRoot: string; pythonPath?: string }, capture?: (draft: DraftPlacement) => void) {
  const frames = projectMotion(fit, doc, amount)
  const warnings = frames.map(f => f.warnings)
  if (!setup) {
    const ground = motionGround(doc)
    const box = sheetFrame(fit, frames.map(f => f.pose), null, ground)
    const { width, height } = box
    const models = frames.map(f => {
      const data = cutRgba(box.fit, f.pose, width, height, false, ground, f.model)
      return `data:image/png;base64,${encodePng({ width, height, data }).toString('base64')}`
    })
    return { warnings, models }
  }
  // Keep the same vertical offset for the entire cycle, including airborne cuts.
  const bottom = Math.max(...frames.flatMap(f => Object.values(f.feet).map(foot => Math.floor(foot.screen.y))))
  const source = rigLayer(setup)!
  const dy = Math.min(0, source.skeleton!.groundY - bottom)
  for (const frame of frames) for (const foot of Object.values(frame.feet)) foot.screen.y += dy
  const { plan, skeleton } = await draftModelPlan(asset, setup, fit, doc, 0, frames)
  const document = probeDocument(setup, doc.cuts)
  const folder = await mkdtemp(join(tmpdir(), 'aixel-pose-'))
  try {
    const hidden = Object.fromEntries((await hiddenPartGuides(setup, asset)).map(({ id, spans }) =>
      [id, spans.filter(s => s.painted).map(s => [s.x, s.y, s.width])]))
    await writeJsonAtomic(join(folder, 'hidden.json'), hidden)
    const built = await buildRigMotion({ asset, setup, document, plan, cuts: doc.cuts.map(c => c.id),
      notices: [...MODEL_MOTION_NOTICES, 'ground'], skipCutCleanup: true, traceFill: true }, folder, options)
    const layer = rigLayer(built.document)!
    const bones = modelBoneMap(skeleton, fit)
    const effects = new Set(layer.parts.filter(p => p.role === 'fx').map(p => p.id))
    const parts = new Map(layer.parts.map(p => [p.id, bones.get(p.joint ?? p.id) ?? p.id]))
    const { width, height } = document
    const aligned = { ...fit, ground: { ...fit.ground, y: fit.ground.y + dy } }
    const checks: VisibleCut[] = []
    const { legs, hands } = limbRoles(frames[0].model)
    const used = new Map<string, Set<string>>()
    const previews = []
    const captured = new Map<string, PlacedPart[]>()
    for (const [i, frame] of frames.entries()) {
      const rear = depthShade(fit, frame.model)
      const flat = blankImage(width, height)
      const owners: string[] = []
      const layers: string[] = []
      const coverage = new Map<string, Set<number>>()
      const visible: Record<string, number> = {}
      const ids = [...parts.keys()]
      const placements = rigDrawOrder(ids, layer.frames[doc.cuts[i].id])
      const draws = []
      const placed: PlacedPart[] = []
      if (capture) captured.set(doc.cuts[i].id, placed)
      for (const place of placements) {
        if (effects.has(place.partId)) continue
        const part = parts.get(place.partId)!
        const shape = layer.shapes.find(s => s.id === place.shapeId)!
        const image = decodePng(await asset.blobs.get(shape.image))
        let { x, y } = place
        const cells: number[] = []
        for (let j = 0; j < image.width * image.height; j++) if (image.data[j * 4 + 3]) cells.push(j)
        if (!cells.length) continue
        visible[part] = 0
        const foot = frame.feet[part]
        if (foot) {
          const row = Math.floor(cells.at(-1)! / image.width)
          const sole = cells.filter(j => Math.floor(j / image.width) === row)
          x = Math.floor(foot.screen.x) - sole[Math.floor(sole.length / 2)] % image.width
          y = Math.floor(foot.screen.y) - row
        }
        const opaque = coverage.get(part) ?? new Set<number>()
        coverage.set(part, opaque)
        const projected: number[] = []
        for (const j of cells) {
          const a = x + j % image.width
          const b = y + Math.floor(j / image.width)
          if (a < 0 || a >= width || b < 0 || b >= height) continue
          opaque.add(b * width + a)
          projected.push(b * width + a)
        }
        draws.push({ place: { ...place }, part, image, x, y, cells: projected, pivot: shape.pivot, shape })
      }
      const mask = partMask(aligned, frame.model, width, height)
      orderLimbEnds(draws, frame.model, mask)
      for (const { place, part, image, x, y, cells, pivot } of draws) {
        if (capture) placed.push({ ...place, x, y, bone: part, image, pivot })
        paste(flat, image, x, y, place.swap)
        const colors = used.get(place.partId) ?? new Set<string>()
        used.set(place.partId, colors)
        for (const j of cells) {
          colors.add(pixelAt(flat, j % width, Math.floor(j / width))!)
          layers[j] = place.partId
          owners[j] = part
        }
      }
      for (const draw of draws) {
        const { place, shape } = draw
        const fill = built.hidden[place.partId + '.' + variantOf(shape)]
        if (!fill?.length || shape.touched || shape.short) continue
        const exposed = exposedFill(fill, layers, place.partId, width, draw)
        const warning = redrawWarning(place.partId, exposed, shape.angle)
        if (warning) warnings[i].push(warning)
      }
      previews.push({ flat, rear, owners, coverage, layers })
      let legBottom: number | null = null
      owners.forEach((part, j) => {
        visible[part]++
        if (legs.has(part)) legBottom = Math.floor(j / width)
      })
      const feet = Object.keys(frame.feet)
      const limbs = { visible, feet, hands: [...hands] }
      const occluded = expectedOcclusions(aligned, frame.model, mask, limbs, coverage, owners)
      checks.push({ ...limbs, occluded, support: frame.support,
        legBottom, soleBottom: feet.length ? Math.max(...feet.map(id => Math.floor(frame.feet[id].screen.y))) : null })
    }
    const allowed = motionAllowed(document, used)
    const pictures = previews.map(({ flat, rear, owners, coverage, layers }) => {
      applyDepthShade(flat, rear, owners, coverage, document.ramps ?? [], i => allowed[layers[i]])
      return `data:image/png;base64,${encodePng(flat).toString('base64')}`
    })
    visibleChecks(checks, doc.loop).forEach((issues, i) => warnings[i].push(...issues))
    capture?.({ document, frames, placements: captured, allowed, dy })
    return { warnings, pictures }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
