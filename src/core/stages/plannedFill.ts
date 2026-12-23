import { readFile, readdir } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { planPictureKey, type AiMotionPlan } from '../../shared/motionPlan'
import type { PicturePixelsInput, PicturePixelsResult, PictureRegion, RedrawFit } from '../../shared/picturePixels'
import type { RunTarget, RunView } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import { exists, readJson } from '../fsx'
import { hashJson, sha256 } from '../hash'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { decodePng, encodePng } from '../png'
import type { DraftFile, StageStore } from '../stage'
import { motionReferenceImage, sameSource, type MotionSettings } from './motions'
import type { serializeMotionRun } from './motionRuns'
import { parsePictureRegions, pictureInputHash } from './picturePixels'
import { recentred, wideOf, widened } from './planCanvas'
import { celKey, handEditedCuts, isSizeOff, paintedBox, planPixelInput, readPlanChecks, type PlanCheckFile } from './plannedMotion'
import { areaTargets, canResize } from './redrawFit'
import { readPinned } from './state'

type Stage = StageStore<PixelDocument>
type Draft = DraftFile<PixelDocument>
export const scalePath = (stage: Stage): string => join(stage.dir, 'plan-scale.json')
export const runRecordPath = (stage: Stage, runId: string): string => join(stage.dir, 'plan-runs', `${runId}.json`)
export type RunRecord = {
  checks: PlanCheckFile
  /** Absent for cuts drawn cell by cell (W166): no sheet was scaled. */
  scale?: { step: number; cellStep: number }
  fits?: Record<string, RedrawFit>
  drawn?: string[]
  hands?: AiMotionPlan['hands']
  sheetHash?: string
  inputHash?: string
  floorWarnings?: string[]
}

export interface SavedSheet {
  runId: string
  /** The cuts are not empty: their drawing came in at another size than the cuts beside it, and is scaled again (W145). */
  resize?: true
  sheetHash: string
  cells: { cutId: string; regions: PictureRegion[]; redrawFit?: RedrawFit }[]
  /** The canvas width it was drawn for, when the motion's canvas was widened after it. */
  sheetWidth?: number
  floor?: number
  floorKey: string
  guessedFloor: boolean
  unverifiedRegions: boolean
}

export function samePicturePlan(a: MotionSettings, b: MotionSettings): boolean {
  return !!a.aiPlan && !!b.aiPlan && a.request.loop === b.request.loop &&
    planPictureKey(a.aiPlan.cuts, a.request.loop) === planPictureKey(b.aiPlan.cuts, b.request.loop)
}

export async function emptyCuts(stage: Stage, settings: MotionSettings, draft: Draft, hand?: string[]): Promise<string[]> {
  const plan = settings.aiPlan!
  const ids = plan.cuts.map(({ cutId }) => cutId).filter((id) => !plan.drawn?.[id] && !plan.handKept?.includes(id) &&
    draft.document.frames.some((frame) => frame.id === id) &&
    !draft.document.layers.some((layer) => 'cels' in layer && layer.cels[id]))
  const edited = hand ?? await handEditedCuts(stage, draft, ids)
  return ids.filter((id) => !edited.includes(id))
}

function work(asset: AssetHandle, id: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('저장한 실행 번호가 올바르지 않습니다.')
  return join(asset.dir, 'runs', id, 'work')
}

export const readSheet = (asset: AssetHandle, id: string) => readFile(join(work(asset, id), 'out', 'candidate-1.png'))

// A saved foot measurement belongs to one particular picture, including its position.
export function floorReferences(settings: MotionSettings, draft: Draft, checks: PlanCheckFile) {
  const plan = settings.aiPlan!
  return plan.cuts.flatMap(({ cutId, grounded }) => {
    if (!grounded || !plan.drawn?.[cutId]) return []
    const image = celKey(draft.document, cutId)
    if (!image) return []
    const check = checks[cutId]
    return [{ cutId, image, footY: check?.image === image ? check.footY : undefined }]
  })
}

// The accepted run has the region answers. Its sheet may come from a separate, failed drawing run.
// Never follow absolute paths in a snapshot, including the paths of libraries copied to a new location.
async function savedSheet(asset: AssetHandle, stage: Stage, settings: MotionSettings, draft: Draft, gaps: string[], resizeFrom?: string) {
  const runId = resizeFrom ?? settings.aiPlan?.fillRunId ?? draft.origin?.runId
  if (!runId || draft.origin?.inputs[0]?.assetId !== asset.meta.assetId || settings.source.assetId !== asset.meta.assetId ||
      !sameSource(draft.origin.inputs[0], settings.source)) throw new Error('저장한 실행의 기준 그림이 다릅니다.')
  const plan = settings.aiPlan!
  const source = (await readPinned(asset, settings.source)).document
  const own = await motionReferenceImage(asset, source, settings.dir)
  const targetMatches = (target: RunTarget) => target.assetId === asset.meta.assetId && target.stageId === stage.stageId
  const folder = join(work(asset, runId), 'pixels')
  const input = await readJson(join(folder, 'picture-input.json')) as PicturePixelsInput
  // The sheet may be older than the motion's wide canvas (W137): it is held to the canvas it was drawn for.
  const wide = (input.width - source.width) / 2
  if (!Number.isInteger(wide) || wide < 0 || wide > wideOf(settings)) throw new Error('저장한 시트의 크기, 칸 순서 또는 팔레트가 다릅니다.')
  const base = widened(own, wide)
  const hash = sha256(encodePng(base))
  const readRun = async (id: string, spec?: PicturePixelsInput) => {
    const dir = work(asset, id)
    const { view } = await readJson(join(dir, '..', 'run.json')) as { view: RunView }
    const snapshot = await readJson(join(dir, '..', 'prepared.json')) as ReturnType<typeof serializeMotionRun>
    if (view.runId !== id || !targetMatches(view.target) || !targetMatches(snapshot.target) || !snapshot.motion || !snapshot.planned ||
        snapshot.planned.fill || !samePicturePlan(settings, snapshot.settings)) throw new Error('저장한 시트와 동작 계획이 다릅니다.')
    // A failed drawing may have stopped before saving the pixel input. Its format can differ from the retry's.
    const inputPath = join(dir, 'pixels', 'picture-input.json')
    if (!spec && await exists(inputPath)) spec = await readJson(inputPath) as PicturePixelsInput
    const hasBase = spec ? !!spec.aiReference : await exists(join(dir, 'base.png'))
    const name = hasBase ? 'base.png' : 'reference-01.png'
    if ((spec && (win32.basename(spec.source.path) !== name || spec.source.hash !== hash)) ||
        ![snapshot.inputs[0], snapshot.settings.source].every((ref) => ref.assetId === asset.meta.assetId && sameSource(ref, settings.source)) ||
        sha256(await readFile(join(dir, name))) !== hash) throw new Error('저장한 시트의 기준 그림이 다릅니다.')
    return { view, send: snapshot.planned.send, bytes: await readSheet(asset, id) }
  }
  const accepted = await readRun(runId, input)
  if (accepted.view.state !== 'done' || accepted.view.decision !== 'accepted') throw new Error('저장한 실행이 받은 상태가 아닙니다.')
  const originalId = accepted.view.sheetRunId ?? runId
  const original = originalId === runId ? accepted : await readRun(originalId)
  const sheetHash = sha256(accepted.bytes)
  const record = await readJson(runRecordPath(stage, runId)) as RunRecord
  if (!equal(original.send, accepted.send) || !original.bytes.equals(accepted.bytes) ||
      (record.sheetHash ? record.sheetHash !== sheetHash : originalId === runId)) throw new Error('저장한 시트의 원본을 확인할 수 없습니다.')
  if (record.inputHash !== undefined && record.inputHash !== pictureInputHash(input, sheetHash)) {
    throw new Error('저장한 부위 정보가 실행 기록과 다릅니다.')
  }
  const output = await readJson(join(folder, 'picture-output.json')) as PicturePixelsResult
  const expected = planPixelInput({ plan, send: accepted.send, loop: settings.request.loop, reference: { path: '', hash },
    width: base.width, height: source.height, base, ground: null, palette: source.palette })
  const shape = (spec: PicturePixelsInput) => [spec.kind, spec.source.hash, spec.width, spec.height, spec.characterHeight,
    spec.rows, spec.columns, spec.loop, spec.palette, spec.cuts.map(({ cutId, cell, grounded, poseText, supportFoot }) => [cutId, cell, grounded, poseText, supportFoot])]
  const sheet = decodePng(accepted.bytes)
  const { width, height, palette } = draft.document
  if (!equal(shape(input), shape(expected)) || !equal(input.cuts.map(({ cutId }) => cutId), accepted.send) ||
      width !== source.width + 2 * wideOf(settings) || height !== source.height ||
      !equal(palette, source.palette) || !equal(output.palette, palette) || sheet.width < input.columns || sheet.height < input.rows ||
      output.cellStep !== sheet.width / input.columns / Math.max(input.width, height)) throw new Error('저장한 시트의 크기, 칸 순서 또는 팔레트가 다릅니다.')
  if (!(output.step > 0) || !equal(record.scale, { step: output.step, cellStep: output.cellStep }) ||
      (!resizeFrom && !equal(record.scale, await readJson(scalePath(stage))))) throw new Error('저장한 시트와 작업본의 축척이 다릅니다.')
  const drawn = record.drawn
  if (!drawn || output.cuts.length !== input.cuts.length) throw new Error('저장한 컷 검사 기록이 없습니다.')
  const checks = await readPlanChecks(stage)
  // Filled once in vain: only another width can change that.
  const unfit = (id: string): boolean => {
    const tried = checks[id]?.unfit
    return tried?.sheet === sheetHash && (tried.width === undefined || tried.width === width)
  }
  const send: string[] = []
  const cells = input.cuts.map(({ cutId, cell, regions }, i) => {
    const result = output.cuts[i]
    const check = record.checks[cutId]
    if (result.cutId !== cutId || result.cell !== cell || !check || drawn.includes(cutId) !== !!check.image ||
        !regions || parsePictureRegions(regions).length !== regions.length) throw new Error('저장한 부위 또는 컷 검사 기록이 맞지 않습니다.')
    if (gaps.includes(cutId) && check.image === (resizeFrom ? celKey(draft.document, cutId) : null) && result.drawn && !unfit(cutId)) send.push(cutId)
    const redrawFit = record.fits?.[cutId]
    if (!equal(redrawFit, result.redrawFit) || (result.drawn && !!input.cuts[i].redrawFit !== !!redrawFit) ||
        (redrawFit && (!Number.isFinite(redrawFit.step) || redrawFit.step <= 0))) {
      throw new Error('저장한 컷의 보정 배수가 다릅니다.')
    }
    // `sample` is told on the 기준 그림, the rest on the sheet's own cell.
    const placed = input.width === width ? regions : regions.map((region) => 'sample' in region && region.sample ? { ...region, sample: recentred(region.sample, input.width, width) } : region)
    return { cutId, regions: placed, ...(redrawFit && { redrawFit }) }
  })
  if (!send.length) throw new Error('저장한 시트에 채울 그림이 없습니다.')
  const kept = plan.cuts.filter(({ cutId }) => plan.drawn?.[cutId] && celKey(draft.document, cutId))
  const refs = floorReferences(settings, draft, checks)
  const unverifiedRegions = record.inputHash === undefined
  // Earlier runs could measure the edge of the foot box instead of the sole. Their bottom row is an estimate.
  const rows = refs.flatMap(({ footY }) => unverifiedRegions || footY === undefined ? [] : [footY])
  const guessedFloor = !rows.length
  if (guessedFloor) {
    for (const { cutId } of refs) {
      const box = paintedBox(await renderFrame(draft.document, { blobs: asset.blobs }, cutId, PREVIEW_KINDS))
      if (box) rows.push(box.bottom)
    }
  }
  rows.sort((a, b) => a - b)
  const fill: SavedSheet = {
    runId, sheetHash, cells, ...(resizeFrom && { resize: true }), ...(input.width !== width && { sheetWidth: input.width }), floor: rows[Math.floor(rows.length / 2)], floorKey: hashJson(refs), guessedFloor, unverifiedRegions
  }
  return { fill, send, previousScale: record.scale, kept: kept.length }
}

export async function plannedFill(asset: AssetHandle, stage: Stage, settings: MotionSettings, draft: Draft, hand?: string[]) {
  const gaps = await emptyCuts(stage, settings, draft, hand)
  if (!gaps.length) return resizeFill(asset, stage, settings, draft, hand)
  try {
    return await savedSheet(asset, stage, settings, draft, gaps)
  } catch (error) {
    return { reason: error instanceof Error && error.message.startsWith('저장한') ? error.message : '저장한 실행 파일이 없거나 기준 그림이 다릅니다.' }
  }
}

/** W145: a cut stopped for its size, when its sheet is still here and the cuts beside it say how large it should be. */
async function resizeFill(asset: AssetHandle, stage: Stage, settings: MotionSettings, draft: Draft, hand?: string[]) {
  const plan = settings.aiPlan!
  if (!plan.pose) return
  const checks = await readPlanChecks(stage)
  const off = plan.cuts.map(({ cutId }) => cutId).filter((id) => isSizeOff(checks[id], celKey(draft.document, id)))
  if (!off.length) return
  const edited = hand ?? await handEditedCuts(stage, draft, off)
  const targets = await areaTargets(asset, draft.document, settings, checks, off)
  const cuts: string[] = []
  for (const id of off) if (!edited.includes(id) && await canResize(asset, draft.document, id, targets[id])) cuts.push(id)
  if (!cuts.length) return
  const names = (await readdir(join(stage.dir, 'plan-runs'))).filter((name) => name.endsWith('.json')).sort().reverse()
  for (const name of names) {
    const record = await readJson(join(stage.dir, 'plan-runs', name)) as RunRecord
    // Held to its neighbours once already: the same drawing would come out the same.
    const own = cuts.filter((id) => record.checks[id]?.image === celKey(draft.document, id) && !record.fits?.[id])
    if (!own.length) continue
    const saved = await savedSheet(asset, stage, settings, draft, own, name.slice(0, -'.json'.length)).catch(() => null)
    if (saved) return saved
  }
}
