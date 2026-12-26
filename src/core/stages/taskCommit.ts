import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { assertCurrentRigConfiguration, configurationRoot, openAsset, type AssetHandle } from '../asset'
import type { PixelDocument } from '../methods/pixel/document'
import { layerListChanges } from '../methods/pixel/groupChanges'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { asRecord } from '../../shared/json'
import { refuseHeld } from '../migrationHold'
import { documentHash, StageStore, type DraftFile, type DraftOrigin, type InputRef } from '../stage'
import { withStageLock, withStageLocks } from '../stageLock'
import type { ConfirmNote } from '../../shared/assetInputs'
import { pendingBlocks, recoverBlocksInLock } from '../blockRecovery'
import { stageVersionMatch } from './stageStatus'

export interface TaskStageDraft {
  stageId: string
  draft: DraftFile<unknown>
  inputs: (prior: readonly InputRef[]) => InputRef[]
  note?: ConfirmNote
  checksOff?: readonly string[]
  /** The parts version's cut rule (VersionFile.partCut). */
  partCut?: number
  /** The stage's draft as it is now: it is edited to the version just saved, as one step a person can undo. */
  step?: { draft: DraftFile<PixelDocument>; reason: string }
  align?: { draft: DraftFile<unknown>; origin: (refs: readonly InputRef[]) => DraftOrigin }
}

interface CommitFile { path: string; hash: string }
interface DraftAlignment { stageId: string; createdAt: string; before: string; origin: DraftOrigin }
/** A draft that becomes the version just confirmed for its stage, as one step a person can undo. `before`: the document it still has to be. */
interface DraftStep { stageId: string; createdAt: string; before: string; version: number; reason: string }
interface Journal { schemaVersion: 1; files: CommitFile[]; end: string; alignments: DraftAlignment[]; steps?: DraftStep[] }
export interface CommitHooks {
  checkpoint?: (point: 'prepared' | 'verified' | 'journal' | 'published', file?: string) => Promise<void>
}

const journalPath = (dir: string) => join(dir, '.pending-commit.json')
const stageIdPattern = /^[a-z0-9][a-z0-9_-]*$/
const versionPath = (stage: string, version: number) => `stages/${stage}/versions/v${version}.json`
const tempPath = (dir: string, file: CommitFile) => join(dir, file.path.replace(/\/v(\d+)\.json$/, '/.tmp-v$1.json'))

async function readJournal(dir: string): Promise<Journal> {
  const raw = asRecord(await readJson(journalPath(dir)), '확정 복구 기록')
  if (raw.schemaVersion !== 1 || !Array.isArray(raw.files) || typeof raw.end !== 'string') throw new Error('확정 복구 기록을 읽을 수 없습니다.')
  const files: CommitFile[] = raw.files.map((value: unknown) => {
    const { path, hash } = asRecord(value, '확정 복구 파일')
    if (typeof path !== 'string' || !/^stages\/[a-z0-9][a-z0-9_-]*\/versions\/v[1-9]\d*\.json$/.test(path) ||
        typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('확정 복구 파일을 읽을 수 없습니다.')
    return { path, hash }
  })
  if (new Set(files.map(({ path }) => path)).size !== files.length || files.at(-1)?.path !== raw.end) {
    throw new Error('확정 복구 기록의 파일 순서를 확인해 주세요.')
  }
  if (raw.alignments !== undefined && !Array.isArray(raw.alignments)) throw new Error('확정 복구 기록의 입력 연결을 읽을 수 없습니다.')
  const alignments = (raw.alignments ?? []).map((value: unknown): DraftAlignment => {
    const { stageId, createdAt, before, origin } = asRecord(value, '확정 복구 입력 연결')
    if (typeof stageId !== 'string' || !stageIdPattern.test(stageId) || typeof createdAt !== 'string' ||
        typeof before !== 'string' || !/^[a-f0-9]{64}$/.test(before)) throw new Error('확정 복구 입력 연결을 읽을 수 없습니다.')
    return { stageId, createdAt, before, origin: asRecord(origin, '확정 복구 입력 출처') as unknown as DraftOrigin }
  })
  if (raw.steps !== undefined && !Array.isArray(raw.steps)) throw new Error('확정 복구 기록의 작업본을 읽을 수 없습니다.')
  const steps = (raw.steps ?? []).map((value: unknown): DraftStep => {
    const { stageId, createdAt, before, version, reason } = asRecord(value, '확정 복구 작업본')
    if (typeof stageId !== 'string' || !stageIdPattern.test(stageId) || typeof createdAt !== 'string' || typeof before !== 'string' ||
        typeof version !== 'number' || typeof reason !== 'string') throw new Error('확정 복구 작업본을 읽을 수 없습니다.')
    return { stageId, createdAt, before, version, reason }
  })
  return { schemaVersion: 1, files, end: raw.end, alignments, ...(steps.length && { steps }) }
}

async function fileMatches(path: string, hash: string): Promise<boolean> {
  try {
    return hashJson(await readJson(path)) === hash
  } catch {
    return false
  }
}

async function finishCommit(asset: AssetHandle, journal: Journal): Promise<void> {
  for (const { stageId, createdAt, before, origin } of journal.alignments) {
    const stage = new StageStore(asset, stageId)
    if (!await stage.hasDraft()) continue
    const draft = await stage.readDraft()
    if (draft.createdAt === createdAt && hashJson(draft.origin ?? null) === before) await stage.alignOriginInLock(draft, origin)
  }
  for (const { stageId, createdAt, before, version, reason } of journal.steps ?? []) {
    const stage = new StageStore<PixelDocument>(asset, stageId)
    if (!await stage.hasDraft()) continue
    const draft = await stage.readDraft()
    // Already moved by a finish that stopped after this, or changed since: left as it is.
    if (draft.createdAt !== createdAt || documentHash(draft.document) !== before) continue
    const { document } = await stage.readVersion(version)
    await stage.saveEdit({ author: 'human', reason, baseHash: before, changes: [
      ...layerListChanges(draft.document, document.layers, document.groups),
      { type: 'value', path: ['palette'], before: [...draft.document.palette], after: [...document.palette] }
    ] }, (work) => work())
  }
  const modelFile = journal.files.find(({ path }) => path.startsWith(`stages/${MANNEQUIN_STAGE}/`))
  if (modelFile) {
    const version = Number(modelFile.path.match(/v(\d+)\.json$/)?.[1])
    const model = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readVersion(version)
    const current = await openAsset(asset.lib, asset.meta.assetId)
    const { saveConfirmedModelSettings } = await import('./state')
    await saveConfirmedModelSettings(current, model.document)
    asset.meta.bodyPlan = current.meta.bodyPlan
  }
  await rm(journalPath(configurationRoot(asset)))
}

async function recoverInLock(asset: AssetHandle, published?: ReadonlySet<string>): Promise<void> {
  const dir = configurationRoot(asset)
  if (!(await exists(journalPath(dir)))) return
  const journal = await readJournal(dir)
  const completed = await exists(join(dir, journal.end))
  const conflicts: string[] = []
  for (const file of [...journal.files].reverse()) {
    const final = join(dir, file.path)
    if (await exists(final)) {
      if ((published && !published.has(file.path)) || !(await fileMatches(final, file.hash))) conflicts.push(file.path)
      else if (!completed) await rm(final)
    } else if (completed) {
      conflicts.push(file.path)
    }
    await rm(tempPath(dir, file), { force: true })
  }
  if (conflicts.length) throw new Error(`확정 복구 중 파일이 충돌했습니다. ${conflicts.join(', ')}`)
  if (completed) await finishCommit(asset, journal)
  else await rm(journalPath(dir))
}

export function withTaskGraphLock<T>(asset: AssetHandle, work: () => Promise<T>): Promise<T> {
  const dir = configurationRoot(asset)
  return withStageLock(join(asset.dir, '.stage-graph-lock'), async () => {
    await assertCurrentRigConfiguration(asset)
    if (await pendingBlocks(dir)) await withStageLocks(dir, () => recoverBlocksInLock(dir))
    if (await exists(journalPath(dir))) await withStageLocks(dir, () => recoverInLock(asset))
    return work()
  })
}

export function recoverTaskCommit(asset: AssetHandle): Promise<void> {
  return withTaskGraphLock(asset, async () => {})
}

async function planVersions(asset: AssetHandle, entries: readonly TaskStageDraft[]) {
  const refs: InputRef[] = []
  const files = []
  const seen = new Set<string>()
  for (const entry of entries) {
    if (!stageIdPattern.test(entry.stageId) || seen.has(entry.stageId)) throw new Error('확정할 단계 구성이 올바르지 않습니다.')
    seen.add(entry.stageId)
    if (entry.draft.origin?.pending) throw new Error('실행 결과를 받아들인 뒤 확정해 주세요.')
    const inputs = entry.inputs(refs)
    for (const input of inputs) {
      if (!stageIdPattern.test(input.stageId) || input.assetId !== asset.meta.assetId ||
          !Number.isSafeInteger(input.version) || input.version < 1) throw new Error('확정 입력을 확인해 주세요.')
      const staged = refs.find((ref) => ref.stageId === input.stageId && ref.version === input.version)
      const actual = staged?.hash ?? (await new StageStore(asset, input.stageId).readVersion(input.version)).documentHash
      if (input.hash !== actual) throw new Error('확정 입력의 그림이 바뀌었습니다. 다시 읽어 주세요.')
    }
    const stage = new StageStore(asset, entry.stageId)
    const latest = await stage.latestVersion()
    const origin = { ...entry.draft.origin, inputs, startedFrom: entry.draft.origin?.startedFrom ?? inputs[0] ?? null }
    const draft = { ...entry.draft, origin }
    const reuse = latest && stageVersionMatch(entry.stageId, latest, documentHash(draft.document), origin).sameDocument
    const version = reuse ? latest : await stage.prepareVersion(draft, { inputs, confirmNote: entry.note, checksOff: entry.checksOff, partCut: entry.partCut })
    const ref = { assetId: asset.meta.assetId, stageId: entry.stageId, version: version.version, hash: version.documentHash }
    refs.push(ref)
    if (!reuse) files.push({ path: versionPath(entry.stageId, version.version), hash: hashJson(version), version })
  }
  const end = files.at(-1)
  if (!end) throw new Error('이미 확정한 판입니다.')
  if (end.version.stageId !== entries.at(-1)?.stageId) throw new Error('끝 판이 새 입력을 쓰는지 확인해 주세요.')
  return { refs, files, end }
}

export function commitTaskVersions(asset: AssetHandle, build: () => Promise<readonly TaskStageDraft[]>, hooks: CommitHooks = {}) {
  const dir = configurationRoot(asset)
  return withTaskGraphLock(asset, () => withStageLocks(dir, async () => {
    await refuseHeld(asset.dir, 'edit')
    const entries = await build()
    const { refs, files, end } = await planVersions(asset, entries)
    const alignments = entries.flatMap(({ stageId, align }) => align ? [{
      stageId, createdAt: align.draft.createdAt, before: hashJson(align.draft.origin ?? null), origin: align.origin(refs)
    }] : [])
    const steps = entries.flatMap(({ stageId, step }): DraftStep[] => step ? [{
      stageId, createdAt: step.draft.createdAt, before: documentHash(step.draft.document), version: refs.find((ref) => ref.stageId === stageId)!.version, reason: step.reason
    }] : [])
    const journal: Journal = { schemaVersion: 1, files: files.map(({ path, hash }) => ({ path, hash })), end: end.path, alignments, ...(steps.length && { steps }) }
    const attempted: CommitFile[] = []
    const published = new Set<string>()
    let journalWritten = false
    let publishedEnd = false
    try {
      for (const file of files) {
        if (await exists(join(dir, file.path))) throw new Error(`같은 번호의 판이 이미 있습니다. ${file.path}`)
        attempted.push(file)
        await writeJsonAtomic(tempPath(dir, file), file.version)
      }
      await hooks.checkpoint?.('prepared')
      for (const file of files) {
        if (!(await fileMatches(tempPath(dir, file), file.hash))) throw new Error(`임시 판을 검증하지 못했습니다. ${file.path}`)
      }
      await hooks.checkpoint?.('verified')
      await writeJsonAtomic(journalPath(dir), journal)
      journalWritten = true
      await hooks.checkpoint?.('journal')
      for (const file of files) {
        const final = join(dir, file.path)
        if (await exists(final)) throw new Error(`같은 번호의 판이 이미 있습니다. ${file.path}`)
        await rename(tempPath(dir, file), final)
        published.add(file.path)
        publishedEnd = file === end
        await hooks.checkpoint?.('published', file.path)
      }
      await finishCommit(asset, journal)
      return { versions: refs, message: null }
    } catch (error) {
      if (publishedEnd) {
        const why = error instanceof Error ? error.message : String(error)
        return { versions: refs, message: `판을 저장했습니다. 마무리 중 문제가 생겼습니다. ${why}` }
      }
      if (journalWritten) await recoverInLock(asset, published)
      else for (const file of attempted) await rm(tempPath(dir, file), { force: true })
      throw error
    }
  }))
}
