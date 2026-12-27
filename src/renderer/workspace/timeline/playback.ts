import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { TimelineColumn, TimelineInterval, TimelinePlayback, TimelineSpeed } from './types'

export interface TimelineSpan {
  startMs: number
  endMs: number
}

export function timelineSpans(columns: readonly TimelineColumn[]): TimelineSpan[] {
  let startMs = 0
  return columns.map((column) => {
    const endMs = startMs + (column.durationMs ?? 0)
    const span = { startMs, endMs }
    startMs = endMs
    return span
  })
}

export function timelineFrameIndex(spans: readonly TimelineSpan[], sceneMs: number): number {
  return spans.findIndex(({ startMs, endMs }) => startMs <= sceneMs && sceneMs < endMs)
}

export function timelineTimeText(sceneMs: number, intervals?: readonly TimelineInterval[]): string {
  const ms = Math.floor(sceneMs)
  const layer = intervals?.find(({ startMs, durationMs }) => startMs <= ms && ms < startMs + durationMs)
  if (layer) return `장면 ${ms}ms · 레이어 경과 ${ms - layer.startMs}ms`
  return intervals?.length ? `장면 ${ms}ms · 레이어 구간 밖` : `장면 ${ms}ms`
}

/** Range is in scene time. Selection supplies a starting point but never follows the clock. */
export function useTimelinePlayback({ startMs, endMs, selectedMs = startMs, playing, setPlaying, repeat, setRepeat, speedControl, playFromStart, onEnd }: TimelineSpan & {
  selectedMs?: number
  playing: boolean
  setPlaying(playing: boolean): void
  repeat: boolean
  setRepeat?(repeat: boolean): void
  speedControl?: Pick<TimelinePlayback, 'speed' | 'setSpeed'>
  playFromStart?: boolean
  onEnd?: () => void
}): TimelinePlayback {
  const [localSpeed, setLocalSpeed] = useState<TimelineSpeed>(1)
  const { speed, setSpeed } = speedControl ?? { speed: localSpeed, setSpeed: setLocalSpeed }
  const [sceneMs, setSceneMs] = useState(selectedMs)
  const at = useRef(selectedMs)
  const canPlay = endMs > startMs
  const stop = useEffectEvent(() => setPlaying(false))
  const end = useEffectEvent(() => onEnd?.())

  useEffect(() => {
    if (!playing) return
    if (!canPlay) return stop()
    if (at.current < startMs || at.current >= endMs) at.current = startMs
    let previous: number | undefined
    let frame: number
    const tick = (now: number): void => {
      const next = at.current + (previous === undefined ? 0 : (now - previous) * speed)
      previous = now
      if (!repeat && next >= endMs) {
        stop()
        end()
        return
      }
      at.current = next >= endMs ? startMs + (next - startMs) % (endMs - startMs) : next
      setSceneMs(at.current)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, canPlay, startMs, endMs, repeat, speed])

  return {
    playing: playing && canPlay,
    sceneMs: playing && canPlay ? (sceneMs >= startMs && sceneMs < endMs ? sceneMs : startMs) : selectedMs,
    speed,
    repeat,
    canPlay,
    toggle: () => {
      if (playing) return setPlaying(false)
      if (!canPlay) return
      at.current = !playFromStart && selectedMs >= startMs && selectedMs < endMs ? selectedMs : startMs
      setSceneMs(at.current)
      setPlaying(true)
    },
    setSpeed,
    setRepeat
  }
}
