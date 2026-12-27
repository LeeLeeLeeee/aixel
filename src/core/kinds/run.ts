import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { skipPatterns } from '../../shared/checkSettings'
import { effectAnchor, WEAPON_POSES, type HolderFacing, type HolderPicture, type KindFinish, type WeaponPose } from '../../shared/kinds'
import { directionPartsStage, type Direction } from '../../shared/rig'
import type { CellPoint, Proposal, StageCheck } from '../../shared/stages'
import { openAsset, type AssetHandle } from '../asset'
import { checkTrial, readCheckSettings } from '../checkSettings'
import { bundleDirections } from '../exportBundle'
import { sentMotions } from '../stages/motions'
import { poseHandFields } from '../stages/poseHands'
import { drawnVersion } from '../stages/drawnCuts'
import { exportRigFields, type RigFields } from '../exportRig'
import { heldArmOf } from '../stages/heldArm'
import { readJson, writeJsonAtomic } from '../fsx'
import type { PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame, rigDrawOrder } from '../methods/pixel/render'
import { opaqueBox } from '../../shared/mannequinHandles'
import { decodePng, encodePng } from '../png'
import { documentHash, StageStore } from '../stage'
import { exportStageOf, readKindRequest, type KindArtifacts } from '../stages/kinds'
import { graphLock, readPinned, saveStageArtifacts, type SkippedCheck } from '../stages/state'
import type { PixelStageOptions, PixelStageResult, PreparedStageRun } from '../stages/runs'
import { drawnOutlineRule } from '../stages/kindPixelization'
import { checkEffect } from './effectChecks'
import { rotateItemPoses } from './rotateItem'
import type { KindPyMode, KindPyRequest, KindPyResult, KindPySpec } from './folder'
import { pythonToolsError } from '../pythonTools'

const run = promisify(execFile)
const xy = ({ x, y }: CellPoint): [number, number] => [x, y]
const point = ([x, y]: [number, number]): CellPoint => ({ x, y })

export async function readKindChecks(path: string): Promise<{ checks: StageCheck[]; skipped: SkippedCheck[] }> {
  const report = await readJson(path) as StageCheck[] | { checks: StageCheck[]; skipped: SkippedCheck[] }
  if (Array.isArray(report)) return { checks: report, skipped: [] }
  if (!Array.isArray(report?.checks) || !Array.isArray(report.skipped)) throw new Error('마무리 도구의 검사 결과를 읽을 수 없습니다.')
  return report
}

export async function runKindPython(
  root: string, request: KindPyRequest, pictures: Record<string, Uint8Array>,
  options: PixelStageOptions & { resourceRoot: string }
) {
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(resolve(root), 'kind-'))
  const pngPath = /^(?:(?:sources|frames|review)\/)?[\w-]+\.png$/
  try {
    for (const [name, image] of Object.entries(pictures)) {
      if (!pngPath.test(name)) throw new Error('마무리 도구의 입력 PNG 이름이 올바르지 않습니다.')
      await mkdir(join(dir, name, '..'), { recursive: true })
      await writeFile(join(dir, name), image)
    }
    await writeJsonAtomic(join(dir, 'in.json'), request)
    options.progress?.('마무리 도구를 실행합니다', 0, 1)
    await run(options.pythonPath ?? 'python3', ['-B', resolve(options.resourceRoot, 'python/kinds.py'), dir], { cwd: dir, signal: options.signal })
      .catch((error: unknown) => { throw pythonToolsError(error) ?? error })
    const out = join(dir, 'out')
    const result = await readJson(join(out, 'result.json')) as KindPyResult
    if (result.mode !== request.mode || result.sourceHash !== request.sourceHash || !Array.isArray(result.review)) {
      throw new Error('마무리 결과의 실행 종류나 입력 해시가 요청과 다릅니다.')
    }
    if (result.failure) throw new Error(`${result.failure.result} ${result.failure.reason} ${result.failure.next}`)
    const report = await readKindChecks(join(out, 'checks.json'))
    const proposals = request.mode === 'poses-outline' ? await readJson(join(out, 'proposals.json')) as Proposal[] : []
    if (!Array.isArray(proposals)) throw new Error('마무리 도구의 검사 결과를 읽을 수 없습니다.')
    const outputs = new Map<string, Buffer>()
    const names = result.review.map(({ file }) => file)
    for (const name of names) {
      if (!/^(frames|review)\/[-\w]+\.png$/.test(name)) throw new Error('마무리 도구의 결과 PNG 이름이 올바르지 않습니다.')
      const path = join(out, name)
      if (!(await lstat(path)).isFile()) throw new Error(`마무리 도구의 결과 PNG가 파일이 아닙니다. ${name}`)
      outputs.set(name, await readFile(path))
    }
    options.progress?.('마무리 결과를 읽었습니다', 1, 1)
    return { result, ...report, proposals, pictures: outputs }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function framePng(asset: AssetHandle, doc: PixelDocument, frameId = doc.frames[0].id, effects = false): Promise<Buffer> {
  return encodePng(await renderFrame(doc, { blobs: asset.blobs }, frameId, effects ? PREVIEW_KINDS : BODY_KINDS, true))
}

/** Count only visible head cells. An arm or the original weapon can cover the head. */
async function visibleHead(asset: AssetHandle, doc: PixelDocument, id: string): Promise<number[] | undefined> {
  const rig = doc.layers.find(layer => layer.kind === 'rig-part' && layer.visible)
  if (rig?.kind !== 'rig-part' || !rig.parts.some(part => part.id === 'head')) return
  const cells = new Set<number>()
  for (const placed of rigDrawOrder(rig.parts.map(part => part.id), rig.frames[id] ?? [])) {
    if (!cells.size && placed.partId !== 'head') continue
    const shape = rig.shapes.find(s => s.id === placed.shapeId)
    if (!shape) continue
    const { width, data } = decodePng(await asset.blobs.get(shape.image))
    for (let i = 0; i < data.length / 4; i++) {
      if (!data[i * 4 + 3]) continue
      const x = placed.x + i % width, y = placed.y + Math.floor(i / width)
      if (x < 0 || x >= doc.width || y < 0 || y >= doc.height) continue
      const at = y * doc.width + x
      if (placed.partId === 'head') cells.add(at)
      else cells.delete(at)
    }
  }
  return [...cells]
}

function handPicture(doc: PixelDocument, bytes: Buffer, hand: RigFields['hand'], index: number): HolderPicture {
  const legacy = hand?.frames[index]
  const left = hand?.hands?.left?.[index]
  const right = hand?.hands?.right?.[index]
  return {
    preview: `data:image/png;base64,${bytes.toString('base64')}`,
    width: doc.width, height: doc.height,
    foot: (opaqueBox(decodePng(bytes))?.bottom ?? doc.height - 1) + 1,
    ...(legacy && { hand: { at: point(legacy.at), pose: legacy.pose, layer: legacy.layer } }),
    ...(hand?.sideUnknown?.[index] && { sideUnknown: true }),
    hands: {
      ...(left && { left: { at: point(left.at), pose: left.pose, layer: left.layer } }),
      ...(right && { right: { at: point(right.at), pose: right.pose, layer: right.layer } })
    }
  }
}

/** An empty name requests the pose chooser's confirmed motion cuts. */
export async function holderMotion(asset: AssetHandle, name: string): Promise<HolderPicture[]> {
  const settings = (await readKindRequest(asset))?.settings
  if (settings?.kind !== 'item' || !settings.item.madeFor) throw new Error('들 캐릭터를 골라 주세요.')
  const holder = await openAsset(asset.lib, settings.item.madeFor)
  const motions = (await sentMotions(holder)).filter(m => m.latest && (!name || m.settings.request.name === name))
  if (name && !motions.length) throw new Error('확정한 동작 그림이 없습니다.')
  const cuts: HolderPicture[] = []
  for (const motion of motions) {
    if (!motion.latest) continue
    cuts.push(...await motionCuts(holder, motion, motion.latest))
  }
  return cuts
}

type HolderMotion = Awaited<ReturnType<typeof sentMotions>>[number]

async function motionCuts(holder: AssetHandle, motion: HolderMotion, latest: NonNullable<HolderMotion['latest']>): Promise<HolderPicture[]> {
  const { document } = latest
  const ids = document.frames.map(frame => frame.id)
  const held = holder.meta.heldArm
  const { hand } = motion.settings.aiPlan?.pose
    ? await poseHandFields(holder, motion.stage, motion.settings, latest, held)
    : await exportRigFields(document, ids, holder.blobs, held, drawnVersion(motion.settings, document))
  return Promise.all(ids.map(async (id, index) => ({
    ...handPicture(document, await framePng(holder, document, id), hand, index),
    head: await visibleHead(holder, document, id), motion: motion.settings.request.name, cut: index + 1
  })))
}

/** The item's holder (들 캐릭터): its name and, when its export stage has a version, that picture and its drawn height. */
export async function holderPicture(asset: AssetHandle, madeFor: string, includeHand = false): Promise<{
  name: string; png: Buffer | null; height: number | null;
  motions?: string[]; base?: HolderPicture; facings?: Partial<Record<HolderFacing, HolderPicture>>
}> {
  const holder = await openAsset(asset.lib, madeFor)
  const stage = new StageStore<PixelDocument>(holder, await exportStageOf(holder))
  const latest = await stage.latestVersion()
  if (!latest) return { name: holder.meta.name, png: null, height: null }
  const { document } = latest
  const png = await framePng(holder, document)
  const { data, width } = decodePng(png)
  const rows = new Set<number>()
  for (let i = 3; i < data.length; i += 4) if (data[i]) rows.add(Math.floor(i / 4 / width))
  const info = { name: holder.meta.name, png, height: rows.size ? Math.max(...rows) - Math.min(...rows) + 1 : null }
  if (!includeHand) return info

  const picture = async (doc: PixelDocument, frameId: string, bytes: Buffer): Promise<HolderPicture> => {
    const rig = doc.layers.find(layer => layer.kind === 'rig-part')
    const held = rig ? holder.meta.heldArm ?? (await heldArmOf(holder, rig))?.arm : undefined
    const { hand } = await exportRigFields(doc, [frameId], holder.blobs, held)
    return { ...handPicture(doc, bytes, hand, 0), head: await visibleHead(holder, doc, frameId) }
  }
  const base = await picture(document, document.frames[0].id, png)
  const facings: Partial<Record<HolderFacing, HolderPicture>> = {}
  const directions = await bundleDirections(holder, latest)
  const set = directions?.document.directions
  if (directions && set) {
    const front: Direction[] = ['s', 'se', 'sw']
    const back: Direction[] = ['n', 'ne', 'nw']
    for (const [facing, choices] of [['front', front], ['back', back]] as const) {
      if (choices.includes(set.base)) {
        facings[facing] = base
        continue
      }
      const direction = choices.find(dir => set.drawn[dir])
      if (!direction) continue
      const parts = await new StageStore<PixelDocument>(holder, directionPartsStage(direction)).latestVersion()
      const matching = parts?.inputs.some(input => input.stageId === directions.stageId && input.hash === directions.documentHash) ? parts : null
      const doc = matching?.document ?? directions.document
      const frameId = matching ? doc.frames[0].id : set.drawn[direction]!
      facings[facing] = await picture(doc, frameId, await framePng(holder, doc, frameId))
    }
  }
  return { ...info, base, facings, motions: Object.keys(holder.meta.motions) }
}

export async function prepareKindPython(prepared: PreparedStageRun, document: PixelDocument, mode: KindPyMode): Promise<{
  request: KindPyRequest; pictures: Record<string, Uint8Array>; poseIds: Map<string, string>
}> {
  const { asset, ctx } = prepared
  const kindRequest = await readKindRequest(asset)
  const settings = kindRequest?.settings
  if (!settings || settings.kind === 'effect') throw new Error('아이템이나 소품의 제작 설정을 읽을 수 없습니다.')
  const criteria: KindPySpec['criteria'] = { palette: { colors: document.palette }, outline: await drawnOutlineRule(asset) }
  const args: KindPyRequest['args'] = {}
  const pictures: Record<string, Uint8Array> = {}
  const poseIds = new Map<string, string>()
  const skip = skipPatterns(ctx.id, await readCheckSettings(asset), checkTrial())
  const finish = document.finish
  let spec: KindPySpec
  if (settings.kind === 'prop') {
    const { footprint, ...prop } = settings.prop
    spec = { kind: 'prop', char: 'prop', prop: { ...prop, footprint: [footprint.cols, footprint.rows], exitFrame: prop.exitFrame || undefined, light: prop.light ?? undefined }, criteria, ...(kindRequest?.copiedFrom && { fit: 'object' }) }
    if (finish?.kind === 'prop') Object.assign(args, {
      anchor: xy(finish.anchor), collision: finish.collision,
      light: finish.light ? { ...finish.light, at: xy(finish.light.at) } : null
    })
  } else {
    const { size, held, madeFor } = settings.item
    spec = { kind: 'item', char: 'item', item: { size, held }, criteria }
    if (mode === 'item') {
      args.grip = finish?.kind === 'item' && finish.grip ? xy(finish.grip) : null
      if (madeFor) args.madeFor = true
    } else {
      const input = prepared.inputs.find(({ stageId }) => stageId === '05-item')
      if (!input) throw new Error('마무리를 먼저 확정해 주세요.')
      const icon: PixelDocument = (await readPinned(asset, input)).document
      if (icon.finish?.kind !== 'item' || !icon.finish.grip) throw new Error('마무리의 잡는 점을 먼저 확정해 주세요.')
      args.iconGrip = xy(icon.finish.grip)
      pictures['icon.png'] = await framePng(asset, icon)
      if (finish?.kind !== 'poses') throw new Error('네 자세를 작업본에 먼저 넣어 주세요.')
      for (const pose of WEAPON_POSES) {
        const { frameId } = finish.poses[pose]
        if ([...poseIds.values()].includes(frameId) || !document.frames.some(({ id }) => id === frameId)) throw new Error('네 자세에 서로 다른 컷을 연결해 주세요.')
        poseIds.set(pose, frameId)
        pictures[`frames/${pose}.png`] = await framePng(asset, document, frameId)
      }
      args.points = Object.fromEntries(WEAPON_POSES.flatMap((pose) => {
        const { grip, tip } = finish.poses[pose]
        return grip && tip ? [[pose, { grip: xy(grip), tip: xy(tip) }]] : []
      })) as KindPyRequest['args']['points']
    }
    if (madeFor && (mode === 'poses-check' || (mode === 'item' && !skip.includes('weaponScale')))) {
      const holder = await holderPicture(asset, madeFor)
      if (holder.png) {
        if (holder.height) args.characterHeight = holder.height
        pictures['character.png'] = holder.png
      }
    }
  }
  if (mode === 'item' || mode === 'prop') pictures['picture.png'] = await framePng(asset, document)
  return { request: { mode, sourceHash: documentHash(document), spec, skip, args }, pictures, poseIds }
}

export async function runKindFinishing(prepared: PreparedStageRun, dir: string, options: PixelStageOptions, persist = true, guard?: () => void): Promise<PixelStageResult> {
  const { ctx, task, asset } = prepared
  const source = prepared.baseDocument
  if (!source) throw new Error('마무리할 그림을 먼저 넣어 주세요.')
  const check = task.kind === 'check'
  const rotated = ctx.id === '06-poses' && prepared.worker.type === 'app' && !check && prepared.aiDraft?.from === 'document'
    ? await rotateItemPoses(asset, decodePng(await framePng(asset, source)), source.finish?.kind === 'item' ? source.finish.grip : null,
      structuredClone(prepared.aiDraft.document))
    : null
  const base = rotated?.document ?? source
  let document: PixelDocument = base
  let checks: StageCheck[]
  const skipped: SkippedCheck[] = []
  let proposals: Proposal[] = []
  let kind: KindArtifacts | undefined
  if (ctx.id === '05-effect') {
    const request = await readKindRequest(asset)
    if (request?.settings.kind !== 'effect') throw new Error('이펙트의 제작 설정을 읽을 수 없습니다.')
    const finish: Extract<KindFinish, { kind: 'effect' }> = base.finish?.kind === 'effect' ? base.finish : {
      kind: 'effect', anchor: effectAnchor(base.width, base.height, request.settings.effect.placement, asset.meta.viewpoint), loop: request.settings.effect.loop
    }
    if (!check) document = { ...base, finish }
    const checksOff = await readCheckSettings(asset)
    checks = await checkEffect(document, { blobs: asset.blobs, checksOff }, finish, skipped)
  } else {
    const mode = ctx.id === '05-item' ? 'item' : ctx.id === '05-prop' ? 'prop' : 'poses-check'
    const input = await prepareKindPython(prepared, base, mode)
    const output = await runKindPython(dir, input.request, input.pictures, {
      ...options, resourceRoot: prepared.resourceRoot, pythonPath: options.pythonPath ?? prepared.pythonPath
    })
    checks = output.checks.map((row) => ({ ...row, frameId: input.poseIds.get(row.frameId ?? '') ?? (mode === 'poses-check' ? null : base.frames[0].id) }))
    skipped.push(...output.skipped)
    if (mode === 'poses-check' && input.request.spec.criteria.outline === 'darkest') {
      const outline = await runKindPython(dir, { ...input.request, mode: 'poses-outline' }, input.pictures, {
        ...options, resourceRoot: prepared.resourceRoot, pythonPath: options.pythonPath ?? prepared.pythonPath
      })
      for (const proposal of outline.proposals) {
        const frameId = input.poseIds.get(proposal.frameId)
        const layer = base.layers.find(({ kind, visible }) => kind === 'pixel' && visible)
        if (!frameId || layer?.kind !== 'pixel' || base.layers.filter(({ kind, visible }) => kind === 'pixel' && visible).length !== 1) continue
        proposals.push({ ...proposal, frameId, layerId: layer.id })
      }
      checks.push(...outline.checks.map((row) => ({ ...row, frameId: input.poseIds.get(row.frameId ?? '') ?? null,
        proposalId: proposals.some(({ id }) => id === row.proposalId) ? row.proposalId : null })))
      skipped.push(...outline.skipped)
      for (const [name, bytes] of outline.pictures) output.pictures.set(name, bytes)
      output.result.review.push(...outline.result.review)
    }
    const { item, prop, suggestedCollision, review } = output.result
    if (!check && mode === 'item' && item) {
      const previous = base.finish?.kind === 'item' ? base.finish : undefined
      document = { ...base, finish: { ...previous, kind: 'item', grip: item.grip && point(item.grip) } }
    }
    if (!check && mode === 'prop' && prop) document = { ...base, finish: { kind: 'prop', anchor: point(prop.anchor), collision: prop.collision,
      light: prop.light ? { ...prop.light, at: point(prop.light.at) } : null } }
    kind = { suggestedCollision: suggestedCollision ?? null, review: [] }
    for (const { file, label } of review) {
      const bytes = output.pictures.get(file)
      if (bytes) kind.review.push({ label, blob: await asset.blobs.put(bytes, 'png') })
    }
  }
  if (rotated) checks.push(...rotated.checks)
  if (check && persist) await graphLock(asset, async () => {
    guard?.()
    options.signal?.throwIfAborted()
    await saveStageArtifacts(ctx, document, { checks, proposals, kind, skipped })
  })
  return { document, checks, proposals, kind, skipped }
}

export function posesForFrames(document: PixelDocument, frames?: string[]): WeaponPose[] {
  const finish = document.finish
  if (finish?.kind !== 'poses') return []
  return WEAPON_POSES.filter((pose) => !frames || frames.includes(finish.poses[pose].frameId))
}
