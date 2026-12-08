/**
 * M11b 몸 틀 in the library: user plans started from an example or another plan, their 체형 값 and 치수 changed in a
 * draft, and confirmed versions that never change (design v4 2-8, 2-9). The plans the app has stay in the app.
 *
 *   mannequin/bodies/<id>/draft.json, versions/v<N>.json
 *
 * Opening a library sets its confirmed versions as that library's plans (`setLibraryBodyPlans`), so a model, pose set
 * or motion reads its plan by id and version wherever it is read.
 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BODY_EXAMPLES, SIZE_RANGE, bodyPlan, bodyPlanIds, builtInBodyPlanSource, isBuiltInBodyPlan, latestBodyPlan, readBodyPlan, registerBodyPlans
} from '../shared/bodyPlan'
import { draftPath, isPlanId, loadLibraryBodyPlans, PLAN_ID_MAX, planDir, planIds, readVersion, versionPath, versions } from './bodyPlanStore'
import { defaultView, type MannequinFit } from '../shared/mannequin'
import type { BodyPlanAction, BodyPlanDraft, BodyPlanEdit, BodyPlanItem, BodyPlanList, BodyPlanSource, BodyPlanView } from '../shared/mannequinLibrary'
import { fitWithin } from '../shared/mannequinModel'
import { openAsset } from './asset'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { hashJson } from './hash'
import { asRecord } from './json'
import { listAssetIds, type Library } from './library'
import { guidePng } from './methods/pixel/mannequin'

type Raw = Record<string, unknown>

interface DraftFile {
  schemaVersion: 1
  document: Raw
}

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
  return { schemaVersion: 1, document: asRecord(asRecord(await readJson(path), path).document, `${path} document`) }
}

/** 「새 몸 틀」: a user plan copied from an example or a plan version, named `label`; returns its id. */
export async function startBodyPlan(lib: Library, source: BodyPlanSource, label: string): Promise<string> {
  await loadLibraryBodyPlans(lib)
  let raw: Raw
  let from: { id: string; version: number } | null
  let base: string
  if ('example' in source) {
    const example = BODY_EXAMPLES.find((e) => e.id === source.example)
    if (!example) throw new Error(`예시 몸이 없습니다: ${source.example}`)
    raw = example.plan
    from = (example.plan.from as { id: string; version: number } | null | undefined) ?? { id: String(example.plan.id), version: Number(example.plan.version) }
    base = example.id
  } else {
    const { id, version } = source.plan
    if (!bodyPlan(id, version)) throw new Error(`이 앱에 없는 몸 틀 ${id} v${version}입니다`)
    raw = builtInBodyPlanSource(id, version) ?? await readVersion(lib, id, version)
    from = { id, version }
    base = id
  }
  const id = freeId(base, new Set([...await planIds(lib), ...bodyPlanIds()]))
  const name = label.trim() || String(raw.label)
  const document: Raw = { ...structuredClone(raw), id, version: 1, label: name, from }
  readBodyPlan(document, name)
  await mkdir(join(planDir(lib, id), 'versions'), { recursive: true })
  await writeJsonAtomic(draftPath(lib, id), { schemaVersion: 1, document } satisfies DraftFile)
  return id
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
  const parts = (document.parts as Raw[]).map((p) => {
    const size = p.size as { length: number; thick: number } | undefined
    const id = String(p.id)
    return { id, label: plan.parts.find((d) => d.id === id)?.label.replace(/^왼 /, '') ?? id, pair: p.pair === true, size: size ?? { length: 1, thick: 1 } }
  })
  return { label: plan.label, body: plan.body.map((b) => ({ ...b })), parts }
}

/** The draft's rest pose from the side and a quarter view, 1× and 4×, on a 96 canvas. */
function previews(document: Raw): BodyPlanView['previews'] {
  // Shown under its own id so a draft never reads as a confirmed version of the plan.
  const template = `~draft-${String(document.id)}`
  registerBodyPlans([readBodyPlan({ ...document, id: template, version: 1 }, '작업본')])
  return ([['옆', defaultView('side', 'e')], ['쿼터뷰', defaultView('quarter', 'se')]] as const).map(([label, view]) => {
    const fit: MannequinFit = { template, templateVersion: 1, body: {}, joints: {}, extras: [], rest: {}, view, scale: 40, ground: { x: 48, y: 90 } }
    const placed = { ...fit, ...fitWithin(fit, { left: 6, top: 6, right: 89, bottom: 89 }) }
    const url = (zoom: number): string => `data:image/png;base64,${guidePng(placed, {}, 96, 96, { joints: true, zoom }).toString('base64')}`
    return { label, one: url(1), four: url(4) }
  })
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
  const { document } = await readDraft(lib, id)
  const list = await versions(lib, id)
  const version = list.at(-1) ?? null
  const hash = hashJson(document)
  const same = version !== null && hashJson({ ...await readVersion(lib, id, version), version: null }) === hashJson({ ...document, version: null })
  const draft = draftOf(document)
  return {
    id, draft, hash, version, next: (version ?? 0) + 1, confirmWhy: same ? '이미 확정한 판입니다.' : null,
    from: (document.from as BodyPlanView['from'] | undefined) ?? null, users: await users(lib, id), previews: previews(document)
  }
}

const writing = new Map<string, Promise<unknown>>()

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
    await writeJsonAtomic(draftPath(lib, id), { schemaVersion: 1, document } satisfies DraftFile)
    await loadLibraryBodyPlans(lib)
    return openBodyPlan(lib, id)
  }
  const document = edited(draft.document, action.edit)
  readBodyPlan(document, '고친 몸 틀')
  await writeJsonAtomic(draftPath(lib, id), { schemaVersion: 1, document } satisfies DraftFile)
  return openBodyPlan(lib, id)
}

function finite(n: unknown, what: string): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${what}에는 숫자를 넣습니다`)
  return n
}

/** The draft with one change (이름, 체형 값의 범위와 기본값, 부위 치수); the plan's own checks run after. */
function edited(document: Raw, edit: BodyPlanEdit): Raw {
  const out = structuredClone(document)
  switch (edit.type) {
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
      const part = (out.parts as Raw[]).find((p) => p.id === edit.part)
      if (!part) throw new Error(`부위가 없습니다: ${edit.part}`)
      const [length, thick] = [finite(edit.length, '길이 배율'), finite(edit.thick, '굵기 배율')]
      if (![length, thick].every((n) => n >= SIZE_RANGE[0] && n <= SIZE_RANGE[1])) throw new Error(`치수 배율은 ${SIZE_RANGE[0]}–${SIZE_RANGE[1]}입니다`)
      if (length === 1 && thick === 1) delete part.size
      else part.size = { length, thick }
      return out
    }
  }
}
