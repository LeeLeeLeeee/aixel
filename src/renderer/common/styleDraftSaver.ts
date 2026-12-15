import type { StyleDraft } from '../../shared/styles'

/**
 * Saves one draft's edits one after another. Each change is applied to the draft the previous save returned,
 * so a rename and a picture added right after it both stay.
 */
export function styleDraftSaver(save: (draft: StyleDraft) => Promise<StyleDraft>, initial: StyleDraft) {
  let latest = initial
  let queue: Promise<unknown> = Promise.resolve()
  return {
    update(change: (draft: StyleDraft) => StyleDraft): Promise<StyleDraft> {
      const run = queue.then(async () => {
        latest = await save(change(latest))
        return latest
      })
      queue = run.catch(() => undefined)
      return run
    },
    latest: (): StyleDraft => latest
  }
}
