import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { StageResult } from '../../../shared/stages'
import { UI_PARTS, type UiAction, type UiParts, type UiStageView } from '../../../shared/ui'

/** Apply an input to the draft left by the previous edit or history step. */
type Edit = (parts: UiParts) => UiParts
type Step = { type: 'edit'; apply: Edit; reason: string } | { type: 'undo' | 'redo' }

export function useUiEdits(
  ui: UiStageView, hash: string | null, save: (action: UiAction) => Promise<StageResult>,
  onResult: (result: StageResult, type: Step['type']) => void, onNote: (message: string | null) => void
) {
  const saved = ui.document.parts
  const [steps, setSteps] = useState<Step[]>([])
  const [writing, setWriting] = useState<UiParts | null>(null)
  const started = useRef<Step | null>(null)
  const parts = useMemo(() => (writing ? steps.slice(1) : steps).reduce(
    (parts, step) => step.type === 'edit' ? step.apply(parts) : parts, writing ?? saved
  ), [saved, steps, writing])

  useEffect(() => {
    const step = steps[0]
    if (!step || started.current === step || !hash) return
    started.current = step
    const next = step.type === 'edit' ? step.apply(saved) : saved
    let action: UiAction | null = null
    if (step.type === 'edit') {
      const changed = UI_PARTS.filter((id) => saved[id] !== next[id] && JSON.stringify(saved[id]) !== JSON.stringify(next[id]))
      if (changed.length) action = { type: 'edit', hash, reason: step.reason, parts: Object.fromEntries(changed.map((id) => [id, next[id] ?? null])) }
    } else {
      const id = step.type === 'undo' ? ui.undoId : ui.redoId
      if (id) action = { type: step.type, id, hash }
    }
    if (!action) {
      setSteps((all) => all.slice(1))
      return
    }
    // A stage notification may include this edit before the IPC reply arrives.
    setWriting(next)
    onNote(null)
    void (async () => {
      try {
        const result = await save(action)
        onResult(result, step.type)
        setSteps((all) => result.ok ? all.slice(1) : [])
      } catch (error) {
        onNote(error instanceof Error ? error.message : String(error))
        setSteps([])
      } finally {
        setWriting(null)
      }
    })()
  })

  return {
    parts, busy: steps.length > 0,
    edit: (apply: Edit, reason: string) => setSteps((all) => [...all, { type: 'edit', apply, reason }]),
    step: (type: 'undo' | 'redo') => setSteps((all) => [...all, { type }])
  }
}

/** Separate pointer previews from the queue. Only the drawing and its game preview subscribe. */
export function useUiGesture(edit: (apply: Edit, reason: string) => void) {
  const commit = useRef(edit)
  commit.current = edit
  const [gesture] = useState(() => {
    let actions: Edit[] = []
    let preview: Edit | null = null
    const listeners = new Set<() => void>()
    function update(next: Edit[]): void {
      actions = next
      preview = next.length ? (parts) => next.reduce((parts, apply) => apply(parts), parts) : null
      for (const listener of listeners) listener()
    }
    return {
      read: () => preview,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      show: (apply: Edit) => update([apply]),
      nudge: (apply: Edit) => update([...actions, apply]),
      drop(reason: string): void {
        if (preview) commit.current(preview, reason)
        update([])
      },
      cancel: () => update([])
    }
  })
  return gesture
}

export type UiGesture = ReturnType<typeof useUiGesture>

export function useUiPreview(gesture: UiGesture, saved: UiParts): UiParts {
  const apply = useSyncExternalStore(gesture.subscribe, gesture.read)
  return useMemo(() => apply ? apply(saved) : saved, [apply, saved])
}
