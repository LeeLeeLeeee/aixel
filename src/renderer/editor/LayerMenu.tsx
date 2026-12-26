import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { WorkspaceCommand } from '../workspace/contract'
import { CommandMenu } from '../workspace/WorkspaceFrame'

/** The layer commands in words, over the row they were asked for on; an off one says why in its place. */
export function LayerMenu({ at, items, close }: { at: { x: number; y: number }; items: WorkspaceCommand[]; close(): void }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const away = (event: PointerEvent): void => {
      if (!box.current?.contains(event.target as Node)) close()
    }
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') close() }
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', key)
    }
  }, [close])
  return createPortal(<div ref={box} className="ed-layer-menu" style={{ left: at.x, bottom: window.innerHeight - at.y }}>
    <CommandMenu label="레이어" items={items.map((item) => ({ ...item, key: item.disabledWhy ?? undefined }))} done={close} />
  </div>, document.body)
}
