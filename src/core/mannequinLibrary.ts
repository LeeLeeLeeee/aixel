/**
 * M10b: 자세 모음과 모형 동작 in the library's `mannequin/` folder. Each document has a draft (with its own undo and
 * redo steps) and confirmed versions, like a stage, but lives outside any asset: it never goes to the game.
 *
 *   mannequin/poses/<id>/draft.json, versions/v<N>.json
 *   mannequin/motions/<id>/draft.json, versions/v<N>.json
 */
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { bodyPlan, bodyPlanName, holdsPoses, isBuiltInBodyPlan, latestBodyPlan, sameBody, type BodyPlanRef } from '../shared/bodyPlan'
import { basicMotions, basicViewpoints, presetForView } from '../shared/basicMotions'
import { BODY_TURNS } from '../shared/bodyTurn'
import { bodyMotionDefaults } from '../shared/bodyMotionDefaults'
import { listBodyPlans } from './bodyPlanLibrary'
import { characterViewpoint, type AssetViewpoint, type MannequinTemplateId } from '../shared/mannequin'
import { onPlanOf } from '../shared/bodyMotion'
import {
  DEFAULT_POSE_PLANS, defaultPoseSet, libraryDocProblem, motionLength, previewFit,
  type MannequinLibraryDoc, type MotionCut, type MotionDoc, type MotionKey, type PoseEntry, type PoseSetDoc
} from '../shared/mannequinMotion'
import type { MannequinDocAction, MannequinDocKind, MannequinDocView, MannequinLibraryItem } from '../shared/mannequinLibrary'
import type { TemplateSource } from '../shared/motionTemplates'
import type { PoseCopy } from '../shared/motionPose'
import type { MotionDraftRecord } from '../shared/motions'
import { assetPaths, configurationNumbers, configurationRoot, parseAssetMeta } from './asset'
import { BlobStore } from './blobs'
import { directionDefaults } from './stages/character'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { hashJson } from './hash'
import { asArray, asRecord, asString } from '../shared/json'
import { libraryPaths, listAssetIds, type Library } from './library'
import { withStageLock } from './stageLock'
import type { MotionSettings } from './stages/motions'

const FOLDER: Record<MannequinDocKind, string> = { poses: 'poses', motion: 'motions' }

interface Step {
  reason: string
  before: MannequinLibraryDoc
  after: MannequinLibraryDoc
  /** M10c: the AI run that made it (`run:<id>`); a person's edits have none. */
  by?: string
}

interface DraftFile {
  schemaVersion: 1
  document: MannequinLibraryDoc
  done: Step[]
  undone: Step[]
}

interface VersionFile {
  schemaVersion: 1
  version: number
  confirmedAt: string
  hash: string
  document: MannequinLibraryDoc
  /** 2판 2-6: the character a motion was made on (「이 캐릭터에 짓기」), shown on its card. */
  madeFor?: string
}

/** 2판 2-6: when a confirmed version was confirmed and, for a motion made on a character, which one. */
export async function libraryVersionInfo(lib: Library, kind: MannequinDocKind, id: string, n: number): Promise<{ confirmedAt: string; madeFor?: string }> {
  const path = versionPath(lib, kind, id, n)
  const file = asRecord(await readJson(path), path)
  return { confirmedAt: typeof file.confirmedAt === 'string' ? file.confirmedAt : '', ...(typeof file.madeFor === 'string' ? { madeFor: file.madeFor } : {}) }
}

const docDir = (lib: Library, kind: MannequinDocKind, id: string): string => join(lib.root, 'mannequin', FOLDER[kind], id)
const draftPath = (lib: Library, kind: MannequinDocKind, id: string): string => join(docDir(lib, kind, id), 'draft.json')
const versionPath = (lib: Library, kind: MannequinDocKind, id: string, n: number): string => join(docDir(lib, kind, id), 'versions', `v${n}.json`)

const infoPath = (lib: Library, id: string): string => join(docDir(lib, 'motion', id), 'info.json')
const viewpointOrder: AssetViewpoint[] = ['side', 'quarter', 'top-down']

function orderedViewpoints(values: unknown): AssetViewpoint[] {
  if (!Array.isArray(values)) return []
  return viewpointOrder.filter(view => values.includes(view))
}

async function motionViewpoints(lib: Library, id: string): Promise<AssetViewpoint[]> {
  const path = infoPath(lib, id)
  try {
    const info = asRecord(await readJson(path), path)
    return info.schemaVersion === 1 ? orderedViewpoints(info.viewpoints) : []
  } catch {
    return []
  }
}

function writeViewpoints(lib: Library, id: string, viewpoints: AssetViewpoint[]): Promise<void> {
  return writeJsonAtomic(infoPath(lib, id), { schemaVersion: 1, viewpoints: orderedViewpoints(viewpoints) })
}

export async function setMotionViewpoints(lib: Library, id: string, viewpoints: AssetViewpoint[]): Promise<void> {
  if (typeof id !== 'string' || !id || id.startsWith('.') || /[/\\\0]/.test(id)) throw new Error('동작을 찾을 수 없습니다.')
  await locked(lib, 'motion', id, async () => {
    if (!await exists(draftPath(lib, 'motion', id))) throw new Error('동작을 찾을 수 없습니다.')
    await writeViewpoints(lib, id, viewpoints)
  })
}

function finite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${what}: 숫자가 아닙니다`)
  return value
}

function pose(value: unknown, what: string): Record<string, number> {
  const raw = asRecord(value, what)
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, finite(v, `${what}.${k}`)]))
}

function template(value: unknown, what: string): MannequinTemplateId {
  if (typeof value === 'string' && latestBodyPlan(value)) return value
  throw new Error(`${what}: 모르는 틀 ${String(value)}`)
}

/** M11d-2: which 동작 틀, version and values a motion was made from (kept as written; the app may not know it). */
function templateSource(value: unknown, what: string): TemplateSource {
  const raw = asRecord(value, what)
  const basis = asRecord(raw.basis, `${what}.basis`)
  return {
    template: asString(raw.template, `${what}.template`), version: finite(raw.version, `${what}.version`),
    values: pose(raw.values, `${what}.values`),
    basis: { leg: finite(basis.leg, `${what}.basis.leg`), scale: finite(basis.scale, `${what}.basis.scale`), ...(basis.hand === 'left' && { hand: 'left' as const }) }
  }
}

/** Reads a library document; shapes first, then the same value rules every edit uses. */
export function parseLibraryDoc(value: unknown, what: string): MannequinLibraryDoc {
  const raw = asRecord(value, what)
  const base = { name: asString(raw.name, `${what}.name`), template: template(raw.template, `${what}.template`), templateVersion: finite(raw.templateVersion, `${what}.templateVersion`) }
  let doc: MannequinLibraryDoc
  if (raw.kind === 'poses') {
    const poses = asArray(raw.poses, `${what}.poses`).map((item, i): PoseEntry => {
      const e = asRecord(item, `${what}.poses[${i}]`)
      return { id: asString(e.id, `${what}.poses[${i}].id`), name: asString(e.name, `${what}.poses[${i}].name`), note: typeof e.note === 'string' ? e.note : '', pose: pose(e.pose, `${what}.poses[${i}].pose`) }
    })
    doc = { kind: 'poses', ...base, poses } satisfies PoseSetDoc
  } else if (raw.kind === 'motion') {
    const cuts = asArray(raw.cuts, `${what}.cuts`).map((item, i): MotionCut => {
      const c = asRecord(item, `${what}.cuts[${i}]`)
      return { ...(c.held === 'person' ? { held: 'person' } : {}),
        ...(Array.isArray(c.support) ? { support: c.support.map(id => asString(id, '디딤발')) } : {}), id: asString(c.id, `${what}.cuts[${i}].id`), label: typeof c.label === 'string' ? c.label : '', ms: finite(c.ms, `${what}.cuts[${i}].ms`), ...(typeof c.air === 'boolean' ? { air: c.air } : {}), ...(typeof c.weaponAngle === 'number' ? { weaponAngle: c.weaponAngle } : {}) }
    })
    const keys = Object.fromEntries(Object.entries(asRecord(raw.keys, `${what}.keys`)).map(([id, item]): [string, MotionKey] => {
      const k = asRecord(item, `${what}.keys.${id}`)
      const ease = k.ease === 'linear' || k.ease === 'smooth' ? k.ease : 'step'
      return [id, { pose: pose(k.pose, `${what}.keys.${id}.pose`), ease, ...(typeof k.note === 'string' ? { note: k.note } : {}) }]
    }))
    const turn = BODY_TURNS.find((name) => name === raw.turn)
    if (raw.turn !== undefined && !turn) throw new Error(`${what}.turn: 모르는 도는 방향입니다`)
    const ground = raw.ground
    if (ground !== undefined && ground !== 'floor' && ground !== 'none') throw new Error(`${what}.ground: 바닥 또는 없음입니다`)
    if (raw.rootYCells !== undefined && raw.rootYCells !== true) throw new Error(`${what}.rootYCells: true만 쓸 수 있습니다`)
    const waves = raw.waves === undefined ? undefined : asArray(raw.waves, `${what}.waves`).map((value) => {
      const wave = asRecord(value, `${what}.waves`)
      if (wave.axis !== 'side' && wave.axis !== 'bend') throw new Error(`${what}.waves: 옆 휨 또는 휨입니다`)
      return {
        chain: asString(wave.chain, `${what}.waves.chain`), axis: wave.axis,
        amplitude: finite(wave.amplitude, `${what}.waves.amplitude`), cycles: finite(wave.cycles, `${what}.waves.cycles`), grow: finite(wave.grow, `${what}.waves.grow`)
      } satisfies NonNullable<MotionDoc['waves']>[number]
    })
    const requires = raw.requires === undefined ? undefined : asArray(raw.requires, `${what}.requires`).map((value) => asString(value, `${what}.requires`))
    const hit = raw.hit === null || raw.hit === undefined ? null : asRecord(raw.hit, `${what}.hit`)
    doc = {
      kind: 'motion', ...base, cuts, keys, loop: raw.loop === true, travel: typeof raw.travel === 'number' ? raw.travel : 0,
      ...(turn && { turn }), ...(ground && { ground }), ...(raw.rootYCells === true && { rootYCells: true }), ...(waves && { waves }), ...(requires && { requires }),
      hit: hit ? { cutId: asString(hit.cutId, `${what}.hit.cutId`), chain: asString(hit.chain, `${what}.hit.chain`) } : null,
      ...(raw.swings === undefined ? {} : { swings: asString(raw.swings, `${what}.swings`) }),
      ...(raw.from === undefined ? {} : { from: templateSource(raw.from, `${what}.from`) })
    } satisfies MotionDoc
  } else throw new Error(`${what}: 모르는 종류 ${String(raw.kind)}`)
  const problem = libraryDocProblem(doc)
  if (problem) throw new Error(`${what}: ${problem}`)
  return doc
}

async function readDraft(lib: Library, kind: MannequinDocKind, id: string): Promise<DraftFile> {
  const path = draftPath(lib, kind, id)
  if (!(await exists(path))) throw new Error(`${kind === 'poses' ? '자세 모음' : '동작'}이 없습니다: ${id}`)
  const raw = asRecord(await readJson(path), path)
  const steps = (value: unknown, what: string): Step[] => asArray(value, what).map((s, i) => {
    const r = asRecord(s, `${what}[${i}]`)
    return {
      reason: asString(r.reason, `${what}[${i}].reason`), before: parseLibraryDoc(r.before, `${what}[${i}].before`), after: parseLibraryDoc(r.after, `${what}[${i}].after`),
      ...(typeof r.by === 'string' ? { by: r.by } : {})
    }
  })
  const document = parseLibraryDoc(raw.document, `${path} document`)
  if (document.kind !== kind) throw new Error(`${path}: 종류가 다릅니다`)
  return { schemaVersion: 1, document, done: steps(raw.done, `${path} done`), undone: steps(raw.undone, `${path} undone`) }
}

/** Confirmed 판 numbers of a document, oldest first. */
export async function libraryVersions(lib: Library, kind: MannequinDocKind, id: string): Promise<number[]> {
  const dir = join(docDir(lib, kind, id), 'versions')
  if (!(await exists(dir))) return []
  return (await readdir(dir)).map((n) => /^v(\d+)\.json$/.exec(n)).filter((m): m is RegExpExecArray => m !== null).map((m) => Number(m[1])).sort((a, b) => a - b)
}

export async function readLibraryVersion(lib: Library, kind: MannequinDocKind, id: string, n: number): Promise<MannequinLibraryDoc> {
  const path = versionPath(lib, kind, id, n)
  return parseLibraryDoc(asRecord(await readJson(path), path).document, `${path} document`)
}

async function newDoc(lib: Library, kind: MannequinDocKind, id: string, document: MannequinLibraryDoc): Promise<void> {
  const problem = libraryDocProblem(document)
  if (problem) throw new Error(problem)
  await mkdir(join(docDir(lib, kind, id), 'versions'), { recursive: true })
  const draft: DraftFile = { schemaVersion: 1, document, done: [], undone: [] }
  await writeJsonAtomic(draftPath(lib, kind, id), draft)
}

/**
 * One default 자세 모음 per plan that has default poses (a draft; a person confirms it). M11a 리뷰 1: a plan without
 * them gets none, and a set whose draft is missing (a first open cut short) is made again; a person's own is kept.
 */
export async function ensureMannequinDefaults(lib: Library): Promise<void> {
  for (const t of DEFAULT_POSE_PLANS) {
    if (!(await exists(draftPath(lib, 'poses', `${t}-poses`)))) await newDoc(lib, 'poses', `${t}-poses`, defaultPoseSet(t))
  }
}

async function ids(lib: Library, kind: MannequinDocKind): Promise<string[]> {
  const dir = join(lib.root, 'mannequin', FOLDER[kind])
  if (!(await exists(dir))) return []
  return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort()
}

function isDefaultPoseSet(id: string): boolean {
  return DEFAULT_POSE_PLANS.some((plan) => id === `${plan}-poses`)
}

async function characterDirs(lib: Library): Promise<string[]> {
  const dirs: string[] = []
  for (const id of await listAssetIds(lib)) {
    const dir = join(libraryPaths.assets(lib.root), id)
    if (parseAssetMeta(await readJson(assetPaths.meta(dir))).kind === 'character') dirs.push(dir)
  }
  return dirs
}

async function readOptional<T>(path: string): Promise<T | undefined> {
  try {
    return await readJson(path) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

interface MotionUse {
  /** Motion id → characters that read it. */
  users: Map<string, Map<string, { name: string; camera?: AssetViewpoint }>>
  /** Motion id → the character whose copy it is. */
  owners: Map<string, { assetId: string; name: string }>
  /** Motion id → copies made from it. */
  started: Map<string, string[]>
}

async function motionUse(dirs: string[], suggestFor?: Library): Promise<MotionUse> {
  const users: MotionUse['users'] = new Map()
  const owners: MotionUse['owners'] = new Map()
  const started: MotionUse['started'] = new Map()
  for (const dir of dirs) {
    const meta = parseAssetMeta(await readJson(assetPaths.meta(dir)))
    const user: { name: string; camera?: AssetViewpoint } = { name: meta.name }
    if (suggestFor) {
      const asset = { lib: suggestFor, dir, meta, blobs: new BlobStore(assetPaths.blobs(dir)) }
      // A missing profile must not prevent tracking references for deletion.
      user.camera = await directionDefaults(asset).then(defaults => characterViewpoint(defaults, meta).camera, () => undefined)
    }
    const add = (id: string | undefined): void => {
      if (!id) return
      const readers = users.get(id) ?? new Map()
      readers.set(meta.assetId, user)
      users.set(id, readers)
    }
    for (const number of configurationNumbers(meta)) {
      const root = configurationRoot({ dir, meta }, number)
      const drafts = await readOptional<MotionDraftRecord[]>(join(root, 'motion-drafts.json'))
      for (const draft of drafts ?? []) add(draft.libraryId)
      const look = await readOptional<{ copies?: PoseCopy[] }>(join(root, 'motion-look.json'))
      for (const copy of look?.copies ?? []) {
        add(copy.id)
        owners.set(copy.id, { assetId: meta.assetId, name: meta.name })
        const from = /^library:(.+):\d+$/.exec(copy.origin ?? '')?.[1]
        if (from) started.set(from, [...started.get(from) ?? [], `${meta.name} · ${copy.name}`])
      }
      const stages = assetPaths.stage(root, '')
      const stageDirs = await readdir(stages, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      for (const stage of stageDirs) {
        if (!stage.isDirectory() || !stage.name.startsWith('motion-')) continue
        const settings = await readOptional<MotionSettings>(join(stages, stage.name, 'motion.json'))
        add(settings?.model?.motionId)
        add(settings?.aiPlan?.reference.motionId)
        add(settings?.aiPlan?.pose?.motionId)
      }
    }
  }
  return { users, owners, started }
}

function removalReason(kind: MannequinDocKind, id: string, users: MotionUse['users'] | null): string | null {
  if (kind === 'poses') return isDefaultPoseSet(id) ? '기본 자세 모음은 지울 수 없습니다.' : null
  if (!users) return '캐릭터에서 사용하는 동작을 확인하지 못했습니다. 다시 시도해 주세요.'
  const readers = users.get(id)
  if (!readers) return null
  const names = new Set(Array.from(readers.values(), user => user.name))
  return `${Array.from(names).join(', ')}에서 쓰는 동작은 지울 수 없습니다.`
}

/** The 「자세와 동작」 card rows; a document that cannot be read shows why instead. */
export async function listMannequinLibrary(lib: Library, withRemoval = false): Promise<MannequinLibraryItem[]> {
  await ensureMannequinDefaults(lib)
  const use = withRemoval ? await characterDirs(lib).then(dirs => motionUse(dirs, lib)).catch(() => null) : null
  const out: MannequinLibraryItem[] = []
  for (const kind of ['poses', 'motion'] as const) {
    for (const id of await ids(lib, kind)) {
      const viewpoints = kind === 'motion' ? await motionViewpoints(lib, id) : []
      const owner = kind === 'motion' ? use?.owners.get(id) : undefined
      const startedBy = kind === 'motion' ? use?.started.get(id) : undefined
      const readers = kind === 'motion' && !viewpoints.length ? use?.users.get(id) : undefined
      const removal = withRemoval ? { ...(readers && { usedBy: [...readers.values()] }), removeWhy: removalReason(kind, id, use?.users ?? null), ...(owner && { owner }), ...(startedBy && { startedBy }) } : {}
      try {
        const { document } = await readDraft(lib, kind, id)
        const version = (await libraryVersions(lib, kind, id)).at(-1) ?? null
        out.push({
          ...removal, kind, id, viewpoints, name: document.name, template: document.template, templateVersion: document.templateVersion, templateName: bodyPlanName(document), version, problem: null,
          count: document.kind === 'poses' ? document.poses.length : document.cuts.length,
          totalMs: document.kind === 'motion' ? motionLength(document.cuts) : null
        })
      } catch (error) {
        out.push({ ...removal, kind, id, viewpoints, name: id, template: null, templateVersion: null, templateName: null, version: null, problem: error instanceof Error ? error.message : String(error), count: 0, totalMs: null })
      }
    }
  }
  return out
}

/** 「기본 동작에서 시작」: a copy of one default motion as a new motion draft. */
async function selectedPlan(lib: Library, ref: BodyPlanRef): Promise<string> {
  // Every version the app itself has stays usable: older motions go on with theirs.
  const own = isBuiltInBodyPlan(ref.template) ? bodyPlan(ref.template, ref.templateVersion) : null
  if (own) return own.label
  const { items } = await listBodyPlans(lib)
  const chosen = items.find((item) => item.id === ref.template && item.version === ref.templateVersion)
  if (!chosen?.confirmed) throw new Error('확정한 몸 틀을 다시 골라 주세요.')
  return chosen.confirmed.label
}

/** W125: one of the plan's basic motions as the person's own. */
export async function startBasicMotion(lib: Library, ref: BodyPlanRef, id: string, viewpoint?: AssetViewpoint): Promise<string> {
  await selectedPlan(lib, ref)
  const basic = basicMotions(ref, viewpoint).find((m) => m.id === id)
  if (!basic) throw new Error('이 몸 틀의 기본 동작이 아닙니다.')
  return addNamed(lib, basic.doc, basic.doc.name, basic.viewpoints)
}

export function startMotion(lib: Library, start: string | BodyPlanRef, viewpoint?: AssetViewpoint): Promise<string> {
  return locked(lib, 'motion', '.new-motion', async () => {
    const source = typeof start === 'string'
      ? bodyMotionDefaults((await listBodyPlans(lib)).items).find((m) => m.id === start)
      : {
          id: `${start.template}-motion`,
          viewpoints: viewpoint ? [viewpoint] : [],
          doc: {
            kind: 'motion' as const, name: `${await selectedPlan(lib, start)} 새 동작`, template: start.template, templateVersion: start.templateVersion,
            loop: false, travel: 0, hit: null, cuts: [{ id: 'a', label: '', ms: 100 }], keys: { a: { pose: {}, ease: 'step' as const } }
          }
        }
    if (!source) throw new Error(`기본 동작이 없습니다: ${start}`)
    if (!('viewpoints' in source)) source.doc = presetForView(source, viewpoint)
    const newest = latestBodyPlan(source.doc.template)
    if (newest) source.doc = onPlanOf(source.doc, previewFit({ template: newest.id, templateVersion: newest.version }, { azimuth: 270, elevation: 0 }))
    const used = new Set(await ids(lib, 'motion'))
    let n = 1
    while (used.has(`${source.id}-${n}`)) n++
    const id = `${source.id}-${n}`
    const viewpoints = 'viewpoints' in source ? source.viewpoints : basicViewpoints(source)
    await locked(lib, 'motion', id, async () => {
      await newDoc(lib, 'motion', id, n === 1 ? source.doc : { ...source.doc, name: `${source.doc.name} ${n}` })
      await writeViewpoints(lib, id, viewpoints)
    })
    return id
  })
}

export function startPoseSet(lib: Library, start: MannequinTemplateId | BodyPlanRef): Promise<string> {
  return locked(lib, 'poses', '.new-poses', async () => {
    const label = typeof start === 'string' ? null : await selectedPlan(lib, start)
    const copy = typeof start === 'string' || (DEFAULT_POSE_PLANS.includes(start.template) && sameBody(start, { template: start.template, templateVersion: 1 }))
    const source: PoseSetDoc = typeof start === 'string'
      ? defaultPoseSet(start)
      : copy
        ? { ...defaultPoseSet(start.template), templateVersion: start.templateVersion }
        : { kind: 'poses', name: `${label} 자세`, template: start.template, templateVersion: start.templateVersion, poses: [{ id: 'p1', name: '선 자세', note: '', pose: {} }] }
    const used = new Set(await ids(lib, 'poses'))
    let n = 1
    while (used.has(`${source.template}-poses-${n}`)) n++
    const id = `${source.template}-poses-${n}`
    await locked(lib, 'poses', id, () => newDoc(lib, 'poses', id, { ...source, name: `${source.name}${copy ? ' 사본' : ''}${n === 1 ? '' : ` ${n}`}` }))
    return id
  })
}

export async function removeLibraryDoc(lib: Library, kind: MannequinDocKind, id: string): Promise<void> {
  if ((kind !== 'poses' && kind !== 'motion') || typeof id !== 'string' || !id || id.startsWith('.') || /[/\\\0]/.test(id)) {
    throw new Error('지울 자세 모음 또는 동작을 찾을 수 없습니다.')
  }
  const dirs = kind === 'motion' ? await characterDirs(lib) : []
  const remove = () => locked(lib, kind, id, async () => {
    const reason = removalReason(kind, id, (await motionUse(dirs)).users)
    if (reason) throw new Error(reason)
    if (!await exists(docDir(lib, kind, id))) throw new Error('이미 지운 자료입니다.')
    await rm(docDir(lib, kind, id), { recursive: true })
  })
  // Character writes take the graph lock before editing a library motion.
  await dirs.reduceRight((next, dir) => () => withStageLock(join(dir, '.stage-graph-lock'), next), remove)()
}

function versionDocument(doc: MannequinLibraryDoc): MannequinLibraryDoc {
  if (doc.kind !== 'motion') return doc
  return { ...doc, cuts: doc.cuts.map(({ held, support, ...cut }) => cut) }
}

export async function openLibraryDoc(lib: Library, kind: MannequinDocKind, id: string): Promise<MannequinDocView> {
  const draft = await readDraft(lib, kind, id)
  const list = await libraryVersions(lib, kind, id)
  const version = list.at(-1) ?? null
  const hash = hashJson(draft.document)
  const latest = version === null ? null : hashJson(await readLibraryVersion(lib, kind, id, version))
  return {
    kind, id, document: draft.document, hash, version,
    undoReason: draft.done.at(-1)?.reason ?? null, redoReason: draft.undone.at(-1)?.reason ?? null,
    confirmWhy: latest === hashJson(versionDocument(draft.document)) ? '이미 확정한 판입니다.' : null
  }
}

/** One write at a time per document in this process: a person's step and an AI run's step never interleave. */
const writing = new Map<string, Promise<unknown>>()

function locked<T>(lib: Library, kind: MannequinDocKind, id: string, work: () => Promise<T>): Promise<T> {
  const path = docDir(lib, kind, id)
  const next = (writing.get(path) ?? Promise.resolve()).catch(() => undefined).then(work)
  writing.set(path, next)
  return next
}

/** One edit (one undo step), undo, redo or confirm, against the draft the person saw (`hash`). */
export function actLibraryDoc(lib: Library, kind: MannequinDocKind, id: string, action: MannequinDocAction): Promise<MannequinDocView> {
  return locked(lib, kind, id, () => act(lib, kind, id, action))
}

/**
 * M10c: an AI run's edit (`by` its author) or undo of its own last edit, on the same undo line as the person's. The
 * undo is refused when the last edit is not the run's. `guard` runs under the lock just before writing (the run's
 * key is still live).
 */
export function actLibraryDocAs(lib: Library, kind: MannequinDocKind, id: string, by: string, action: { type: 'edit'; hash: string; reason: string; document: MannequinLibraryDoc } | { type: 'undo'; hash: string }, guard: () => void): Promise<MannequinDocView> {
  return locked(lib, kind, id, async () => {
    if (action.type === 'undo') {
      const last = (await readDraft(lib, kind, id)).done.at(-1)
      if (last && last.by !== by) throw new Error(`가장 최근 편집은 ${last.by ?? '사람'}의 「${last.reason}」입니다. 이 실행의 편집만 되돌립니다`)
    }
    return act(lib, kind, id, action, by, guard)
  })
}

async function act(lib: Library, kind: MannequinDocKind, id: string, action: MannequinDocAction, by?: string, guard?: () => void, madeFor?: string): Promise<MannequinDocView> {
  const draft = await readDraft(lib, kind, id)
  if (hashJson(draft.document) !== action.hash) throw new Error('그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.')
  switch (action.type) {
    case 'edit': {
      const next = parseLibraryDoc(action.document, '고친 값')
      // W232: the same body under the character's own plan name is still this motion's body.
      if (next.kind !== kind || (next.template !== draft.document.template && !holdsPoses(draft.document, next))) throw new Error('종류와 틀은 바꾸지 않습니다.')
      if (hashJson(next) === action.hash) return openLibraryDoc(lib, kind, id)
      draft.done.push({ reason: action.reason, before: draft.document, after: next, ...(by ? { by } : {}) })
      draft.undone = []
      draft.document = next
      break
    }
    case 'undo': {
      const step = draft.done.pop()
      if (!step) throw new Error('되돌릴 편집이 없습니다.')
      draft.undone.push(step)
      draft.document = step.before
      break
    }
    case 'redo': {
      const step = draft.undone.pop()
      if (!step) throw new Error('다시 할 편집이 없습니다.')
      draft.done.push(step)
      draft.document = step.after
      break
    }
    case 'confirm': {
      const list = await libraryVersions(lib, kind, id)
      const last = list.at(-1)
      const document = versionDocument(draft.document)
      const hash = hashJson(document)
      if (last !== undefined && hashJson(await readLibraryVersion(lib, kind, id, last)) === hash) throw new Error('이미 확정한 판입니다.')
      const version = (last ?? 0) + 1
      const file: VersionFile = { schemaVersion: 1, version, confirmedAt: new Date().toISOString(), hash, document, ...(madeFor ? { madeFor } : {}) }
      await writeJsonAtomic(versionPath(lib, kind, id, version), file)
      return openLibraryDoc(lib, kind, id)
    }
  }
  guard?.()
  await writeJsonAtomic(draftPath(lib, kind, id), draft)
  return openLibraryDoc(lib, kind, id)
}

/** Names are shared across revisions of the same body plan, including its motion drafts. */
async function libraryMotionNames(lib: Library, bodyId: string, except?: ReadonlyMap<string, unknown>): Promise<Set<string>> {
  const all = (await ids(lib, 'motion')).filter((id) => !except?.has(id))
  const names = await Promise.all(all.map((id) => readDraft(lib, 'motion', id).then(({ document }) =>
    document.template === bodyId ? document.name.toLowerCase() : null, () => null)))
  return new Set(names.filter((name): name is string => name !== null))
}

/**
 * M11d-2 「동작 고르기」: a motion made on the character screen (a 동작 틀 with its values) becomes a library motion,
 * `<template>-<n>`. With `confirm` it is confirmed as v1 at once (「이 캐릭터에 짓기」: the person never visits the
 * library); without, it is a draft to open in the key editor (「키 편집으로 열기」).
 */
export function addLibraryMotion(lib: Library, base: string, document: MotionDoc, confirm: boolean, viewpoints: AssetViewpoint[], madeFor?: string): Promise<{ id: string; version: number | null }> {
  return locked(lib, 'motion', '.new-motion', async () => {
    if (!/^[a-z0-9-]+$/.test(base)) throw new Error(`동작 id로 쓸 수 없습니다: ${base}`)
    const used = new Set(await ids(lib, 'motion'))
    let n = 1
    while (used.has(`${base}-${n}`)) n++
    const id = `${base}-${n}`
    const names = confirm ? await libraryMotionNames(lib, document.template) : new Set<string>()
    let name = document.name
    for (let k = 2; names.has(name.toLowerCase()); k++) name = `${document.name} ${k}`
    const doc = parseLibraryDoc({ ...document, name }, '새 동작')
    return locked(lib, 'motion', id, async () => {
      await newDoc(lib, 'motion', id, doc)
      await writeViewpoints(lib, id, viewpoints)
      if (!confirm) return { id, version: null }
      await act(lib, 'motion', id, { type: 'confirm', hash: hashJson(doc) }, undefined, undefined, madeFor)
      return { id, version: 1 }
    })
  })
}

/** A copy of a motion's current draft. A character's own marks on the cuts (디딤, 고친 컷) stay with the character. */
export async function copyMotion(lib: Library, id: string, name?: string): Promise<string> {
  const doc = await draftMotion(lib, id)
  return addNamed(lib, doc, name?.trim() || `${doc.name} 사본`, await motionViewpoints(lib, id))
}

/** A motion's current draft as a new one starts from it. */
export async function draftMotion(lib: Library, id: string): Promise<MotionDoc> {
  return versionDocument((await readDraft(lib, 'motion', id)).document) as MotionDoc
}

async function addNamed(lib: Library, doc: MotionDoc, wanted: string, viewpoints: AssetViewpoint[]): Promise<string> {
  // A character's own copy is listed apart, so its 「걷기」 does not number the person's.
  const use = await characterDirs(lib).then(motionUse).catch(() => null)
  const names = await libraryMotionNames(lib, doc.template, use?.owners)
  let name = wanted
  for (let n = 2; names.has(name.toLowerCase()); n++) name = `${wanted} ${n}`
  return (await addLibraryMotion(lib, `${doc.template}-motion`, { ...doc, name }, false, viewpoints)).id
}

/**
 * Find a confirmed 판 of the same motion (its name aside), even if later edits were confirmed, so building a 기본 동작
 * again points at its existing 판.
 */
export async function sameLibraryMotion(lib: Library, base: string, document: MotionDoc): Promise<{ id: string; version: number } | null> {
  for (const id of (await ids(lib, 'motion')).filter((other) => other.startsWith(`${base}-`)).sort()) {
    for (const version of (await libraryVersions(lib, 'motion', id)).reverse()) {
      const saved = await readLibraryVersion(lib, 'motion', id, version) as MotionDoc
      if (hashJson(parseLibraryDoc({ ...document, name: saved.name }, '새 동작')) === hashJson(saved)) return { id, version }
    }
  }
  return null
}

/** M11d-2 리뷰 2: takes back a motion `addLibraryMotion` just made, when the press that made it could not start. */
export async function dropNewLibraryMotion(lib: Library, id: string): Promise<void> {
  await locked(lib, 'motion', id, () => rm(docDir(lib, 'motion', id), { recursive: true, force: true }))
}
