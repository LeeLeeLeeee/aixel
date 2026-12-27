/** W65: the library's rules that need no window: what the export card sends, and what the new-asset form keeps on a switch. */
import type { LibraryView } from '../../shared/api'
import type { KindId } from '../../shared/kinds'
import type { FilterKey } from '../stage/words'
import type { StageView } from '../../shared/stages'
import type { StyleRef } from '../../shared/styles'
import type { RunView } from '../../shared/runs'
import type { NewAssetRequest, PlannedAs } from '../../shared/openRequest'

export type EffectMode = 'values' | 'frames' | 'layers' | 'set'

/**
 * Assets whose newest version of the export stage has not gone to the game yet: the version to send, as the stage views show it.
 * A material's or an effect's version that a tileset or a set holds goes out inside it, so it is not sent on its own here;
 * a newer version is not in them yet and is sent as usual.
 */
export function unsentVersions(library: LibraryView, views: Map<string, StageView[]>, exportStages: Map<string, string>) {
  return library.assets.flatMap((row) => {
    if (row.migrationState || row.pngOnly) return []
    const latest = views.get(row.assetId)?.find((s) => s.def.id === exportStages.get(row.assetId))?.versions.at(-1)
    return latest && !latest.exported && !row.includedVersions?.includes(latest.version) ? [{ assetId: row.assetId, name: row.name, kind: row.kind, version: latest.version, preview: latest.preview, roomWarning: row.roomWarning }] : []
  })
}

export interface NewAssetPick {
  kind: KindId
  effectMode: EffectMode
  name: string
  request: string
  /** W208: the plan's request this text was filled from; the asset made with it is marked `plannedAs`. */
  planned?: NewAssetRequest
}

/**
 * M52-7: a name typed for one kind (a skill picture set, say) is not the next kind's name. Nor is its request: a prop's
 * request left in a value effect's 「말로 요청」 would send it to Codex. Picking the same kind or way keeps both.
 */
export function switchPick(form: NewAssetPick, to: { kind?: KindId; effectMode?: EffectMode }): NewAssetPick {
  const next = { ...form, ...to }
  return next.kind === form.kind && next.effectMode === form.effectMode ? next : { ...next, name: '', request: '', planned: undefined }
}

/** W66 (At1-6): the name and request last typed for each kind (and effect way), by `pickKey`. */
export type PickDraft = Pick<NewAssetPick, 'name' | 'request' | 'planned'>
export type PickDrafts = Readonly<Record<string, PickDraft>>

export const pickKey = ({ kind, effectMode }: Pick<NewAssetPick, 'kind' | 'effectMode'>): string => kind === 'effect' ? `effect/${effectMode}` : kind

/**
 * W66 (At1-6): `switchPick`, but what was typed for the kind left is kept, and the kind come back to gets its own back.
 * Text still never moves to another kind (M52-7).
 */
export function keepPick(form: NewAssetPick, to: { kind?: KindId; effectMode?: EffectMode }, drafts: PickDrafts): { pick: NewAssetPick; drafts: PickDrafts } {
  const next = switchPick(form, to)
  const from = pickKey(form)
  const into = pickKey(next)
  if (from === into) return { pick: next, drafts }
  const kept = { ...drafts, [from]: { name: form.name, request: form.request, planned: form.planned } }
  const saved = kept[into]
  return { pick: saved ? { ...next, ...saved } : next, drafts: kept }
}

/** W208: the ways of making a planned piece. A skill picture set is not one asset, so an effect's plan does not fill it. */
const plannedKeys = (kind: KindId): string[] => kind === 'effect'
  ? (['frames', 'values', 'layers'] as const).map((effectMode) => pickKey({ kind, effectMode })) : [pickKey({ kind, effectMode: 'frames' })]

export const plannedDrafts = (drafts: PickDrafts, planned: NewAssetRequest): PickDrafts => ({
  ...drafts, ...Object.fromEntries(plannedKeys(planned.kind).map((key) => [key, { name: planned.name, request: planned.request, planned }]))
})

/** The text a planned request would replace: what the person typed, not an earlier request's text left as it came. */
export const losesText = (drafts: PickDrafts, planned: NewAssetRequest): boolean => plannedKeys(planned.kind).some((key) => {
  const draft = drafts[key]
  if (!draft) return false
  const same = (from: { name: string; request: string }): boolean => draft.name === from.name && draft.request === from.request
  return !!(draft.name.trim() || draft.request.trim()) && !same(planned) && !(draft.planned && same(draft.planned))
})

/** Once a piece's asset is made, its text goes from every way it was filled in. */
export const withoutPlan = (drafts: PickDrafts, plan: PlannedAs): PickDrafts => Object.fromEntries(Object.entries(drafts)
  .filter(([, { planned }]) => planned?.plan?.id !== plan.id || planned.plan.piece !== plan.piece))

/** The new-asset form kept while the path editor is open (「선으로 모양 그리기」), read back once by the form on 「돌아가기」. */
export const BACK_FORM_KEY = 'aixel.newAsset.backForm'

/** W65 리뷰 6: the path editor made the effect with that form, so coming back must not fill it in again. */
export function forgetBackForm(): void {
  sessionStorage.removeItem(BACK_FORM_KEY)
}

/**
 * W66 (U6a): one line of 「여러 개 한꺼번에」: a name (may be empty) and a request. `assetId` (리뷰 3): the asset was made but its
 * design request did not go; making the line again only sends the design request.
 */
export interface BatchRow {
  name: string
  request: string
  assetId?: string
  style?: StyleRef | null
  styleLabel?: string
}

export const EMPTY_BATCH_ROW: BatchRow = { name: '', request: '' }
export const FRESH_BATCH: readonly BatchRow[] = [EMPTY_BATCH_ROW, EMPTY_BATCH_ROW, EMPTY_BATCH_ROW]

/** What happened to one line after 「N개 만들기」: made with its design asked, not made, or made with no design request. */
export interface BatchOutcome {
  name: string
  state: 'made' | 'failed' | 'noDesign'
  text: string
  /** W66 (U6b): the made asset, so the list can put it first and ask for its design again. */
  assetId?: string
  styleLabel?: string
  runId?: string
}

export const styleKey = (style: StyleRef): string => `${style.styleId}@${style.version}`
export const styleRef = ({ styleId, version }: StyleRef): StyleRef => ({ styleId, version })
export type DesignStart = { ok: true; run?: RunView } | { ok: false; error: string }

/**
 * W66 (U6a): the assets the table makes, in order: a line with no request is skipped when its name is empty too, and is a
 * problem when only the name is there. Each empty name uses the form’s generated name for that row.
 */
export function batchEntries(rows: readonly BatchRow[], nameOf: (request: string, index: number) => string): { entries: BatchRow[]; why: string | null; duplicateWarnings: string[] } {
  const entries: BatchRow[] = []
  const linesByName = new Map<string, number[]>()
  for (const [i, row] of rows.entries()) {
    const request = row.request.trim()
    const typedName = row.name.trim()
    if (!request && !typedName) continue
    if (!request) return { entries: [], why: `${i + 1}번 줄 「${typedName}」 · 요청 글 먼저`, duplicateWarnings: [] }
    const name = typedName || nameOf(request, i)
    entries.push({ ...row, name, request })
    const lines = linesByName.get(name) ?? []
    lines.push(i + 1)
    linesByName.set(name, lines)
  }
  const duplicateWarnings = [...linesByName.values()].filter((lines) => lines.length > 1)
    .map((lines) => `${lines.join(', ')}번 줄 · 이름 같음`)
  return { entries, why: entries.length ? null : '요청 글 한 줄 이상 먼저', duplicateWarnings }
}

type Reply<T> = ({ ok: true } & T) | { ok: false; error: string }

type AssetCreation = {
  create: (row: BatchRow) => Promise<Reply<{ assetId: string }>>
  startDesign: (assetId: string) => Promise<DesignStart>
}

export async function createWithDesign(entry: BatchRow, ops: AssetCreation): Promise<Reply<{ assetId: string; design: DesignStart }>> {
  const made = entry.assetId ? { ok: true as const, assetId: entry.assetId } : await ops.create(entry).catch((error: unknown) => ({
    ok: false as const, error: error instanceof Error ? error.message : '에셋 만들기 실패'
  }))
  if (!made.ok) return made
  const design = await ops.startDesign(made.assetId).catch((error: unknown) => ({
    ok: false as const, error: error instanceof Error ? error.message : '시안 요청 실패'
  }))
  return { ok: true, assetId: made.assetId, design }
}

/**
 * An unfinished line keeps its asset ID so the next press only asks for the design.
 * `step` hears each outcome as it comes.
 */
export async function runBatch(entries: readonly BatchRow[], ops: AssetCreation,
  step: (outcomes: BatchOutcome[]) => void = () => {}): Promise<{ outcomes: BatchOutcome[]; left: BatchRow[]; made: number }> {
  const outcomes: BatchOutcome[] = []
  const left: BatchRow[] = []
  let made = 0
  for (const entry of entries) {
    const description = { name: entry.name, ...(entry.styleLabel ? { styleLabel: entry.styleLabel } : {}) }
    const result = await createWithDesign(entry, ops)
    if (!result.ok) {
      outcomes.push({ ...description, state: 'failed', text: result.error })
      left.push(entry)
      step([...outcomes])
      continue
    }
    if (!entry.assetId) made++
    const { assetId, design: started } = result
    if (started.ok) outcomes.push({ ...description, state: 'made', text: entry.assetId ? '시안 요청 다시 보냄' : '시안 요청 대기열에 넣음', assetId,
      ...(started.run ? { runId: started.run.runId } : {}) })
    else {
      outcomes.push({ ...description, state: 'noDesign', text: started.error, assetId })
      left.push({ ...entry, assetId })
    }
    step([...outcomes])
  }
  return { outcomes, left, made }
}

/** W66 (리뷰 6): the 「여러 개 한꺼번에」 table and its outcomes, kept per kind (and effect way) like `PickDrafts`. */
export interface BatchTable { rows: readonly BatchRow[]; outcomes: readonly BatchOutcome[] }
export type BatchDrafts = Readonly<Record<string, BatchTable>>

/**
 * W66g 리뷰 3, 6: a change to one kind's table. A batch's results and a later 「시안 다시 보내기」 go to the table of the
 * kind the lines were made as (`tableKey`), whichever kind the screen shows by then.
 */
export interface TableChange {
  rows?: (rows: readonly BatchRow[]) => readonly BatchRow[]
  outcomes?: (outcomes: readonly BatchOutcome[]) => readonly BatchOutcome[]
}
export function changeTable(table: BatchTable | undefined, change: TableChange): BatchTable {
  const now = table ?? { rows: FRESH_BATCH, outcomes: [] }
  return { rows: change.rows ? change.rows(now.rows) : now.rows, outcomes: change.outcomes ? change.outcomes(now.outcomes) : now.outcomes }
}
/** Where a change to `key`'s table goes: the table on screen (`shown`), or the kept table of a kind not shown now. */
export function routeTableChange(shown: string, key: string, change: TableChange): { shown: TableChange | null; kept: ((all: BatchDrafts) => BatchDrafts) | null } {
  return key === shown ? { shown: change, kept: null } : { shown: null, kept: (all) => ({ ...all, [key]: changeTable(all[key], change) }) }
}
/** 「시안 다시 보내기」 went: its line leaves the table and its outcome says so. */
export const resentChange = (assetId: string, runId?: string): TableChange => ({
  rows: (rows) => { const rest = rows.filter((row) => row.assetId !== assetId); return rest.length ? rest : FRESH_BATCH },
  outcomes: (list) => list.map((o) => (o.assetId === assetId ? { ...o, state: 'made', text: '시안 요청 다시 보냄', ...(runId ? { runId } : {}) } : o))
})

/** W66 (리뷰 6): on a kind switch the table left is kept, and the kind come back to gets its own table (or a fresh one). */
export function keepBatch(batches: BatchDrafts, from: string, into: string, now: { rows: readonly BatchRow[]; outcomes: readonly BatchOutcome[] }) {
  if (from === into) return { batches, now }
  const kept = { ...batches, [from]: now }
  return { batches: kept, now: kept[into] ?? { rows: FRESH_BATCH, outcomes: [] } }
}

/**
 * W66 (리뷰 7): what the new-asset form keeps for a library while other screens are open (it is made again on return):
 * the text and table of every kind. Only the kind an asset was just made from is cleared.
 */
const keptForms = new Map<string, { drafts: PickDrafts; batches: BatchDrafts }>()
export function keptForm(root: string): { drafts: PickDrafts; batches: BatchDrafts } {
  return keptForms.get(root) ?? { drafts: {}, batches: {} }
}
export function keepForm(root: string, form: { drafts: PickDrafts; batches: BatchDrafts }): void {
  keptForms.set(root, form)
}

/**
 * W66 (U6b): what 「N개 만들기」 did, for the list it goes back to: the outcome of every line (made ones carry their asset)
 * and the kind they were made as.
 */
export interface MadeNotice {
  count?: number
  kindLabel: string
  /** W66g 리뷰 2: the kind, effect way and 그림 방식 the lines were made as; 「남은 줄 고치기」 opens that table. */
  from: MadeFrom
  outcomes: readonly BatchOutcome[]
}
export interface MadeFrom { kind: KindId; effectMode: EffectMode; method: string }
/** 리뷰 2: 「남은 줄 고치기」 asks the screen for the notice's kind, effect way and 그림 방식, with its table on. */
export const fixLeftPick = (notice: MadeNotice): MadeFrom & { batch: true } => ({ ...notice.from, batch: true })

/** The asset ids a notice made, in the order they were made. */
export const madeIds = (notice: MadeNotice | null): string[] => (notice?.outcomes ?? []).flatMap((o) => (o.assetId ? [o.assetId] : []))

/** The notice's first line, e.g. 「2개 만듦 · 1개는 시안을 못 보냄 · 1줄은 못 만듦」. */
export function madeSummary(outcomes: readonly BatchOutcome[]): string {
  const count = (state: BatchOutcome['state']) => outcomes.filter((o) => o.state === state).length
  const made = count('made')
  const noDesign = count('noDesign')
  const failed = count('failed')
  return [made ? `${made}개 만듦` : '', noDesign ? `${noDesign}개 만듦·시안 요청 실패` : '', failed ? `${failed}줄 못 만듦` : ''].filter(Boolean).join(' · ')
}

/**
 * W66 (U6b): the library's two screens. The list (`making` false) and the new-asset screen; after 「N개 만들기」 made
 * anything the list comes back on 「모두」 with the notice, and 「남은 줄 고치기」 opens the screen's table again.
 */
export interface LibraryPage {
  making: boolean
  filter: FilterKey
  notice: MadeNotice | null
}

export type LibraryPageAction =
  | { type: 'new' } | { type: 'cancel' } | { type: 'fixLeft' } | { type: 'closeNotice' } | { type: 'otherLibrary' }
  | { type: 'filter'; filter: FilterKey }
  | { type: 'madeMany'; notice: MadeNotice }
  | { type: 'resent'; assetId: string; outcome: BatchOutcome }

export function libraryPage(page: LibraryPage, action: LibraryPageAction): LibraryPage {
  switch (action.type) {
    case 'new': case 'fixLeft': return { ...page, making: true }
    case 'cancel': return { ...page, making: false }
    case 'closeNotice': return { ...page, notice: null }
    // W66g 리뷰 5: another library opened; the last one's notice (and its 「시안 다시 보내기」) does not carry over.
    case 'otherLibrary': return { ...page, notice: null }
    case 'filter': return { ...page, filter: action.filter }
    // Nothing made (every line failed): the screen stays, its table showing why.
    case 'madeMany': return madeIds(action.notice).length ? { making: false, filter: 'all', notice: action.notice } : page
    case 'resent': return page.notice ? {
      ...page, notice: { ...page.notice, outcomes: page.notice.outcomes.map((o) => (o.assetId === action.assetId ? action.outcome : o)) }
    } : page
  }
}

/** W66 (U6b): the assets just made first, in the order they were made; the rest keep their order. */
export function justMadeFirst<T>(rows: readonly T[], idOf: (row: T) => string, ids: readonly string[]): T[] {
  if (!ids.length) return [...rows]
  const at = (row: T): number => { const i = ids.indexOf(idOf(row)); return i < 0 ? ids.length : i }
  return [...rows].sort((a, b) => at(a) - at(b))
}
