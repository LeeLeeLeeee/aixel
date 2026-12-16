import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { checkBlocks, type BlockAnswer, type BlockDirection, type BlockItem, type BlockPaint, type BlockRequests,
  type BlockSheet, type BlockTarget, type BlockView } from '../../shared/blocks'
import { assetBodyPlan, bodyPlanFor } from '../../shared/bodyPlan'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { DIRECTIONS, DIRECTIONS_STAGE, DIRECTION_SETS, directionPartsStage, type Direction } from '../../shared/rig'
import type { RunActResult, RunStartRequest, RunView } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { parsePixelDocument, type PixelDocument } from '../methods/pixel/document'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { refuseHeld } from '../migrationHold'
import { blankImage, encodePng, pixelAt, setPixel, type Rgba } from '../png'
import { StageStore, type InputRef } from '../stage'
import { withStageLocks } from '../stageLock'
import { stageAsset, stageContextOf } from './character'
import { directionPartsInputs, drawnPicture } from './directionParts'
import { body, pixelDocument, pngUrl } from './pictures'
import { stageGraph } from './kinds'
import { graphLock, inputDraft, readPinned, saveStageArtifacts, versionRef } from './state'
import { askPoseRecut, clearBlockRecut, partsBaseline, poseContext, poseStages, replaceBlockPose, snapshot } from './poseTaskWork'
import { calculatePoseJoints, calculatePoseParts } from './taskPose'
import { rigLayer, type RigCalculationOptions } from './rigStages'
import { readPoseDraft } from './taskInputs'
import { addBlockSlots, applyPivots, blockCut, jobFile, transferBrush, type BlockJob, type BlockPose, type BlockResult } from './blockJob'

interface Runs {
  start(request: RunStartRequest): Promise<RunActResult>
  assetRuns(root: string, assetId: string): Promise<RunView[]>
}
interface Saved {
  paint: BlockPaint
  touched: boolean
  baseHash?: string
  hashes?: Record<string, string>
  previous?: BlockAnswer
}
interface Book {
  items: BlockItem[]
  sheets: Record<string, Saved>
  pending?: { runId: string; hash: string; job: string; recut?: string }
}
const stale = '그림이나 덩어리가 바뀌었습니다. 다시 열어 주세요.'
const invalid = '덩어리 이름과 연결, 도형과 칠한 위치를 확인해 주세요.'
const store = (asset: AssetHandle, id: string) => new StageStore<PixelDocument>(asset, id)
const key = (d: Pick<BlockDirection, 'direction' | 'source' | 'frameId'>) => hashJson([d.direction, d.source, d.frameId])
const hashes = (d: BlockDirection) => Object.fromEntries(d.sheet.items.map(i =>
  [i.id, hashJson([i, d.ink.filter(c => d.check.owners[c] === i.id)])]))

export function initialItems(asset: AssetHandle): BlockItem[] {
  const plan = assetBodyPlan(asset.meta)
  if (plan && asset.meta.partRig !== 'biped') {
    const { slots, parts } = bodyPlanFor(plan)
    return parts.filter(p => !slots[p.id] || slots[p.id] === p.id).map(p => ({ id: p.id, name: p.label, parent: null }))
  }
  return Object.entries({ head: '머리', torso: '몸통', arm_r: '오른팔', arm_l: '왼팔', leg_r: '오른다리', leg_l: '왼다리' })
    .map(([id, name]) => ({ id, name, parent: null }))
}

export function validateSheet(sheet: BlockSheet, d: BlockDirection, required: BlockItem[]) {
  const { items, paint } = sheet
  const byId = new Map(items.map(i => [i.id, i]))
  if (items.length !== byId.size || required.some(i => !byId.has(i.id))) throw new Error(invalid)
  for (const item of items) {
    if (!/^[a-zA-Z0-9_-]+$/.test(item.id) || Object.hasOwn(Object.prototype, item.id) || !item.name.trim() ||
      (required.some(i => i.id === item.id) !== (item.parent === null))) throw new Error(invalid)
    const path = new Set<string>()
    let next: BlockItem | undefined = item
    while (next) {
      if (path.has(next.id)) throw new Error(invalid)
      path.add(next.id)
      if (next.parent === null) break
      next = byId.get(next.parent)
      if (!next) throw new Error(invalid)
    }
  }
  const ink = new Set(d.ink)
  for (const [c, id] of Object.entries(paint.brush)) {
    if (!ink.has(Number(c)) || String(Number(c)) !== c || (id !== null && !byId.has(id))) throw new Error(invalid)
  }
  const shapes = new Set<string>()
  for (const s of paint.shapes) {
    if (!s.id || shapes.has(s.id) || !byId.has(s.blockId) || !['circle','rect','capsule'].includes(s.kind) ||
      ![s.width,s.height,s.angle,s.center.x,s.center.y].every(Number.isFinite) || s.width <= 0 || s.height <= 0 ||
      (s.kind === 'circle' && s.width !== s.height)) throw new Error(invalid)
    shapes.add(s.id)
  }
}

export function mirrorSheet(sheet: BlockSheet, width: number): BlockSheet {
  const swap = (id: string) => {
    const other = id.replace(/_([lr])(?=_|$)/, (_, side) => side === 'l' ? '_r' : '_l')
    return sheet.items.some(i => i.id === other) ? other : id
  }
  const flip = (c: number) => c + width - 1 - 2 * (c % width)
  return { items: sheet.items, paint: {
    brush: Object.fromEntries(Object.entries(sheet.paint.brush).map(([c,id]) => [flip(Number(c)), id && swap(id)])),
    shapes: sheet.paint.shapes.map(s => ({ ...s, blockId: swap(s.blockId), angle: -s.angle, center: { ...s.center, x: width - 1 - s.center.x } }))
  } }
}

async function load(asset: AssetHandle) {
  const s = await snapshot(asset)
  if (!s.touchRef) throw new Error('픽셀 손질을 먼저 확정해 주세요.')
  const touch = s.touchRef
  const doc = (await readPinned(asset, touch)).document
  const file = join(asset.dir, 'blocks', 'v1', touch.version + '-' + touch.hash, 'book.json')
  const book: Book = await exists(file) ? await readJson(file) as Book : { items: initialItems(asset), sheets: {} }
  const dirs = await store(asset, DIRECTIONS_STAGE).latestVersion()
  const set = dirs?.document.directions
  const base = set?.base ?? doc.directions?.base ?? (asset.meta.directionSet ? DIRECTION_SETS[asset.meta.directionSet].bases[0] : 'e')
  const directions: BlockDirection[] = []
  function add(direction: Direction, source: InputRef, frameId: string, picture: Rgba, mirror?: BlockDirection) {
    const { width, height } = picture
    const ink = Array.from({ length: width * height }, (_, c) => c).filter(c => picture.data[c * 4 + 3])
    const saved = book.sheets[key({ direction, source, frameId })]
    const sheet = mirror ? mirrorSheet(mirror.sheet, width) : { items: book.items, paint: saved?.paint ?? { brush: {}, shapes: [] } }
    const check = checkBlocks(sheet, width, height, ink)
    const d: BlockDirection = { direction, source, frameId, width, height, ink, sheet, check, pictureUrl: pngUrl(encodePng(picture)),
      touched: mirror?.touched ?? saved?.touched ?? false, changedIds: [], mirrorOf: mirror?.direction,
      state: mirror ? 'mirror' : direction === base ? 'base' : !saved ? 'waiting' :
        saved.baseHash !== hashJson(hashes(directions[0])) ? 'stale' : saved.touched ? 'edited' : 'transferred' }
    d.changedIds = Object.entries(hashes(d)).filter(([id,h]) => saved?.hashes?.[id] !== h).map(([id]) => id)
    directions.push(d)
  }
  add(base, touch, doc.frames[0].id, await body(asset, doc))
  const other = []
  for (const direction of DIRECTIONS) {
    const frame = set?.drawn[direction]
    if (!dirs || !frame || direction === base) continue
    add(direction, versionRef(asset, dirs), frame, await drawnPicture(asset, dirs.document, direction))
    const id = directionPartsStage(direction)
    other.push([await readPoseDraft(asset, id), await store(asset, id).latestVersion()])
  }
  for (const direction of DIRECTIONS) {
    const src = directions.find(d => d.direction === set?.flip[direction])
    if (!src) continue
    const pic = blankImage(src.width, src.height)
    const original = src.direction === base ? await body(asset, doc) : await drawnPicture(asset, dirs!.document, src.direction)
    for (const c of src.ink) {
      const x = c % pic.width, y = Math.floor(c / pic.width)
      setPixel(pic, pic.width - x - 1, y, pixelAt(original,x,y))
    }
    add(direction, src.source, src.frameId, pic, src)
  }
  const hash = hashJson([s.sourceHash, other, dirs && versionRef(asset, dirs), book.items, book.sheets])
  const view: BlockView = { hash, base, touch, directions, runId: book.pending?.runId ?? null, candidate: null,
    accepted: !!book.sheets[key(directions[0])]?.previous }
  return { s, doc, file, book, view }
}
type Loaded = Awaited<ReturnType<typeof load>>

async function buildPose(asset: AssetHandle, state: Loaded, d: BlockDirection, options: Partial<RigCalculationOptions>) {
  const { doc, s, view } = state
  const model = s.used?.hash === view.touch.hash && (s.model ?? s.modelVersion)?.document ||
    await inputDraft(await poseContext(asset, MANNEQUIN_STAGE), [view.touch])
  let touch = doc
  if (d.direction !== view.base) {
    if (!s.modelVersion) throw new Error('기준 방향의 자세를 먼저 확정해 주세요.')
    const { picture, palette, fit } = await directionPartsInputs(asset, [d.source, versionRef(asset, s.modelVersion)], d.direction)
    mannequinLayer(model)!.layer.mannequin = fit
    touch = pixelDocument(d.width, d.height, palette, await asset.blobs.put(encodePng(picture), 'png'))
  }
  const previous = state.book.sheets[key(d)]?.previous
  const old = previous && d.direction === view.base && (s.joints ?? s.jointVersion)?.document
  const joints = old || (await calculatePoseJoints({ asset, touch, model }, options)).document
  const skeleton = rigLayer(joints)!.skeleton!
  if (!old && previous) {
    for (const joint of previous.joints) {
      const bone = skeleton.bones.find(b => b.id === joint.boneId)
      if (bone && !d.changedIds.includes(joint.blockId)) bone.pivot = joint.point
    }
  }
  if (old && previous && skeleton.slots) {
    const required = new Set(initialItems(asset).map(i => i.id))
    const extras = new Set(previous.parts.filter(p => p.blockId === p.slotId && !required.has(p.blockId)).map(p => p.slotId))
    skeleton.slots = skeleton.slots.filter(slot => !extras.has(slot.id))
  }
  addBlockSlots(skeleton, d.sheet.items)
  return { touch, model: parsePixelDocument(model), joints: parsePixelDocument(joints) }
}

async function receive(asset: AssetHandle, state: Loaded, d: BlockDirection, pose: BlockPose, answer: BlockAnswer,
  req: BlockRequests['accept'], options: Partial<RigCalculationOptions>) {
  const { s, view } = state
  const base = d.direction === view.base
  const id = directionPartsStage(d.direction)
  const draft = base ? s.parts : await readPoseDraft(asset, id)
  const version = base ? s.partVersion : await store(asset, id).latestVersion()
  if (draft?.origin?.pending) throw new Error('먼저 이전 실행 결과를 처리해 주세요.')
  const old = (draft ?? version)?.document
  const prior = old && { document: old, baseline: await partsBaseline(asset, draft, version) }
  applyPivots(pose, answer)
  const keepSlots = answer.parts.filter(p => !d.changedIds.includes(p.blockId)).map(p => p.slotId)
  const cut = await calculatePoseParts({ asset, ...pose, prior, keepSlots, blockCut: blockCut(d, answer), guideRecut: true }, options, req.decision)
  if (cut.kind === 'choice' || cut.kind === 'conflict') {
    await askPoseRecut(asset, s, cut)
    return false
  }
  if (cut.kind === 'cancelled') {
    await clearBlockRecut(asset, s)
    return false
  }
  if (cut.kind !== 'ready') throw new Error(cut.kind === 'failed' ? cut.error : '덩어리 안에서 부위를 자를 수 없습니다.')
  if (base) await replaceBlockPose(asset, s, pose.model, pose.joints, cut, req.runId, pose.touch, options)
  else {
    const def = (await stageGraph(asset)).stages.find(stage => stage.id === id)
    if (!def || !s.modelVersion) throw new Error('방향 그림과 기준 자세를 먼저 확정해 주세요.')
    const { document, checks, proposals, skipped } = cut.result
    await saveStageArtifacts(stageContextOf(asset, def)!, document, { checks, proposals, skipped })
    await store(asset, id).replaceDraftInLock(document, 'tool:stage',
      { inputs: [d.source, versionRef(asset, s.modelVersion)], startedFrom: d.source, runId: req.runId }, draft)
    await clearBlockRecut(asset, s)
  }
  return true
}

async function rollbackOnFailure(asset: AssetHandle, ids: readonly string[], work: () => Promise<void>) {
  const paths = [...ids.map(id => join(store(asset,id).dir, 'draft.json')), join(asset.dir,'.pose-choices.json')]
  const before = await Promise.all(paths.map(async p => await exists(p) ? readJson(p) : null))
  try { await work() }
  catch (error) {
    await Promise.all(paths.map((p,i) => before[i] === null ? rm(p,{ force: true }) : writeJsonAtomic(p,before[i])))
    throw error
  }
}

export async function blocks(runs: Runs, options: Partial<RigCalculationOptions>, target: BlockTarget,
  method: keyof BlockRequests, req?: BlockRequests[keyof BlockRequests]): Promise<BlockView> {
  const initial = await stageAsset(target)
  return graphLock(initial, () => withStageLocks(initial.dir, async () => {
    const asset = await stageAsset(target)
    const state = await load(asset)
    const { file, book, view, s } = state
    const save = async () => {
      await writeJsonAtomic(file, book)
      return (await load(asset)).view
    }
    const base = view.directions[0]
    if (req && req.hash !== view.hash) throw new Error(stale)
    if (method !== 'open') await refuseHeld(asset.dir, 'edit')
    if (book.pending) {
      const { runId, hash, job } = book.pending
      const run = (await runs.assetRuns(target.root, target.assetId)).find(r => r.runId === runId)
      if (run && ['queued','running'].includes(run.state)) {
        if (method === 'open') return view
        throw new Error('덩어리 실행을 마치거나 중단한 뒤 고쳐 주세요.')
      }
      if (method === 'discard' && req && 'runId' in req && req.runId === runId) {
        if (book.pending.recut && book.pending.recut === s.choices.recut?.ask.sourceHash) await clearBlockRecut(asset, s)
        delete book.pending
        return save()
      }
      if (run?.state === 'done' && hash === view.hash) {
        const result = await readJson(jobFile(asset,runId)) as BlockResult
        const input = await readJson(jobFile(asset,job)) as BlockJob
        if (hashJson(input) !== job || input.hash !== hash) throw new Error(stale)
        const { candidate, transfers, answer } = result
        if (candidate && method === 'open') return { ...view, candidate }
        if (!candidate) await refuseHeld(asset.dir, 'edit')
        const d = input.target
        const apply = async () => {
          if (candidate) {
            if (method !== 'accept' || !req || !('candidateHash' in req) || req.runId !== runId ||
              req.candidateHash !== candidate.hash || candidate.hash !== hashJson([job, answer, transfers, { ...candidate, hash: '' }])) throw new Error(stale)
            if (candidate.outside.length || candidate.problems.length || candidate.emptyParts.length) throw new Error('받기 전에 덩어리 문제를 고쳐 주세요.')
            if (!await receive(asset, state, d, input.pose!, answer!, req, options)) {
              const recut = (await snapshot(asset)).choices.recut?.ask.sourceHash
              book.pending = { runId, hash, job, recut }
              await writeJsonAtomic(file, book)
              return
            }
            book.sheets[key(d)] = { ...book.sheets[key(d)], hashes: hashes(d), previous: answer }
          }
          transfers.forEach((a,i) => {
            const dest = input.transfers[i]
            book.sheets[key(dest)] = { paint: { brush: transferBrush(dest,a), shapes: [] }, baseHash: hashJson(hashes(base)), touched: false }
          })
          delete book.pending
          await writeJsonAtomic(file,book)
        }
        await rollbackOnFailure(asset, d.direction === view.base ? poseStages : [directionPartsStage(d.direction)], apply)
        return book.pending ? { ...view,candidate } : (await load(asset)).view
      }
      delete book.pending
    }
    if (method === 'open') return { ...view, runId: null }
    if (!req || !('direction' in req)) throw new Error(stale)
    const selected = view.directions.find(d => d.direction === req.direction)
    if (!selected) throw new Error(stale)
    const d = view.directions.find(x => x.direction === selected.mirrorOf) ?? selected
    if (method === 'save' && 'sheet' in req) {
      validateSheet(req.sheet, selected, initialItems(asset))
      const sheet = selected === d ? req.sheet : mirrorSheet(req.sheet,d.width)
      if (d !== base && hashJson(sheet.items) !== hashJson(book.items)) throw new Error('기준 방향에서 목록을 고쳐 주세요.')
      book.items = sheet.items
      const ids = new Set(sheet.items.map(i => i.id))
      for (const entry of Object.values(book.sheets)) {
        entry.paint.shapes = entry.paint.shapes.filter(shape => ids.has(shape.blockId))
        for (const [c,id] of Object.entries(entry.paint.brush)) if (id && !ids.has(id)) entry.paint.brush[Number(c)] = null
      }
      book.sheets[key(d)] = { ...book.sheets[key(d)], paint: sheet.paint, touched: true, baseHash: hashJson(hashes(base)) }
      return save()
    }
    if (!('choice' in req) || !['request','transfer'].includes(method)) throw new Error(stale)
    if ([s.model,s.joints,s.parts].some(a => a?.origin?.pending)) throw new Error('먼저 이전 자세 후보를 처리해 주세요.')
    if (selected !== d) throw new Error('뒤집기 원본 방향을 골라 주세요.')
    const transfer = method === 'transfer'
    if (transfer && (base === d || (d.touched && !('overwrite' in req && req.overwrite === true)))) throw new Error('직접 고친 방향을 덮을지 확인해 주세요.')
    if (!base.ink.length || !d.ink.length || base.check.empty.length || (!transfer && d.check.empty.length)) throw new Error('비어 있는 곳을 먼저 칠해 주세요.')
    const transfers = transfer ? [d] : view.directions.filter(t => t !== d && t.state === 'stale' && !t.touched)
    const input: BlockJob = { hash: view.hash, base, target: d, transfers,
      ...(!transfer && { pose: await buildPose(asset,state,d,options), previous: book.sheets[key(d)]?.previous }) }
    const job = hashJson(input)
    await writeJsonAtomic(jobFile(asset,job), input)
    const result = await runs.start({ target: { ...target, stageId: MANNEQUIN_STAGE }, task: { kind: 'blocks', job },
      worker: { type: 'cli', choice: req.choice }, seenDraftHash: null })
    if (!result.ok) throw new Error(result.error)
    book.pending = { job, hash: view.hash, runId: result.run.runId }
    return save()
  }))
}
