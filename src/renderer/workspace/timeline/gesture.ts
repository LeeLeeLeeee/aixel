import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import type { TimelineCommand, TimelineColumn, TimelineInterval, TimelineIntervalHandle, TimelineIntervalTime } from './types'

type Edit = Extract<TimelineCommand, { type: 'setCutDuration' | 'setInterval' }>

export function cutDuration(column: TimelineColumn, deltaMs: number): number {
  const from = column.durationMs ?? 0
  const limits = column.durationEdit
  if (!limits) return from
  return Math.max(Math.min(limits.minMs, from), Math.min(Math.max(limits.maxMs, from), from + deltaMs))
}

export function intervalTime(interval: TimelineInterval, handle: TimelineIntervalHandle, deltaMs: number): TimelineIntervalTime {
  if (interval.edit?.project) return interval.edit.project(handle, deltaMs)
  const { startMs, durationMs } = interval
  const end = startMs + durationMs
  const min = Math.min(interval.edit?.minDurationMs ?? 10, durationMs)
  const limit = Math.max(interval.edit?.endLimitMs ?? Infinity, end)
  if (handle === 'move') return { startMs: Math.max(0, Math.min(limit - durationMs, startMs + deltaMs)), durationMs }
  if (handle === 'start') {
    const start = Math.max(0, Math.min(end - min, startMs + deltaMs))
    return { startMs: start, durationMs: end - start }
  }
  return { startMs, durationMs: Math.max(min, Math.min(limit - startMs, durationMs + deltaMs)) }
}

interface Gesture {
  pointerId: number
  x: number
  scroll: HTMLElement | null
  scrollLeft: number
  change(deltaMs: number): Edit
  original: Edit
  msPerPx: number
}

export function useTimelineGesture(emit: (edit: Edit) => void) {
  const active = useRef<Gesture | null>(null)
  const [preview, setPreview] = useState<Edit | null>(null)
  const cancel = (): void => {
    active.current = null
    setPreview(null)
  }
  useEffect(() => {
    const escape = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape' && active.current) {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [])

  const valueAt = (gesture: Gesture, event: PointerEvent<HTMLElement>): Edit => {
    const dx = event.clientX - gesture.x + (gesture.scroll?.scrollLeft ?? 0) - gesture.scrollLeft
    return gesture.change(Math.round(dx * gesture.msPerPx / 10) * 10)
  }
  const commit = (original: Edit, next: Edit): void => {
    if (next.durationMs === original.durationMs && (
      next.type !== 'setInterval' || (original.type === 'setInterval' && next.startMs === original.startMs)
    )) return
    emit(next)
  }

  const bind = (change: Gesture['change'], msPerPx: number, keyStepMs = 10) => ({
    onPointerDown: (event: PointerEvent<HTMLElement>): void => {
      if (event.button !== 0 || active.current) return
      const target = event.currentTarget
      const scroll = target.closest<HTMLElement>('.ws-rows')
      active.current = {
        pointerId: event.pointerId, x: event.clientX, scroll, scrollLeft: scroll?.scrollLeft ?? 0,
        change, original: change(0), msPerPx
      }
      target.setPointerCapture(event.pointerId)
      target.focus({ preventScroll: true })
    },
    onPointerMove: (event: PointerEvent<HTMLElement>): void => {
      const gesture = active.current
      if (gesture?.pointerId === event.pointerId) setPreview(valueAt(gesture, event))
    },
    onPointerUp: (event: PointerEvent<HTMLElement>): void => {
      const gesture = active.current
      if (gesture?.pointerId !== event.pointerId) return
      cancel()
      commit(gesture.original, valueAt(gesture, event))
    },
    onPointerCancel: (event: PointerEvent<HTMLElement>): void => {
      if (active.current?.pointerId === event.pointerId) cancel()
    },
    onLostPointerCapture: (event: PointerEvent<HTMLElement>): void => {
      if (active.current?.pointerId === event.pointerId) cancel()
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>): void => {
      if (active.current || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
      event.preventDefault()
      event.stopPropagation()
      commit(change(0), change(event.key === 'ArrowRight' ? keyStepMs : -keyStepMs))
    }
  })
  return { preview, bind }
}
