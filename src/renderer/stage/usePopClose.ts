import { useEffect, type RefObject } from 'react'

/** W66 U15: an open pop-up box (검사 설정, 보낼 때 덧그리기) closes on Esc or a press outside it, like the editor's 더 보기. */
export function usePopClose(open: boolean, box: RefObject<HTMLElement | null>, close: () => void): void {
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent): void => {
      if (!box.current?.contains(event.target as Node)) close()
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', escape)
    }
  }, [open, box, close])
}
