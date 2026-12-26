import type { MannequinDocView } from '../../shared/mannequinLibrary'

type Doc = MannequinDocView['document']

/** W233: an arrow key pressed while another edit is being saved. It keeps the cut and part it was pressed on. */
export interface LaterEdit {
  /** The cut, part and handle: presses in a row on the same one are one edit. */
  of: string
  apply: (document: Doc) => Doc
  reason: (before: Doc, after: Doc) => string
}

export function addLater(waiting: LaterEdit[], edit: LaterEdit): void {
  const last = waiting.at(-1)
  if (last?.of !== edit.of) return void waiting.push({ ...edit })
  const first = last.apply
  last.apply = (document) => edit.apply(first(document))
}

/** Saves what waits, and what is pressed meanwhile, each on the document the save before left. */
export async function saveLater(waiting: LaterEdit[], view: MannequinDocView, save: (document: Doc, reason: string, view: MannequinDocView) => Promise<MannequinDocView>): Promise<MannequinDocView> {
  let now = view
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const document = next.apply(now.document)
    if (JSON.stringify(document) !== JSON.stringify(now.document)) now = await save(document, next.reason(now.document, document), now)
  }
  return now
}
