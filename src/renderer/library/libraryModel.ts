/** W65: the library's rules that need no window: what the export card sends, and what the new-asset form keeps on a switch. */
import type { LibraryView } from '../../shared/api'
import type { KindId } from '../../shared/kinds'
import type { StageView } from '../../shared/stages'

export type EffectMode = 'values' | 'frames' | 'layers' | 'set'

/**
 * Assets whose newest version of the export stage has not gone to the game yet: the version to send, as the stage views show it.
 * A material's or an effect's version that a tileset or a set holds goes out inside it, so it is not sent on its own here;
 * a newer version is not in them yet and is sent as usual.
 */
export function unsentVersions(library: LibraryView, views: Map<string, StageView[]>, exportStages: Map<string, string>) {
  return library.assets.flatMap((row) => {
    if (row.migrationState) return []
    const latest = views.get(row.assetId)?.find((s) => s.def.id === exportStages.get(row.assetId))?.versions.at(-1)
    return latest && !latest.exported && !row.includedVersions?.includes(latest.version) ? [{ assetId: row.assetId, name: row.name, version: latest.version, roomWarning: row.roomWarning }] : []
  })
}

export interface NewAssetPick {
  kind: KindId
  effectMode: EffectMode
  name: string
  request: string
}

/**
 * M52-7: a name typed for one kind (a skill picture set, say) is not the next kind's name. Nor is its request: a prop's
 * request left in a value effect's 「말로 요청」 would send it to Codex. Picking the same kind or way keeps both.
 */
export function switchPick(form: NewAssetPick, to: { kind?: KindId; effectMode?: EffectMode }): NewAssetPick {
  const next = { ...form, ...to }
  return next.kind === form.kind && next.effectMode === form.effectMode ? next : { ...next, name: '', request: '' }
}

/** W66 (At1-6): the name and request last typed for each kind (and effect way), by `pickKey`. */
export type PickDrafts = Readonly<Record<string, { name: string; request: string }>>

const pickKey = ({ kind, effectMode }: Pick<NewAssetPick, 'kind' | 'effectMode'>): string => kind === 'effect' ? `effect/${effectMode}` : kind

/**
 * W66 (At1-6): `switchPick`, but what was typed for the kind left is kept, and the kind come back to gets its own back.
 * Text still never moves to another kind (M52-7).
 */
export function keepPick(form: NewAssetPick, to: { kind?: KindId; effectMode?: EffectMode }, drafts: PickDrafts): { pick: NewAssetPick; drafts: PickDrafts } {
  const next = switchPick(form, to)
  const from = pickKey(form)
  const into = pickKey(next)
  if (from === into) return { pick: next, drafts }
  const kept = { ...drafts, [from]: { name: form.name, request: form.request } }
  const saved = kept[into]
  return { pick: saved ? { ...next, ...saved } : next, drafts: kept }
}

/** The new-asset form kept while the path editor is open (「선으로 모양 그리기」), read back once by the form on 「돌아가기」. */
export const BACK_FORM_KEY = 'aixel.newAsset.backForm'

/** W65 리뷰 6: the path editor made the effect with that form, so coming back must not fill it in again. */
export function forgetBackForm(): void {
  sessionStorage.removeItem(BACK_FORM_KEY)
}

/** W66 (U6a): one line of 「여러 개 한꺼번에」: a name (may be empty) and a request. */
export interface BatchRow {
  name: string
  request: string
}

export const EMPTY_BATCH_ROW: BatchRow = { name: '', request: '' }

/**
 * W66 (U6a): the assets the table makes, in order: a line with no request is skipped when its name is empty too, and is a
 * problem when only the name is there. An empty name is made from the request, as the one-asset form does.
 */
export function batchEntries(rows: readonly BatchRow[], nameOf: (request: string) => string): { entries: BatchRow[]; why: string | null } {
  const entries: BatchRow[] = []
  for (const [i, row] of rows.entries()) {
    const request = row.request.trim()
    const name = row.name.trim()
    if (!request && !name) continue
    if (!request) return { entries: [], why: `${i + 1}번째 줄 「${name}」에 요청 글을 적어 주세요.` }
    entries.push({ name: name || nameOf(request), request })
  }
  return { entries, why: entries.length ? null : '표에 요청 글을 한 줄 이상 적어 주세요.' }
}
