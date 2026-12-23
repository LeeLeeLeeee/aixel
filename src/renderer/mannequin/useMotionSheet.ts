import { useEffect, useState } from 'react'
import type { Direction } from '../../shared/rig'
import type { BoardMessage, BoardRender, BoardRow } from './motionBoard.worker'

export type SheetRows = Partial<Record<Direction, BoardRow>>

type SheetMessage = Exclude<BoardMessage, { type: 'done' }>
let worker: Worker | null = null
let last = 0
let active: number | null = null
const waiting = new Map<number, { request: BoardRender; tell: (message: SheetMessage) => void }>()

function sendNext(): void {
  if (active !== null) return
  const next = waiting.values().next().value
  if (!next) return
  if (!worker) {
    worker = new Worker(new URL('./motionBoard.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<BoardMessage>) => {
      if (data.id !== active) return
      if (data.type !== 'done') waiting.get(data.id)?.tell(data)
      if (data.type === 'row') return
      waiting.delete(data.id)
      active = null
      sendNext()
    }
    worker.onerror = (event) => {
      worker?.terminate()
      worker = null
      active = null
      for (const [id, { tell }] of waiting) tell({ id, type: 'error', message: event.message || '시트 작업을 시작하지 못했습니다.' })
      waiting.clear()
    }
  }
  active = next.request.id
  worker.postMessage(next.request)
}

function draw(request: Omit<BoardRender, 'id'>, tell: (message: SheetMessage) => void): () => void {
  const id = ++last
  waiting.set(id, { request: { ...request, id }, tell })
  sendNext()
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
