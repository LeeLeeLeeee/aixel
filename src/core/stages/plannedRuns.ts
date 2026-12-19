/**
 * W99 k4 ②안: the runs of an AI-planned motion. 「계획 요청」 (`motionPlan`) answers words only; 「그림 만들기」 (the first
 * `stage` run) and 「다시 그리기」 (`redo` cuts) draw one sheet of the cuts sent and hand it to the shared pixel step.
 * A result is taken only for cuts whose plan picture side and picture are still as they were when it was asked; the
 * latest times are kept (a time change never waits on a drawing).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PicturePixelsInput, PicturePixelsResult, PicturePixelsServices } from '../../shared/picturePixels'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { planKeys, planProblems } from '../../shared/motionPlan'
import type { RunChoice, RunStartRequest } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { sha256 } from '../hash'
import type { JsonValue } from '../json'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { encodePng, type Rgba } from '../png'
import { documentHash, StageStore, type DraftFile } from '../stage'
import { agyDrawSteps } from './agyDraw'
import {
  latestReference, motionReferenceImage, motionSourceKind, producerPath, readMotion, sameSource, settingsPath, type MotionSettings
} from './motions'
import {
  cutPictureChecks, draftForPlan, drawnKeys, placePlannedResult, planChecksPath, planPixelInput, planPrompt, readPlanChecks, readPlanRules,
  handEditedCuts, savePlanAnswer, sheetTable, type PlanCheckFile, type PlanRules
} from './plannedMotion'
import { graphLock, readPinned, versionRef } from './state'

/** main's shared pixel step, bound per run (`src/main/picturePixels.runPicturePixels`). */
export type RunPicturePixels = (asset: AssetHandle, stageId: string, choice: RunChoice, input: PicturePixelsInput, services: PicturePixelsServices, signal: AbortSignal) => Promise<PicturePixelsResult>

/** What a planned drawing run sends: the cuts, and the scale of the sheet the draft's other cuts came from. */
/** `rebase`: 「새 기준으로 만들기」 — every cut drawn again from the new 기준 그림, the draft started over on it. */
export interface PlannedRun { send: string[]; previousScale?: { step: number; cellStep: number }; rebase?: true }

interface PlannedPrepared {
  asset: AssetHandle
  stage: StageStore<PixelDocument>
  settings: MotionSettings
  task: RunStartRequest['task']
  worker: RunStartRequest['worker']
  draft: DraftFile<PixelDocument> | null
  inputs: MotionSettings['source'][]
  latestAtStart?: MotionSettings['source']
  aiDraft: { from: 'draft' } | { from: 'document'; document: PixelDocument; inputs: MotionSettings['source'][] } | null
  planned?: PlannedRun
  resourceRoot: string
  pythonPath: string
}

const scalePath = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'plan-scale.json')
const runRecordPath = (stage: StageStore<PixelDocument>, runId: string): string => join(stage.dir, 'plan-runs', `${runId}.json`)
type RunRecord = { checks: PlanCheckFile; scale: { step: number; cellStep: number } }

/** The cuts a 「그림 만들기」 or 「다시 그리기」 sends, checked against the plan (nothing is drawn from a plan with problems). */
export async function preparePlannedDraw(prepared: PlannedPrepared): Promise<PlannedRun> {
  const { settings, task, draft, stage } = prepared
  const plan = settings.aiPlan
  if (!plan || plan.state !== 'ready') throw new Error('AI 계획을 받은 뒤 그림을 만듭니다.')
  const rules = readPlanRules(prepared.resourceRoot)
  const problems = planProblems(plan.cuts, rules)
  if (problems.length) {
    const where = (id: string | null) => id ? `${plan.cuts.findIndex(({ cutId }) => cutId === id) + 1}번 컷 · ` : ''
    throw new Error(`계획을 고친 뒤 그림을 만듭니다: ${problems.map((p) => `${where(p.cutId)}${p.text}`).join(' / ')}`)
  }
  const previousScale = await exists(scalePath(stage)) ? await readJson(scalePath(stage)) as { step: number; cellStep: number } : undefined
  if (task.kind === 'stage') {
    const all = plan.cuts.map(({ cutId }) => cutId)
    if (!draft) return { send: all }
    // The draft was drawn on an older 기준 그림 and the new one was picked (「새 기준 고르기」): one new sheet.
    if (draft.origin?.inputs[0] && !sameSource(draft.origin.inputs[0], settings.source)) return { send: all, rebase: true }
    throw new Error('이미 그린 동작입니다. 바뀐 컷은 「다시 그리기」로 보냅니다.')
  }
  if (task.kind !== 'redo' || task.redo.kind !== 'cuts' || !draft) throw new Error('다시 그릴 컷을 골라 주세요.')
  const { frameIds } = task.redo
  if (!frameIds.length || new Set(frameIds).size !== frameIds.length || frameIds.some((id) => !plan.cuts.some(({ cutId }) => cutId === id))) {
    throw new Error('다시 그릴 컷을 계획에서 골라 주세요.')
  }
  if (!task.redo.overwriteHand) {
    const hand = await handEditedCuts(stage, draft, frameIds)
    if (hand.length) throw new Error(`손질한 컷 ${hand.map((id) => `${plan.cuts.findIndex(({ cutId }) => cutId === id) + 1}번`).join(', ')}이 들어 있습니다. 「손질한 컷도」를 켜야 덮어씁니다.`)
  }
  return { send: frameIds, ...(previousScale && { previousScale }) }
}

/** The character's confirmed 모형 as a picture, or null without one. */
async function modelPicture(asset: AssetHandle): Promise<Uint8Array | null> {
  if (!asset.meta.mannequin) return null
  const model = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
  if (!model?.document.frames.length) return null
  return encodePng(await renderFrame(model.document, { blobs: asset.blobs }, model.document.frames[0].id, PREVIEW_KINDS))
}

async function baseImage(prepared: PlannedPrepared): Promise<{ document: PixelDocument; image: Rgba; png: Uint8Array }> {
  const document = (await readPinned(prepared.asset, prepared.inputs[0])).document
  const image = await motionReferenceImage(prepared.asset, document)
  return { document, image, png: encodePng(image) }
}

/** The plan run's request (base picture attached) and the drawing run's (base, neighbours read only, the sheet table). */
/** The CLI request a planned run makes (the runner's `prepareStageCli` answer). */
export interface PlannedCli { prompt: string; write?: boolean; imagesOnly?: boolean; images?: string[]; command?: string[]; draws?: number; repeatOnce?: boolean; withMcp?: boolean }

export async function preparePlannedCli(prepared: PlannedPrepared, folder: string): Promise<PlannedCli> {
  const { settings } = prepared
  const plan = settings.aiPlan!
  await mkdir(join(folder, 'out'), { recursive: true })
  const base = await baseImage(prepared)
  if (prepared.task.kind === 'motionPlan') {
    await writeFile(join(folder, 'base.png'), base.png)
    // A confirmed 모형, when the character has one, goes along as a reference for the body's proportions.
    const model = await modelPicture(prepared.asset)
    if (model) await writeFile(join(folder, 'model.png'), model)
    const prompt = await planPrompt(prepared.resourceRoot, settings, plan.reference.name, readPlanRules(prepared.resourceRoot), !!model)
    await writeFile(join(folder, 'prompt.txt'), prompt)
    return { images: [join(folder, 'base.png'), ...(model ? [join(folder, 'model.png')] : [])], imagesOnly: true, prompt }
  }
  const run = prepared.planned!
  await writeFile(join(folder, 'reference-01.png'), base.png)
  const references = [join(folder, 'reference-01.png')]
  // A redraw shows the cuts around the ones sent (a loop's last and first are neighbours), read only.
  if (prepared.draft && prepared.task.kind === 'redo') {
    const ids = plan.cuts.map(({ cutId }) => cutId)
    const near = new Set<string>()
    for (const id of run.send) {
      const i = ids.indexOf(id)
      for (const j of [i - 1, i + 1]) {
        const k = settings.request.loop ? (j + ids.length) % ids.length : j
        if (k >= 0 && k < ids.length && !run.send.includes(ids[k])) near.add(ids[k])
      }
    }
    for (const id of ids.filter((cut) => near.has(cut))) {
      const image = await renderFrame(prepared.draft.document, { blobs: prepared.asset.blobs }, id, PREVIEW_KINDS)
      const file = join(folder, `neighbor-${ids.indexOf(id) + 1}.png`)
      await writeFile(file, encodePng(image))
      references.push(file)
    }
  }
  const guide = await readFile(join(prepared.resourceRoot, 'resources', 'stages', 'motion-sheet.md'), 'utf8')
  const { request } = settings
  const prompt = [
    guide.trim(), '',
    `동작: 「${request.name}」 · 반복 ${request.loop ? '예' : '아니요'}${plan.loopText && request.loop ? ` · 끝에서 처음으로: ${plan.loopText}` : ''}`,
    sheetTable(plan, run.send),
    references.length > 1 ? `이웃 컷(읽기만): ${references.slice(1).map((file) => file.split('/').at(-1)).join(', ')}` : '',
    '생성한 시트를 out/candidate-1.png에 저장합니다.'
  ].filter(Boolean).join('\n')
  await writeFile(join(folder, 'prompt.txt'), prompt)
  const command = [join(prepared.resourceRoot, 'resources', 'stages', 'gen.sh'), folder, '1']
  const { worker } = prepared
  if (worker.type === 'cli' && worker.choice.tool === 'agy') return { imagesOnly: false, write: true, draws: 1, prompt: `${prompt}\n\n${agyDrawSteps(1, references)}` }
  const tool = worker.type === 'cli' ? worker.choice.tool : null
  return {
    imagesOnly: false, write: true,
    images: tool === 'codex' ? references : undefined,
    command: tool === 'claude' ? command : undefined,
    prompt: tool === 'claude' ? `${prompt}\n이번 실행에서는 "${command[0]}" "${folder}" 1 명령을 한 번 실행하세요.` : `${prompt}\n내장 image_gen을 사용해 첨부 참조로 직접 그립니다.`
  }
}

/**
 * The plan answer saved as the plan, or the sheet through the shared pixel step: its cuts put on the run's document
 * (cut ids, not sheet order) and its checks and scale kept with the run for 받기.
 */
export async function completePlannedCli(prepared: PlannedPrepared, folder: string, message: string | null, guard: () => void, runId: string | undefined, pixels: RunPicturePixels | undefined): Promise<PixelDocument | null> {
  if (prepared.task.kind === 'motionPlan') {
    await savePlanAnswer(prepared.stage, prepared.asset, message, readPlanRules(prepared.resourceRoot), runId ?? '', guard)
    return null
  }
  if (!pixels) throw new Error('공통 픽셀 처리를 찾을 수 없습니다.')
  if (prepared.worker.type !== 'cli') throw new Error('시트를 그린 모델이 없습니다.')
  const sheet = join(folder, 'out', 'candidate-1.png')
  if (!(await exists(sheet))) throw new Error('그린 시트(out/candidate-1.png)가 없습니다.')
  const run = prepared.planned!
  const base = await baseImage(prepared)
  const reference = join(folder, 'reference-01.png')
  const input = planPixelInput({
    plan: prepared.settings.aiPlan!, send: run.send, loop: prepared.settings.request.loop,
    reference: { path: reference, hash: sha256(base.png) }, width: base.document.width, height: base.document.height,
    base: base.image, palette: base.document.palette, ...(run.previousScale && { previousScale: run.previousScale })
  })
  const abort = new AbortController()
  const result = await pixels(prepared.asset, prepared.stage.stageId, prepared.worker.choice, input, {
    folder: join(folder, 'pixels'), resourceRoot: prepared.resourceRoot, pythonPath: prepared.pythonPath,
    // The sheet is drawn already: the step reads it, it never asks for another (pxdesign 「실행」).
    picture: async () => sheet
  }, abort.signal)
  guard()
  if (prepared.aiDraft?.from !== 'document') throw new Error('그림을 넣을 동작 작업본을 찾을 수 없습니다.')
  const placed = await placePlannedResult(prepared.asset, prepared.aiDraft.document, result, run.send)
  if (runId) await writeJsonAtomic(runRecordPath(prepared.stage, runId), { checks: placed.checks, scale: { step: result.step, cellStep: result.cellStep } } satisfies RunRecord as unknown as JsonValue)
  return placed.document
}

const celOf = (document: PixelDocument | undefined, cutId: string): string | null => {
  for (const layer of document?.layers ?? []) {
    if (layer.kind === 'pixel' && layer.visible && layer.cels[cutId]) {
      const { image, x, y } = layer.cels[cutId]
      return `${image.hash}:${x}:${y}`
    }
  }
  return null
}

/**
 * 받기: the sent cuts whose plan picture side and picture are still as at the start are put on the draft as it is now
 * (its latest times and order); the rest are left and named. A first drawing makes the draft.
 */
export async function acceptPlannedRun(prepared: PlannedPrepared, document: PixelDocument, runId: string, guard?: () => void): Promise<string[]> {
  const { asset, stage } = prepared
  const run = prepared.planned!
  const frozen = prepared.settings.aiPlan!
  let left: string[] = []
  await graphLock(asset, async () => {
    guard?.()
    const settings = await readMotion(stage)
    const latest = await latestReference(asset, motionSourceKind(settings), settings.dir)
    if (!latest || !sameSource(prepared.latestAtStart ?? prepared.inputs[0], versionRef(asset, latest)) || !sameSource(settings.source, prepared.settings.source)) {
      throw new Error('실행 중에 기준 그림이 바뀌었습니다. 다시 그려 주세요.')
    }
    if (!settings.aiPlan || settings.aiPlan.state !== 'ready') throw new Error('AI 계획이 사라졌습니다.')
    const nowKeys = planKeys(settings.aiPlan.cuts, settings.request.loop)
    const thenKeys = planKeys(frozen.cuts, prepared.settings.request.loop)
    const current = await stage.hasDraft() ? await stage.readDraft() : null
    if (!!current !== !!prepared.draft) throw new Error('실행 중에 작업본이 바뀌었습니다. 다시 그려 주세요.')
    const take = run.send.filter((id) => nowKeys[id] && nowKeys[id] === thenKeys[id] && celOf(current?.document, id) === celOf(prepared.draft?.document, id))
    left = run.send.filter((id) => !take.includes(id))
    if (!take.length) throw new Error('보낸 뒤 계획이나 그림이 바뀌어 받을 컷이 없습니다. 바뀐 컷을 다시 그려 주세요.')
    const record = await exists(runRecordPath(stage, runId)) ? await readJson(runRecordPath(stage, runId)) as RunRecord : null
    const start = current?.document ?? document
    const next = draftForPlan(start, settings.aiPlan.cuts, settings.request.name, settings.request.loop, current ? 'draft' : 'plan')
    const layer = next.layers.find((item) => item.kind === 'pixel' && item.visible)
    if (!layer || layer.kind !== 'pixel') throw new Error('그림을 넣을 보이는 픽셀 레이어가 없습니다.')
    for (const id of run.send) {
      for (const item of next.layers) if (item.kind === 'pixel' && item.visible && (take.includes(id) || !current || run.rebase)) delete item.cels[id]
      if (!take.includes(id)) continue
      const cel = document.layers.flatMap((item) => item.kind === 'pixel' && item.visible && item.cels[id] ? [item.cels[id]] : [])[0]
      if (cel) layer.cels[id] = structuredClone(cel)
    }
    await writeJsonAtomic(producerPath(stage, runId), { tool: 'codex', kind: 'draw', frameIds: next.frames.map(({ id }) => id), poses: settings.aiPlan.cuts.map(({ poseText }) => poseText) })
    if (!current || run.rebase) {
      await stage.replaceDraft(next, `run:${runId}`, { inputs: prepared.inputs, startedFrom: prepared.inputs[0], runId }, current, guard)
    } else if (documentHash(next) !== documentHash(current.document)) {
      const changes = changesBetween(current.document, next)
      await stage.saveEdit({ author: `run:${runId}`, reason: '계획한 컷 그리기', baseHash: documentHash(current.document), changes, guard })
    }
    // A rebase starts the drawn record over: the cuts of the old 기준 그림 are no longer in the draft.
    const drawnFrom = run.rebase ? { ...settings.aiPlan, drawn: {} } : settings.aiPlan
    const nextSettings: MotionSettings = { ...settings, aiPlan: { ...settings.aiPlan, drawn: drawnKeys(drawnFrom, settings.request.loop, take.filter((id) => celOf(next, id))) } }
    await writeJsonAtomic(settingsPath(stage), nextSettings as unknown as JsonValue)
    if (record) {
      const saved = run.rebase ? {} : await readPlanChecks(stage)
      for (const id of take) if (record.checks[id]) saved[id] = record.checks[id]
      await writeJsonAtomic(planChecksPath(stage), saved as unknown as JsonValue)
      await writeJsonAtomic(scalePath(stage), record.scale as unknown as JsonValue)
    }
  })
  await recordPlannedNotes(prepared.asset, stage, readPlanRules(prepared.resourceRoot))
  return left
}

function changesBetween(before: PixelDocument, after: PixelDocument) {
  const changes: { type: 'value'; path: (string | number)[]; before: JsonValue; after: JsonValue }[] = []
  const value = (path: (string | number)[], a: unknown, b: unknown): void => {
    if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ type: 'value', path, before: a as JsonValue, after: b as JsonValue })
  }
  value(['frames'], before.frames, after.frames)
  value(['tags'], before.tags, after.tags)
  before.layers.forEach((layer, i) => {
    const other = after.layers[i]
    if (layer.kind === 'pixel' && other?.kind === 'pixel') value(['layers', i, 'cels'], layer.cels, other.cels)
  })
  return changes
}

/**
 * 「다시 검사」 and after 받기: each cut's own picture checks (height and footing against the 기준, colors off the
 * palette, missing), written per cel so a cut painted later is checked again.
 */
export async function recordPlannedNotes(asset: AssetHandle, stage: StageStore<PixelDocument>, rules: Pick<PlanRules, 'heightTolerance' | 'footTolerance'>): Promise<void> {
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    if (!settings.aiPlan || !(await stage.hasDraft())) return
    const draft = await stage.readDraft()
    const used = draft.origin?.inputs[0] ?? settings.source
    const base = await motionReferenceImage(asset, (await readPinned(asset, used)).document)
    const saved = await readPlanChecks(stage)
    const notes: PlanCheckFile = {}
    for (const cut of settings.aiPlan.cuts) {
      const image = await renderFrame(draft.document, { blobs: asset.blobs }, cut.cutId, PREVIEW_KINDS)
      const own = cutPictureChecks(image, cut, draft.document.palette, base, rules).filter(({ level }) => level === 'note')
      const key = celOf(draft.document, cut.cutId)
      const earlier = saved[cut.cutId]?.image === key ? saved[cut.cutId].items.filter((item) => !own.some((o) => o.text === item.text)) : []
      notes[cut.cutId] = { image: key, items: [...earlier.filter((item) => !isAppNote(item.text)), ...own] }
    }
    await writeJsonAtomic(planChecksPath(stage), notes as unknown as JsonValue)
  })
}

const isAppNote = (text: string): boolean => /^(키 \d+칸|발 접점 \d+칸|뜬 컷인데)/.test(text)
