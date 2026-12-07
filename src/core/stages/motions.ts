import { join } from 'node:path'
import { isMotionStage, type MotionKind, type MotionMeasurement, type MotionPlan, type MotionRequest, type MotionSummary, type MotionView } from '../../shared/motions'
import type { StageTarget } from '../../shared/stages'
import { motionIdFor, saveAssetMeta, type AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { BASE_PICTURE, motionFrames } from '../methods/pixel'
import type { PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { encodePng } from '../png'
import { documentHash, StageStore, type DraftFile, type InputRef } from '../stage'
import { withStageLock } from '../stageLock'
import { stageAsset, TOUCH } from './character'
import { pngUrl } from './pictures'
import { graphLock, readPinned, versionRef } from './state'

type AssetTarget = Omit<StageTarget, 'stageId'>
export type MotionTool = 'claude' | 'codex'

export interface MotionSettings {
  request: MotionRequest
  plan: MotionPlan
  source: InputRef
  keptThrough?: InputRef
}

export const motionStageId = (id: string): string => `motion-${id}`
const settingsPath = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'motion.json')
const reviewPath = (stage: StageStore<PixelDocument>, hash: string): string => join(stage.dir, 'reviews', `${hash}.json`)
export const producerPath = (stage: StageStore<PixelDocument>, runId: string): string => join(stage.dir, 'producers', `${runId}.json`)

export const retryPath = (stage: StageStore<PixelDocument>, source: InputRef): string => join(stage.dir, 'retries', `v${source.version}.json`)

export const sameSource = (a: Pick<InputRef, 'version' | 'hash'> | undefined, b: Pick<InputRef, 'version' | 'hash'>): boolean =>
  a?.version === b.version && a.hash === b.hash

export async function motionGeneration(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null) {
  const runId = draft?.origin?.runId
  if (!runId) return null
  const path = producerPath(stage, runId)
  return await exists(path) ? await readJson(path) as { kind?: MotionKind; frameIds?: string[]; poses?: string[] } : null
}

export function latestReference(asset: AssetHandle) {
  return new StageStore<PixelDocument>(asset, TOUCH).latestVersion()
}

export function motionReferenceImage(asset: AssetHandle, doc: PixelDocument) {
  const tag = doc.tags.find(({ name }) => name.normalize('NFC') === BASE_PICTURE)
  return renderFrame(doc, { blobs: asset.blobs }, tag?.from ?? doc.frames[0].id, BODY_KINDS)
}

export async function motionContext(target: StageTarget) {
  const asset = await stageAsset(target)
  if (!isMotionStage(target.stageId) || !Object.values(asset.meta.motions).some((id) => motionStageId(id) === target.stageId)) {
    throw new Error('동작을 찾을 수 없습니다')
  }
  const stage = new StageStore<PixelDocument>(asset, target.stageId)
  return { asset, stage }
}

export async function readMotion(stage: StageStore<PixelDocument>): Promise<MotionSettings> {
  return await readJson(settingsPath(stage)) as MotionSettings
}

export async function motionProducer(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null): Promise<MotionTool | null> {
  if (!draft) return null
  const runs = [...draft.history.done].reverse()
  for (const id of runs) {
    const edit = await stage.readEdit(id)
    if (!edit.author.startsWith('run:')) continue
    const path = producerPath(stage, edit.author.slice(4))
    if (await exists(path)) return (await readJson(path) as { tool: MotionTool | null }).tool
  }
  const initial = draft.origin?.runId
  const path = initial && producerPath(stage, initial)
  return path && await exists(path) ? (await readJson(path) as { tool: MotionTool | null }).tool : null
}

export async function findMotions(asset: AssetHandle) {
  const items = await Promise.all(Object.values(asset.meta.motions).map(async (id) => {
    const stage = new StageStore<PixelDocument>(asset, motionStageId(id))
    if (!(await exists(settingsPath(stage)))) return null
    return { stage, settings: await readMotion(stage), latest: await stage.latestVersion() }
  }))
  return items.flatMap((item) => item ? [item] : [])
}

export async function listMotions(target: AssetTarget): Promise<{ motions: MotionSummary[]; sourceVersion: number | null }> {
  const asset = await stageAsset(target)
  const latest = await latestReference(asset)
  const motions = await Promise.all((await findMotions(asset)).map(async ({ stage, settings, latest: version }) => {
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    return {
      stageId: stage.stageId, name: settings.request.name, version: version?.version ?? null,
      upstreamChanged: (draft?.origin?.inputs[0] ?? settings.source).version !== latest?.version
    }
  }))
  return { motions, sourceVersion: latest?.version ?? null }
}

export async function openMotion(target: StageTarget): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  const [settings, latest, versions, draft, confirmed] = await Promise.all([
    readMotion(stage), latestReference(asset), stage.listVersions(),
    (async () => await stage.hasDraft() ? await stage.readDraft() : null)(), stage.latestVersion()
  ])
  const used = draft?.origin?.inputs[0] ?? settings.source
  const newest = latest && versionRef(asset, latest)
  const upstreamChanged = !!newest && !sameSource(used, newest)
  const needsSourceChoice = upstreamChanged && !sameSource(settings.keptThrough, newest)
  const generation = await motionGeneration(stage, draft)
  const draftHash = draft ? documentHash(draft.document) : null
  const reviewFile = draftHash && reviewPath(stage, reviewKey(draftHash, used))
  const review = reviewFile && await exists(reviewFile) ? await readJson(reviewFile) as MotionView['review'] : null
  const frames = draft ? await Promise.all(draft.document.frames.map(async ({ id, durationMs }) => ({
    id, durationMs, preview: pngUrl(encodePng(await renderFrame(draft.document, { blobs: asset.blobs }, id, PREVIEW_KINDS)))
  }))) : []
  return {
    request: settings.request, plan: settings.plan, stageId: stage.stageId, name: settings.request.name, version: versions.at(-1) ?? null, upstreamChanged,
    sourceVersion: used.version, selectedSourceVersion: settings.source.version, latestSourceVersion: latest?.version ?? settings.source.version,
    reference: pngUrl(encodePng(await motionReferenceImage(asset, (await readPinned(asset, used)).document))),
    draftHash, frames, versions, review, producer: await motionProducer(stage, draft),
    needsSourceChoice,
    canRetryDraw: !!draft && !needsSourceChoice && sameSource(used, settings.source) && settings.plan.kind === 'draw' &&
      (generation?.kind ?? settings.plan.kind) === 'draw' && !(await exists(retryPath(stage, used))),
    canConfirm: !!review && !review.measurements.some((measurement) => measurement.top === null) && !needsSourceChoice &&
      sameSource(used, settings.source) &&
      (confirmed?.documentHash !== draftHash || confirmed?.inputs[0]?.version !== used.version)
  }
}

export async function createMotion(target: AssetTarget, input: MotionRequest): Promise<MotionView> {
  const name = input.name.trim().normalize('NFC')
  if (!name || name === BASE_PICTURE || name.length > 80 || /[/\\\u0000-\u001f]|^\.|\.\./.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) {
    throw new Error('PNG 파일 이름으로 쓸 수 있는 동작 이름을 입력해 주세요')
  }
  const description = input.description.trim()
  const { frameCount, loop } = input
  if (!description || description.length > 4000) throw new Error('동작을 1~4000자로 설명해 주세요')
  if (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > 24 || typeof loop !== 'boolean') {
    throw new Error('컷 수는 1~24 사이로 입력하고 반복 여부를 골라 주세요')
  }
  const first = await stageAsset(target)
  const stageId = await graphLock(first, () => withStageLock(join(first.dir, '.export-lock'), async () => {
    const asset = await stageAsset(target)
    const source = await latestReference(asset)
    if (!source) throw new Error('04 손질에서 기준 그림을 먼저 확정해 주세요')
    if ([...Object.keys(asset.meta.motions), ...motionFrames(source.document).map((motion) => motion.name)]
      .some((other) => other.toLowerCase() === name.toLowerCase())) {
      throw new Error('같은 이름의 동작이 있습니다')
    }
    const id = motionStageId(motionIdFor(asset.meta, name))
    const stage = new StageStore<PixelDocument>(asset, id)
    const rows = Array.from({ length: frameCount }, () => ({ pose: '', durationMs: 100, x: 0, y: 0 }))
    await writeJsonAtomic(settingsPath(stage), { request: { name, description, frameCount, loop }, source: versionRef(asset, source), plan: { kind: 'draw', rows } })
    await saveAssetMeta(asset)
    return id
  }))
  return openMotion({ ...target, stageId })
}

export function validatePlan(settings: MotionSettings, plan: MotionPlan): MotionPlan {
  if (!['hold', 'draw'].includes(plan.kind) || !Array.isArray(plan.rows) || plan.rows.length !== settings.request.frameCount) {
    throw new Error('요청한 컷 수에 맞춰 계획을 작성해 주세요')
  }
  const rows = plan.rows.map(({ pose, durationMs, x, y, topRow, bottomRow }) => {
    if (typeof pose !== 'string' || !pose.trim() || pose.length > 400) throw new Error('모든 컷의 자세를 1~400자로 적어 주세요')
    if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > 60000) throw new Error('컷 시간은 1~60000ms 사이여야 합니다')
    if (plan.kind === 'hold' && [x, y].some((n) => !Number.isInteger(n) || Math.abs(n) > 4096)) throw new Error('칸 이동은 정수로 입력해 주세요')
    if (plan.kind === 'hold' && (
      [topRow, bottomRow].some((n) => n !== undefined && (!Number.isInteger(n) || n < 0 || n > 4095)) ||
      (topRow !== undefined && bottomRow !== undefined && topRow > bottomRow)
    )) throw new Error('옮길 행은 위에서 아래 순으로 적어 주세요.')
    return {
      pose: pose.trim(), durationMs, x: plan.kind === 'hold' ? x : 0, y: plan.kind === 'hold' ? y : 0,
      ...(plan.kind === 'hold' && { topRow, bottomRow })
    }
  })
  return { kind: plan.kind, rows }
}

export async function saveMotionPlan(target: StageTarget, plan: MotionPlan): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    await writeJsonAtomic(settingsPath(stage), { ...settings, plan: validatePlan(settings, plan) })
  })
  return openMotion(target)
}

export async function rebaseMotion(target: StageTarget): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    const latest = await latestReference(asset)
    if (!latest) throw new Error('04 손질에서 기준 그림을 먼저 확정해 주세요')
    const { keptThrough: _kept, ...rest } = settings
    await writeJsonAtomic(settingsPath(stage), { ...rest, source: versionRef(asset, latest) })
  })
  return openMotion(target)
}

export async function keepMotionSource(target: StageTarget): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    const latest = await latestReference(asset)
    if (!latest) throw new Error('04 손질에서 기준 그림을 먼저 확정해 주세요')
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    const source = draft?.origin?.inputs[0] ?? settings.source
    await writeJsonAtomic(settingsPath(stage), { ...settings, source, keptThrough: versionRef(asset, latest) })
  })
  return openMotion(target)
}

const reviewKey = (hash: string, source: InputRef): string => `v${source.version}-${hash}`

export async function recordMotionReview(stage: StageStore<PixelDocument>, hash: string, source: InputRef, tool: MotionTool, report: string, measurements: MotionMeasurement[]): Promise<void> {
  await writeJsonAtomic(reviewPath(stage, reviewKey(hash, source)), { tool, report, measurements })
}

export async function confirmMotion(target: StageTarget, seenHash: string): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const view = await openMotion(target)
    if (!view.canConfirm || view.draftHash !== seenHash) throw new Error('지금 작업본의 그림을 검토한 뒤 확정해 주세요')
    const doc = (await stage.readDraft()).document
    await stage.commitVersion('human', undefined, seenHash, (current) => {
      if (documentHash(current.document) !== documentHash(doc)) throw new Error('확정하려던 사이 작업본이 바뀌었습니다')
    })
  })
  return openMotion(target)
}
