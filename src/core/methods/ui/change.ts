import { UI_PARTS, type UiChange, type UiParts } from '../../../shared/ui'

/** The recorded change: each part it touches whole, before and after. */
export const uiEdit = (before: UiChange, after: UiChange) => ({ type: 'ui-parts', before, after })

/** What the parts of a change are now; null for one that is not there yet. */
export function partsBefore(parts: UiParts, change: UiChange): UiChange {
  return Object.fromEntries(UI_PARTS.flatMap((part) => change[part] === undefined ? [] : [[part, parts[part] ?? null]]))
}
