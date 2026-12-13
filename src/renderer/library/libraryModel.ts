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

/** The new-asset form kept while the path editor is open (「선으로 모양 그리기」), read back once by the form on 「돌아가기」. */
export const BACK_FORM_KEY = 'aixel.newAsset.backForm'

/** W65 리뷰 6: the path editor made the effect with that form, so coming back must not fill it in again. */
export function forgetBackForm(): void {
  sessionStorage.removeItem(BACK_FORM_KEY)
}
