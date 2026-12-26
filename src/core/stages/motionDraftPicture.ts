import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MannequinFit } from '../../shared/mannequin'
import { partMask, partSilhouetteBottom } from '../../shared/mannequinModel'
import { motionForBody, motionGround } from '../../shared/bodyMotion'
import { cutRgba, sheetFrame } from '../../shared/mannequinSheet'
import type { MotionDoc } from '../../shared/mannequinMotion'
import { expectedOcclusions, focalSilhouette, projectMotion, redrawWarning, visibleChecks, type VisibleCut } from '../../shared/motionPoseChecks'
import { curledIn, flatCurlWarning } from '../../shared/partCurl'
import { writeJsonAtomic } from '../fsx'
import { variantOf } from '../methods/pixel/rigFolderIo'
import type { AssetHandle } from '../asset'
import { blankImage, decodePng, encodePng, paste, pastePixel, pixelAt } from '../png'
import { applyDepthShade, depthShade, limbRoles, orderLimbEnds, restoreModelExposure } from '../methods/pixel/depthShade'
import { hiddenPartGuides } from '../methods/pixel/rigOverlay'
import type { CelOverdraw, PixelDocument, Point } from '../methods/pixel/document'
import { modelBoneMap } from '../methods/pixel/modelPose'
import { rigDrawOrder } from '../methods/pixel/render'
import { draftModelPlan, probeDocument } from './modelMotion'
import { buildRigMotion, MODEL_MOTION_NOTICES } from './rigMotion'
import { rigLayer } from './rigStages'
import { motionAllowed, type PlacedPart } from './motionLayers'
import { opaque as isOpaque } from './motionLocks'
import { draftReach, fitReach } from './motionDraftReach'
import { makeShortShape, shortPose } from './shortShapes'
import { sideWalk } from './sideWalk'

export interface DraftPlacement {
  frames: ReturnType<typeof projectMotion>
  document: PixelDocument
  placements: Map<string, PlacedPart[]>
  allowed: Record<string, string[]>
  dy: number
  footTargets: Record<string, Point>[]
  /** What the cuts were drawn with: a side walk sees the model level and draws with adjusted parts. */
  fit: MannequinFit
  setup: PixelDocument
}

/** Keep projected contact X for foot lock; the shoe's Y follows the posed silhouette. */
export function motionFootTargets(fit: MannequinFit, frames: DraftPlacement['frames'], groundY: number) {
  const footTargets = frames.map(({ model, feet }) => Object.fromEntries(Object.entries(feet).map(([id, foot]) => [id, {
    x: Math.floor(foot.screen.x),
    y: partSilhouetteBottom(fit, model, id) ?? Math.floor(foot.screen.y)
  }])))
  const supported = frames.flatMap(({ support }, i) => support.flatMap(id => footTargets[i][id]?.y ?? []))
  const dy = groundY - Math.max(groundY, ...supported)
  // Apply the same shift to every foot in the cycle, including swing and airborne feet.
  for (const targets of footTargets) for (const target of Object.values(targets)) target.y += dy
  return { footTargets, dy }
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

export async function draftPictures(asset: AssetHandle, parts: PixelDocument | undefined, facing: MannequinFit, doc: MotionDoc, amount: number, options: { resourceRoot: string; pythonPath?: string }, capture?: (draft: DraftPlacement) => void) {
  const { fit, setup } = parts ? await sideWalk(asset, facing, parts) : { fit: facing, setup: parts }
  const frames = projectMotion(fit, doc, amount)
  const warnings = frames.map(f => f.warnings)
  if (!setup) {
    const ground = motionGround(doc)
    const box = sheetFrame(fit, frames.map(f => f.pose), null, ground)
    const { width, height } = box
    const focal = focalSilhouette(box.fit, doc, frames, width, height)
    if (focal) warnings[focal.index].push(focal.warning)
    const models = frames.map(f => {
      const data = cutRgba(box.fit, f.pose, width, height, false, ground, f.model)
      return `data:image/png;base64,${encodePng({ width, height, data }).toString('base64')}`
    })
    return { warnings, models }
  }
  for (const [i, { model, pose }] of frames.entries()) {
    const curled = curledIn(model.template, pose)
    if (curled.length) warnings[i].push(flatCurlWarning(curled))
  }
  const source = rigLayer(setup)!
  const { footTargets, dy } = motionFootTargets(fit, frames, source.skeleton!.groundY)
  // The IK solver needs the projected joint/contact displacement, including the cycle shift.
  const shifted = { ...fit, ground: { ...fit.ground, y: fit.ground.y + dy } }
  for (const frame of frames) for (const foot of Object.values(frame.feet)) foot.screen.y += dy
  const { plan, skeleton, shapes } = await draftModelPlan(asset, setup, fit, doc, 0, frames)
  // W107: a new walk attaches the app's own first drawing of each shortened part instead of turning the
  // full-length one.
  const context = { fit, motion: motionForBody(doc, fit), skeleton, width: setup.width, height: setup.height }
  const short = fit.newWalk ? await Promise.all(shapes.map(async group => ({ group, shape: await makeShortShape(asset, context, source, group) }))) : []
  if (short.length) {
    const soles = new Set(Object.values(skeleton.ik).map(({ bones }) => bones[1]))
    const support = new Set(plan.rig.support ?? source.parts.filter(p => soles.has(skeleton.bones.find(b => b.id === (p.joint ?? p.id))?.parent ?? '')).map(p => p.id))
    plan.rig.poses = plan.rig.poses.map((pose, i) =>
      shortPose(skeleton, source.parts, pose, short.filter(({ group }) => group.cutIds.includes(doc.cuts[i].id)), support).pose)
  }
  const document = probeDocument(setup, doc.cuts, short.map(({ shape }) => shape))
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
    const joints = new Map(layer.parts.map(p => [p.id, p.joint ?? p.id]))
    const parts = new Map([...joints].map(([id, joint]) => [id, bones.get(joint) ?? id]))
    const { width, height } = document
    const focal = focalSilhouette(shifted, doc, frames, width, height)
    if (focal) warnings[focal.index].push(focal.warning)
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
      const reach = doc.hit?.cutId === doc.cuts[i].id
        ? draftReach(shifted, frame.model, doc.hit.chain, frame.support, skeleton, bones, plan.rig.poses[i]) : undefined
      const placed: PlacedPart[] = []
      if (capture) captured.set(doc.cuts[i].id, placed)
      for (const place of placements) {
        if (effects.has(place.partId)) continue
        const part = parts.get(place.partId)!
        const shape = layer.shapes.find(s => s.id === place.shapeId)!
        const tile = fitReach({ ...place, pivot: shape.pivot, image: decodePng(await asset.blobs.get(shape.image)) },
          reach?.get(joints.get(place.partId)!), document)
        const { image, pivot, sourceCell } = tile
        let { x, y } = tile
        const cells: number[] = []
        for (let j = 0; j < image.width * image.height; j++) if (image.data[j * 4 + 3]) cells.push(j)
        if (!cells.length) continue
        visible[part] = 0
        const foot = footTargets[i][part]
        const solid = foot ? cells.filter(j => isOpaque(image, j)) : []
        // A side walk's lifted foot stays on its shin. Only a standing one goes to the floor.
        if (foot && solid.length && (!fit.sideWalk || frame.support.includes(part))) {
          const row = Math.floor(solid.at(-1)! / image.width)
          const sole = solid.filter(j => Math.floor(j / image.width) === row)
          x = foot.x - sole[Math.floor(sole.length / 2)] % image.width
          y = foot.y - row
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
        draws.push({ place: { ...place }, part, image, x, y, cells: projected, pivot, shape, sourceCell })
      }
      const mask = partMask(shifted, frame.model, width, height)
      orderLimbEnds(draws, frame.model, mask)
      const raised = restoreModelExposure(draws, shifted, frame.model, mask)
      const overdraw = new Map<string, Map<string, CelOverdraw>>()
      for (const [j, { layer, through }] of raised) {
        const covers = overdraw.get(layer.place.partId) ?? new Map<string, CelOverdraw>()
        overdraw.set(layer.place.partId, covers)
        const layerId = through.place.partId
        const rule = covers.get(layerId) ?? { layerId, cells: [] }
        covers.set(layerId, rule)
        rule.cells.push({ x: j % width, y: Math.floor(j / width) })
      }
      for (const { place, part, image, x, y, cells, pivot } of draws) {
        const covers = overdraw.get(place.partId)
        if (capture) placed.push({ ...place, x, y, bone: part, image, pivot, ...(covers && { overdraw: [...covers.values()] }) })
        paste(flat, image, x, y, place.swap)
        const colors = used.get(place.partId) ?? new Set<string>()
        used.set(place.partId, colors)
        for (const j of cells) {
          colors.add(pixelAt(flat, j % width, Math.floor(j / width))!)
          layers[j] = place.partId
          owners[j] = part
        }
      }
      for (const [j, { layer }] of raised) {
        const x = j % width - layer.x
        const y = Math.floor(j / width) - layer.y
        pastePixel(flat, layer.image, y * layer.image.width + x, j, layer.place.swap)
        layers[j] = layer.place.partId
        owners[j] = layer.part
      }
      for (const draw of draws) {
        const { place, shape } = draw
        const fill = built.hidden[place.partId + '.' + variantOf(shape)]
        if (!fill?.length || shape.touched || shape.short) continue
        const sourceCell = draw.sourceCell
        const hidden = sourceCell && new Set(fill.map(([x, y]) => `${x},${y}`))
        const exposed = sourceCell && hidden ? draw.cells.filter(j => {
          if (layers[j] !== place.partId) return false
          const p = sourceCell(j % width - draw.x, Math.floor(j / width) - draw.y)
          return hidden.has(`${p.x},${p.y}`)
        }).length : exposedFill(fill, layers, place.partId, width, draw)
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
      const occluded = expectedOcclusions(shifted, frame.model, mask, limbs, coverage, owners)
      checks.push({ ...limbs, occluded, support: frame.support,
        legBottom, soleBottom: feet.length ? Math.max(...feet.map(id => footTargets[i][id].y)) : null })
    }
    const allowed = motionAllowed(document, used)
    const pictures = previews.map(({ flat, rear, owners, coverage, layers }) => {
      applyDepthShade(flat, rear, owners, coverage, document.ramps ?? [], i => allowed[layers[i]])
      return `data:image/png;base64,${encodePng(flat).toString('base64')}`
    })
    visibleChecks(checks, doc.loop).forEach((issues, i) => warnings[i].push(...issues))
    capture?.({ document, frames, placements: captured, allowed, dy, footTargets, fit, setup })
    return { warnings, pictures }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
