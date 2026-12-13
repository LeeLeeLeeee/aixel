/** W65: the library's rules that need no window: what the export card sends, and what the new-asset form keeps on a switch. */
import type { LibraryView } from '../../shared/api'
import type { KindId } from '../../shared/kinds'
import type { StageView } from '../../shared/stages'

export type EffectMode = 'values' | 'frames' | 'layers' | 'set'

/**
 * Assets whose newest version of the export stage has not gone to the game yet: the version to send, as the stage views show it.
 * A material in a tileset or an effect in a set goes out inside it, so it is not sent on its own here.
 */
export function unsentVersions(library: LibraryView, views: Map<string, StageView[]>, exportStages: Map<string, string>) {
  return library.assets.flatMap((row) => {
    if (row.migrationState || row.includedIn?.length) return []
    const latest = views.get(row.assetId)?.find((s) => s.def.id === exportStages.get(row.assetId))?.versions.at(-1)
    return latest && !latest.exported ? [{ assetId: row.assetId, name: row.name, version: latest.version, roomWarning: row.roomWarning }] : []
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
