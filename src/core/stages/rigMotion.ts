import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RIG_PLAN_FAILURE, type MotionPlan, type RigMotionIssue } from '../../shared/motions'
import { assetBodyTemplate, bodySlides, motionBodyNames } from '../../shared/bodyWords'
import { chainLabel, partLabel } from '../../shared/partNames'
import type { RigMotionPlan, RigPose } from '../../shared/rig'
import type { RigBuilder } from '../ai/rigTools'
import { outlineRule, type AssetHandle } from '../asset'
import { checkTrial, readCheckSettings } from '../checkSettings'
import { checkIsOff, skipPatterns } from '../../shared/checkSettings'
import { applyValueChange, isValueChange } from '../edits'
import { writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { asArray, asBool, asRecord, asString } from '../../shared/json'
import { parseCutCleanupCells, type PixelDocument } from '../methods/pixel/document'
import { findRigLayer, rebuildCuts, type BuildOutput } from '../methods/pixel/rigChanges'
import type { PartrigVariantJson } from '../methods/pixel/rigFolder'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { turnPoseJson, variantOf, writePartrig, writePoses, writeRigFolder } from '../methods/pixel/rigFolderIo'
import { encodePng } from '../png'
import { documentHash, StageStore } from '../stage'
import { characterKeepColors, readCharacterSpec } from './character'
import { motionContext, motionReferenceImage, readMotion } from './motions'
import { rigFileName, runRigPython, writeRigInputs } from './rigPython'
import { pngUrl } from './pictures'
import { readPinned, type SkippedCheck } from './state'

export interface RigMotionBuild {
  asset: AssetHandle
  setup: PixelDocument
  document: PixelDocument
  plan: MotionPlan & { rig: RigMotionPlan }
  cuts: string[]
  /** Plan check rules that only inform (a model motion's contact and weight, 3판 M10d). */
  notices?: readonly string[]
  skip?: string[]
  skipCutCleanup?: boolean
  traceFill?: boolean
}

/** A model motion is built from a pose the model already stands in: its 디딤 and 무게 are judged by the pictures review. */
export const MODEL_MOTION_NOTICES = ['contact', 'weight'] as const

export async function rigMotionSkip(asset: AssetHandle, stageId: string, model: boolean): Promise<string[]> {
  const off = await readCheckSettings(asset)
  const trial = checkTrial()
  const patterns = skipPatterns(stageId, off, trial)
  if (model) return patterns
  return patterns.filter((id) => !MODEL_MOTION_NOTICES.some((rule) => id === `plan.${rule}`) ||
    checkIsOff(stageId, { id, level: 'block' }, off, trial))
}

type PythonOptions = Parameters<typeof runRigPython>[3]

function hasRig(doc: PixelDocument) {
  const layer = findRigLayer(doc)
  if (!layer?.skeleton || !layer.parts.length) throw new Error('부위에 확정한 뼈대와 부위 그림이 없습니다')
  return layer
}

const sourceHash = ({ asset, plan, setup, document }: RigMotionBuild, keep: string[]) => hashJson({ plan, setup, document, keep, outline: outlineRule(asset.meta) })

async function setupRigFiles(asset: AssetHandle, setup: PixelDocument, document: PixelDocument, palette: string[]) {
  const setupLayer = hasRig(setup)
  const motionLayer = hasRig(document)
  const parts = motionLayer.parts.map((part) => setupLayer.parts.find(({ id }) => id === part.id) ?? part)
  const files = await writeRigFolder({ ...setup, palette }, { ...setupLayer, parts, skeleton: motionLayer.skeleton }, { blobs: asset.blobs }, {
    char: asset.meta.name, frameId: setup.frames[0].id, moves: setupLayer.moves ?? []
  })
  // A part whose anchor moved in this motion hangs elsewhere: its setup drawing goes with its bone, so the drawing's
  // pivot cell stays on the bone and turns happen about it.
  const pivotOf = (layer: typeof setupLayer, bone: string | undefined) => layer.skeleton?.bones.find(({ id }) => id === bone)?.pivot
  for (const part of motionLayer.parts) {
    const file = files.parts[part.id]
    const now = pivotOf(motionLayer, part.joint ?? part.id)
    const was = pivotOf(setupLayer, part.joint ?? part.id)
    if (!file || !now || !was || (now.x === was.x && now.y === was.y)) continue
    file.at = [file.at[0] + now.x - was.x, file.at[1] + now.y - was.y]
  }
  return files
}

async function writeMotionInputs(input: RigMotionBuild, folder: string) {
  const { asset, setup, document, plan } = input
  const ctx = { blobs: asset.blobs }
  const motionLayer = hasRig(document)
  const palette = [...new Set([...setup.palette, ...document.palette])]
  const files = await setupRigFiles(asset, setup, document, palette)
  const shapes = await writePartrig({ ...document, palette }, motionLayer, ctx, { char: asset.meta.name })
  const poses = writePoses('motion', plan.rig, document.frames.map(({ id, durationMs }, i) => ({ id, ms: durationMs, note: plan.rows[i].pose })))
  for (const pose of poses.poses) {
    for (const [partId, id] of Object.entries(pose.attach ?? {})) {
      if (id === null) continue
      const shape = motionLayer.shapes.find((shape) => shape.partId === partId && (shape.id === id || variantOf(shape) === id))
      if (!shape) throw new Error(`컷 ${pose.frame}의 ${partId} 부위에 ${id} 모양이 없습니다`)
      pose.attach![partId] = variantOf(shape)
    }
  }
  await mkdir(folder, { recursive: true })
  await Promise.all([
    writeFile(join(folder, 'base.png'), encodePng(await motionReferenceImage(asset, setup))),
    writeRigInputs(folder, files), writeJsonAtomic(join(folder, 'poses.json'), poses),
    writeJsonAtomic(join(folder, 'shapes', 'parts.json'), shapes.parts),
    ...shapes.variants.map((shape) => writeJsonAtomic(join(folder, 'shapes', `${rigFileName(shape.part)}.${rigFileName(shape.variant)}.json`), shape))
  ])
}

const outlineAdvice: Record<string, string> = {
  thick: '선이 두껍습니다. 바깥 선 한 줄을 남기고 안쪽을 몸 색으로 채워 주세요.',
  stair: '모서리에 계단이 겹쳤습니다. 바깥 선이 끊기지 않도록 겹친 칸을 정리해 주세요.',
  seam: '붙은 부위 사이에 선이 남았습니다. 부위 안쪽 색으로 이음매를 정리해 주세요.',
  inside: '부위 안쪽에 선이 남았습니다. 주변 몸 색으로 채워 주세요.',
  clump: '모서리의 선이 뭉쳤습니다. 윤곽 한 줄만 남도록 몸 색과 선을 정리해 주세요.',
  closed: '바깥 선이 열렸습니다. 이 칸을 외곽선 색으로 이어 주세요.',
  thin: '가는 부위가 선으로 뭉쳤습니다. 안쪽에 부위 색이 보이게 채워 주세요.'
}

function issuesFromReport(entries: unknown, document: PixelDocument, notices: readonly string[] = [], mode: 'parts' | 'generated' | 'warnings' = 'parts'): RigMotionIssue[] {
  const parts = findRigLayer(document)?.parts ?? []
  return asArray(entries, mode === 'warnings' ? '리그 자세 검사 알림' : '리그 자세 검사 오류').flatMap((entry): RigMotionIssue[] => {
    const issue = asRecord(entry, '리그 자세 검사 항목')
    const text = asString(issue.text, '리그 자세 검사 문구')
    const frame = typeof issue.frame === 'number' ? document.frames[issue.frame - 1] : undefined
    const check = issue.check === 'plan' || issue.check === 'drawn' ? issue.check : undefined
    const summary: RigMotionIssue = { text, ...(frame && { frameId: frame.id }), ...(typeof issue.rule === 'string' && { rule: issue.rule }), ...(check && { check }) }
    if (mode === 'warnings' || (mode === 'generated' && check === 'plan') || (typeof issue.rule === 'string' && notices.includes(issue.rule))) {
      return [{ ...summary, notice: true }]
    }
    if (issue.rule !== 'outline' || !frame || typeof issue.kind !== 'string' || !Array.isArray(issue.cells)) return [summary]
    const advice = outlineAdvice[issue.kind]
    return issue.cells.map((entry): RigMotionIssue => {
      const { x, y, part, fix, rearOverlap } = asRecord(entry, '리그 외곽선 검사 칸')
      if (typeof x !== 'number' || typeof y !== 'number') return summary
      const owner = parts.find(({ id }) => id === part)
      const how = fix === 'fill' ? '이 칸을 같은 부위의 주변 몸 색으로 채워 주세요.'
        : fix === 'clear' ? '이 칸을 지워 겹친 선을 정리해 주세요.' : advice
      const overlap = rearOverlap === true ? '앞 부위의 외곽선 바로 뒤에 선이 겹쳤습니다. ' : ''
      return {
        text: `컷 ${issue.frame} · ${owner?.name ?? '부위 경계'} · 칸 (${x}, ${y}) — ${overlap}${how ?? text}`,
        ...(check && { check }),
        rule: 'outline',
        cell: { frameId: frame.id, x, y, partId: owner?.id ?? null }
      }
    })
  })
}

function failuresFromReport(report: Record<string, unknown>, input: RigMotionBuild, generated = false) {
  const passed = asBool(report.pass, '리그 자세 검사 결과')
  const failures = passed ? [] : issuesFromReport(report.failures, input.document, input.notices, generated ? 'generated' : 'parts')
  if (generated) failures.push(...issuesFromReport(report.warningDetails, input.document, [], 'warnings'))
  return failures
}

async function readRigMotionReport(result: Awaited<ReturnType<typeof runRigPython>>, input: RigMotionBuild, generated = false) {
  const report = asRecord(await result.json('check.json'), '리그 자세 검사')
  return {
    failures: failuresFromReport(report, input, generated),
    skipped: Array.isArray(report.skipped) ? report.skipped as SkippedCheck[] : []
  }
}

function checkArgs(input: RigMotionBuild) {
  const args = { skip: input.skip ?? [], notices: [...(input.notices ?? [])] }
  const template = assetBodyTemplate(input.asset.meta)
  const labels = motionBodyNames(template)
  if (!labels) return args
  const layer = findRigLayer(input.document) ?? findRigLayer(input.setup)
  const parts = (layer?.parts ?? []).map(({ id }) => [id, partLabel(id, labels)] as const)
  const bones = (layer?.skeleton?.bones ?? []).map(({ id, partId }) => [id, labels[id] ?? labels[partId] ?? partLabel(id)] as const)
  const chains = Object.entries(layer?.skeleton?.ik ?? {}).map(([id, { bones }]) =>
    [id, chainLabel(id, bones.map((bone) => partLabel(bone, labels)))] as const)
  return { ...args, checkBody: { names: { ...Object.fromEntries([...parts, ...bones, ...chains]), ...labels }, slides: bodySlides(template) } }
}

export async function planRigMotion(input: RigMotionBuild, folder: string, options: PythonOptions) {
  await writeMotionInputs(input, folder)
  const keep = characterKeepColors(await readCharacterSpec(input.asset))
  const result = await runRigPython(folder, 'plan', sourceHash(input, keep), options, { keep, cuts: input.cuts, outline: outlineRule(input.asset.meta), ...checkArgs(input) })
  const { failures } = await readRigMotionReport(result, input)
  const blocks = failures.filter(({ notice }) => !notice)
  if (blocks.length) throw new Error(`${RIG_PLAN_FAILURE} ${blocks.map(({ text }) => text).join('\n')}`)
  return [await result.path('sheet.png'), join(folder, 'base.png')]
}

/**
 * The plan check without stopping on failures (M10d ground fit): what fails and each cut's top and lowest painted row
 * , the parts on the floor row, each part's lowest row and the body's centre over the floor span, as drawn.
 */
export async function probeRigPlan(input: RigMotionBuild, folder: string, options: PythonOptions, loopBoundary = false) {
  await writeMotionInputs(input, folder)
  const keep = characterKeepColors(await readCharacterSpec(input.asset))
  const result = await runRigPython(folder, 'plan', sourceHash(input, keep), options, { keep, cuts: input.cuts, outline: outlineRule(input.asset.meta), ...checkArgs(input), ...(loopBoundary && { loopBoundary }) })
  const report = asRecord(await result.json('check.json'), '리그 자세 검사')
  const rows = asArray(report.rows, '리그 자세 검사의 행').map((row) => {
    const { top, bottom, unclippedBottom, touch, lows, centre, span } = asRecord(row, '리그 자세 검사의 행')
    return {
      top: typeof top === 'number' ? top : null, bottom: typeof bottom === 'number' ? bottom : null,
      unclippedBottom: typeof unclippedBottom === 'number' ? unclippedBottom : null,
      touch: Array.isArray(touch) ? touch.filter((id): id is string => typeof id === 'string') : [],
      centre: typeof centre === 'number' ? centre : null,
      span: Array.isArray(span) && span.length === 2 && span.every((x) => typeof x === 'number') ? span as [number, number] : null,
      lows: Object.fromEntries(Object.entries(lows && typeof lows === 'object' ? lows : {}).filter((e): e is [string, number] => typeof e[1] === 'number'))
    }
  })
  const boundary = report.loopBoundary
  const loop = Array.isArray(boundary) && boundary.length === 2
    ? await Promise.all(boundary.map(async (name: unknown) => pngUrl(await readFile(await result.path(asString(name, '반복 이음새 그림'))))))
    : undefined
  return { failures: failuresFromReport(report, input), rows, ...(loop && { loop }) }
}

/** Checks the whole plan. Only the requested placements and their new shapes are returned. */
async function buildRigOutput(input: RigMotionBuild, folder: string, options: PythonOptions, firstBuild: boolean, confirmed?: PixelDocument | null) {
  await writeMotionInputs(input, folder)
  const keep = characterKeepColors(await readCharacterSpec(input.asset))
  // A replayed partrig motion is checked on its new pixels: Python compares each rebuilt cut with the last confirmed
  // version, as the recheck does, so a fault does not turn into a warning by building the same cut twice.
  const earlier = confirmed && findRigLayer(confirmed) ? confirmed : input.document
  const before = input.plan.rig.reconstructed ? await earlierArgs(input.asset, input.document, earlier, folder) : {}
  const placements = input.plan.rig.reconstructed ? await replayPlacements(input) : {}
  const cutCleanup = !!input.notices?.includes(MODEL_MOTION_NOTICES[0]) && !input.skipCutCleanup
  const touchedShapes = cutCleanup ? hasRig(input.document).shapes.filter(({ touched }) => touched)
    .map((shape) => `${shape.partId}.${variantOf(shape)}`) : []
  const result = await runRigPython(folder, 'build', sourceHash(input, keep), options, {
    ...(input.traceFill && { traceFill: true }),
    keep, outline: outlineRule(input.asset.meta), cuts: input.cuts, firstBuild, cutCleanup, touchedShapes, ...before, ...placements,
    ...checkArgs(input)
  })
  const { failures, skipped } = await readRigMotionReport(result, input)
  if (!result.files.includes('motions/motion.json')) throw new Error(failures.map(({ text }) => text).join('\n') || '리그 컷을 짓지 못했습니다.')
  const built: BuildOutput = {
    parts: await result.json('parts/parts.json') as BuildOutput['parts'],
    motion: await result.json('motions/motion.json') as BuildOutput['motion'],
    ...(cutCleanup && { cutCleanup: Object.fromEntries(
      Object.entries(asRecord(await result.json('cut-cleanup.json'), '컷 자동 정리')).map(([id, cells]) =>
        [id, parseCutCleanupCells(cells, '컷 자동 정리')])
    ) }),
    variants: await Promise.all(result.files.filter((file) => /^parts\/(?!parts\.json$)[^/]+\.json$/.test(file))
      .map(async (file) => await result.json(file) as PartrigVariantJson))
  }
  const hidden = input.traceFill ? await result.json('hidden.json') as Record<string, [number, number][]> : {}
  return { built, failures, skipped, hidden }
}

export async function buildRigMotion(input: RigMotionBuild, folder: string, options: PythonOptions, confirmed?: PixelDocument | null) {
  const layer = hasRig(input.document)
  const firstBuild = input.cuts.length === input.document.frames.length && Object.values(layer.frames).every((parts) => !parts.length)
  const { built, failures, skipped, hidden } = await buildRigOutput(input, folder, options, firstBuild, confirmed)
  const changes = await rebuildCuts(input.document, { blobs: input.asset.blobs }, {
    layerId: layer.id, cuts: input.cuts, plan: input.plan.rig, built, firstBuild
  })
  const document = changes.reduce((doc, change) => {
    if (!isValueChange(change)) throw new Error('지원하지 않는 리그 변경입니다')
    return applyValueChange(doc, change, 'forward')
  }, input.document)
  return { document, changes, failures, skipped, hidden, cutCleanup: built.cutCleanup &&
    Object.entries(built.cutCleanup).map(([id, cells]) => ({ id, cells: cells.length })) }
}

/** `before-<n>.png` per cut of `document` that `earlier` also draws ('' otherwise), for the replayed-motion checks. */
async function writeBefore(asset: AssetHandle, document: PixelDocument, earlier: PixelDocument, folder: string): Promise<string[]> {
  const body = bodyOnly(earlier)
  const layer = hasRig(body)
  return Promise.all(document.frames.map(async ({ id }, i) => {
    if (!body.frames.some((frame) => frame.id === id) || !layer.frames[id]?.length) return ''
    const name = `before-${i + 1}.png`
    await writeFile(join(folder, name), encodePng(await renderFrame(body, { blobs: asset.blobs }, id, BODY_KINDS)))
    return name
  }))
}

/**
 * `before` and `oldShapes` for the replayed-motion checks: the cuts as `earlier` drew them, and the shapes `earlier`
 * has that `document` still has unchanged (Python's `part.variant`), whose thin faults are old artwork.
 */
async function earlierArgs(asset: AssetHandle, document: PixelDocument, earlier: PixelDocument, folder: string) {
  const was = new Map(hasRig(earlier).shapes.map((shape) => [shape.id, shape.image.hash]))
  const oldShapes = hasRig(document).shapes.filter((shape) => was.get(shape.id) === shape.image.hash).map((shape) => `${shape.partId}.${variantOf(shape)}`)
  return { before: await writeBefore(asset, document, earlier, folder), oldShapes }
}

/** Keep a replayed drawing on an unchanged pose; keep floor contact when rebuilding a changed, grounded cut. */
async function replayPlacements({ asset, document, plan, cuts }: RigMotionBuild) {
  const layer = hasRig(document)
  const body = bodyOnly(document)
  const byId = new Map(layer.shapes.map((shape) => [shape.id, variantOf(shape)]))
  const parentOf = new Map(layer.parts.map((part) => [part.id, part.parent]))
  const keptPlacements: Record<string, {
    part: string
    variant: string | undefined
    pos: [number, number]
    z: number
    anchor?: string
    offset?: [number, number]
    at?: [number, number]
  }[]> = {}
  const groundFrames: string[] = []
  const ground = layer.skeleton?.groundY
  for (const [i, { id }] of document.frames.entries()) {
    const places = layer.frames[id]
    if (!cuts.includes(id) || !places?.length || !layer.poses?.[id]) continue
    if (hashJson(layer.poses[id]) === hashJson(plan.rig.poses[i])) {
      keptPlacements[id] = places.map(({ partId, shapeId, x, y, z, offset }) => {
        const parent = parentOf.get(partId)
        return { part: partId, variant: byId.get(shapeId), pos: [x, y], z,
          ...(parent && offset ? { anchor: `${parent}.${partId}`, offset: [offset.x, offset.y] } : { at: [x, y] }) }
      })
      continue
    }
    if (plan.rig.ground === 'none' || plan.rig.cuts[i]?.air || ground === null || ground === undefined || ground < 0 || ground >= document.height) continue
    const image = await renderFrame(body, { blobs: asset.blobs }, id, BODY_KINDS)
    let bottom = image.height - 1
    while (bottom >= ground && !image.data.subarray(bottom * image.width * 4, (bottom + 1) * image.width * 4)
      .some((value, index) => index % 4 === 3 && value !== 0)) bottom--
    if (bottom === ground) groundFrames.push(id)
  }
  return { keptPlacements, groundFrames }
}

/** The rig layer without effect parts: what the body checks look at. */
function bodyOnly(document: PixelDocument, showRig = false): PixelDocument {
  const layer = hasRig(document)
  const fx = new Set(layer.parts.filter((part) => part.role === 'fx').map((part) => part.id))
  const visible = layer.visible || showRig
  const frames = Object.fromEntries(document.frames.map(({ id }) => [id, visible ? layer.frames[id]?.filter((p) => !fx.has(p.partId)) ?? [] : []]))
  return { ...document, layers: document.layers.map((item) => item === layer ? { ...layer, visible, frames } : item) }
}

async function writeDraftPlacements(body: PixelDocument, folder: string) {
  const layer = hasRig(body)
  const byId = new Map(layer.shapes.map((shape) => [shape.id, variantOf(shape)]))
  const placed = body.frames.map(({ id }) => (layer.frames[id] ?? []).map(({ partId, shapeId, x, y, z }) => ({
    part: partId, variant: byId.get(shapeId), pos: [x, y], z
  })))
  await writeJsonAtomic(join(folder, 'draft-placements.json'), placed)
}

/**
 * Recheck the exact body on screen, including shape or placement edits made after the build. For a replayed partrig
 * motion, the cuts drawn as in `confirmed` keep their existing artwork: their old faults stay warnings.
 */
export async function inspectRigMotion(input: RigMotionBuild, folder: string, options: PythonOptions, confirmed?: PixelDocument | null) {
  const { asset, document } = input
  const layer = hasRig(document)
  const body = bodyOnly(document)
  await writeMotionInputs(input, folder)
  await writeDraftPlacements(body, folder)
  const images = await Promise.all(document.frames.map(({ id }) => renderFrame(body, { blobs: asset.blobs }, id, BODY_KINDS)))
  const files = await Promise.all(images.map(async (image, i) => {
    const name = `draft-${i + 1}.png`
    await writeFile(join(folder, name), encodePng(image))
    return name
  }))
  const old = input.plan.rig.reconstructed && confirmed && findRigLayer(confirmed) ? bodyOnly(confirmed) : null
  const changed = old ? (await Promise.all(document.frames.map(async ({ id }, i) => {
    if (!old.frames.some((frame) => frame.id === id)) return id
    const before = await renderFrame(old, { blobs: asset.blobs }, id, BODY_KINDS)
    return Buffer.from(before.data).equals(Buffer.from(images[i].data)) ? null : id
  }))).filter((id): id is string => id !== null) : null
  const keep = characterKeepColors(await readCharacterSpec(asset))
  const before = old && confirmed ? await earlierArgs(asset, document, confirmed, folder) : {}
  const placedCuts = document.frames.filter(({ id }) => layer.cutCleanup?.[id] !== undefined).map(({ id }) => id)
  const report = await runRigPython(folder, 'inspect', sourceHash(input, keep), options, {
    keep, outline: outlineRule(asset.meta), frames: files, placedCuts, ...(changed ? { cuts: changed } : {}), ...before, ...checkArgs(input)
  })
  const pending = new Set(layer.needsRebuild)
  const dirty = document.frames.flatMap(({ id }, i) => pending.has(id) ? [{ frameId: id, text: `${i + 1}번 컷: 바뀐 관절이나 부위 배치로 다시 지어 주세요.` }] : [])
  const { failures, skipped } = await readRigMotionReport(report, input)
  return { failures: [...dirty, ...failures], skipped }
}

/** Inspect the drawn layer against the exact pose guide, including edits to the hidden rig. */
/** `undrawn`: the numbers of the cuts not drawn yet (W74f), left out of the check and of what is compared between cuts. */
export async function inspectDrawnCuts(input: RigMotionBuild, folder: string, options: PythonOptions, drawn: PixelDocument, undrawn: number[] = []) {
  const { asset, document } = input
  const body = bodyOnly(document, true)
  const guide = { ...body, layers: [hasRig(body)] }
  const paint = { ...drawn, layers: drawn.layers.filter((layer) => layer.kind === 'pixel' && layer.id === 'drawn') }
  const ctx = { blobs: asset.blobs }
  await writeMotionInputs(input, folder)
  await writeDraftPlacements(guide, folder)
  const frames = await Promise.all(document.frames.map(async ({ id }, i) => {
    const pose = `pose-${i + 1}.png`
    const cut = `drawn-${i + 1}.png`
    const [guideImage, drawnImage] = await Promise.all([renderFrame(guide, ctx, id, BODY_KINDS), renderFrame(paint, ctx, id, BODY_KINDS)])
    await Promise.all([
      writeFile(join(folder, pose), encodePng(guideImage)),
      writeFile(join(folder, cut), encodePng(drawnImage))
    ])
    return { pose, cut }
  }))
  const keep = characterKeepColors(await readCharacterSpec(asset))
  const report = await runRigPython(folder, 'inspect', hashJson({ pose: sourceHash(input, keep), drawn, undrawn }), options, {
    profile: 'generated', keep, undrawn: undrawn.map(String), outline: outlineRule(asset.meta), frames: frames.map(({ cut }) => cut),
    poseFrames: frames.map(({ pose }) => pose), ...checkArgs(input)
  })
  return readRigMotionReport(report, input, true)
}

export async function renderRigTurns(
  asset: AssetHandle, setup: PixelDocument, document: PixelDocument, layerId: string,
  options: PythonOptions, { bone, degrees, pose }: { bone: string; degrees: number[]; pose: RigPose | null }
): Promise<Uint8Array[]> {
  if (hasRig(document).id !== layerId) throw new Error('이 그림에 돌려 볼 리그 레이어가 없습니다')
  const folder = await mkdtemp(join(tmpdir(), 'aixel-rig-turn-'))
  try {
    await writeRigInputs(folder, await setupRigFiles(asset, setup, document, setup.palette))
    const result = await runRigPython(folder, 'turn', documentHash(document), options, {
      bone, degrees: degrees.map(String), pose: JSON.stringify(turnPoseJson(pose))
    })
    return await Promise.all(degrees.map((_, i) => result.read(`turn/${i}.png`)))
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

export function createRigBuilder(root: string, options: PythonOptions, aiDraft?: string): RigBuilder {
  return async ({ assetId, stageId, document, layerId, cuts, poses }) => {
    const { asset, stage } = await motionContext({ root, assetId, stageId })
    const settings = await readMotion(stage)
    const layer = hasRig(document)
    const base = settings.plan.rig
    if (layer.id !== layerId || !base) throw new Error('이 동작에 다시 지을 리그 자세 계획이 없습니다')
    if (base.cuts.length !== document.frames.length) throw new Error('동작 계획의 컷 수와 작업본의 컷 수가 다릅니다')
    const ref = await (aiDraft ? new StageStore<PixelDocument>(asset, aiDraft) : stage).readDraft()
    const setup = (await readPinned(asset, ref.origin?.inputs[0] ?? settings.source)).document
    const rig: RigMotionPlan = {
      ...base,
      poses: document.frames.map(({ id }, i) => poses[id] ?? layer.poses?.[id] ?? base.poses[i])
    }
    if (rig.poses.some((pose) => !pose)) throw new Error('컷을 지을 자세가 없습니다. 동작 계획을 확인해 주세요')
    const folder = await mkdtemp(join(tmpdir(), 'aixel-rig-build-'))
    try {
      const { built, failures } = await buildRigOutput({
        asset, setup, document, plan: { ...settings.plan, rig }, cuts,
        ...(settings.model ? { notices: MODEL_MOTION_NOTICES, skipCutCleanup: true } : {})
      }, folder, options, false, (await stage.latestVersion())?.document)
      return { plan: rig, built, failures: failures.map(({ text }) => text) }
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }
}
