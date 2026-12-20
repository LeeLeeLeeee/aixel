/**
 * M10e 「새로 그릴 모양」 (design 5-5): the foreshortened parts of a model motion. Each group (a part at one length
 * step, seen from one side) gets one shape, first pulled from the part's rest shape to the group's length and drawn
 * over the model's guide; the group's cuts attach it (`attach`) and their child joints move to its ends (`move`,
 * computed with `rigSolve` as `rig2d` places them), and only those cuts are built again.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { assetBodyTemplate, motionBodyNames } from '../../shared/bodyWords'
import type { PartNames } from '../../shared/partNames'
import { motionForBody, motionGround } from '../../shared/bodyMotion'
import { fitFacing, type MannequinFit } from '../../shared/mannequin'
import { DIRECTIONS_STAGE, partsStageDirection } from '../../shared/rig'
import type { MotionPlan, ShortGroup, ShortShapeView } from '../../shared/motions'
import type { RigMotionPlan, RigPose } from '../../shared/rig'
import type { StageTarget } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import { applyValueChange, isValueChange, type Author, type EditChange } from '../edits'
import { hashJson } from '../hash'
import type { JsonValue } from '../json'
import { readLibraryVersion } from '../mannequinLibrary'
import type { PixelDocument, Point, RigPartLayer, RigShape, RigSkeleton } from '../methods/pixel/document'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { roundPose, shiftCut, shortLabel, shortScreenLabel } from '../methods/pixel/modelPose'
import { findRigLayer } from '../methods/pixel/rigChanges'
import { turnedFrom, variantOf } from '../methods/pixel/rigFolderIo'
import { partLabel } from '../methods/pixel/rigNames'
import { rotate, solveLimb, solveSkeleton } from '../methods/pixel/rigSolve'
import { guideInShape, pullShape, shortGuide, shortPictures, widenShape } from '../methods/pixel/shortShape'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../png'
import { documentHash, StageStore } from '../stage'
import { handConflicts } from './modelMotion'
import { motionContext, readMotion, recordRigMotionChecks, settingsPath, validatePlan, type MotionSettings } from './motions'
import { pngUrl } from './pictures'
import { buildRigMotion, MODEL_MOTION_NOTICES, probeRigPlan, rigMotionSkip } from './rigMotion'
import { isDrawn, readDrawn } from './drawnCuts'
import { checkMotionCuts } from './motionCheck'
import { graphLock, readPinned } from './state'
import { wordJosa } from '../../shared/korean'

type PythonOptions = { resourceRoot: string; pythonPath?: string }

export const shortShapeId = (group: Pick<ShortGroup, 'part' | 'step' | 'face' | 'wheel' | 'reveal'>): string =>
  group.wheel ? `${group.part}.wheel${group.wheel.phase}` : group.reveal ? `${group.part}.reveal` : `${group.part}.short${group.step}_${group.face}`

const rigOf = (doc: PixelDocument): RigPartLayer => {
  const layer = findRigLayer(doc)
  if (!layer?.skeleton || !layer.parts.length) throw new Error('부위에 확정한 뼈대와 부위 그림이 없습니다')
  return layer
}

/** What every group needs: the 모형 and motion the plan was projected from, and the rig's skeleton and canvas. */
async function shortContext(asset: AssetHandle, settings: MotionSettings) {
  if (!settings.model?.shapes?.length) throw new Error('이 동작에는 꺾여서 다시 그릴 부위가 없습니다')
  return motionModelContext(asset, settings)
}

/**
 * W71: the 모형 and motion a model motion was projected from, fitted to the motion's direction, and the rig's skeleton
 * and canvas (a drawn motion's 모형 pictures need it with or without 「새로 그릴 모양」).
 */
export async function motionModelContext(asset: AssetHandle, settings: MotionSettings) {
  const model = settings.model
  if (!model) throw new Error('모형 동작에서 만든 동작이 아닙니다')
  const original = mannequinLayer((await readPinned(asset, model.mannequin)).document)?.layer.mannequin
  if (!original) throw new Error('이 동작을 만든 모형 판을 읽지 못했습니다')
  const motion = await readLibraryVersion(asset.lib, 'motion', model.motionId, model.version)
  if (motion.kind !== 'motion') throw new Error('모형 동작이 아닙니다')
  const source = await readPinned(asset, settings.source)
  const direction = partsStageDirection(settings.source.stageId)
  const pictures = source.inputs.find((input) => input.stageId === DIRECTIONS_STAGE)
  const base = direction && pictures ? (await readPinned(asset, pictures)).document.directions?.base : undefined
  const fit: MannequinFit = { ...(direction && base ? fitFacing(original, base, direction) : original), motionRest: model.motionRest }
  const setup = source.document
  return { model, fit, motion: motionForBody({ ...motion, ground: motionGround(motion) }, fit), skeleton: rigOf(setup).skeleton!, width: setup.width, height: setup.height }
}

type Context = Awaited<ReturnType<typeof shortContext>>
type ShapeContext = Pick<Context, 'fit' | 'motion' | 'skeleton' | 'width' | 'height'>

/** The bone's rest direction on screen (unit): to its first child joint, its IK end, or its tip; down otherwise. */
function boneAxis(skeleton: RigSkeleton, bone: string): Point {
  const at = skeleton.bones.find((b) => b.id === bone)!.pivot
  const child = skeleton.bones.find((b) => b.parent === bone)?.pivot
  const end = Object.values(skeleton.ik).find((chain) => chain.bones[1] === bone)?.end
  const to = child ?? end ?? skeleton.tips[bone] ?? { x: at.x, y: at.y + 1 }
  const length = Math.hypot(to.x - at.x, to.y - at.y)
  return length > 0 ? { x: (to.x - at.x) / length, y: (to.y - at.y) / length } : { x: 0, y: 1 }
}

/** The bone's rest length on screen: to its first child joint or IK end (null for an end bone: the drawing's). */
function boneLength(skeleton: RigSkeleton, bone: string): number | undefined {
  const at = skeleton.bones.find((b) => b.id === bone)!.pivot
  const to = skeleton.bones.find((b) => b.parent === bone)?.pivot ?? Object.values(skeleton.ik).find((chain) => chain.bones[1] === bone)?.end
  return to ? Math.hypot(to.x - at.x, to.y - at.y) : undefined
}

/** The part's rest drawing: its base shape. */
function restShape(layer: RigPartLayer, part: string): RigShape {
  const base = layer.parts.find((p) => p.id === part)?.baseShape
  const shape = layer.shapes.find((s) => s.id === base) ?? layer.shapes.find((s) => s.partId === part && !s.short && (s.angle ?? null) === null)
  if (!shape) throw new Error(`${partLabel(part)}의 기준 모양이 없습니다`)
  return shape
}

/** A group's first drawing (not stored): the rest shape pulled to the group's length, grown to hold its guide. */
async function seedShape(asset: AssetHandle, ctx: ShapeContext, layer: RigPartLayer, group: ShortGroup) {
  const rest = restShape(layer, group.reveal?.parent ?? group.part)
  const image = decodePng(await asset.blobs.get(rest.image))
  const pivot = rest.pivot ?? { x: 0, y: 0 }
  if (group.wheel) {
    const spun = blankImage(image.width, image.height)
    spun.data.set(image.data)
    for (let y = 1; y < image.height - 1; y++) for (let x = 1; x < image.width - 1; x++) {
      if (!pixelAt(image, x, y) || !pixelAt(image, x - 1, y) || !pixelAt(image, x + 1, y) ||
        !pixelAt(image, x, y - 1) || !pixelAt(image, x, y + 1)) continue
      const from = rotate({ x: x - pivot.x, y: y - pivot.y }, -group.wheel.degrees)
      const sx = Math.round(from.x + pivot.x)
      const sy = Math.round(from.y + pivot.y)
      if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) continue
      const shade = pixelAt(image, sx, sy)
      if (shade) setPixel(spun, x, y, shade)
    }
    return { image: spun, pivot, anchors: rest.anchors ?? {} }
  }
  if (group.reveal) {
    const at = ctx.skeleton.bones.find((bone) => bone.id === group.bone)!.pivot
    const cells = guideCells(ctx, group, at)
    const color = pixelAt(image, pivot.x, pivot.y) ?? layerColor(image)
    const left = Math.min(at.x, ...cells.map(({ x }) => x))
    const top = Math.min(at.y, ...cells.map(({ y }) => y))
    const cropped = blankImage(Math.max(at.x, ...cells.map(({ x }) => x)) - left + 1, Math.max(at.y, ...cells.map(({ y }) => y)) - top + 1)
    for (const { x, y } of cells) setPixel(cropped, x - left, y - top, color)
    return { image: cropped, pivot: { x: at.x - left, y: at.y - top }, anchors: {} }
  }
  const axis = boneAxis(ctx.skeleton, group.bone)
  const pulled = pullShape(image, pivot, rest.anchors ?? {}, axis, group.scale, boneLength(ctx.skeleton, group.bone))
  const cells = guideCells(ctx, group, pulled.pivot)
  return widenShape(pulled.image, pulled.pivot, pulled.anchors, cells)
}

/** Make the group's starting shape and store its drawing in the blob store. */
export async function makeShortShape(asset: AssetHandle, ctx: ShapeContext, layer: RigPartLayer, group: ShortGroup): Promise<RigShape> {
  const seed = await seedShape(asset, ctx, layer, group)
  return {
    id: shortShapeId(group), partId: group.part, name: shortLabel(group),
    image: await asset.blobs.put(encodePng(seed.image), 'png'), pivot: seed.pivot, anchors: seed.anchors, angle: null,
    short: { bone: group.bone, step: group.step, face: group.face }
  }
}

function layerColor(image: Rgba): string | null {
  const index = image.data.findIndex((alpha, i) => i % 4 === 3 && alpha > 0)
  return index < 0 ? null : pixelAt(image, Math.floor(index / 4) % image.width, Math.floor(index / 4 / image.width))
}

function guideCells(ctx: ShapeContext, group: ShortGroup, shapePivot: Point): Point[] {
  const bone = ctx.skeleton.bones.find((b) => b.id === group.bone)!
  return guideInShape(shortGuide(ctx.fit, ctx.motion, ctx.skeleton, group, ctx.width, ctx.height), ctx.width, ctx.height, bone.pivot, shapePivot)
}

type Attachment = { group: ShortGroup; shape: RigShape }

const offset = (from: Point, to: Point): Point => ({ x: to.x - from.x, y: to.y - from.y })

/** A shortened drawing supplies new local child offsets. Re-solve planted limbs against their original targets. */
export function shortPose(skeleton: RigSkeleton, parts: RigPartLayer['parts'], base: RigPose, attached: Attachment[],
  support?: ReadonlySet<string>): { pose: RigPose; notes: string[] } {
  const pose: RigPose = structuredClone(base)
  const notes: string[] = []
  const bones = new Map(skeleton.bones.map((bone) => [bone.id, bone]))
  const drawnOn = new Map(parts.map((p) => [p.joint ?? p.id, p.id]))
  const shortened = new Map<string, Attachment>()
  for (const item of attached) {
    const { group, shape } = item
    pose.attach[group.part] = shape.id
    if (!group.wheel && !group.reveal) shortened.set(group.bone, item)
  }
  const resized = (bone: string, at: Point, child?: string): Point => {
    const rest = offset(bones.get(bone)!.pivot, at)
    const item = shortened.get(bone)
    if (!item) return rest
    const anchor = child && item.shape.anchors?.[drawnOn.get(child) ?? child]
    if (anchor) return offset(item.shape.pivot ?? { x: 0, y: 0 }, anchor)
    const axis = boneAxis(skeleton, bone)
    const change = (rest.x * axis.x + rest.y * axis.y) * (item.group.scale - 1)
    return { x: rest.x + change * axis.x, y: rest.y + change * axis.y }
  }
  const affected = new Map<string, { chain: RigSkeleton['ik'][string]; foot: string }>()
  const original = solveSkeleton(skeleton, base)
  for (const [name, chain] of Object.entries(skeleton.ik)) {
    if (!pose.ik[name] || !chain.bones.some((bone) => shortened.has(bone))) continue
    delete pose.ik[name]
    const foot = skeleton.bones.find((bone) => bone.parent === chain.bones[1] && support?.has(drawnOn.get(bone.id) ?? bone.id))
    if (foot) affected.set(chain.bones[0], { chain, foot: foot.id })
    else notes.push(`${partLabel(chain.bones[1])}${wordJosa(partLabel(chain.bones[1]), '은', '는')} 새로 그린 모양을 붙여 IK 없이 돌립니다`)
  }
  const planted = new Set<string>()
  const knees = new Set<string>()
  for (const bone of skeleton.bones) {
    const parent = bone.parent
    if (parent && shortened.has(parent) && !knees.has(bone.id) && !planted.has(bone.id)) {
      const d = rotate(offset(offset(bones.get(parent)!.pivot, bone.pivot), resized(parent, bone.pivot, bone.id)),
        solveSkeleton(skeleton, pose).get(parent)!.angle)
      const was = pose.move[bone.id] ?? { x: 0, y: 0 }
      const moved = { x: Math.round(was.x + d.x), y: Math.round(was.y + d.y) }
      if (moved.x || moved.y) pose.move[bone.id] = moved
      else delete pose.move[bone.id]
    }
    const limb = affected.get(bone.id)
    if (!limb) continue
    const lower = bones.get(limb.chain.bones[1])!
    const foot = limb.foot
    const first = resized(bone.id, lower.pivot, lower.id)
    const second = resized(lower.id, bones.get(foot)!.pivot, foot)
    const hip = solveSkeleton(skeleton, pose).get(bone.id)!.pivot
    const fixed = original.get(foot)!
    if (Math.hypot(first.x, first.y) > 1e-6 && Math.hypot(second.x, second.y) > 1e-6) {
      const solved = solveLimb(hip, first, second, fixed.pivot, limb.chain.bend)
      pose.world[bone.id] = solved.upper
      pose.world[lower.id] = solved.lower
      pose.move[lower.id] = rotate(offset(offset(bone.pivot, lower.pivot), first), solved.upper)
      knees.add(lower.id)
    }
    // Even a shape whose two short segments cannot reach the old target must leave the planted drawing in place.
    pose.world[foot] = fixed.angle
    const moved = solveSkeleton(skeleton, pose).get(foot)!.pivot
    const was = pose.move[foot] ?? { x: 0, y: 0 }
    pose.move[foot] = { x: was.x + fixed.pivot.x - moved.x, y: was.y + fixed.pivot.y - moved.y }
    planted.add(foot)
  }
  return { pose: roundPose(pose), notes: [...new Set(notes)] }
}

/** What a group's cuts are built with: the shape's drawing and where its joint and children sit. */
const drawingOf = (shape: RigShape): string => hashJson({ image: shape.image, pivot: shape.pivot ?? null, anchors: shape.anchors ?? null })

const HAND_NOTE = '손으로 놓은 부위가 있어 새 모양을 붙이지 않았습니다. 그 부위를 되돌린 뒤 다시 붙이면 붙습니다'

/**
 * 「모양 붙여 다시 짓기」 inside the graph lock: makes each group's shape when missing, attaches the shapes and builds
 * again only the cuts of groups whose drawing changed since their cuts were built (or never attached). A cut with a
 * part placed by hand keeps its placement and gets a note. `drawn` are a drawing run's group shapes, taken in the same
 * edit. Everything (shapes, placements, plan) is built first and saved as one edit, so a failure changes nothing and
 * one undo takes it all back.
 */
export async function attachShortIn(asset: AssetHandle, stage: StageStore<PixelDocument>, options: PythonOptions,
  by: { author: Author; reason: string; drawn?: RigShape[]; baseHash?: string; guard?: () => void; skipCutCleanup?: boolean }): Promise<void> {
  const settings = await readMotion(stage)
  const ctx = await shortContext(asset, settings)
  const groups = ctx.model.shapes!
  if (!(await stage.hasDraft())) throw new Error('먼저 컷을 지어 주세요. 새 모양은 지은 컷에 붙입니다')
  const draft = await stage.readDraft()
  const before = draft.document
  if (by.baseHash !== undefined && documentHash(before) !== by.baseHash) throw new Error('그사이 작업본이 바뀌어 그린 모양을 넣지 않았습니다. 다시 그려 주세요')
  const layer = rigOf(before)
  const index = before.layers.indexOf(layer)
  const unbuilt = groups.flatMap((g) => g.cutIds).filter((id) => !layer.frames[id]?.length)
  if (unbuilt.length) throw new Error('새 모양을 붙일 컷이 아직 지어지지 않았습니다. 먼저 컷을 지어 주세요')
  const parts = [...layer.parts]
  for (const group of groups) {
    if (!group.reveal || parts.some((part) => part.id === group.part)) continue
    const pivot = ctx.skeleton.bones.find(({ id }) => id === group.bone)!.pivot
    parts.push({ id: group.part, name: partLabel(group.part), parent: group.reveal.parent, anchor: pivot, pivot, joint: group.bone, bones: [group.part], role: 'body' })
  }
  let shapes = layer.shapes.map((s) => by.drawn?.find((d) => d.id === s.id) ?? s)
  for (const group of groups) {
    if (shapes.some((s) => s.id === shortShapeId(group))) continue
    shapes.push(await makeShortShape(asset, ctx, layer, group))
  }
  const ids = ctx.model.cutIds
  const base = { ...(ctx.model.shortBase ?? {}) }
  const drawnNow = Object.fromEntries(groups.map((g) => [g.key, drawingOf(shapes.find((s) => s.id === shortShapeId(g))!)]))
  const changed = groups.filter((g) => ctx.model.shortDrawn?.[g.key] !== drawnNow[g.key])
  const wanted = [...new Set(groups.flatMap((g) => g.cutIds.filter((id) => changed.includes(g) || !base[id])))].filter((id) => ids.includes(id))
  const hand = new Set(handConflicts(before, { posed: wanted }).map((c) => c.cutId))
  const cuts = wanted.filter((id) => !hand.has(id))
  const cutNotes = { ...ctx.model.cutNotes }
  for (const id of hand) cutNotes[id] = [...new Set([...(cutNotes[id] ?? []), HAND_NOTE])]
  if (!cuts.length) {
    throw new Error(hand.size ? '다시 지을 컷이 모두 손으로 놓은 부위가 있는 컷입니다. 그 부위를 되돌린 뒤 다시 붙여 주세요' : '바뀐 새 모양이 없어 다시 지을 컷이 없습니다')
  }
  // Turns of a changed group shape are made again from its drawing as it is now, unless a person touched them or a
  // cut kept by hand still places them. Turns of an unchanged group are reused as they are.
  const kept = new Set([...hand, ...ids.filter((id) => !cuts.includes(id))].flatMap((id) => (layer.frames[id] ?? []).map((p) => p.shapeId)))
  const redrawn = new Set(changed.map(shortShapeId))
  shapes = shapes.filter((s) => {
    const from = turnedFrom(variantOf(s))
    return s.touched || kept.has(s.id) || !from || !redrawn.has(`${from.part}.${from.variant}`)
  })
  const plan = validatePlan(settings, settings.plan) as MotionPlan & { rig: RigMotionPlan }
  const poses = [...plan.rig.poses]
  const lower = new Set(Object.values(ctx.skeleton.ik).map(({ bones }) => bones[1]))
  const feet = new Set(ctx.skeleton.bones.filter(({ parent }) => parent && lower.has(parent)).map(({ id }) => id))
  const support = new Set(plan.rig.support ?? parts.filter(({ joint, id }) => feet.has(joint ?? id)).map(({ id }) => id))
  const refit = new Set<number>()
  for (const part of plan.rig.slide ?? []) support.delete(part)
  for (const id of cuts) {
    const i = ids.indexOf(id)
    base[id] ??= poses[i]
    const attached = groups.filter((g) => g.cutIds.includes(id)).map((group) => ({ group, shape: shapes.find((s) => s.id === shortShapeId(group))! }))
    const grounded = plan.rig.ground === 'floor' && !plan.rig.cuts[i].air
    if (grounded && attached.some(({ group }) => !group.wheel && !group.reveal)) refit.add(i)
    const made = shortPose(ctx.skeleton, parts, base[id], attached, grounded ? support : undefined)
    poses[i] = made.pose
    cutNotes[id] = [...new Set([...(cutNotes[id] ?? []).filter((n) => !n.includes('IK 없이 돌립니다') && n !== HAND_NOTE), ...made.notes])]
  }
  const nextPlan: MotionPlan & { rig: RigMotionPlan } = { ...plan, rig: { ...plan.rig, poses } }
  // A group counts as built with its drawing once every cut of it was built (a cut kept by hand leaves it pending).
  const shortDrawn = { ...(ctx.model.shortDrawn ?? {}) }
  for (const g of groups) if (g.cutIds.every((id) => !hand.has(id))) shortDrawn[g.key] = drawnNow[g.key]
  const next: MotionSettings = { ...settings, plan: nextPlan, model: { ...ctx.model, shortBase: base, shortDrawn, cutNotes } }
  const shaped: PixelDocument = { ...before, layers: before.layers.map((item, i) => i === index ? { ...layer, parts, shapes } : item) }
  const setup = (await readPinned(asset, settings.source)).document
  const confirmed = (await stage.latestVersion())?.document
  const skip = await rigMotionSkip(asset, stage.stageId, true)
  const folder = await mkdtemp(join(tmpdir(), 'aixel-short-'))
  try {
    if (refit.size) {
      const ground = ctx.skeleton.groundY
      const root = ctx.skeleton.bones.find(({ parent }) => parent === null)!.id
      const input = { asset, setup, document: shaped, plan: nextPlan, cuts, notices: MODEL_MOTION_NOTICES, skip }
      const baseline = { ...nextPlan, rig: { ...nextPlan.rig, poses: ids.map((id, i) => refit.has(i) ? base[id] : poses[i]) } }
      const { rows: old } = await probeRigPlan({ ...input, plan: baseline }, join(folder, 'base-floor'), options)
      const { rows: drawn } = await probeRigPlan(input, join(folder, 'shape-floor'), options)
      for (const i of refit) {
        const bottom = drawn[i]?.bottom
        if (bottom == null) continue
        // Lift any part below the floor, then restore the ground row of each previously planted drawing.
        const lift = Math.min(0, ground - bottom)
        let pose = shiftCut(poses[i], root, lift)
        pose = { ...pose, move: { ...pose.move } }
        let feetOnFloor = false
        for (const part of parts) {
          const low = drawn[i].lows[part.id]
          const bone = part.joint ?? part.id
          if (!support.has(part.id) || old[i]?.lows[part.id] !== ground || low === undefined || bone === root) continue
          const { x, y } = pose.move[bone] ?? { x: 0, y: 0 }
          pose.move[bone] = { x, y: y + ground - low - lift }
          feetOnFloor = true
        }
        if (!feetOnFloor && bottom < ground) pose = shiftCut(pose, root, ground - bottom)
        poses[i] = pose
      }
    }
    const built = (await buildRigMotion({ asset, setup, document: shaped, plan: nextPlan, cuts, notices: MODEL_MOTION_NOTICES, skipCutCleanup: by.skipCutCleanup, skip }, join(folder, 'build'), options, confirmed)).document
    const changes = [{ type: 'value', path: ['layers', index], before: layer as unknown as JsonValue, after: built.layers[index] as unknown as JsonValue }] as EditChange[]
    const result = changes.reduce((doc, change) => {
      if (!isValueChange(change)) throw new Error('지원하지 않는 변경입니다')
      return applyValueChange(doc, change, 'forward')
    }, before)
    if (documentHash(result) !== documentHash(built)) throw new Error('리그 레이어 밖의 작업본이 바뀌어 새 모양을 붙이지 않았습니다')
    by.guard?.()
    await stage.saveEdit({ author: by.author, reason: by.reason, baseHash: documentHash(before), changes, builds: true, linked: [{ name: basename(settingsPath(stage)), after: next as unknown as JsonValue }], guard: by.guard })
    const saved = (await stage.readDraft()).document
    const { failures, skipped } = await checkMotionCuts({
      picture: settings.picture, ...(isDrawn(settings) && { record: await readDrawn(stage) }),
      asset, setup, document: saved, plan: nextPlan, cuts: saved.frames.map((f) => f.id), notices: MODEL_MOTION_NOTICES, skip
    }, join(folder, 'inspect'), options, confirmed)
    await recordRigMotionChecks(stage, saved, settings.source, failures, skipped)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** 「모양 붙여 다시 짓기」 from the motion screen. */
export async function attachShortShapes(target: StageTarget, options: PythonOptions, skipCutCleanup?: boolean): Promise<void> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, () => attachShortIn(asset, stage, options, { author: 'human', reason: '꺾여서 다시 그릴 부위 모양 붙여 다시 짓기', skipCutCleanup }))
}

const png = (image: Rgba): string => pngUrl(encodePng(image))

/** What the motion screen shows per group: its cuts, guide and shape (the stored one, or the first drawing to come). */
export function shortShapeStatus(settings: MotionSettings, group: ShortGroup, layer: RigPartLayer | null, names?: PartNames) {
  const id = shortShapeId(group)
  const stored = layer?.shapes.find((shape) => shape.id === id)
  // A cut may place the shape as drawn or use a turn that the build derived from it.
  const placesIt = (shapeId: string): boolean => {
    if (shapeId === id) return true
    const shape = layer?.shapes.find((s) => s.id === shapeId)
    const from = shape && turnedFrom(variantOf(shape))
    return !!from && `${from.part}.${from.variant}` === id
  }
  const attached = !!layer && group.cutIds.every((cut) => (layer.frames[cut] ?? [])
    .some((part) => part.partId === group.part && placesIt(part.shapeId)))
  return {
    key: group.key, label: shortScreenLabel(group, names), shapeId: id,
    cuts: group.cutIds.map((cut) => (settings.model?.cutIds.indexOf(cut) ?? -1) + 1),
    made: !!stored, touched: !!stored?.touched, attached
  }
}

export async function shortView(asset: AssetHandle, settings: MotionSettings, draft: PixelDocument | null): Promise<ShortShapeView[]> {
  if (!settings.model?.shapes?.length) return []
  const ctx = await shortContext(asset, settings)
  const layer = draft ? findRigLayer(draft) : null
  const setupLayer = rigOf((await readPinned(asset, settings.source)).document)
  const names = motionBodyNames(assetBodyTemplate(asset.meta))
  return Promise.all(ctx.model.shapes!.map(async (group) => {
    const stored = layer?.shapes.find((s) => s.id === shortShapeId(group))
    const shape = stored
      ? { image: decodePng(await asset.blobs.get(stored.image)), pivot: stored.pivot ?? { x: 0, y: 0 } }
      : await seedShape(asset, ctx, layer ?? setupLayer, group)
    const cells = guideCells(ctx, group, shape.pivot)
    const one = shortPictures(cells, shape, 1)
    const four = shortPictures(cells, shape, 4)
    return {
      ...shortShapeStatus(settings, group, layer, names),
      guide: png(one.guide), guide4x: png(four.guide), shape4x: png(four.over)
    }
  }))
}

/** The groups a drawing run may paint: those of `parts`, each with its shape made. */
export function drawableGroups(settings: MotionSettings, draft: PixelDocument, parts: string[]): ShortGroup[] {
  const groups = (settings.model?.shapes ?? []).filter((g) => parts.includes(g.part))
  if (!parts.length || parts.some((part) => !groups.some((g) => g.part === part))) throw new Error('꺾여서 다시 그릴 부위를 골라 주세요.')
  const layer = rigOf(draft)
  if (groups.some((g) => !layer.shapes.some((s) => s.id === shortShapeId(g)))) throw new Error('먼저 「모양 붙여 다시 짓기」로 새 모양을 만들어 주세요.')
  return groups
}

/**
 * The drawing run's pictures and prompt (design 5-5: the AI draws first with `rig_shape_cells`, a person touches up):
 * per shape its guide, the shape over the guide and the part's rest shape, 4×, and the guide as cell rows.
 */
export async function prepareShortDraw(asset: AssetHandle, settings: MotionSettings, draft: PixelDocument, parts: string[], folder: string): Promise<{ prompt: string; images: string[] }> {
  const ctx = await shortContext(asset, settings)
  const layer = rigOf(draft)
  const images: string[] = []
  const blocks: string[] = []
  for (const [i, group] of drawableGroups(settings, draft, parts).entries()) {
    const stored = layer.shapes.find((s) => s.id === shortShapeId(group))!
    const shape = { image: decodePng(await asset.blobs.get(stored.image)), pivot: stored.pivot ?? { x: 0, y: 0 } }
    const cells = guideCells(ctx, group, shape.pivot)
    const four = shortPictures(cells, shape, 4)
    const rest = restShape(layer, group.reveal?.parent ?? group.part)
    const restFour = shortPictures([], { image: decodePng(await asset.blobs.get(rest.image)), pivot: rest.pivot ?? { x: 0, y: 0 } }, 4)
    const names = [`short-${i + 1}-guide.png`, `short-${i + 1}-shape.png`, `short-${i + 1}-rest.png`]
    await writeFile(join(folder, names[0]), encodePng(four.guide))
    await writeFile(join(folder, names[1]), encodePng(four.over))
    await writeFile(join(folder, names[2]), encodePng(restFour.over))
    images.push(...names.map((name) => join(folder, name)))
    const rows = guideRowsFor(cells, shape.image.width, shape.image.height)
    const cuts = group.cutIds.map((id) => ctx.model.cutIds.indexOf(id) + 1).join(', ')
    blocks.push([
      `## ${i + 1}. ${shortLabel(group)} · 모양 ${stored.id} · 컷 ${cuts}`,
      `${names[0]}: 가이드(모형에서 이 부위만 찍어 기준 자세 방향으로 돌린 실루엣, 4배, 짙은 칸이 관절). ${names[1]}: 지금 모양을 가이드 위에 놓은 그림(4배). ${names[2]}: 이 부위의 기준 모양(4배, 색과 무늬의 기준).`,
      ...(group.wheel ? [`바퀴의 외곽과 관절 칸은 기준 모양에 맞추고 바퀴 무늬만 ${Math.round(group.wheel.degrees)}° 돌립니다.`] : []),
      `모양 그림은 ${shape.image.width}×${shape.image.height}칸이고 관절 칸은 (${shape.pivot.x}, ${shape.pivot.y})입니다. 가이드 칸(#)을 모양 칸 좌표 그대로 적습니다.`,
      '```', ...rows, '```'
    ].join('\n'))
  }
  const prompt = [
    `모형 동작 「${settings.request.name}」에서 짧아 보이거나 다른 면이 보이는 부위의 새 모양을 그립니다. 그림 AI로 컷을 다시 그리지 않고, 아래 모양만 aixel MCP 도구로 칠합니다.`,
    '모양은 기준 자세의 방향으로 그립니다. 짓기가 컷마다 뼈의 각도만큼 돌리고, 이 묶음의 모든 컷이 이 모양 하나를 같이 씁니다.',
    '순서:',
    '1. rig_read에 shapeIds로 모양을 주어 칸 표와 baseHash를 받습니다.',
    `2. 가이드(#) 안을 기준 모양의 색으로 채웁니다. ${asset.meta.outline === false ? '외곽선은 기준 모양의 그림 방식을 따릅니다.' : '실루엣 바깥 한 줄을 기준 모양의 외곽선 색으로 둡니다.'} 가이드 밖에 남은 팔다리 칸은 지웁니다. 부위가 든 물건(무기, 도구, 등불 등)은 가이드 밖이어도 지우지 말고, 짧아진 끝(손이 매달리는 곳)을 따라 옮겨 그대로 둡니다. 짧아진 만큼 무늬와 마디를 줄이되, 기준 모양과 같은 부위로 보이게 합니다.`,
    '3. 관절 칸은 비우지 않습니다. 자식 부위(아래팔, 손 등)는 가이드의 먼 끝에 매달립니다.',
    '4. rig_shape_cells로 칸을 고칩니다. before는 지금 색입니다. 아래 모양 밖은 고치지 않습니다.',
    '5. 고친 뒤 rig_read로 모양을 다시 보고, 가이드와 맞는지 확인합니다. 컷은 짓지 않습니다(rig_pose 같은 컷 짓기 도구를 쓰지 않습니다). 사람이 받아들이면 앱이 이 모양으로 컷을 다시 짓습니다.',
    '',
    ...blocks
  ].join('\n')
  await writeFile(join(folder, 'prompt.txt'), prompt)
  return { prompt, images }
}

function guideRowsFor(cells: Point[], width: number, height: number): string[] {
  const rows = Array.from({ length: height }, () => Array.from({ length: width }, () => '.'))
  for (const c of cells) if (c.x >= 0 && c.y >= 0 && c.x < width && c.y < height) rows[c.y][c.x] = '#'
  return rows.map((row) => row.join(''))
}

/**
 * Taking a drawing run: only the run's shapes may differ from the draft. They are saved as one edit, then the groups
 * are attached and built again so every cut shows the new drawing.
 */
export async function acceptShortDraw(asset: AssetHandle, stage: StageStore<PixelDocument>, settings: MotionSettings, draft: PixelDocument, document: PixelDocument, parts: string[], runId: string, options: PythonOptions, guard?: () => void, skipCutCleanup?: boolean): Promise<void> {
  const allowed = new Set(drawableGroups(settings, draft, parts).map(shortShapeId))
  const layer = rigOf(draft)
  const index = draft.layers.indexOf(layer)
  const after = document.layers[index]
  if (after?.kind !== 'rig-part' || after.id !== layer.id) throw new Error('새 모양을 넣을 리그 레이어가 없습니다.')
  // Only the groups' shapes are taken from the run; anything else it changed (a cut it built to look) is left out.
  const drawn = after.shapes.filter((s) => allowed.has(s.id))
  if (!drawn.some((s) => drawingOf(s) !== drawingOf(layer.shapes.find((t) => t.id === s.id)!))) throw new Error('AI가 새 모양을 바꾸지 않았습니다.')
  await attachShortIn(asset, stage, options, { author: `run:${runId}`, reason: 'AI가 그린 새 모양으로 컷 다시 짓기', drawn, baseHash: documentHash(draft), guard, skipCutCleanup })
}
