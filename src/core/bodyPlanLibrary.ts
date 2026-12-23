/**
 * M11b 몸 틀 in the library: user plans started from an example or another plan, their 체형 값 and 치수 changed in a
 * draft, and confirmed versions that never change (design v4 2-8, 2-9). The plans the app has stay in the app.
 *
 *   mannequin/bodies/<id>/draft.json, versions/v<N>.json
 *
 * Opening a library sets its confirmed versions as that library's plans (`setLibraryBodyPlans`), so a model, pose set
 * or motion reads its plan by id and version wherever it is read.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ASSET_BODY_EXAMPLES, BODY_EXAMPLES, SIZE_RANGE, bodyPlan, bodyPlanIds, builtInBodyPlanSource, isBuiltInBodyPlan, latestBodyPlan, readBodyPlan
} from '../shared/bodyPlan'
import { bodiesDir, draftPath, isPlanId, loadLibraryBodyPlans, PLAN_ID_MAX, planDir, planIds, readVersion, versionPath, versions } from './bodyPlanStore'
import type { BodyPlanAction, BodyPlanDraft, BodyPlanEdit, BodyPlanItem, BodyPlanList, BodyPlanSketchSource, BodyPlanSource, BodyPlanView } from '../shared/mannequinLibrary'
import { openAsset } from './asset'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { hashJson } from './hash'
import { asRecord } from '../shared/json'
import { listAssetIds, type Library } from './library'
import { resizeBodyPart, toParts, editStructure } from '../shared/bodyPlanEdit'
import { gameSizeProblem, MEASURE_WORDS, timesText, type BodyGameSize } from '../shared/bodySize'
import { buildBodyPlan } from '../shared/partsToBody'
import { draftPlan, FROM_MODEL_WHY, partsDraftReport, partsFit, partsSourceProblem, readPartsSource } from './partsToBody'
import type { AssetHandle } from './asset'
import type { PartsBodyStatus } from '../shared/stages'
import type { BodySketchOrigin } from '../shared/bodySketch'
import { readBodySketch } from './bodySketchStore'
import { sketchToBody } from './sketchToBody'
import { bodyRestHeight } from '../shared/mannequinModel'

type Raw = Record<string, unknown>

/** M11f 편집 기록: a step back holds the document before it and its words. */
interface Step {
  document: Raw
  reason: string
  /** M12d: the AI run that made it; that run's later changes join this step instead of adding more. */
  run?: string
}

interface DraftFile {
  schemaVersion: 1
  document: Raw
  undo?: Step[]
  redo?: Step[]
  /** M12d: started from this character's 06 (design-m12d 3-2); its fit is worked out again at 확정. */
  forAsset?: { assetId: string }
  fromSketch?: BodySketchOrigin
}

/** Steps kept to take back. */
const HISTORY = 100

interface VersionFile {
  schemaVersion: 1
  version: number
  confirmedAt: string
  hash: string
  document: Raw
}

export { loadLibraryBodyPlans }

/** The 「몸 틀」 group: the app's plans, the library's, the confirmed documents for the window and the examples. */
export async function listBodyPlans(lib: Library): Promise<BodyPlanList> {
  const read = await loadLibraryBodyPlans(lib)
  const items: BodyPlanItem[] = []
  for (const id of bodyPlanIds().filter(isBuiltInBodyPlan)) {
    const plan = latestBodyPlan(id)!
    items.push({ id, label: plan.label, builtIn: true, version: plan.version, confirmed: { label: plan.label, parts: plan.parts.length }, parts: plan.parts.length, from: null, problem: null, broken: [] })
  }
  for (const id of await planIds(lib)) {
    if (isBuiltInBodyPlan(id)) continue
    const mine = read.filter((entry) => entry.id === id)
    const newest = mine.filter((entry) => entry.plan).at(-1)?.plan ?? null
    const broken = mine.flatMap((entry) => (entry.problem ? [`v${entry.version}.json: ${entry.problem}`] : []))
    const confirmed = newest ? { label: newest.label, parts: newest.parts.length } : null
    try {
      const plan = readBodyPlan((await readDraft(lib, id)).document, id)
      items.push({ id, label: plan.label, builtIn: false, version: newest?.version ?? null, confirmed, parts: plan.parts.length, from: plan.from ?? null, problem: null, broken })
    } catch (error) {
      items.push({ id, label: newest?.label ?? id, builtIn: false, version: newest?.version ?? null, confirmed, parts: 0, from: null, problem: error instanceof Error ? error.message : String(error), broken })
    }
  }
  const documents = read.flatMap((entry) => (entry.document ? [entry.document] : []))
  return { items, documents, examples: BODY_EXAMPLES.map(({ id, label, note }) => ({ id, label, note })) }
}

async function readDraft(lib: Library, id: string): Promise<DraftFile> {
  const path = draftPath(lib, id)
  if (!(await exists(path))) throw new Error(`몸 틀이 없습니다: ${id}`)
  const file = asRecord(await readJson(path), path)
  const steps = (value: unknown): Step[] => (Array.isArray(value) ? value : []).flatMap((s) => {
    const step = s && typeof s === 'object' ? s as Raw : null
    if (!step || !step.document || typeof step.document !== 'object' || typeof step.reason !== 'string') return []
    return [{ document: step.document as Raw, reason: step.reason, ...(typeof step.run === 'string' ? { run: step.run } : {}) }]
  })
  const owner = file.forAsset && typeof file.forAsset === 'object' ? (file.forAsset as Raw).assetId : undefined
  const sketch = file.fromSketch && typeof file.fromSketch === 'object' ? file.fromSketch as Raw : null
  return {
    schemaVersion: 1, document: asRecord(file.document, `${path} document`), undo: steps(file.undo), redo: steps(file.redo),
    ...(typeof owner === 'string' ? { forAsset: { assetId: owner } } : {}),
    ...(sketch && typeof sketch.sketchId === 'string' && typeof sketch.candidateId === 'string' && sketch.fit && typeof sketch.fit === 'object'
      ? { fromSketch: sketch as unknown as BodySketchOrigin } : {})
  }
}

/** The plan already started from this character's 06, or null. */
export async function planForAsset(lib: Library, assetId: string): Promise<string | null> {
  for (const id of await planIds(lib)) {
    const draft = await readDraft(lib, id).catch(() => null)
    if (draft?.forAsset?.assetId === assetId) return id
  }
  return null
}

/**
 * M12d 「부위로 몸 틀 초안 만들기」 (design-m12d 1-1, 3-2): the rule draft of a character's confirmed 06, every AI value
 * at its default. Pressed again for the same character, the draft goes onto that plan as one more undo step.
 */
/** W75 size 리뷰 6: a plan built again from parts keeps the game size it had or the character's. */
export function withGameSize(size: BodyGameSize | null | undefined): { gameSize?: BodyGameSize | null } {
  if (size === null) return { gameSize: null }
  return size ? { gameSize: { measure: size.measure, times: size.times } } : {}
}

/**
 * The game size a plan built again keeps: its own, set or removed on purpose (두 번째 리뷰 6: `null` stays removed),
 * else the character's. A plan that never had the field takes the character's.
 */
export function keptGameSize(document: Raw, character: BodyGameSize | null): BodyGameSize | null | undefined {
  return Object.hasOwn(document, 'gameSize') ? (document.gameSize as BodyGameSize | null) : character ?? undefined
}

async function startFromParts(lib: Library, assetId: string, label: string): Promise<string> {
  const asset = await openAsset(lib, assetId)
  const source = await readPartsSource(asset)
  const name = label.trim() || `${asset.meta.name} 몸`
  const existing = await planForAsset(lib, assetId)
  const id = existing ?? freeId(source.start?.template ?? 'body', new Set([...await planIds(lib), ...bodyPlanIds()]))
  const document: Raw = { ...buildBodyPlan(source.input, { label: name }, source.start, id), id, version: 1, label: name, ...withGameSize(source.gameSize ?? undefined) }
  readBodyPlan(document, name)
  if (existing) {
    const view = await openBodyPlan(lib, existing)
    const kept = { ...document, label: String(view.document.label), ...withGameSize(keptGameSize(view.document, source.gameSize)) }
    await actBodyPlan(lib, existing, { type: 'replace', hash: view.hash, document: kept, reason: '규칙 초안(부위에서 다시)' })
    return existing
  }
  await mkdir(join(planDir(lib, id), 'versions'), { recursive: true })
  await writeJsonAtomic(draftPath(lib, id), { schemaVersion: 1, document, forAsset: { assetId } } satisfies DraftFile)
  return id
}

const startingSketch = new Map<string, Promise<unknown>>()

/** Build a draft from a selected drawing; choosing the same candidate again is one undoable replacement. */
export function startBodyPlanFromSketch(
  lib: Library, label: string, source: { sketchId: string; candidateId: string }, png: Uint8Array, structure: unknown,
  volume: Uint8Array | null = null
): Promise<string> {
  const next = (startingSketch.get(lib.root) ?? Promise.resolve()).catch(() => undefined)
    .then(() => makeBodyPlanFromSketch(lib, label, source, png, structure, volume))
  startingSketch.set(lib.root, next)
  return next
}

async function makeBodyPlanFromSketch(
  lib: Library, label: string, source: { sketchId: string; candidateId: string }, png: Uint8Array, structure: unknown,
  volume: Uint8Array | null
): Promise<string> {
  if (!source.sketchId || !source.candidateId) throw new Error('그림 후보가 없습니다')
  const name = label.trim()
  if (!name) throw new Error('몸 틀 이름을 적어 주세요')
  await loadLibraryBodyPlans(lib)
  const ids = await planIds(lib)
  let existing: string | undefined
  for (const id of ids) {
    const origin = (await readDraft(lib, id).catch(() => null))?.fromSketch
    if (origin?.sketchId === source.sketchId && origin.candidateId === source.candidateId) { existing = id; break }
  }
  const { input, choices } = sketchToBody(png, structure)
  const id = existing ?? freeId('body', new Set([...ids, ...bodyPlanIds()]))
  const view = existing ? await openBodyPlan(lib, existing) : null
  const document: Raw = buildBodyPlan(input, { label: view ? String(view.document.label) : name, parts: choices }, null, id)
  readBodyPlan(document, name)
  if (view) {
    await actBodyPlan(lib, id, { type: 'replace', hash: view.hash, document, reason: '그림에서 다시 짓기' })
    return id
  }
  const plan = draftPlan({ id, document })
  const fit = partsFit(plan, { input })
  const fromSketch: BodySketchOrigin = { ...source, restHeight: bodyRestHeight(plan, {}), fit: { ...fit, width: input.width, height: input.height } }
  await mkdir(bodiesDir(lib), { recursive: true })
  const dir = planDir(lib, id)
  await mkdir(dir)
  try {
    await mkdir(join(dir, 'versions'))
    await writeFile(join(dir, 'sketch.png'), png)
    if (volume) await writeFile(join(dir, 'sketch-volume.png'), volume)
    await writeJsonAtomic(join(dir, 'sketch.json'), structure)
    await writeJsonAtomic(draftPath(lib, id), { schemaVersion: 1, document, fromSketch } satisfies DraftFile)
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
  return id
}

/** 「새 몸 틀」: a user plan copied from an example or a plan version, named `label`; returns its id. */
export async function startBodyPlan(lib: Library, source: BodyPlanSource, label: string): Promise<string> {
  await loadLibraryBodyPlans(lib)
  if ('parts' in source) return startFromParts(lib, source.parts, label)
  let raw: Raw
  let from: { id: string; version: number } | null
  let base: string
  if ('example' in source) {
    const example = BODY_EXAMPLES.find((e) => e.id === source.example)
    if (!example) throw new Error(`예시 몸이 없습니다: ${source.example}`)
    raw = example.plan
    from = exampleOrigin(raw)
    base = example.id
  } else {
    const { id, version } = source.plan
    if (!bodyPlan(id, version)) throw new Error(`이 앱에 없는 몸 틀 ${id} ${version}판입니다`)
    raw = builtInBodyPlanSource(id, version) ?? await readVersion(lib, id, version)
    from = { id, version }
    base = id
  }
  const name = label.trim() || String(raw.label)
  const used = new Set([...await planIds(lib), ...bodyPlanIds()])
  await mkdir(bodiesDir(lib), { recursive: true })
  while (true) {
    const id = freeId(base, used)
    const dir = planDir(lib, id)
    const document: Raw = { ...structuredClone(raw), id, version: 1, label: name, from }
    readBodyPlan(document, name)
    try {
      await mkdir(dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      used.add(id)
      continue
    }
    try {
      await mkdir(join(dir, 'versions'))
      await writeJsonAtomic(draftPath(lib, id), { schemaVersion: 1, document } satisfies DraftFile)
      return id
    } catch (error) {
      await rm(dir, { recursive: true, force: true })
      throw error
    }
  }
}

/**
 * 리뷰 8: an id for a copy of `base` that the list reads back: a copy of `dragon-3` is `dragon-4`, not `dragon-3-2`,
 * and the name is cut to leave room for the number.
 */
function freeId(base: string, used: Set<string>): string {
  const stem = base.replace(/-\d+$/, '').slice(0, PLAN_ID_MAX - 5).replace(/-+$/, '') || 'body'
  for (let n = 1; n < 10_000; n++) {
    const id = n === 1 ? stem : `${stem}-${n}`
    if (!used.has(id) && isPlanId(id)) return id
  }
  throw new Error(`${stem}로 시작하는 몸 틀이 너무 많습니다`)
}

function draftOf(document: Raw): BodyPlanDraft {
  const plan = readBodyPlan(document, '작업본')
  const parts = (toParts(document).parts as Raw[]).map((p) => {
    const size = p.size as { length: number; thick: number } | undefined
    const id = String(p.id)
    return { id, label: plan.parts.find((d) => d.id === id)?.label.replace(/^왼 /, '') ?? id, pair: p.pair === true, size: size ?? { length: 1, thick: 1 } }
  })
  return { label: plan.label, body: plan.body.map((b) => ({ ...b })), parts }
}

/** Characters whose meta names this plan, with the version each reads. */
async function users(lib: Library, id: string): Promise<BodyPlanView['users']> {
  const out: BodyPlanView['users'] = []
  for (const assetId of await listAssetIds(lib)) {
    try {
      const asset = await openAsset(lib, assetId)
      if (asset.meta.bodyPlan?.id === id) out.push({ assetId, name: asset.meta.name, version: asset.meta.bodyPlan.version })
    } catch { /* An asset that cannot be read is listed on the library screen with its reason. */ }
  }
  return out
}

export async function openBodyPlan(lib: Library, id: string): Promise<BodyPlanView> {
  await loadLibraryBodyPlans(lib)
  const { document, undo, redo, forAsset, fromSketch } = await readDraft(lib, id)
  const list = await versions(lib, id)
  const version = list.at(-1) ?? null
  const hash = hashJson(document)
  const same = version !== null && hashJson({ ...await readVersion(lib, id, version), version: null }) === hashJson({ ...document, version: null })
  const draft = draftOf(document)
  let sketch = fromSketch ?? null
  if (fromSketch && !fromSketch.restHeight) {
    const dir = planDir(lib, id)
    const original = await Promise.all([readFile(join(dir, 'sketch.png')), readJson(join(dir, 'sketch.json'))])
      .then(([png, structure]) => {
        const { input, choices } = sketchToBody(png, structure)
        const document = buildBodyPlan(input, { label: draft.label, parts: choices }, null, id)
        return bodyRestHeight(draftPlan({ id, document }), {})
      }).catch(() => null)
    if (original) sketch = { ...fromSketch, restHeight: original }
  }
  return {
    id, draft, document, hash, undoReason: undo?.at(-1)?.reason ?? null, redoReason: redo?.at(-1)?.reason ?? null,
    version, next: (version ?? 0) + 1, confirmWhy: same ? '이미 확정한 판입니다.' : null,
    from: (document.from as BodyPlanView['from'] | undefined) ?? null, users: await users(lib, id), forAsset: forAsset ?? null,
    fromSketch: sketch
  }
}

/** Read the saved original once, independently of the draft updates made while editing. */
export async function readBodyPlanSketchSource(lib: Library, id: string): Promise<BodyPlanSketchSource> {
  const { fromSketch } = await readDraft(lib, id)
  if (!fromSketch) return { png: null, volume: null, request: null }
  const [image, volume, meta] = await Promise.all([
    readFile(join(planDir(lib, id), 'sketch.png')).catch(() => null),
    readFile(join(planDir(lib, id), 'sketch-volume.png')).catch(() => null),
    readBodySketch(lib.root, fromSketch.sketchId).catch(() => null)
  ])
  const url = (bytes: Buffer | null) => (bytes ? `data:image/png;base64,${bytes.toString('base64')}` : null)
  return { png: url(image), volume: url(volume), request: meta?.request ?? null }
}

const writing = new Map<string, Promise<unknown>>()

function exampleOrigin(plan: Raw): { id: string; version: number } {
  return (plan.from as { id: string; version: number } | null | undefined) ?? { id: String(plan.id), version: Number(plan.version) }
}

/** Use an already confirmed copy of the example, or confirm a fresh copy without touching any existing draft. */
export async function useBodyExample(lib: Library, id: string): Promise<{ id: string; version: number }> {
  const example = ASSET_BODY_EXAMPLES.find((entry) => entry.id === id)
  if (!example) throw new Error('이 예시 몸 틀을 찾을 수 없습니다')
  const key = bodiesDir(lib)
  const next = (writing.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const expected = hashJson({ ...example.plan, id, version: 1, from: exampleOrigin(example.plan) })
    const existing = (await loadLibraryBodyPlans(lib)).find(({ document }) =>
      document && hashJson({ ...document, id, version: 1 }) === expected)
    if (existing) return { id: existing.id, version: existing.version }
    const planId = await startBodyPlan(lib, { example: id }, '')
    const { hash } = await openBodyPlan(lib, planId)
    const saved = await actBodyPlan(lib, planId, { type: 'confirm', hash })
    return { id: planId, version: saved.version! }
  })
  writing.set(key, next)
  try {
    return await next
  } finally {
    if (writing.get(key) === next) writing.delete(key)
  }
}

/** One edit or 확정 against the draft the person saw (`hash`), one at a time per plan. */
export function actBodyPlan(lib: Library, id: string, action: BodyPlanAction): Promise<BodyPlanView> {
  const key = planDir(lib, id)
  const next = (writing.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => act(lib, id, action))
  writing.set(key, next)
  return next
}

async function act(lib: Library, id: string, action: BodyPlanAction): Promise<BodyPlanView> {
  const draft = await readDraft(lib, id)
  if (hashJson(draft.document) !== action.hash) throw new Error('그사이 몸 틀이 바뀌었습니다. 다시 읽고 고쳐 주세요.')
  const list = await versions(lib, id)
  const next = (list.at(-1) ?? 0) + 1
  if (action.type === 'confirm') {
    const view = await openBodyPlan(lib, id)
    if (view.confirmWhy) throw new Error(view.confirmWhy)
    const document = { ...draft.document, version: next }
    readBodyPlan(document, `${id} v${next}`)
    await writeJsonAtomic(versionPath(lib, id, next), { schemaVersion: 1, version: next, confirmedAt: new Date().toISOString(), hash: hashJson(document), document } satisfies VersionFile)
    await writeJsonAtomic(draftPath(lib, id), { ...draft, document } satisfies DraftFile)
    await loadLibraryBodyPlans(lib)
    return openBodyPlan(lib, id)
  }
  const undo = draft.undo ?? []
  const redo = draft.redo ?? []
  const owner = { ...(draft.forAsset ? { forAsset: draft.forAsset } : {}), ...(draft.fromSketch ? { fromSketch: draft.fromSketch } : {}) }
  if (action.type === 'undo' || action.type === 'redo') {
    const [from, to] = action.type === 'undo' ? [undo, redo] : [redo, undo]
    const step = from.at(-1)
    if (!step) throw new Error(action.type === 'undo' ? '되돌릴 편집이 없습니다.' : '다시 할 편집이 없습니다.')
    // The version number stays the draft's: a step from before 확정 does not take the plan back to an older version.
    const document = { ...step.document, version: draft.document.version }
    const back = [...to, { ...step, document: draft.document }].slice(-HISTORY)
    await writeJsonAtomic(draftPath(lib, id), {
      schemaVersion: 1, document, ...(action.type === 'undo' ? { undo: from.slice(0, -1), redo: back } : { undo: back, redo: from.slice(0, -1) }), ...owner
    } satisfies DraftFile)
    return openBodyPlan(lib, id)
  }
  const { document, reason } = action.type === 'replace' ? replaced(draft.document, action) : edited(draft.document, action.edit)
  readBodyPlan(document, '고친 몸 틀')
  // An AI run's changes are one step back to before the run (design-m12d 이어서 3).
  const run = action.run
  const top = undo.at(-1)
  const steps = run && top?.run === run
    ? [...undo.slice(0, -1), { ...top, reason: `AI 실행 묶음: ${reason}` }]
    : [...undo, { document: draft.document, reason, ...(run ? { run } : {}) }].slice(-HISTORY)
  await writeJsonAtomic(draftPath(lib, id), { schemaVersion: 1, document, undo: steps, redo: [], ...owner } satisfies DraftFile)
  return openBodyPlan(lib, id)
}

/** M12d: a whole new document (an AI draft); the plan keeps its id and version, the checks run after. */
function replaced(document: Raw, action: Extract<BodyPlanAction, { type: 'replace' }>): { document: Raw; reason: string } {
  if (!action.reason.trim()) throw new Error('바꾸는 이유를 적어 주세요')
  return { document: { ...structuredClone(action.document), id: document.id, version: document.version }, reason: action.reason.trim() }
}

function finite(n: unknown, what: string): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${what}에는 숫자를 넣습니다`)
  return n
}

/**
 * The draft with one change and its undo words: 이름, 체형 값의 범위와 기본값, 부위 치수 (M11b), or a part, chain,
 * contact or control (M11f, `bodyPlanEdit.ts`); the plan's own checks run after.
 */
function edited(document: Raw, edit: BodyPlanEdit): { document: Raw; reason: string } {
  switch (edit.type) {
    case 'label': case 'body': case 'size': case 'gameSize': return { document: valueEdited(document, edit), reason: valueReason(document, edit) }
    default: return editStructure(document, edit)
  }
}

function valueReason(document: Raw, edit: Extract<BodyPlanEdit, { type: 'label' | 'body' | 'size' | 'gameSize' }>): string {
  switch (edit.type) {
    case 'gameSize': return edit.size ? `게임 크기: ${MEASURE_WORDS[edit.size.measure]} 사람 키의 ${timesText(edit.size.times)}` : '게임 크기: 정하지 않음'
    case 'label': return `이름: ${edit.label.trim()}`
    case 'body': return `체형 값: ${String((document.body as Raw[]).find((b) => b.id === edit.id)?.label ?? edit.id)}`
    case 'size': return `치수: ${String((document.parts as Raw[]).find((p) => p.id === edit.part)?.label ?? edit.part)} 길이 ${edit.length} · 굵기 ${edit.thick}`
  }
}

function valueEdited(document: Raw, edit: Extract<BodyPlanEdit, { type: 'label' | 'body' | 'size' | 'gameSize' }>): Raw {
  const out = structuredClone(document)
  switch (edit.type) {
    case 'gameSize': {
      if (!edit.size) {
        // 두 번째 리뷰 6: null, not left out, so a draft built again from parts or by AI keeps it unset.
        out.gameSize = null
        return out
      }
      const why = gameSizeProblem(edit.size)
      if (why) throw new Error(why)
      out.gameSize = { measure: edit.size.measure, times: edit.size.times }
      return out
    }
    case 'label': {
      if (!edit.label.trim()) throw new Error('몸 틀 이름을 적어 주세요')
      out.label = edit.label.trim()
      return out
    }
    case 'body': {
      const def = (out.body as Raw[]).find((b) => b.id === edit.id)
      if (!def) throw new Error(`체형 값이 없습니다: ${edit.id}`)
      const [min, max, value] = [finite(edit.min, '최소'), finite(edit.max, '최대'), finite(edit.value, '기본값')]
      if (min <= 0 || !(min <= value && value <= max)) throw new Error(`${String(def.label)}: 0 < 최소 ≤ 기본값 ≤ 최대로 적어 주세요`)
      Object.assign(def, { min, max, value })
      return out
    }
    case 'size': {
      const [length, thick] = [finite(edit.length, '길이 배율'), finite(edit.thick, '굵기 배율')]
      if (![length, thick].every((n) => n >= SIZE_RANGE[0] && n <= SIZE_RANGE[1])) throw new Error(`치수 배율은 ${SIZE_RANGE[0]}–${SIZE_RANGE[1]}입니다`)
      return resizeBodyPart(document, edit.part, { length, thick }, edit.axis)
    }
  }
}

/** M12d: what the 06 card says about 「부위로 몸 틀 초안 만들기」, with the draft's one line once there is one. */
export async function partsBodyStatus(asset: AssetHandle): Promise<PartsBodyStatus> {
  const why = await partsSourceProblem(asset)
  const id = await planForAsset(asset.lib, asset.meta.assetId)
  let parts = 0
  try {
    const source = why ? null : await readPartsSource(asset)
    parts = source?.input.parts.length ?? 0
    if (!id) return { why, parts, plan: null, ...(why === FROM_MODEL_WHY ? { fromModel: true } : {}) }
    const view = await openBodyPlan(asset.lib, id)
    if (!source) return { why, parts, plan: { id, label: view.draft.label, summary: '부위 판을 읽을 수 없어 초안을 검사하지 않았습니다' } }
    const plan = draftPlan(view)
    return { why, parts, plan: { id, label: view.draft.label, summary: partsDraftReport(plan, partsFit(plan, source), source).summary } }
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    return id ? { why, parts, plan: { id, label: id, summary: `초안을 읽지 못했습니다: ${text}` } } : { why: why ?? `부위 판을 읽지 못했습니다: ${text}`, parts, plan: null }
  }
}
