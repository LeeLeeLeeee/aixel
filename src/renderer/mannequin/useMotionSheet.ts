import { useEffect, useState } from 'react'
import type { Direction } from '../../shared/rig'
import type { BoardMessage, BoardRender, BoardRow } from './motionBoard.worker'

export type SheetRows = Partial<Record<Direction, BoardRow>>

let worker: Worker | null = null
let last = 0
const waiting = new Map<number, (message: BoardMessage) => void>()

function draw(request: Omit<BoardRender, 'id'>, onMessage: (message: BoardMessage) => void): () => void {
  if (!worker) {
    worker = new Worker(new URL('./motionBoard.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<BoardMessage>) => waiting.get(data.id)?.(data)
    worker.onerror = (event) => {
      for (const [id, tell] of waiting) tell({ id, type: 'error', message: event.message || '시트 작업을 시작하지 못했습니다.' })
      worker?.terminate()
      worker = null
    }
  }
  const id = ++last
  waiting.set(id, onMessage)
  worker.postMessage({ ...request, id } satisfies BoardRender)
  return () => { waiting.delete(id) }
}

/** The sheet's rows as they are drawn. Keep `request` the same object while nothing changed. */
export function useMotionSheet(request: Omit<BoardRender, 'id'>): { rows: SheetRows; error: string } {
  const [state, setState] = useState<{ request: unknown; rows: SheetRows; error: string }>({ request, rows: {}, error: '' })
  useEffect(() => draw(request, (message) => setState((now) => {
    const rows = now.request === request ? now.rows : {}
    return message.type === 'error' ? { request, rows, error: message.message } : { request, rows: { ...rows, [message.dir]: message.row }, error: '' }
  })), [request])
  return state.request === request ? state : { rows: {}, error: '' }
}
