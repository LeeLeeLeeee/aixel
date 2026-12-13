import { useEffect, type RefObject } from 'react'

/** Closes a popup on Escape or an outside press. Editor popups can give Escape priority over canvas shortcuts. */
export function usePopClose(open: boolean, box: RefObject<HTMLElement | null>, close: () => void, consumeEscape = false): void {
  useEffect(() => {
    if (!open) return
    const behindModal = (): boolean => {
      const modal = document.querySelector('dialog:modal')
      return modal !== null && !modal.contains(box.current)
    }
    const away = (event: PointerEvent): void => {
      if (!box.current?.contains(event.target as Node) && !behindModal()) close()
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || behindModal()) return
      if (consumeEscape) event.preventDefault()
      close()
    }
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', escape, consumeEscape)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', escape, consumeEscape)
    }
  }, [open, box, close, consumeEscape])
}
