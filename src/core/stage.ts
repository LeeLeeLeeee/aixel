import { CommitRefusedError, StaleStageDraftError } from './draftErrors'
import type { KindPixelizationPin } from './stages/kindPixelization'
import { UI_METHOD, UI_STAGE } from '../shared/ui'
import type { UpstreamChange } from '../shared/stages'
import type { ConfirmNote } from '../shared/assetInputs'
import { randomUUID } from 'node:crypto'
import { readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { assertCurrentRigConfiguration, configurationRoot, assetPaths, type AssetHandle } from './asset'
import { applyValueChange, buildsCuts, isAuthor, isValueChange, parseEditBundle, reasonFor, type Author, type EditBundle, type EditChange } from './edits'
import { pendingBlocks } from './blockRecovery'
import { exists, makeFolder, readJson, writeJsonAtomic, type WriteHooks } from './fsx'
import { hashJson } from './hash'
import { asArray, asInt, asRecord, asString, type JsonValue } from '../shared/json'
import { getMethod, type DrawingMethod, type MethodContext } from './method'
import { withStageLock } from './stageLock'
import { refuseHeld } from './migrationHold'

export const STAGE_FILE_SCHEMA_VERSION = 1

/** Another asset's (or stage's) confirmed version used as input, pinned by hash (plan 4-5). */
export interface InputRef {
  assetId: string
  stageId: string
  version: number
  hash: string
}

/**
 * `stages/<stageId>/draft.json`: the stage's working document (the plan's `document.json`). Edits pile up here
 * until a person confirms a version. `history` lists applied and undone edit bundles, newest last.
 */
export type EditTraceEntry = { id: string; direction: 'forward' | 'backward' }

export interface DraftFile<D> {
  schemaVersion: 1
  method: string
  stageId: string
  createdAt: string
  createdBy: Author
  document: D
  history: { done: string[]; undone: string[]; trace?: EditTraceEntry[] }
  origin?: DraftOrigin
}

export interface PoseDraftInputs {
  touch: InputRef
  drafts: { stageId: string; hash: string }[]
  /** Raw part cut before manual work was restored or added. */
  baseline?: string
  guideRule?: number
  appliedGuideHash?: string | null
  /** Model setup accepted or awaiting review, written with the model draft itself. */
  initialModel?: string | null
  /** The user explicitly chose to rebuild from the new touch. */
  fresh?: true
  /** An older touch selected together with this restored pose. */
  restoredAgainst?: InputRef
  /** W75: the part cut rule (PART_CUT_RULE) the parts draft was cut with; none before the rule was written. */
  cut?: number
}

export interface DraftOrigin {
  layerPaint?: { parent: string; picture: string; initial?: string }
  inputs: InputRef[]
  startedFrom: InputRef | null
  runId?: string
  candidateId?: string
  pending?: boolean
  pose?: PoseDraftInputs
  directionBaseline?: string
  kept?: InputRef[]
  inputCopyWarnings?: string[]
  /** W66: the newest 시안 number when the confirmed 시안 was picked again; newer 시안 than this are new again. */
  candidatesSeen?: number
  autoPicked?: true
  /** Design used when the pixel task explicitly started a new handoff. */
  pixelDesign?: InputRef
}

export interface ModelDraftVersion {
  source: 'model-draft'
  poseVersion: number
  draftHash: string
  resultChecks: { id: string; checks: Record<string, number> }[]
  review: string
}

function modelDraftFields(raw: Record<string, unknown>): Partial<ModelDraftVersion> {
  if (raw.source !== 'model-draft') return {}
  return {
    source: raw.source,
    poseVersion: asInt(raw.poseVersion, 'poseVersion', 1),
    draftHash: asString(raw.draftHash, 'draftHash'),
    review: asString(raw.review, 'review'),
    resultChecks: asArray(raw.resultChecks, 'resultChecks').map(row => {
      const frame = asRecord(row, 'resultChecks[]')
      const checks = asRecord(frame.checks, 'checks')
      return { id: asString(frame.id, 'id'), checks: Object.fromEntries(
        ['빈칸', '중심', '바닥', '디딤', '골반 투영' in checks ? '골반 투영' : '팔레트 밖 색'].map(key => [key, asInt(checks[key], key, 0)])) }
    })
  }
}

/** `stages/<stageId>/versions/v<N>.json`: a confirmed, locked stage result. Never rewritten. */
export interface VersionFile<D> extends Partial<ModelDraftVersion> {
  schemaVersion: 1
  method: string
  stageId: string
  version: number
  committedAt: string
  committedBy: 'human'
  documentHash: string
  inputs: InputRef[]
  document: D
  kindPixelization?: KindPixelizationPin
  candidateId?: string
  candidateCount?: number
  confirmNote?: ConfirmNote
  /** A person confirmed this motion version with these picture-quality findings still open. */
  pictureIssueOverride?: { accepted: true; count: number }
  outputChange?: UpstreamChange['outputChange']
  runId?: string
  humanEdited?: boolean
  aiUsed?: false
  /** M19: setting keys turned off on this stage when it was confirmed. Absent when none (and on older versions). */
  checksOff?: string[]
  /** W75recut2 리뷰 2: a 자세 확인 parts version's cut rule (PoseDraftInputs.cut), so a restored version keeps it. */
  partCut?: number
  baseline?: string
  guideRule?: number
  appliedGuideHash?: string
}

/** Words in the error when a confirm is stopped by a blocking check, so callers can show it as is. */
export const COMMIT_BLOCKED = '확정을 막는 검사 문제가 있어'
const STALE_DRAFT = '그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요'

/** An edit bundle and the document exactly as it was saved with it (later writers do not show here). */
export interface SavedEdit<D> {
  bundle: EditBundle
  document: D
}

/**
 * What a caller expects to undo, checked under the stage lock: the newest bundle's id and author, and the draft
 * hash it saw. `guard` runs once the lock is held and again just before writing; if it throws, nothing changes.
 */
export interface UndoExpect {
  id: string
  author: Author
  baseHash: string
  guard?: () => void
}

export function documentHash(document: unknown): string {
  return hashJson(document)
}

export class StageStore<D = unknown> {
  readonly dir: string
  readonly method: DrawingMethod<D>
  private readonly ctx: MethodContext

  /** `hooks` is a test seam for the final rename of draft.json. */
  constructor(
    readonly asset: AssetHandle,
    readonly stageId: string,
    private readonly hooks?: WriteHooks
  ) {
    this.dir = assetPaths.stage(configurationRoot(asset), stageId)
    this.method = getMethod(asset.meta.method) as DrawingMethod<D>
    this.ctx = { blobs: asset.blobs, stage: { asset, id: stageId } }
  }

  private get draftPath(): string {
    return join(this.dir, 'draft.json')
  }

  private editPath(id: string): string {
    return join(this.dir, 'edits', `${id}.json`)
  }

  /** Stage files an edit changed with the document (`saveEdit` `linked`): their before and after, for undo and redo. */
  private linkedPath(id: string): string {
    return join(this.dir, 'edits', `${id}.linked.json`)
  }

  private linkedFile(name: string): string {
    if (!/^[\w.-]+\.json$/.test(name) || name === 'draft.json') throw new Error('편집과 함께 바꿀 수 없는 파일입니다')
    return join(this.dir, name)
  }

  /** Writes each linked stage file's `before` or `after` side. If one fails, the ones already written go back. */
  private async writeLinked(id: string, side: 'before' | 'after'): Promise<void> {
    if (!(await exists(this.linkedPath(id)))) return
    const written: { path: string; was: unknown }[] = []
    try {
      for (const file of asArray(await readJson(this.linkedPath(id)), 'linked')) {
        const item = asRecord(file, 'linked')
        const path = this.linkedFile(asString(item.name, 'linked name'))
        const was = await exists(path) ? await readJson(path) : undefined
        if (side === 'before' && item.missing) {
          if (was !== undefined) await unlink(path)
        } else await writeJsonAtomic(path, item[side])
        written.push({ path, was })
      }
    } catch (error) {
      await Promise.allSettled(written.map(({ path, was }) => was === undefined ? unlink(path) : writeJsonAtomic(path, was)))
      throw error
    }
  }

  /** Saves the draft with the linked files of edit `id` as one step: if a file fails, the draft goes back to `before`. */
  private async writeWithLinked(before: DraftFile<D>, after: DraftFile<D>, id: string, side: 'before' | 'after', guard?: () => void | Promise<void>): Promise<void> {
    await this.writeDraft(after, guard)
    try {
      await this.writeLinked(id, side)
    } catch (error) {
      await this.writeDraft(before).catch(() => undefined)
      throw error
    }
  }

  private versionPath(n: number): string {
    return join(this.dir, 'versions', `v${n}.json`)
  }

  async draftSavedAt(): Promise<string | undefined> {
    const file = await stat(this.draftPath, { throwIfNoEntry: false })
    return file?.mtime.toISOString()
  }

  async hasDraft(): Promise<boolean> {
    return exists(this.draftPath)
  }

  async readDraft(): Promise<DraftFile<D>> {
    const raw = asRecord(await readJson(this.draftPath), 'draft.json')
    if (raw.schemaVersion !== STAGE_FILE_SCHEMA_VERSION) throw new Error(`draft.json: 모르는 형식 판 ${String(raw.schemaVersion)}`)
    if (raw.method !== this.method.id) throw new Error(`draft.json: 그림 방식이 ${String(raw.method)}입니다(에셋은 ${this.method.id})`)
    if (!isAuthor(raw.createdBy)) throw new Error('draft.json: createdBy가 올바르지 않습니다')
    const history = asRecord(raw.history, 'draft.json history')
    const draft: DraftFile<D> = {
      schemaVersion: 1,
      method: this.method.id,
      stageId: asString(raw.stageId, 'draft.json stageId'),
      createdAt: asString(raw.createdAt, 'draft.json createdAt'),
      createdBy: raw.createdBy,
      document: this.method.parseDocument(raw.document),
      history: {
        done: asArray(history.done, 'history.done').map((id, i) => asString(id, `history.done[${i}]`)),
        undone: asArray(history.undone, 'history.undone').map((id, i) => asString(id, `history.undone[${i}]`)),
        ...(history.trace === undefined ? {} : { trace: asArray(history.trace, 'history.trace').map((entry): EditTraceEntry => {
          const row = asRecord(entry, '편집 이동 기록')
          if (row.direction !== 'forward' && row.direction !== 'backward') throw new Error('편집 이동 기록의 방향이 올바르지 않습니다')
          return { id: asString(row.id, '편집 ID'), direction: row.direction }
        }) })
      },
      ...(raw.origin === undefined ? {} : { origin: raw.origin as DraftOrigin })
    }
    if (this.stageId === '06-parts' && this.asset.meta.variantOf) await this.recoverVariantInputs(draft)
    return draft
  }

  /** Older editors pinned only the touch when opening confirmed variant parts. Repair in memory only. */
  private async recoverVariantInputs(draft: DraftFile<D>): Promise<void> {
    const origin = draft.origin
    const from = origin?.startedFrom
    if (!origin?.pose || origin.pending || from?.stageId !== this.stageId || from.assetId !== this.asset.meta.assetId) return
    if (draft.createdBy !== 'human' || origin.inputs.length !== 1 || origin.inputs[0].stageId !== '04-touch') return
    if (!this.matchesDocumentHash(draft.document, from.hash)) return
    // Restoring a pose also starts from the parts version, but creates real working joints.
    const joints = new StageStore(this.asset, '05-joints')
    if (await joints.hasDraft() && (await joints.readDraft()).origin?.pose) return
    const version = await this.readVersion(from.version)
    if (version.documentHash === from.hash && version.inputs.some(({ stageId }) => stageId === '05-joints')) {
      origin.inputs = version.inputs
    }
  }

  async createDraft(document: D, createdBy: Author, origin?: DraftOrigin): Promise<DraftFile<D>> {
    await makeFolder(this.dir)
    return this.withLock(async () => {
      if (await this.hasDraft()) throw new Error(`이미 작업본이 있습니다: ${this.stageId}`)
      const draft: DraftFile<D> = {
        schemaVersion: 1,
        method: this.method.id,
        stageId: this.stageId,
        createdAt: new Date().toISOString(),
        createdBy,
        document: this.method.parseDocument(document),
        history: { done: [], undone: [] },
        ...(origin === undefined ? {} : { origin })
      }
      await writeJsonAtomic(this.draftPath, draft, this.hooks)
      return draft
    })
  }

  /** Installs a new attempt only if the entire current draft still matches. The old attempt stays readable. */
  async replaceDraft(document: D, createdBy: Author, origin: DraftOrigin, expected: DraftFile<D> | null, guard?: () => void): Promise<DraftFile<D>> {
    await makeFolder(this.dir)
    return this.withLock(() => this.replaceDraftInLock(document, createdBy, origin, expected, guard))
  }

  /** The caller holds this stage's lock. */
  async replaceDraftInLock(document: D, createdBy: Author, origin: DraftOrigin, expected: DraftFile<D> | null, guard?: () => void): Promise<DraftFile<D>> {
    guard?.()
    const current = await this.hasDraft() ? await this.readDraft() : null
    if (hashJson(current) !== hashJson(expected)) throw new StaleStageDraftError(STALE_DRAFT)
    const replacement: DraftFile<D> = {
      schemaVersion: 1,
      method: this.method.id,
      stageId: this.stageId,
      createdAt: new Date().toISOString(),
      createdBy,
      document: this.method.parseDocument(document),
      history: { done: [], undone: [] },
      origin
    }
    // A person who starts over puts the whole draft aside; a run may not take a locked layer with it.
    const refused = current && createdBy.startsWith('run:') ? this.method.editWhy?.(current.document, replacement.document) : null
    if (refused) throw new Error(refused)
    if (current && !current.origin?.pending) await this.saveAttempt(current)
    guard?.()
    await this.writeDraft(replacement)
    return replacement
  }

  async archiveDraft(expected: DraftFile<D>): Promise<void> {
    await this.withLock(async () => {
      const current = await this.readDraft()
      if (current.origin?.pending || hashJson(current) !== hashJson(expected)) throw new StaleStageDraftError(STALE_DRAFT)
      await this.saveAttempt(current)
      await unlink(this.draftPath)
    })
  }

  private saveAttempt(draft: DraftFile<D>): Promise<void> {
    return writeJsonAtomic(join(this.dir, 'attempts', `${hashJson(draft)}.json`), draft)
  }

  async updateOrigin(expected: DraftOrigin | undefined, origin: DraftOrigin, guard?: () => void): Promise<void> {
    await this.withLock(async () => {
      guard?.()
      const draft = await this.readDraft()
      if (hashJson(draft.origin ?? null) !== hashJson(expected ?? null)) throw new StaleStageDraftError(STALE_DRAFT)
      await this.writeDraft({ ...draft, origin })
    })
  }

  /** The caller holds this stage's lock while publishing a group of versions. */
  async alignOriginInLock(expected: DraftFile<D>, origin: DraftOrigin): Promise<void> {
    const current = await this.readDraft()
    if (hashJson(current) !== hashJson(expected)) throw new StaleStageDraftError(STALE_DRAFT)
    if (hashJson(current.origin ?? null) !== hashJson(origin)) await this.writeDraft({ ...current, origin })
  }

  /**
   * Applies one edit bundle. `baseHash` must be the document hash the editor or tool last saw; if the draft
   * changed since, nothing is applied. All changes apply or none do. Order on disk: new blobs (during apply),
   * the edit record, then draft.json by rename — a stop at any point leaves the old draft.
   */
  async applyEdit(input: { author: Author; reason?: string; baseHash: string; changes: EditChange[]; builds?: true }): Promise<EditBundle | null> {
    return (await this.saveEdit(input))?.bundle ?? null
  }

  /**
   * `applyEdit` that also gives back the document as saved. `guard` runs once the stage lock is held and again
   * just before anything is written; if it throws (an AI run key cut off meanwhile), nothing is written.
   */
  async saveEdit(input: {
    author: Author
    reason?: string
    baseHash: string
    /** EditBundle.builds: a person asked for cuts to be built. */
    builds?: true
    guard?: () => void | Promise<void>
    /**
     * Stage files (plain names in the stage folder) that change with this edit, as one step: they are written after
     * the draft (put back if that fails) and go back and forth with undo and redo.
     */
    linked?: { name: string; after: JsonValue }[]
    origin?: DraftOrigin
    /** The newest edit's id: this one goes into it, so one undo takes both back. An edit made since then leaves them two. */
    joins?: string
  } & ({ changes: EditChange[] } | { prepare(draft: DraftFile<D>): Promise<EditChange[]> }),
  /** A caller that already holds this stage's lock runs the work as it is. */
  lock = <T>(work: () => Promise<T>): Promise<T> => this.withLock(work)): Promise<SavedEdit<D> | null> {
    return lock(async () => {
      if (input.guard) await input.guard()
      const reason = reasonFor(input.author, input.reason)
      const linked = input.linked ?? []
      for (const { name } of linked) this.linkedFile(name)
      if ('changes' in input && input.changes.length === 0 && !linked.length) throw new Error('바꿀 내용이 없습니다')
      const draft = await this.readDraft()
      const beforeHash = documentHash(draft.document)
      if (beforeHash !== input.baseHash) throw new StaleStageDraftError(STALE_DRAFT)
      const changes = 'prepare' in input ? await input.prepare(draft) : input.changes
      // W99 k4: a step with no document change and linked files changes only those (a plan's words), and is undone and
      // redone in turn with the document's steps.
      const linkedOnly = changes.length === 0 && linked.length > 0
      let doc = draft.document
      const recorded: EditChange[] = []
      for (const change of changes) {
        const result = await this.applyOne(doc, change, 'forward')
        doc = result.doc
        if (Array.isArray(result.recorded)) recorded.push(...result.recorded)
        else recorded.push(result.recorded)
      }
      doc = this.method.parseDocument(doc)
      const afterHash = documentHash(doc)
      if (afterHash === beforeHash && !linkedOnly) {
        if (input.guard) await input.guard()
        return null
      }
      const refused = this.method.editWhy?.(draft.document, doc)
      if (refused) throw new Error(refused)
      const joined = input.joins && input.joins === draft.history.done.at(-1) ? await this.readEdit(input.joins) : null
      const bundle: EditBundle = {
        id: randomUUID(),
        author: input.author,
        at: new Date().toISOString(),
        reason: joined?.reason ?? reason,
        beforeHash: joined?.beforeHash ?? beforeHash,
        afterHash,
        ...(input.builds ? { builds: true as const } : {}),
        ...(input.origin && draft.origin && { origin: { before: draft.origin, after: input.origin } }),
        changes: [...joined?.changes ?? [], ...recorded]
      }
      if (input.guard) await input.guard()
      await writeJsonAtomic(this.editPath(bundle.id), bundle, input.guard ? { beforeRename: input.guard } : undefined)
      if (linked.length) {
        const sides = await Promise.all(linked.map(async ({ name, after }) => {
          const path = this.linkedFile(name)
          return await exists(path) ? { name, before: await readJson(path), after } : { name, missing: true, after }
        }))
        await writeJsonAtomic(this.linkedPath(bundle.id), sides)
      }
      await this.writeWithLinked(draft, {
        ...draft, document: doc,
        ...(bundle.origin && { origin: bundle.origin.after }),
        history: {
          done: [...joined ? draft.history.done.slice(0, -1) : draft.history.done, bundle.id], undone: [],
          ...this.trace(draft, ...joined ? [{ id: joined.id, direction: 'backward' as const }] : [], { id: bundle.id, direction: 'forward' })
        }
      }, bundle.id, 'after', input.guard)
      return { bundle, document: doc }
    })
  }

  /** Undoes the newest applied bundle. Returns it, or null when there is nothing to undo. */
  async undo(): Promise<EditBundle | null> {
    return (await this.undoEdit())?.bundle ?? null
  }

  /** `undo` that gives back the document as saved; with `expect`, only that bundle on that draft is undone. */
  async undoEdit(expect?: UndoExpect): Promise<SavedEdit<D> | null> {
    return this.withLock(async () => {
      expect?.guard?.()
      const draft = await this.readDraft()
      if (expect && documentHash(draft.document) !== expect.baseHash) throw new StaleStageDraftError(STALE_DRAFT)
      const id = draft.history.done.at(-1)
      if (!id) return null
      const bundle = await this.readEdit(id)
      if (expect && (id !== expect.id || bundle.author !== expect.author)) {
        throw new Error(`가장 최근 편집이 ${bundle.author}의 「${bundle.reason}」(으)로 바뀌어 되돌리지 않았습니다`)
      }
      if (!this.matchesDocumentHash(draft.document, bundle.afterHash)) throw new Error('작업본이 기록과 다릅니다. 되돌릴 수 없습니다')
      let doc = draft.document
      for (const change of [...bundle.changes].reverse()) doc = (await this.applyOne(doc, change, 'backward')).doc
      // Read back as saved, like saveEdit: a value edit that started from a missing field leaves null, which saving drops.
      doc = this.method.parseDocument(doc)
      if (!this.matchesDocumentHash(doc, bundle.beforeHash)) throw new Error('되돌린 결과가 기록의 바꾸기 전 상태와 다릅니다')
      expect?.guard?.()
      await this.writeWithLinked(draft, {
        ...draft,
        document: doc,
        ...(bundle.origin && { origin: bundle.origin.before }),
        history: { done: draft.history.done.slice(0, -1), undone: [...draft.history.undone, id], ...this.trace(draft, { id, direction: 'backward' }) }
      }, id, 'before')
      return { bundle, document: doc }
    })
  }

  async redo(expect?: Pick<UndoExpect, 'id' | 'baseHash'>): Promise<EditBundle | null> {
    return this.withLock(async () => {
      const draft = await this.readDraft()
      const id = draft.history.undone.at(-1)
      if (expect && (id !== expect.id || documentHash(draft.document) !== expect.baseHash)) throw new StaleStageDraftError(STALE_DRAFT)
      if (!id) return null
      const bundle = await this.readEdit(id)
      if (!this.matchesDocumentHash(draft.document, bundle.beforeHash)) throw new Error('작업본이 기록과 다릅니다. 다시 할 수 없습니다')
      let doc = draft.document
      for (const change of bundle.changes) doc = (await this.applyOne(doc, change, 'forward')).doc
      doc = this.method.parseDocument(doc)
      if (!this.matchesDocumentHash(doc, bundle.afterHash)) throw new Error('다시 한 결과가 기록의 바꾼 뒤 상태와 다릅니다')
      await this.writeWithLinked(draft, {
        ...draft,
        document: doc,
        ...(bundle.origin && { origin: bundle.origin.after }),
        history: { done: [...draft.history.done, id], undone: draft.history.undone.slice(0, -1), ...this.trace(draft, { id, direction: 'forward' }) }
      }, id, 'after')
      return bundle
    })
  }

  /** Reads earlier states of this draft without changing its edit history or linked files. */
  async *earlierDocuments(draft: DraftFile<D>): AsyncGenerator<D> {
    let doc = draft.document
    for (const id of [...draft.history.done].reverse()) {
      const bundle = await this.readEdit(id)
      if (!this.matchesDocumentHash(doc, bundle.afterHash)) return
      for (const change of [...bundle.changes].reverse()) doc = (await this.applyOne(doc, change, 'backward')).doc
      doc = this.method.parseDocument(doc)
      if (!this.matchesDocumentHash(doc, bundle.beforeHash)) return
      yield doc
    }
  }

  /**
   * W70b 36번: the draft as one cut was last built, before a person's own edits. Edits are undone, newest first, back
   * to the newest edit that built that cut: one by an app or a run, or one a person asked to build (`builds`), that
   * changed the cut (`touches`). Edits that built other cuts are undone too, so a rerun of one cut does not make a
   * person's edits to another cut count as built. With no such edit, the draft as made. Null when the record no
   * longer matches the draft.
   */
  async builtDocument(draft: DraftFile<D>, touches: (before: D, after: D) => boolean): Promise<D | null> {
    let doc = draft.document
    for (const id of [...draft.history.done].reverse()) {
      const bundle = await this.readEdit(id)
      if (!this.matchesDocumentHash(doc, bundle.afterHash)) return null
      let before = doc
      for (const change of [...bundle.changes].reverse()) before = (await this.applyOne(before, change, 'backward')).doc
      before = this.method.parseDocument(before)
      if (!this.matchesDocumentHash(before, bundle.beforeHash)) return null
      if (buildsCuts(bundle) && touches(before, doc)) return doc
      doc = before
    }
    return doc
  }

  async readEdit(id: string): Promise<EditBundle> {
    return parseEditBundle(await readJson(this.editPath(id)))
  }

  async listVersions(): Promise<number[]> {
    const dir = join(this.dir, 'versions')
    if (!(await exists(dir))) return []
    return (await readdir(dir))
      .map((name) => /^v(\d+)\.json$/.exec(name))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => Number(m[1]))
      .sort((a, b) => a - b)
  }

  async readVersion(n: number): Promise<VersionFile<D>> {
    const raw = asRecord(await readJson(this.versionPath(n)), `v${n}.json`)
    if (raw.schemaVersion !== STAGE_FILE_SCHEMA_VERSION) throw new Error(`v${n}.json: 모르는 형식 판`)
    const document = this.method.parseDocument(raw.document)
    const hash = asString(raw.documentHash, `v${n}.json documentHash`)
    if (!this.matchesDocumentHash(document, hash)) throw new Error(`v${n}.json: 문서가 기록한 해시와 다릅니다`)
    const confirmNote = raw.confirmNote === undefined ? undefined : asRecord(raw.confirmNote, `v${n}.json confirmNote`)
    const pictureIssueOverride = raw.pictureIssueOverride === undefined ? undefined : asRecord(raw.pictureIssueOverride, `v${n}.json pictureIssueOverride`)
    if (pictureIssueOverride && pictureIssueOverride.accepted !== true) throw new Error(`v${n}.json: 잘못된 그림 검사 확정 기록`)
    return {
      schemaVersion: 1,
      method: this.method.id,
      stageId: this.stageId,
      version: asInt(raw.version, `v${n}.json version`, 1),
      committedAt: asString(raw.committedAt, `v${n}.json committedAt`),
      committedBy: 'human',
      documentHash: hash,
      inputs: asArray(raw.inputs, `v${n}.json inputs`) as InputRef[],
      document,
      ...modelDraftFields(raw),
      ...(confirmNote && { confirmNote: {
        reason: asString(confirmNote.reason, 'confirmNote.reason'),
        checks: asArray(confirmNote.checks, 'confirmNote.checks').map((id) => asString(id, 'confirmNote.checks'))
      } }),
      ...(pictureIssueOverride && { pictureIssueOverride: { accepted: true as const, count: asInt(pictureIssueOverride.count, 'pictureIssueOverride.count', 1) } }),
      ...(raw.kindPixelization !== undefined && {
        kindPixelization: asRecord(raw.kindPixelization, 'kindPixelization') as unknown as KindPixelizationPin
      }),
      ...(typeof raw.candidateId === 'string' ? { candidateId: raw.candidateId } : {}),
      ...(typeof raw.candidateCount === 'number' ? { candidateCount: raw.candidateCount } : {}),
      ...(raw.outputChange === 'same-settings-rerender' && { outputChange: raw.outputChange }),
      ...(typeof raw.runId === 'string' ? { runId: raw.runId } : {}),
      ...(typeof raw.humanEdited === 'boolean' && { humanEdited: raw.humanEdited }),
      ...(raw.aiUsed === false && { aiUsed: false }),
      ...(Array.isArray(raw.checksOff) && raw.checksOff.length ? { checksOff: raw.checksOff.filter((key): key is string => typeof key === 'string') } : {}),
      ...(typeof raw.partCut === 'number' ? { partCut: raw.partCut } : {}),
      ...(typeof raw.baseline === 'string' && { baseline: raw.baseline }),
      ...(typeof raw.guideRule === 'number' && { guideRule: raw.guideRule }),
      ...(typeof raw.appliedGuideHash === 'string' && { appliedGuideHash: raw.appliedGuideHash })
    }
  }

  async latestVersion(): Promise<VersionFile<D> | null> {
    const n = (await this.listVersions()).at(-1)
    return n === undefined ? null : this.readVersion(n)
  }

  /**
   * Locks the current draft as the next version. Only a person confirms (plan 3, step 4). `seenHash` is the
   * document hash the person looked at; if the draft changed since, nothing is confirmed. A blocking check of
   * the method (pixel: colours outside the palette) also stops it, worked out on the draft under the lock.
   */
  async commitVersion(by: Author, inputs?: InputRef[], seenHash?: string, validate?: (draft: DraftFile<D>) => void,
    candidateCount?: number, confirmNote?: ConfirmNote, pictureIssueOverride?: VersionFile<D>['pictureIssueOverride'],
    checksOff?: readonly string[], kindPixelization?: KindPixelizationPin): Promise<VersionFile<D>> {
    return this.withLock(async () => {
      if (by !== 'human') throw new Error('AI와 스크립트는 판을 확정하지 않습니다. 사람이 확정합니다')
      const draft = await this.readDraft()
      const version = await this.prepareVersion(draft, { inputs, seenHash, validate, candidateCount, confirmNote, pictureIssueOverride, checksOff, kindPixelization })
      return this.publishVersionInLock(version)
    })
  }

  /** Publish only after the whole group passed prepareVersion, under the same locks. */
  async publishVersionInLock(version: VersionFile<D>) {
    const n = version.version
    if (await exists(this.versionPath(n))) throw new Error(`v${n}이 이미 있습니다`)
    await writeJsonAtomic(this.versionPath(n), version)
    return version
  }

  /** Builds the next version without publishing it. The caller holds the stage lock. */
  async prepareVersion(draft: DraftFile<D>, {
    inputs, seenHash, validate, candidateCount, confirmNote, pictureIssueOverride, checksOff, partCut, kindPixelization, motion
  }: {
    inputs?: InputRef[]
    seenHash?: string
    validate?: (draft: DraftFile<D>) => void
    candidateCount?: number
    confirmNote?: ConfirmNote
    pictureIssueOverride?: VersionFile<D>['pictureIssueOverride']
    checksOff?: readonly string[]
    partCut?: number
    motion?: ModelDraftVersion
    kindPixelization?: KindPixelizationPin
  } = {}): Promise<VersionFile<D>> {
    if (draft.origin?.pending) throw new Error('실행 결과를 받아들인 뒤 확정해 주세요')
    if (seenHash !== undefined && documentHash(draft.document) !== seenHash) {
      throw new CommitRefusedError('확정하려던 사이 작업본이 바뀌어 확정하지 않았습니다. 바뀐 작업본을 보고 다시 확정해 주세요')
    }
    validate?.(draft)
    const blockers = (await this.method.commitBlockers?.(draft.document, this.ctx)) ?? []
    if (blockers.length > 0) {
      const more = blockers.length > 5 ? ` 외 ${blockers.length - 5}개` : ''
      throw new CommitRefusedError(`${COMMIT_BLOCKED} 확정하지 않았습니다(${blockers.length}개): ${blockers.slice(0, 5).join(', ')}${more}. 고친 뒤 다시 확정해 주세요`)
    }
    const document = this.method.versionDocument?.(draft.document) ?? draft.document
    const hash = documentHash(document)
    const pinnedInputs = inputs ?? draft.origin?.inputs ?? []
    const last = (await this.listVersions()).at(-1)
    const previous = last !== undefined && (this.method.versionDocument || this.method.outputChange) ? await this.readVersion(last) : null
    if (this.method.versionDocument && previous) {
      if (this.matchesDocumentHash(document, previous.documentHash) && hashJson(pinnedInputs) === hashJson(previous.inputs) &&
          draft.origin?.candidateId === previous.candidateId) {
        throw new Error('이미 확정한 판입니다.')
      }
    }
    const outputChange = previous && this.stageId === this.method.exportStage && this.method.outputChange?.(previous.document, document)
    const n = (last ?? 0) + 1
    const pose = this.stageId === '06-parts' ? draft.origin?.pose : undefined
    const baseline = pose?.baseline ?? draft.origin?.directionBaseline
    let humanEdited = false
    // A new UI draft with no origin starts with the app’s own drawings. Anything we cannot trace leaves usage unknown.
    let builtInUi = this.method.id === UI_METHOD && this.stageId === UI_STAGE && draft.createdBy === 'human' &&
      draft.origin === undefined && !pinnedInputs.length
    for (const id of draft.history.done) {
      const edit = await this.readEdit(id).catch(() => null)
      if (!edit || edit.author !== 'human') builtInUi = false
      if (edit?.author === 'human' && !buildsCuts(edit) && edit.beforeHash !== edit.afterHash && edit.changes.length) humanEdited = true
      if (humanEdited && !builtInUi) break
    }
    return {
      schemaVersion: 1,
      method: this.method.id,
      stageId: this.stageId,
      version: n,
      committedAt: new Date().toISOString(),
      committedBy: 'human',
      documentHash: hash,
      inputs: pinnedInputs,
      document,
      ...motion,
      ...(kindPixelization && { kindPixelization }),
      ...(draft.origin?.candidateId ? { candidateId: draft.origin.candidateId } : {}),
      ...(candidateCount === undefined ? {} : { candidateCount }),
      ...(confirmNote && { confirmNote }),
      ...(pictureIssueOverride && { pictureIssueOverride }),
      ...(outputChange && { outputChange }),
      ...(draft.origin?.runId ? { runId: draft.origin.runId } : {}),
      ...(humanEdited || builtInUi ? { humanEdited } : {}),
      ...(builtInUi && { aiUsed: false as const }),
      ...(checksOff?.length ? { checksOff: [...checksOff] } : {}),
      ...(partCut === undefined ? {} : { partCut }),
      ...(baseline && { baseline }),
      ...(pose?.guideRule !== undefined && { guideRule: pose.guideRule }),
      ...(pose?.appliedGuideHash && { appliedGuideHash: pose.appliedGuideHash })
    }
  }

  async withCurrentDraft<T>(seenHash: string, read: (draft: DraftFile<D>) => Promise<T>): Promise<T> {
    if (!(await this.hasDraft())) throw new Error('작업본이 없습니다.')
    return this.withLock(async () => {
      const draft = await this.readDraft()
      if (documentHash(draft.document) !== seenHash) throw new StaleStageDraftError(STALE_DRAFT)
      return read(draft)
    })
  }

  /** Every write goes through here, so a held asset (M7a migration) refuses edits, runs and confirms in one place. */
  withLock<T>(fn: () => Promise<T>): Promise<T> {
    return withStageLock(join(this.dir, '.lock'), async () => {
      await assertCurrentRigConfiguration(this.asset)
      if (await pendingBlocks(configurationRoot(this.asset))) throw new Error('덩어리 받기가 중단되었습니다. 다시 열어 복구해 주세요.')
      await refuseHeld(this.asset.dir, 'edit')
      return fn()
    })
  }

  private matchesDocumentHash(document: D, hash: string): boolean {
    return documentHash(document) === hash || (this.method.legacyDocumentHashes?.(document) ?? []).includes(hash)
  }

  private async applyOne(doc: D, change: EditChange, direction: 'forward' | 'backward'): Promise<{ doc: D; recorded: EditChange | EditChange[] }> {
    if (!this.method.typedEdits && isValueChange(change)) return { doc: applyValueChange(doc, change, direction), recorded: change }
    return this.method.applyChange(doc, change, this.ctx, direction)
  }

  private trace(draft: DraftFile<D>, ...steps: EditTraceEntry[]): Pick<DraftFile<D>['history'], 'trace'> {
    return this.method.runs ? { trace: [...(draft.history.trace ?? []), ...steps] } : {}
  }

  private async writeDraft(draft: DraftFile<D>, guard?: () => void | Promise<void>): Promise<void> {
    await writeJsonAtomic(this.draftPath, draft, guard ? {
      beforeRename: async (path, tmp) => {
        await this.hooks?.beforeRename?.(path, tmp)
        await guard()
      }
    } : this.hooks)
  }
}
