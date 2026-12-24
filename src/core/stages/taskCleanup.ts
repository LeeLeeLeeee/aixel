import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CharacterTaskTarget, CleanupAdviceRequest, ConfirmTaskRequest, PixelTaskAction, PixelTaskView, PixelUpstream } from '../../shared/characterTasks'
import { comparePixelMerge, overlapCellKey, resolvePixelMerge, type PixelMergeComparison } from '../../shared/pixelMerge'
import { cleanCellSpans, type CleanupOverrides, type CleanupReview, type OverlapPick } from '../../shared/runs'
import type { StageTarget } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import { readCheckSettings } from '../checkSettings'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { asRecord, type JsonValue } from '../../shared/json'
import { applyCellsChange, type CellsChange } from '../methods/pixel/cells'
import { parsePixelDocument, type PixelDocument } from '../methods/pixel/document'
import { layerGrid } from '../methods/pixel/grid'
import { refuseHeld } from '../migrationHold'
import { documentHash, StageStore, type InputRef, type VersionFile } from '../stage'
import { withStageLock } from '../stageLock'
import { blockingChecks } from './recheck'
import { CLEAN, PIXEL, TOUCH, characterGraph, stageAsset, stageContext, type StageContext } from './character'
import { cleanupReviewStart, judgeCleanup, parseCleanupReview, withCleanupSelection, type CleanupJudge } from './cleanupReview'
import { body, preview } from './pictures'
import { applyCleanupToLayers, designPng, planTaskCleanup, recordCanvas, taskCleanupSettings, type PrepareStageOptions } from './runs'
import { graphLock, readPinned, saveStageArtifacts, stageChecks, versionRef, type PixelDraft } from './state'
import { stageVersionMatch } from './stageStatus'
import { commitTaskVersions } from './taskCommit'
import { pixelFromDesign } from './designConfirm'
import { pixelDesign, readPixelHandoff, savePixelHandoff, usesHandoff } from './pixelHandoff'

export const PIXEL_CLEANUP_FILE = '.pixel-cleanup.json'
const stateName = PIXEL_CLEANUP_FILE

interface CleanupChoice {
  review: CleanupReview
  base: PixelDocument
}

interface CleanupState extends CleanupChoice {
  schemaVersion: 1
  sourceHash: string
  proposal: CleanupChoice | null
  needsRebase?: true
}

function statePath(asset: AssetHandle) {
  return join(new StageStore(asset, TOUCH).dir, stateName)
}

async function readCleanupState(asset: AssetHandle): Promise<CleanupState | null> {
  const path = statePath(asset)
  if (!await exists(path)) return null
  const value = asRecord(await readJson(path), '픽셀 손질 선택')
  if (value.schemaVersion !== 1 || typeof value.sourceHash !== 'string') throw new Error('픽셀 손질 선택을 읽을 수 없습니다.')
  const choice = (raw: unknown) => {
    const item = asRecord(raw, '픽셀 손질 선택')
    return { review: parseCleanupReview(item.review), base: parsePixelDocument(item.base) }
  }
  return { schemaVersion: 1, sourceHash: value.sourceHash, ...choice(value), ...(value.needsRebase === true && { needsRebase: true as const }), proposal: value.proposal ? choice(value.proposal) : null }
}

function versionDraft(version: VersionFile<PixelDocument>): PixelDraft {
  return {
    schemaVersion: 1, method: version.method, stageId: version.stageId,
    document: version.document, createdBy: version.committedBy, createdAt: version.committedAt, history: { done: [], undone: [] },
    origin: { inputs: version.inputs, startedFrom: version.inputs[0] ?? null, ...(version.runId && { runId: version.runId }), ...(version.candidateId && { candidateId: version.candidateId }) }
  }
}

async function pixelWorkInputs(asset: AssetHandle, handoff: Awaited<ReturnType<typeof readPixelHandoff>>) {
  const sourceStage = new StageStore<PixelDocument>(asset, PIXEL)
  const touchStage = new StageStore<PixelDocument>(asset, TOUCH)
  const hand = await touchStage.hasDraft() ? await touchStage.readDraft() : null
  const latestTouch = await touchStage.latestVersion()
  const touch = hand ?? (latestTouch ? versionDraft(latestTouch) : null)
  const cleanRef = touch?.origin?.inputs.find(({ stageId }) => stageId === CLEAN)
  const clean = cleanRef ? await readPinned(asset, cleanRef).catch(() => null) : null
  if (cleanRef && !clean) return null
  const restored = hand?.origin?.startedFrom?.stageId === TOUCH ? hand.origin.startedFrom : null
  const cleanPixel = clean?.inputs.find(({ stageId }) => stageId === PIXEL)
  const oldPixel = restored && cleanPixel
  const activePixel = await sourceStage.hasDraft() ? await sourceStage.readDraft() : null
  const switched = handoff && hashJson(hand?.origin?.pixelDesign ?? null) === hashJson(handoff.design)
  const priorPixel = handoff && !switched && usesHandoff(activePixel, handoff) ? handoff.before : activePixel
  const sourceVersion = oldPixel ? await readPinned(asset, oldPixel).catch(() => null) : await sourceStage.latestVersion()
  const source = oldPixel || !priorPixel ? (sourceVersion ? versionDraft(sourceVersion) : null) : priorPixel
  const design = pixelDesign(source)
  if (!source || source.origin?.pending || !design) return null
  if (!await readPinned(asset, design).catch(() => null)) return null
  const upstream = touch && handoff && !switched && !usesHandoff(source, handoff) &&
    hashJson(handoff.previous ?? null) !== hashJson(design) ? handoff : null
  return { source, design, restored, switched, upstream, touch, hand, latestTouch, clean, cleanRef, touchStage, sourceStage, activePixel, cleanPixel }
}

export async function hasPendingPixelHandoff(asset: AssetHandle): Promise<boolean> {
  const handoff = await readPixelHandoff(asset)
  return handoff !== null && !!(await pixelWorkInputs(asset, handoff))?.upstream
}

async function pixelWork(ctx: StageContext) {
  const { asset } = ctx
  const inputs = await pixelWorkInputs(asset, await readPixelHandoff(asset))
  if (!inputs) return null
  const { source, design, restored } = inputs
  const sourceHash = hashJson({ document: documentHash(source.document), design, restored, settings: await taskCleanupSettings(ctx) })
  const state = await readCleanupState(asset)
  return { ...inputs, asset, ctx, sourceHash, previous: state, state: state?.sourceHash === sourceHash ? state : null }
}

type PixelWork = NonNullable<Awaited<ReturnType<typeof pixelWork>>>

function keepChoices(review: CleanupReview): CleanupOverrides {
  return { outline: false, options: Object.fromEntries(review.plan.candidates.map(({ id }) => [id, null])) }
}

async function cleanupDocument(work: PixelWork, review: CleanupReview): Promise<PixelDocument> {
  const changes = new Map<number, string | null>()
  for (const candidate of review.plan.candidates) {
    const option = candidate.options.find(({ id }) => id === review.selection.options[candidate.id])
    if (!option) continue
    for (const { x, y, width } of cleanCellSpans(option.cells)) {
      for (let dx = 0; dx < width; dx++) changes.set(y * review.plan.width + x + dx, option.color)
    }
  }
  return changes.size ? (await applyCleanupToLayers(work.asset, work.source.document, changes)).document : work.source.document
}

async function compareCleanup(asset: AssetHandle, base: PixelDocument, proposed: PixelDocument, current: PixelDocument) {
  const comparison: PixelMergeComparison = { aiCells: [], mineCount: 0, overlaps: [] }
  const mismatch = (blockedWhy: string) => ({ comparison, blockedWhy })
  if ([proposed, current].some(({ width, height }) => width !== base.width || height !== base.height)) {
    return mismatch('캔버스 크기가 달라 정리한 칸을 손질 작업본에 합칠 수 없습니다.')
  }
  const layout = (doc: PixelDocument) => ({
    frames: doc.frames.map(({ id }) => id),
    layers: doc.layers.filter(({ kind }) => kind !== 'reference').map(({ id, kind }) => ({ id, kind }))
  })
  const expected = hashJson(layout(base))
  if ([proposed, current].some((doc) => hashJson(layout(doc)) !== expected)) {
    return mismatch('레이어나 프레임이 달라 정리한 칸을 손질 작업본에 합칠 수 없습니다.')
  }
  const ctx = { blobs: asset.blobs }
  for (const layer of base.layers) {
    if (layer.kind === 'reference') continue
    const aiLayer = proposed.layers.find(({ id }) => id === layer.id)!
    const mineLayer = current.layers.find(({ id }) => id === layer.id)!
    if (layer.kind !== 'pixel' && layer.kind !== 'fx') {
      if (hashJson(layer) !== hashJson(aiLayer)) return mismatch('이 레이어의 정리를 칸 단위로 합칠 수 없습니다.')
      continue
    }
    for (const frame of base.frames) {
      const [before, after, mine] = await Promise.all([
        layerGrid(base, ctx, layer, frame.id), layerGrid(proposed, ctx, aiLayer, frame.id), layerGrid(current, ctx, mineLayer, frame.id)
      ])
      const cmp = comparePixelMerge({ layerId: layer.id, frameId: frame.id }, before, after, mine)
      if (!cmp) return mismatch('칸의 크기가 서로 다릅니다.')
      comparison.aiCells.push(...cmp.aiCells)
      comparison.overlaps.push(...cmp.overlaps)
      comparison.mineCount += cmp.mineCount
    }
  }
  return { comparison, blockedWhy: null }
}

function finalDocument(work: PixelWork, state: CleanupState) {
  return work.touch?.document ?? state.base
}

function proposalHash(state: CleanupState) {
  const proposal = state.proposal
  return hashJson({ sourceHash: state.sourceHash, plan: proposal?.review.planHash, selection: proposal?.review.selection,
    revision: proposal?.review.previewRevision, base: proposal && documentHash(proposal.base) })
}

async function saveSelection(work: PixelWork, state: CleanupState, hand = work.hand) {
  const path = statePath(work.asset)
  await mkdir(work.touchStage.dir, { recursive: true })
  await withStageLock(join(work.touchStage.dir, '.lock'), async () => {
    const current = await work.touchStage.hasDraft() ? await work.touchStage.readDraft() : null
    if (hashJson(current) !== hashJson(hand) || hashJson(await readCleanupState(work.asset)) !== hashJson(work.previous)) {
      throw new Error('손질 작업본이나 정리 선택이 바뀌었습니다. 다시 확인해 주세요.')
    }
    await writeJsonAtomic(path, state)
  })
}

function cellChanges(cells: ReturnType<typeof resolvePixelMerge>): CellsChange[] {
  const changes = new Map<string, CellsChange>()
  for (const { layerId, frameId, x, y, before, after } of cells) {
    const key = JSON.stringify([layerId, frameId])
    const change = changes.get(key) ?? { type: 'cells', layerId, frameId, cells: [] }
    change.cells.push({ x, y, before, after })
    changes.set(key, change)
  }
  return [...changes.values()]
}

async function upcomingPixel(work: PixelWork) {
  const { upstream, touch } = work
  if (!upstream || !touch) return null
  const sourceHash = hashJson({ source: work.sourceHash, design: upstream.design, draft: touch })
  const base = work.state?.base ?? work.clean?.document ?? work.source.document
  const manual = touch.document
  const { document } = upstream
  const shape = (doc: PixelDocument) => ({
    ...doc, palette: [], layers: doc.layers.map((layer) => layer.kind === 'pixel' || layer.kind === 'fx' ? { ...layer, cels: {} } : layer)
  })
  const unchanged = documentHash(manual) === documentHash(base)
  if (!unchanged && hashJson(shape(base)) !== hashJson(shape(manual))) {
    return { upstream, sourceHash, keepBlockedWhy: '손질에서 바꾼 레이어나 프레임을 새 그림에 옮길 수 없습니다.', modifiedCells: null, cells: [] }
  }
  const { comparison, blockedWhy } = await compareCleanup(work.asset, base, manual, document)
  const cells = resolvePixelMerge(comparison, comparison.overlaps.map((cell) => ({ ...cell, keep: 'ai' })))
  const palette = new Set(document.palette)
  const keepBlockedWhy = blockedWhy ?? (cells.some(({ after }) => after !== null && !palette.has(after))
    ? '새 팔레트에 없는 손칠 색을 옮길 수 없습니다.' : null)
  const manualDiff = unchanged ? null : await compareCleanup(work.asset, base, manual, base)
  return { upstream, sourceHash, keepBlockedWhy, modifiedCells: manualDiff?.blockedWhy ? null : manualDiff?.comparison.aiCells.length ?? 0, cells }
}

async function choosePixelHandoff(work: PixelWork, action: Extract<PixelTaskAction, { kind: 'upstream' }>, guard?: () => void) {
  const next = await upcomingPixel(work)
  if (!next || action.sourceHash !== next.sourceHash) throw new Error('새 디자인이나 손질 그림이 바뀌었습니다. 다시 확인해 주세요.')
  const { upstream } = next
  if (action.choice === 'previous') {
    guard?.()
    await savePixelHandoff(work.asset, { ...upstream, previous: work.design })
    return
  }
  if (action.choice !== 'keep' && action.choice !== 'fresh') throw new Error('새 디자인을 쓰는 방법을 골라 주세요.')
  let final = upstream.document
  if (action.choice === 'keep') {
    if (next.keepBlockedWhy) throw new Error(next.keepBlockedWhy)
    for (const change of cellChanges(next.cells)) {
      final = (await applyCellsChange(final, change, { blobs: work.asset.blobs }, 'forward')).doc
    }
  }
  if (work.activePixel?.origin?.pending) throw new Error('픽셀 실행 결과를 먼저 처리해 주세요.')
  const ctx = { ...work.ctx, id: PIXEL }
  await recordCanvas(ctx, upstream.document)
  if (!usesHandoff(work.activePixel, upstream)) {
    await work.sourceStage.replaceDraft(upstream.document, 'tool:stage', { inputs: [upstream.design], startedFrom: upstream.design }, work.activePixel, guard)
  }
  await work.touchStage.replaceDraft(final, 'tool:stage', { inputs: [], startedFrom: null, pixelDesign: upstream.design }, work.hand, guard)
}

async function updateWork(work: PixelWork, state: CleanupState, choice: CleanupChoice, cmp: PixelMergeComparison, picks: OverlapPick[]) {
  const next: CleanupState = { schemaVersion: 1, sourceHash: state.sourceHash, ...choice, proposal: null }
  const cells = resolvePixelMerge(cmp, picks)
  if (!work.touch || cells.length === 0) {
    await saveSelection(work, next)
    return
  }
  const hand = work.hand ?? await createHand(work, state)
  const saved = await work.touchStage.saveEdit({
    author: 'tool:stage', reason: '픽셀 정리 선택을 반영',
    baseHash: documentHash(hand.document), changes: cellChanges(cells),
    linked: [{ name: stateName, after: next as unknown as JsonValue }],
    guard: async () => {
      if (hashJson(hand) !== hashJson(await work.touchStage.readDraft()) ||
          hashJson(await readCleanupState(work.asset)) !== hashJson(work.previous)) throw new Error('손질 작업본이 바뀌었습니다. 다시 확인해 주세요.')
    }
  })
  if (!saved) await saveSelection(work, next, hand)
}

/** The runner holds the asset graph lock and has validated the pending script result. */
export async function acceptTaskCleanupRun(target: StageTarget, review: CleanupReview, base: PixelDocument, guard?: () => void): Promise<void> {
  const ctx = await stageContext({ ...target, stageId: TOUCH })
  await refuseHeld(ctx.asset.dir, 'edit')
  const work = await pixelWork(ctx)
  const { documentHash: sourceHash, reference } = review.plan.source
  if (!work || documentHash(work.source.document) !== sourceHash ||
      (reference && hashJson(reference) !== hashJson(work.design))) {
    throw new Error('손질에 쓰는 픽셀 원본이 바뀌었습니다. 정리를 다시 실행해 주세요.')
  }
  if (work.hand?.origin?.pending) throw new Error('손질 실행 결과를 먼저 처리해 주세요.')
  if (work.upstream) throw new Error('새 디자인을 어떻게 쓸지 골라 주세요.')
  if (work.state?.proposal || work.state?.needsRebase) throw new Error('기존 정리 제안을 먼저 처리해 주세요.')
  const choice = { review, base }
  const state: CleanupState = work.state ?? {
    schemaVersion: 1, sourceHash: work.sourceHash, review,
    base: work.clean?.document ?? work.source.document, proposal: null
  }
  const { comparison, blockedWhy } = await compareCleanup(work.asset, state.base, base, finalDocument(work, state))
  if (blockedWhy) throw new Error(blockedWhy)
  guard?.()
  if (comparison.overlaps.length) await saveSelection(work, { ...state, proposal: choice })
  else await updateWork(work, state, choice, comparison, [])
}

async function createHand(work: PixelWork, state: CleanupState) {
  const inputs = work.cleanRef ? [work.cleanRef] : []
  return work.touchStage.createDraft(finalDocument(work, state), 'tool:stage', {
    ...work.touch?.origin, inputs, startedFrom: work.touch?.origin?.startedFrom ?? null
  })
}

function requireState(work: PixelWork | null) {
  if (!work?.state) throw new Error('픽셀 원본의 정리 후보를 먼저 준비해 주세요.')
  return { ...work, state: work.state }
}

function checkChoice(state: CleanupState, sourceHash: string, revision: number) {
  if (state.sourceHash !== sourceHash || state.review.previewRevision !== revision) {
    throw new Error('픽셀 원본이나 정리 선택이 바뀌었습니다. 다시 확인해 주세요.')
  }
}

export async function actPixelTask(target: CharacterTaskTarget, action: PixelTaskAction, options: PrepareStageOptions, guard?: () => void) {
  if (target.taskId !== 'pixel') throw new Error('픽셀 손질에만 쓸 수 있는 동작입니다.')
  if (action.kind === 'fromDesign') return pixelFromDesign(target, () => guard?.())
  const asset = await stageAsset(target)
  await graphLock(asset, async () => {
    await refuseHeld(asset.dir, 'edit')
    const ctx = await stageContext({ ...target, stageId: TOUCH })
    const work = await pixelWork(ctx)
    // W74 t-dp 흠 3: 직접 칠하기 opens the 손질 작업본 that is there while a run works, as the 손질 단계 화면's
    // 「직접 고치기」 does (an AI result lands in its own draft and meets the painted cells as 겹친 칸); making it waits.
    if (action.kind !== 'edit' || !work?.hand) guard?.()
    if (!work) throw new Error('픽셀 작업본을 먼저 준비해 주세요.')
    if (work.hand?.origin?.pending) throw new Error('손질 실행 결과를 먼저 처리해 주세요.')
    if (action.kind === 'upstream') return choosePixelHandoff(work, action, guard)
    if (work.upstream && action.kind !== 'prepare') throw new Error('새 디자인을 어떻게 쓸지 골라 주세요.')
    if (action.kind === 'prepare') {
      if (work.state) return
      if (work.source.document.frames.length !== 1) throw new Error('한 컷의 픽셀 원본에서 정리 후보를 만들 수 있습니다.')
      const plan = await planTaskCleanup(ctx, work.source.document, work.design, options)
      const initial = cleanupReviewStart(plan)
      const review = withCleanupSelection(initial, keepChoices(initial))
      await mkdir(work.touchStage.dir, { recursive: true })
      await withStageLock(join(work.touchStage.dir, '.lock'), async () => {
        // The person can paint while Python prepares candidates from the source.
        const current = await pixelWork(ctx)
        if (!current || current.sourceHash !== work.sourceHash || current.hand?.origin?.pending) {
          throw new Error('픽셀 원본이나 손질 작업본이 바뀌었습니다. 다시 확인해 주세요.')
        }
        if (current.state) return
        const previous = current.hand && !current.restored ? current.previous?.base : null
        const source = current.source.document
        const base = current.switched && !current.clean ? source : previous ?? current.clean?.document ?? source
        const pinnedPixel = current.cleanPixel && await readPinned(asset, current.cleanPixel).catch(() => null)
        const sameSource = pinnedPixel &&
          pinnedPixel.documentHash === documentHash(source) &&
          pinnedPixel.inputs.some((ref) => hashJson(ref) === hashJson(current.design))
        const needsRebase = !!current.touch && !sameSource && documentHash(base) !== documentHash(source)
        await writeJsonAtomic(statePath(asset), {
          schemaVersion: 1, sourceHash: current.sourceHash, review, base,
          proposal: needsRebase ? { review: { ...review, previewRevision: 1 }, base: source } : null,
          ...(needsRebase && { needsRebase: true as const })
        } satisfies CleanupState)
      })
      return
    }
    const { state } = requireState(work)
    if (action.kind === 'edit') {
      if (state.proposal || state.needsRebase || documentHash(finalDocument(work, state)) !== action.finalHash) {
        throw new Error('손질 그림이나 정리 제안이 바뀌었습니다. 다시 확인해 주세요.')
      }
      if (!work.hand) await createHand(work, state)
      return
    }
    if (action.kind === 'discard' || action.kind === 'accept') {
      const { proposal } = state
      if (!proposal || proposalHash(state) !== action.proposalHash) throw new Error('정리 제안이 바뀌었습니다.')
      if (action.kind === 'discard') {
        await saveSelection(work, { ...state, proposal: null })
        return
      }
      if (hashJson(work.touch) !== action.draftHash) throw new Error('정리 제안을 본 뒤 손질 작업본이 바뀌었습니다.')
      const { comparison, blockedWhy } = await compareCleanup(work.asset, state.base, proposal.base, finalDocument(work, state))
      if (blockedWhy) throw new Error(blockedWhy)
      const expected = new Set(comparison.overlaps.map(overlapCellKey))
      if (action.picks.length !== expected.size || action.picks.some((pick) => (pick.keep !== 'mine' && pick.keep !== 'ai') || !expected.delete(overlapCellKey(pick)))) {
        throw new Error('겹친 칸마다 남길 색을 하나씩 골라 주세요.')
      }
      await updateWork(work, state, proposal, comparison, action.picks)
      return
    }
    if (action.kind !== 'select' && action.kind !== 'applyAdvice') throw new Error('알 수 없는 픽셀 손질 동작입니다.')
    checkChoice(state, action.sourceHash, action.previewRevision)
    if (state.proposal) throw new Error('먼저 겹친 칸을 처리해 주세요.')
    const { review } = state
    const keep = keepChoices(review)
    const overrides = action.kind === 'select'
      ? { outline: action.overrides.outline ?? false, options: { ...keep.options, ...action.overrides.options } }
      : { outline: review.ai.outline?.use ?? false,
        options: { ...review.overrides.options, ...Object.fromEntries(Object.entries(review.ai.recommendations).map(([id, advice]) => [id, advice.optionId])) } }
    const next = withCleanupSelection({ ...review, previewRevision: review.previewRevision + 1 }, overrides)
    const base = await cleanupDocument(work, next)
    const choice = { review: next, base }
    const { comparison, blockedWhy } = work.touch
      ? await compareCleanup(work.asset, state.base, base, work.touch.document)
      : { comparison: { aiCells: [], mineCount: 0, overlaps: [] }, blockedWhy: null }
    if (state.needsRebase || blockedWhy || comparison.overlaps.length) {
      await saveSelection(work, { ...state, proposal: choice })
      return
    }
    await updateWork(work, state, choice, comparison, [])
  })
}

export async function requestTaskCleanupAdvice(
  target: CharacterTaskTarget, request: CleanupAdviceRequest, judge: (dir: string) => CleanupJudge
) {
  if (target.taskId !== 'pixel') throw new Error('픽셀 손질에만 정리 추천을 요청할 수 있습니다.')
  const asset = await stageAsset(target)
  const load = () => stageContext({ ...target, stageId: TOUCH }).then(pixelWork)
  const work = await graphLock(asset, async () => {
    await refuseHeld(asset.dir, 'edit')
    const work = requireState(await load())
    if (work.upstream) throw new Error('새 디자인을 어떻게 쓸지 골라 주세요.')
    if (request.sourceHash !== work.sourceHash || request.planHash !== work.state.review.planHash) {
      throw new Error('픽셀 원본이나 정리 후보가 바뀌었습니다.')
    }
    const ids = new Set(work.state.review.plan.candidates.map(({ id }) => id))
    if (request.candidates?.some((id) => !ids.has(id))) throw new Error('이 원본에 없는 정리 후보입니다.')
    return work
  })
  const dir = await mkdtemp(join(tmpdir(), 'aixel-cleanup-advice-'))
  try {
    const reference = await designPng(work.ctx, work.design)
    const review = { ...work.state.review, ai: { ...work.state.review.ai, requested: true, model: request.choice.model ?? null } }
    const advised = await judgeCleanup(review, await body(work.asset, work.source.document), dir, judge(dir), reference, request.candidates)
    await graphLock(asset, async () => {
      await refuseHeld(asset.dir, 'edit')
      const current = requireState(await load())
      if (current.upstream || current.sourceHash !== work.sourceHash || current.state.review.planHash !== review.planHash) {
        throw new Error('추천을 받는 사이 픽셀 원본이나 후보가 바뀌었습니다.')
      }
      const withAdvice = (choice: CleanupChoice) => ({ ...choice, review: { ...choice.review, ai: advised.ai } })
      const state = current.state
      await saveSelection(current, { ...state, ...withAdvice(state), proposal: state.proposal ? withAdvice(state.proposal) : null })
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** The current hand-edit base. Historical stage versions continue to read their pinned input. */
async function workingSelection(ctx: StageContext, draft: PixelDraft) {
  if (ctx.id !== TOUCH || ctx.asset.meta.kind !== 'character' || !await exists(statePath(ctx.asset))) return null
  const work = await pixelWork(ctx)
  return work?.state && hashJson(work.hand) === hashJson(draft) ? work.state : null
}

export async function pixelTaskBase(ctx: StageContext, draft: PixelDraft) {
  return (await workingSelection(ctx, draft))?.base ?? null
}

export async function pixelTaskRunHash(ctx: StageContext, draft: PixelDraft) {
  const state = await workingSelection(ctx, draft)
  if (!state) return null
  if (state.proposal || state.needsRebase) throw new Error('정리 제안을 처리한 뒤 손질을 다시 요청해 주세요.')
  return hashJson({ source: state.sourceHash, base: documentHash(state.base), selection: state.review.selection })
}

async function pixelSelection(work: PixelWork, state: CleanupState) {
  const final = finalDocument(work, state)
  const finalHash = documentHash(final)
  const stages = characterGraph(work.asset).stages
  const pixelCtx = { asset: work.asset, id: PIXEL, def: stages.find(({ id }) => id === PIXEL)! } as const
  const cleanCtx = { asset: work.asset, id: CLEAN, def: stages.find(({ id }) => id === CLEAN)! } as const
  const [{ checks: sourceChecks, offRows: sourceOff }, { checks: cleanupChecks, offRows: cleanupOff }, finalArtifacts, off] = await Promise.all([
    stageChecks(pixelCtx, work.source.document, [work.design], work.source.document),
    stageChecks(cleanCtx, state.base, [], work.source.document),
    stageChecks(work.ctx, final, [], state.base),
    readCheckSettings(work.asset)
  ])
  const upstreamFailures = [
    ...sourceChecks.filter(({ level, ok }) => level === 'block' && !ok).map((check) => ({ ...check, id: `pixel-${check.id}`, label: `픽셀 원본 · ${check.label}` })),
    ...cleanupChecks.filter(({ level, ok }) => level === 'block' && !ok).map((check) => ({ ...check, id: `cleanup-${check.id}`, label: `정리 그림 · ${check.label}` }))
  ]
  const artifacts = { ...finalArtifacts, checks: [...finalArtifacts.checks, ...upstreamFailures] }
  const checksOff = [sourceOff, cleanupOff, finalArtifacts.offRows].map((rows) => rows?.map(({ key }) => key) ?? [])
  const checkedAt = work.hand?.createdAt ?? work.source.createdAt
  const draftHash = hashJson(work.touch)
  const confirmHash = hashJson({
    source: work.source, sourceHash: work.sourceHash, draftHash, design: work.design, finalHash,
    base: documentHash(state.base), plan: state.review.planHash, selection: state.review.selection, checks: artifacts.checks, off
  })
  const [pixel, clean] = await Promise.all([work.sourceStage.latestVersion(), new StageStore<PixelDocument>(work.asset, CLEAN).latestVersion()])
  const pixelMatches = pixel && stageVersionMatch(PIXEL, pixel, documentHash(work.source.document), work.source.origin).sameDocument
  const cleanMatches = pixelMatches && clean && documentHash(state.base) === clean.documentHash &&
    hashJson(clean.inputs) === hashJson([versionRef(work.asset, pixel)])
  const already = cleanMatches && stageVersionMatch(TOUCH, work.latestTouch, finalHash, {
    ...work.touch?.origin, inputs: [versionRef(work.asset, clean)], startedFrom: null
  }).sameDocument
  const confirmWhy = work.upstream ? '새 디자인을 어떻게 쓸지 골라 주세요.'
    : state.proposal ? '겹친 칸을 처리한 뒤 확정해 주세요.'
    : state.needsRebase ? '새 픽셀 원본과 손질 그림을 다시 비교해 주세요.'
      : work.hand?.origin?.pending ? '손질 실행 결과를 먼저 처리해 주세요.'
        : already ? '이미 확정한 판입니다.'
          : artifacts.checks.some(({ level, ok }) => level === 'block' && !ok) ? '확정을 막는 검사 문제를 고쳐 주세요.' : null
  return { final, finalHash, draftHash, confirmHash, confirmWhy, artifacts, upstreamFailures, checkedAt, checksOff, pixelMatches, clean: cleanMatches ? clean : null }
}

export async function readPixelTask(ctx: StageContext) {
  const work = await pixelWork(ctx)
  const next = work && await upcomingPixel(work)
  const upstream: PixelUpstream | null = next && work?.touch ? {
    sourceHash: next.sourceHash, keepBlockedWhy: next.keepBlockedWhy, modifiedCells: next.modifiedCells,
    beforePreview: await preview(work.asset, work.touch.document), afterPreview: await preview(work.asset, next.upstream.document)
  } : null
  if (!work?.state) return { available: Boolean(work), pixel: null, upstream,
    confirmWhy: upstream ? '새 디자인을 어떻게 쓸지 골라 주세요.' : null } as const
  const { state } = work
  const selected = await pixelSelection(work, state)
  const { final, finalHash, draftHash, artifacts, checkedAt } = selected
  const { proposal } = state
  const cleanPreview = await preview(work.asset, state.base)
  const finalPreview = final === state.base ? cleanPreview : await preview(work.asset, final)
  const pixel: PixelTaskView = {
    sourceHash: work.sourceHash, review: state.review, sourcePreview: await preview(work.asset, work.source.document),
    cleanupPreview: cleanPreview, finalPreview, finalHash,
    checks: { subject: { kind: 'draft' }, documentHash: finalHash, checkedAt, checks: artifacts.checks },
    clash: null
  }
  if (proposal) {
    const { comparison, blockedWhy } = await compareCleanup(work.asset, state.base, proposal.base, final)
    pixel.clash = { proposalHash: proposalHash(state), draftHash, overlaps: blockedWhy ? [] : comparison.overlaps, blockedWhy,
      beforePreview: finalPreview, afterPreview: await preview(work.asset, proposal.base) }
  }
  return { available: true, pixel, upstream, confirmHash: selected.confirmHash, confirmWhy: selected.confirmWhy }
}

/**
 * What confirming the 손질 picture from another window would take along, read under the graph lock. `before` is the
 * picture before that window's own edit. Null: no cleanup was ever prepared, and 04 is confirmed on its own.
 */
export async function pixelTaskPending(ctx: StageContext, before?: string) {
  if (!await exists(statePath(ctx.asset))) return null
  const work = await pixelWork(ctx)
  if (!work?.state) return { remaining: ['픽셀 원본에 맞춘 정리 후보'], confirmHash: null, confirmWhy: null, failed: [], base: undefined }
  const { state, upstream, hand, latestTouch } = work
  const { finalHash, confirmHash, confirmWhy, upstreamFailures: failed, pixelMatches, clean } = await pixelSelection(work, state)
  const remaining = [
    ...upstream ? ['새 디자인 쓰는 방법'] : [],
    ...state.proposal ? ['겹친 칸 고르기'] : [],
    ...state.needsRebase ? ['새 픽셀 원본과 손질 그림 비교'] : [],
    ...hand?.origin?.pending ? ['손질 실행 결과'] : [],
    ...!pixelMatches ? ['픽셀 원본'] : !clean ? ['정리 선택'] : [],
    ...(before ?? finalHash) !== latestTouch?.documentHash ? ['손질 그림'] : []
  ]
  return { remaining, confirmHash, confirmWhy, failed, base: state.base }
}

export async function confirmPixelTask(target: CharacterTaskTarget, request: ConfirmTaskRequest, guard?: () => void) {
  if (target.taskId !== 'pixel') throw new Error('픽셀 손질을 확정할 일을 골라 주세요.')
  const asset = await stageAsset(target)
  return commitTaskVersions(asset, async () => {
    guard?.()
    const ctx = await stageContext({ ...target, stageId: TOUCH })
    const work = requireState(await pixelWork(ctx))
    const { state, source, hand, touch, design } = work
    const selected = await pixelSelection(work, state)
    if (selected.confirmHash !== request.confirmHash) throw new Error('확정하려던 사이 그림이나 검사가 바뀌었습니다. 다시 확인해 주세요.')
    if (selected.confirmWhy) throw new Error(selected.confirmWhy)
    if (request.note) throw new Error('이 단계는 까닭을 적고 확정할 수 없습니다.')
    const cleanDraft = selected.clean ? versionDraft(selected.clean) : { ...source, stageId: CLEAN, document: state.base, origin: undefined }
    const touchDraft = { ...touch ?? cleanDraft, stageId: TOUCH, document: selected.final }
    if (!selected.clean) {
      await saveStageArtifacts({ ...ctx, id: CLEAN }, state.base, {
        checks: blockingChecks(await body(asset, state.base), state.base), proposals: []
      })
    }
    guard?.()
    return [
      {
        stageId: PIXEL, draft: source, inputs: () => [design], checksOff: selected.checksOff[0],
        ...(source === work.activePixel && { align: { draft: source, origin: ([pixel]: readonly InputRef[]) =>
          ({ ...source.origin, inputs: [design], startedFrom: pixel }) } })
      },
      { stageId: CLEAN, draft: cleanDraft, inputs: (refs: readonly InputRef[]) => refs.slice(-1), checksOff: selected.checksOff[1] },
      {
        stageId: TOUCH, draft: touchDraft, inputs: (refs: readonly InputRef[]) => refs.slice(-1), checksOff: selected.checksOff[2],
        ...(hand && { align: { draft: hand, origin: ([, clean]: readonly InputRef[]) =>
          ({ ...hand.origin, inputs: [clean], startedFrom: work.restored ?? clean }) } })
      }
    ]
  })
}
