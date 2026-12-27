/**
 * M33c 스킬 그림 묶음 저장(설계 4-2절, `src/shared/effectSets.ts`): `effect-sets/<setId>/` 아래 지금 묶음, 저장한 판들,
 * 되돌리기 기록. 묶음은 단계마다 이펙트의 판을 정해 두고, 그 이펙트에 새 판이 생겨도 사람이 올리기 전에는 바꾸지 않습니다.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_PREVIEW, type EffectPreview } from '../shared/effectStage'
import type { EffectFile } from '../shared/effects/types'
import {
  SET_PHASES, SET_PHASE_LABELS, type ColorSwap, type EffectChoice, type EffectSetFile, type EffectSetSummary, type EffectSetView,
  type PhaseRef, type SetPhase, type SetPhaseView, type SetPreview, type SetSent, type SetTemplateId
} from '../shared/effectSets'
import { effectColors, recolorEffect, SET_TEMPLATE_DATA, swapMap, templateEffect } from '../shared/effectTemplates'
import { openAsset, type AssetHandle } from './asset'
import {
  createFrameEffectV1, createValueEffectV1, effectMethodFor, effectMethodOf, latestEffectVersion, listEffectAssets, readEffectData, readValueVersion,
  removeEffectAsset
} from './effectAssets'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { asInt, asRecord, asString } from '../shared/json'
import { libraryPaths, type Library } from './library'
import { withStageLock } from './stageLock'
import { readStartShape } from './startShapes'
import { exportedAs } from './sendToGame'
import { StageStore } from './stage'
import { exportStageOf } from './stages/kinds'

const SET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** How many undo steps a set keeps. */
const HISTORY_LIMIT = 50

type Phases = EffectSetFile['phases']
interface History { done: Phases[]; undone: Phases[] }

export const effectSetsDir = (lib: Library): string => join(lib.root, 'effect-sets')
const setDir = (lib: Library, setId: string): string => {
  if (!SET_ID.test(setId)) throw new Error('묶음 id가 올바르지 않습니다.')
  return join(effectSetsDir(lib), setId)
}
const setPath = (lib: Library, setId: string): string => join(setDir(lib, setId), 'set.json')
const versionPath = (lib: Library, setId: string, n: number): string => join(setDir(lib, setId), 'versions', `${n}.json`)
const historyPath = (lib: Library, setId: string): string => join(setDir(lib, setId), 'history.json')
/** W65: what the last 「게임에 보내기」 of the set sent (written by `sendEffectSet`). */
const sentPath = (lib: Library, setId: string): string => join(setDir(lib, setId), 'sent.json')

// ── 읽기 ────────────────────────────────────────────────────

function parseRef(value: unknown, what: string): PhaseRef | null {
  if (value === null || value === undefined) return null
  const raw = asRecord(value, what)
  const ref: PhaseRef = { assetId: asString(raw.assetId, `${what}.assetId`), version: asInt(raw.version, `${what}.version`, 1) }
  if (raw.path !== undefined) {
    const path = asRecord(raw.path, `${what}.path`)
    ref.path = { pathId: asString(path.pathId, `${what}.path.pathId`), revision: asInt(path.revision, `${what}.path.revision`, 1) }
  }
  return ref
}

function parsePhases(value: unknown): Phases {
  const raw = asRecord(value, '묶음 phases')
  return Object.fromEntries(SET_PHASES.map((phase) => [phase, parseRef(raw[phase], `phases.${phase}`)])) as Phases
}

/** Unknown or broken preview fields fall back to the defaults: a preview never stops a set from opening. */
function parsePreview(value: unknown): SetPreview {
  const raw = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
  const stage = raw.stage !== null && typeof raw.stage === 'object' ? { ...DEFAULT_PREVIEW, ...(raw.stage as Partial<EffectPreview>) } : DEFAULT_PREVIEW
  const num = (v: unknown, min: number, max: number, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback
  return { stage: { ...stage, version: 1 }, distance: num(raw.distance, 0, 1024, 64), travelMs: num(raw.travelMs, 0, 10000, 600) }
}

export function parseEffectSet(value: unknown, setId: string): EffectSetFile {
  const raw = asRecord(value, '묶음')
  if (raw.schemaVersion !== 1) throw new Error('묶음의 저장 형식 판을 읽을 수 없습니다.')
  if (raw.setId !== setId) throw new Error(`묶음 id가 폴더 이름 ${setId}와 다릅니다.`)
  const updatedAt = asString(raw.updatedAt, '묶음 updatedAt')
  const file: EffectSetFile = {
    schemaVersion: 1, setId,
    name: asString(raw.name, '묶음 이름'),
    version: asInt(raw.version, '묶음 판 번호', 0),
    phases: parsePhases(raw.phases),
    preview: parsePreview(raw.preview),
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : updatedAt,
    updatedAt
  }
  if (typeof raw.template === 'string' && raw.template in SET_TEMPLATE_DATA) file.template = raw.template as SetTemplateId
  if (raw.variantOf !== undefined) {
    const v = asRecord(raw.variantOf, '묶음 variantOf')
    file.variantOf = { setId: asString(v.setId, 'variantOf.setId'), version: asInt(v.version, 'variantOf.version', 0), name: asString(v.name, 'variantOf.name') }
  }
  return file
}

export async function readEffectSetFile(lib: Library, setId: string): Promise<EffectSetFile> {
  const path = setPath(lib, setId)
  if (!(await exists(path))) throw new Error('묶음을 찾지 못했습니다.')
  return parseEffectSet(await readJson(path), setId)
}

export async function readEffectSetVersion(lib: Library, setId: string, n: number): Promise<EffectSetFile> {
  const path = versionPath(lib, setId, n)
  if (!(await exists(path))) throw new Error(`묶음 판 ${n}을 찾지 못했습니다.`)
  return parseEffectSet(await readJson(path), setId)
}

async function readHistory(lib: Library, setId: string): Promise<History> {
  const path = historyPath(lib, setId)
  if (!(await exists(path))) return { done: [], undone: [] }
  const raw = asRecord(await readJson(path), '묶음 기록')
  const list = (v: unknown): Phases[] => Array.isArray(v) ? v.map(parsePhases) : []
  return { done: list(raw.done), undone: list(raw.undone) }
}

const samePhases = (a: Phases, b: Phases): boolean => JSON.stringify(a) === JSON.stringify(b)

async function phaseView(lib: Library, phase: SetPhase, ref: PhaseRef | null): Promise<SetPhaseView> {
  const empty: SetPhaseView = { phase, ref, name: null, method: null, latestVersion: null, newer: null, effect: null, problem: null }
  if (!ref) return empty
  try {
    const asset = await openAsset(lib, ref.assetId)
    const method = await effectMethodFor(asset)
    if (!method) return { ...empty, problem: '이펙트 에셋이 아닙니다' }
    const latestVersion = await latestEffectVersion(asset)
    const effect = await readEffectData(asset, ref.version).catch(() => null)
    return {
      phase, ref, name: asset.meta.name, method, latestVersion,
      newer: latestVersion !== null && latestVersion > ref.version ? latestVersion : null,
      effect, problem: effect ? null : `판 ${ref.version}을 읽지 못했습니다`
    }
  } catch {
    return { ...empty, problem: '이펙트를 찾지 못했습니다(지워졌을 수 있습니다)' }
  }
}

/** The refs a set bundle carries: each phase's effect and version (the travel path stays in the preview). */
const sentRefs = (phases: Phases): Record<SetPhase, { assetId: string; version: number } | null> =>
  Object.fromEntries(SET_PHASES.map((phase) => {
    const ref = phases[phase]
    return [phase, ref ? { assetId: ref.assetId, version: ref.version } : null]
  })) as Record<SetPhase, { assetId: string; version: number } | null>

/** Records a sent set bundle, so the set screen, the library and the export card can say 「n판 보냄」. */
export async function recordEffectSetSent(lib: Library, setId: string, exportVersion: number, phases: Phases): Promise<void> {
  await writeJsonAtomic(sentPath(lib, setId), { exportVersion, phases: sentRefs(phases), sentAt: new Date().toISOString() })
}

/**
 * A set sent before W65 has no `sent.json`: its published bundle says which effect each phase held (`set.json`) and the
 * bundle each member went out as (`effects/<id>/export.json`), which the member's stage maps back to a version. A preview
 * change sends nothing, so it does not count. Null when the bundle cannot be read back.
 */
async function legacySentCurrent(lib: Library, file: EffectSetFile): Promise<boolean | null> {
  try {
    const dir = libraryPaths.export(lib.root, file.setId)
    const sentPhases = asRecord(asRecord(await readJson(join(dir, 'set.json')), 'set.json').phases, 'set.json phases')
    for (const phase of SET_PHASES) {
      const ref = file.phases[phase]
      if ((ref?.assetId ?? null) !== (sentPhases[phase] ?? null)) return false
      if (!ref) continue
      const member = asRecord(await readJson(join(dir, 'effects', ref.assetId, 'export.json')), 'export.json')
      const asset = await openAsset(lib, ref.assetId)
      const sentAs = await exportedAs(new StageStore(asset, await exportStageOf(asset)), ref.version)
      if (sentAs !== member.exportVersion) return false
    }
    return true
  } catch {
    return null
  }
}

/** The set's last sent bundle: `sent.json` says which phases went (W65); an older set is read back from its bundle. */
async function readSetSent(lib: Library, file: EffectSetFile): Promise<SetSent | null> {
  const manifestPath = join(libraryPaths.export(lib.root, file.setId), 'export.json')
  if (!(await exists(manifestPath))) return null
  try {
    const manifest = asRecord(await readJson(manifestPath), 'export.json')
    const exportVersion = asInt(manifest.exportVersion, 'export.json exportVersion', 1)
    const exportedAt = typeof manifest.exportedAt === 'string' ? manifest.exportedAt : ''
    if (await exists(sentPath(lib, file.setId))) {
      const raw = asRecord(await readJson(sentPath(lib, file.setId)), 'sent.json')
      const refs = sentRefs(file.phases)
      const prior = raw.exportVersion === exportVersion && raw.phases ? asRecord(raw.phases, 'sent.json phases') : null
      const changes = prior ? SET_PHASES.filter(phase => JSON.stringify(prior[phase]) !== JSON.stringify(refs[phase]))
        .map(phase => ({ phase, ref: refs[phase] })) : undefined
      return { exportVersion, current: changes?.length === 0, changes, sentAt: typeof raw.sentAt === 'string' ? raw.sentAt : exportedAt }
    }
    return { exportVersion, current: await legacySentCurrent(lib, file), sentAt: exportedAt }
  } catch {
    return null
  }
}

/** The game the set's effects were made for: the first member with a game profile. */
export async function setGameId(lib: Library, phases: Phases): Promise<string | null> {
  for (const phase of SET_PHASES) {
    const ref = phases[phase]
    if (!ref) continue
    const gameId = await openAsset(lib, ref.assetId).then((asset) => asset.meta.profile?.gameId ?? null, () => null)
    if (gameId) return gameId
  }
  return null
}

export async function effectSetView(lib: Library, setId: string): Promise<EffectSetView> {
  const file = await readEffectSetFile(lib, setId)
  const saved = file.version > 0 ? await readEffectSetVersion(lib, setId, file.version).catch(() => null) : null
  const history = await readHistory(lib, setId)
  return {
    file,
    phases: await Promise.all(SET_PHASES.map((phase) => phaseView(lib, phase, file.phases[phase]))),
    sent: await readSetSent(lib, file),
    gameId: await setGameId(lib, file.phases),
    changed: !saved || !samePhases(saved.phases, file.phases) || saved.name !== file.name,
    canUndo: history.done.length > 0,
    canRedo: history.undone.length > 0
  }
}

async function effectSetIds(lib: Library): Promise<string[]> {
  const dir = effectSetsDir(lib)
  return await exists(dir) ? (await readdir(dir)).filter((name) => SET_ID.test(name)) : []
}

export async function listEffectSetFiles(lib: Library): Promise<EffectSetFile[]> {
  const files = await Promise.all((await effectSetIds(lib)).map((id) => readEffectSetFile(lib, id).catch(() => null)))
  return files.filter((file) => file !== null)
}

export async function listEffectSets(lib: Library): Promise<EffectSetSummary[]> {
  const out: EffectSetSummary[] = []
  for (const id of await effectSetIds(lib)) {
    try {
      const view = await effectSetView(lib, id)
      out.push({
        setId: id, name: view.file.name, version: view.file.version,
        filled: view.phases.filter((p) => p.ref).length,
        newer: view.phases.filter((p) => p.newer !== null).length,
        changed: view.changed,
        blocked: view.phases.filter((p) => p.problem).length,
        variantOf: view.file.variantOf?.name ?? null,
        createdAt: view.file.createdAt,
        updatedAt: view.file.updatedAt,
        sent: view.sent
      })
    } catch {
      /* a broken set is skipped */
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

// ── 쓰기 ────────────────────────────────────────────────────

function withSetLock<T>(lib: Library, setId: string, work: () => Promise<T>): Promise<T> {
  return withStageLock(join(setDir(lib, setId), '.lock'), work)
}

async function writeSet(lib: Library, file: EffectSetFile): Promise<void> {
  await writeJsonAtomic(setPath(lib, file.setId), { ...file, updatedAt: new Date().toISOString() })
}

/** Saves the set as its next version (version 1 for a new set). */
async function saveNextVersion(lib: Library, file: EffectSetFile): Promise<EffectSetFile> {
  const next: EffectSetFile = { ...file, version: file.version + 1, updatedAt: new Date().toISOString() }
  await writeJsonAtomic(versionPath(lib, file.setId, next.version), next)
  await writeJsonAtomic(setPath(lib, file.setId), next)
  return next
}

async function writeNewSet(lib: Library, input: Omit<EffectSetFile, 'schemaVersion' | 'setId' | 'version' | 'createdAt' | 'updatedAt'>): Promise<string> {
  const name = input.name.trim()
  if (!name) throw new Error('묶음 이름을 적어 주세요.')
  const setId = randomUUID()
  await mkdir(join(setDir(lib, setId), 'versions'), { recursive: true })
  const createdAt = new Date().toISOString()
  await saveNextVersion(lib, { schemaVersion: 1, setId, version: 0, createdAt, updatedAt: createdAt, ...input, name })
  return setId
}

/** A change that undo can take back: the phases before go on the history. */
async function changePhases(lib: Library, setId: string, change: (phases: Phases) => Promise<Phases>): Promise<EffectSetView> {
  await withSetLock(lib, setId, async () => {
    const file = await readEffectSetFile(lib, setId)
    const phases = await change(structuredClone(file.phases))
    if (samePhases(phases, file.phases)) return
    const history = await readHistory(lib, setId)
    await writeJsonAtomic(historyPath(lib, setId), { done: [...history.done, file.phases].slice(-HISTORY_LIMIT), undone: [] })
    await writeSet(lib, { ...file, phases })
  })
  return effectSetView(lib, setId)
}

export async function createEffectSet(lib: Library, input: { template: SetTemplateId; name: string; gameId?: string | null }): Promise<string> {
  const template = SET_TEMPLATE_DATA[input.template]
  if (!template) throw new Error('모르는 템플릿입니다.')
  const name = input.name.trim()
  if (!name) throw new Error('묶음 이름을 적어 주세요.')
  const phases = Object.fromEntries(SET_PHASES.map((phase) => [phase, null])) as Phases
  for (const phase of SET_PHASES) {
    const document = templateEffect(input.template, phase)
    if (!document) continue
    phases[phase] = await createValueEffectV1(lib, { name: document.name, document, gameId: input.gameId })
  }
  return writeNewSet(lib, {
    name, phases, template: input.template,
    preview: { stage: DEFAULT_PREVIEW, distance: template.distance, travelMs: template.travelMs }
  })
}

export function setPhaseEffect(lib: Library, setId: string, phase: SetPhase, assetId: string | null): Promise<EffectSetView> {
  return changePhases(lib, setId, async (phases) => {
    if (assetId === null) {
      phases[phase] = null
      return phases
    }
    const asset = await openAsset(lib, assetId)
    if (!effectMethodOf(asset.meta)) throw new Error('이펙트 에셋을 골라 주세요.')
    const version = await latestEffectVersion(asset)
    if (version === null) throw new Error(`${asset.meta.name}에 저장한 판이 없습니다. 판으로 저장한 뒤 넣어 주세요.`)
    // A travel path belongs to the phase, not to the effect: it stays when the effect is swapped.
    const path = phases[phase]?.path
    phases[phase] = { assetId, version, ...(path ? { path } : {}) }
    return phases
  })
}

export function upgradePhase(lib: Library, setId: string, phase: SetPhase): Promise<EffectSetView> {
  return changePhases(lib, setId, async (phases) => {
    const ref = phases[phase]
    if (!ref) throw new Error(`${SET_PHASE_LABELS[phase]} 칸이 비어 있습니다.`)
    const latest = await latestEffectVersion(await openAsset(lib, ref.assetId))
    if (latest === null || latest <= ref.version) return phases
    phases[phase] = { ...ref, version: latest }
    return phases
  })
}

export function setTravelPath(lib: Library, setId: string, path: { pathId: string; revision: number } | null): Promise<EffectSetView> {
  return changePhases(lib, setId, async (phases) => {
    const ref = phases.travel
    if (!ref) throw new Error('날아감 칸에 이펙트를 먼저 넣어 주세요.')
    const { path: _old, ...rest } = ref
    phases.travel = path ? { ...rest, path } : rest
    return phases
  })
}

export async function saveSetPreview(lib: Library, setId: string, preview: SetPreview): Promise<EffectSetView> {
  await withSetLock(lib, setId, async () => {
    const file = await readEffectSetFile(lib, setId)
    await writeSet(lib, { ...file, preview: parsePreview(preview) })
  })
  return effectSetView(lib, setId)
}

export async function saveEffectSetVersion(lib: Library, setId: string): Promise<EffectSetView> {
  await withSetLock(lib, setId, async () => {
    const file = await readEffectSetFile(lib, setId)
    const saved = file.version > 0 ? await readEffectSetVersion(lib, setId, file.version).catch(() => null) : null
    if (saved && samePhases(saved.phases, file.phases) && saved.name === file.name) return
    await saveNextVersion(lib, file)
  })
  return effectSetView(lib, setId)
}

async function step(lib: Library, setId: string, from: 'done' | 'undone'): Promise<EffectSetView> {
  await withSetLock(lib, setId, async () => {
    const file = await readEffectSetFile(lib, setId)
    const history = await readHistory(lib, setId)
    const phases = history[from].pop()
    if (!phases) return
    history[from === 'done' ? 'undone' : 'done'].push(file.phases)
    await writeJsonAtomic(historyPath(lib, setId), history)
    await writeSet(lib, { ...file, phases })
  })
  return effectSetView(lib, setId)
}

export const undoEffectSet = (lib: Library, setId: string): Promise<EffectSetView> => step(lib, setId, 'done')
export const redoEffectSet = (lib: Library, setId: string): Promise<EffectSetView> => step(lib, setId, 'undone')

/** [새로]: a new value effect from a start shape, saved as version 1 and put in the phase. */
export async function newPhaseEffect(lib: Library, setId: string, phase: SetPhase, startShapeId: string): Promise<{ view: EffectSetView; assetId: string }> {
  const file = await readEffectSetFile(lib, setId)
  const shape = await readStartShape(lib, startShapeId)
  const name = `${file.name} ${SET_PHASE_LABELS[phase]}`
  const made = await createValueEffectV1(lib, { name, document: { version: 2, id: 'start', name, description: '', layers: shape.layers } })
  return { view: await setPhaseEffect(lib, setId, phase, made.assetId), assetId: made.assetId }
}

export async function effectChoices(lib: Library): Promise<EffectChoice[]> {
  return (await listEffectAssets(lib))
    .map(({ asset, method, latestVersion }) => ({ assetId: asset.meta.assetId, name: asset.meta.name, method, latestVersion }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
}

// ── 색 변형 ─────────────────────────────────────────────────

/** One phase's effect as a variant reads it: the value document, or the frame effect's palette. */
type VariantSource =
  | { kind: 'values'; asset: AssetHandle; version: number; file: EffectFile }
  | { kind: 'frames'; asset: AssetHandle; version: number; colors: string[] }

async function variantSource(asset: AssetHandle, version: number): Promise<VariantSource> {
  if (effectMethodOf(asset.meta) === 'values') return { kind: 'values', asset, version, file: await readValueVersion(asset, version) }
  const data = await readEffectData(asset, version)
  if (data.kind === 'layers') throw new Error('레이어 이펙트는 색 변형을 아직 쓸 수 없습니다.')
  if (data.kind !== 'frames') throw new Error('이펙트 에셋이 아닙니다.')
  return { kind: 'frames', asset, version, colors: data.colors }
}

const sourceColors = (source: VariantSource): string[] => source.kind === 'values' ? effectColors(source.file) : source.colors

/** The new effect of one variant: values with their colours swapped, or the frame effect's cells repainted. */
function makeVariantEffect(lib: Library, source: VariantSource, name: string, map: Record<string, string>): Promise<{ assetId: string; version: number }> {
  if (source.kind === 'frames') return createFrameEffectV1(lib, { name, source: source.asset, version: source.version, map })
  return createValueEffectV1(lib, { name, document: recolorEffect(source.file, map), variantOf: { asset: source.asset, version: source.version } })
}

/**
 * 묶음 색 변형: every effect of the set (values and frames) is copied with its colours swapped, as a new effect
 * (version 1) with 「원본」. The originals are not changed. If one effect fails, the ones made before it are taken away.
 */
export async function makeEffectSetVariant(lib: Library, setId: string, input: { name: string; swap: ColorSwap }): Promise<string> {
  const source = await readEffectSetFile(lib, setId)
  const name = input.name.trim()
  if (!name) throw new Error('새 묶음 이름을 적어 주세요.')
  const sources = new Map<SetPhase, { ref: PhaseRef; source: VariantSource }>()
  for (const phase of SET_PHASES) {
    const ref = source.phases[phase]
    if (ref) sources.set(phase, { ref, source: await variantSource(await openAsset(lib, ref.assetId), ref.version) })
  }
  // One map for the whole set, so the cast, the body and the hit keep the same colours as one another.
  const map = swapMap([...new Set([...sources.values()].flatMap(({ source }) => sourceColors(source)))], input.swap)
  const phases = structuredClone(source.phases)
  const made: string[] = []
  try {
    for (const [phase, { ref, source: effect }] of sources) {
      const copy = await makeVariantEffect(lib, effect, `${effect.asset.meta.name} (${name})`, map)
      made.push(copy.assetId)
      phases[phase] = { ...copy, ...(ref.path ? { path: ref.path } : {}) }
    }
    return await writeNewSet(lib, {
      name, phases, preview: source.preview, ...(source.template ? { template: source.template } : {}),
      variantOf: { setId, version: source.version, name: source.name }
    })
  } catch (error) {
    for (const id of made) await removeEffectAsset(await openAsset(lib, id))
    throw error
  }
}

/** 이펙트 하나의 색 변형: the newest version of a value or frame effect, swapped, as a new effect (version 1). */
export async function makeEffectVariant(lib: Library, assetId: string, input: { name: string; swap: ColorSwap }): Promise<string> {
  const asset = await openAsset(lib, assetId)
  if (!effectMethodOf(asset.meta)) throw new Error('이펙트 에셋이 아닙니다.')
  const version = await latestEffectVersion(asset)
  if (version === null) throw new Error('판으로 저장한 뒤 색 변형을 만들어 주세요.')
  const name = input.name.trim()
  if (!name) throw new Error('새 이펙트 이름을 적어 주세요.')
  const source = await variantSource(asset, version)
  return (await makeVariantEffect(lib, source, name, swapMap(sourceColors(source), input.swap))).assetId
}
