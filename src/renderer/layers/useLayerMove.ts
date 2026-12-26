import { useEffect, useMemo, useRef, useState } from 'react'
import type { LayeredDoc, LoopLayer } from '../../shared/layered/types'
import { arrowStep, movedTo, placeLayer, unmovableWhy, type Edit } from './layerModel'

/** Arrow presses this close together (ms after the last key is let go) are one 되돌리기. */
const KEY_GROUP_MS = 400

interface Move {
  id: string
  from: { x: number; y: number }
  to: { x: number; y: number }
  /** Saved: shown until the saved document arrives or the save ends. */
  done: boolean
}

export interface LayerMove {
  /** The document to draw: the moved layer at its place while dragging or holding an arrow key. */
  shown: LayeredDoc
  /** The fixed line under the stage, in words. */
  state: string
  movable: boolean
  dragging: boolean
  /** `per`: screen px per layer cell. `flip`: the stage is mirrored (보는 쪽 왼쪽). */
  pointerDown: (event: React.PointerEvent<Element>, per: number, flip: boolean) => void
  pointerMove: (event: React.PointerEvent<Element>) => void
  pointerUp: () => void
  keyDown: (event: React.KeyboardEvent<Element>) => void
  keyUp: (event: React.KeyboardEvent<Element>) => void
  /** Saves a waiting arrow move now (focus left the stage or list). */
  flush: () => void
}

const typing = (target: EventTarget): boolean => target instanceof HTMLElement && target.matches('input, select, textarea, [contenteditable]')

/**
 * M49 위치 옮기기: drag the picked layer on the stage, or ←→↑↓ (Shift 8칸) while the stage or the layer list has focus.
 * Only the drawing follows while moving; letting go saves one edit, so one drag or one held key is one 되돌리기.
 */
export function useLayerMove({ doc, layer, solo, busy, edit }: {
  doc: LayeredDoc
  layer: LoopLayer | undefined
  solo: string | null
  busy: boolean
  edit: (change: Edit) => void
}): LayerMove {
  const [move, setMove] = useState<Move | null>(null)
  const live = useRef<Move | null>(null)
  live.current = move
  // The arrow keys save from a timer: it reads the newest document and edit, not the ones of the render that set it.
  const latest = useRef({ doc, edit, busy })
  latest.current = { doc, edit, busy }
  const drag = useRef<{ pointer: number; x: number; y: number; per: number; flip: boolean } | null>(null)
  const held = useRef(new Set<string>())
  const timer = useRef<number | null>(null)
  const waiting = useRef(false)
  const why = layer ? unmovableWhy(layer, solo) : '레이어 없음'
  const movable = !why && !busy

  // A saved move stays drawn until the save ends: by then the saved document holds it, or a refused save draws the old place.
  useEffect(() => { if (move?.done && !busy) setMove(null) }, [doc, busy, move?.done])
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current) }, [])

  const commit = (): void => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    const current = live.current
    if (!current || current.done) return
    // Moved on while the last place is still being saved: this one is saved after it.
    waiting.current = latest.current.busy
    if (waiting.current) return
    const change = placeLayer(latest.current.doc, current.id, current.to)
    const next = change.reason ? { ...current, done: true } : null
    live.current = next
    if (change.reason) latest.current.edit(change)
    setMove(next)
  }

  useEffect(() => { if (!busy && waiting.current) commit() }, [busy])

  const start = (): Move | null => {
    if (!layer || why) return null
    const current = live.current?.id === layer.id ? live.current : null
    if (busy && !current) return null
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    waiting.current = false
    if (current && !current.done) return current
    if (current && busy) return { ...current, from: current.to, done: false }
    return { id: layer.id, from: { x: layer.x, y: layer.y }, to: { x: layer.x, y: layer.y }, done: false }
  }

  const shown = useMemo(() => move ? { ...doc, layers: doc.layers.map((item) => item.id === move.id ? { ...item, ...move.to } : item) } : doc, [doc, move])

  const state = (() => {
    if (move && !move.done) return `위치 ${move.from.x},${move.from.y} → ${move.to.x},${move.to.y} · ${drag.current ? '놓으면' : '키를 떼면'} 저장`
    if (!layer || why) return why ?? ''
    const at = move?.done && move.id === layer.id ? move.to : layer
    return `위치 ${at.x},${at.y}`
  })()

  return {
    shown, state, movable, dragging: drag.current !== null,
    pointerDown: (event, per, flip) => {
      if (event.button !== 0 || per <= 0) return
      const next = start()
      if (!next) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, per, flip }
      setMove({ ...next, from: next.to })
    },
    pointerMove: (event) => {
      const d = drag.current
      if (!d || d.pointer !== event.pointerId) return
      const dx = Math.round((event.clientX - d.x) / d.per) * (d.flip ? -1 : 1)
      const dy = Math.round((event.clientY - d.y) / d.per)
      setMove((current) => current && !current.done ? { ...current, to: movedTo(current.from, dx, dy) } : current)
    },
    pointerUp: () => {
      if (!drag.current) return
      drag.current = null
      commit()
    },
    keyDown: (event) => {
      const step = arrowStep(event.key, event.shiftKey)
      if (!step || typing(event.target) || event.altKey || event.metaKey || event.ctrlKey) return
      event.preventDefault()
      const next = start()
      if (!next) return
      held.current.add(event.key)
      // Held keys repeat faster than React draws: keep the running place in the ref so no press is lost.
      live.current = { ...next, to: movedTo(next.to, step.dx, step.dy) }
      setMove(live.current)
    },
    keyUp: (event) => {
      if (!held.current.delete(event.key) || held.current.size) return
      if (timer.current !== null) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(commit, KEY_GROUP_MS)
    },
    flush: () => {
      held.current.clear()
      if (!drag.current) commit()
    }
  }
}
