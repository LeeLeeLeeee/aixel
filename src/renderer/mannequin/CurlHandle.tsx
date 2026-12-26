import { useEffect, useRef, useState } from 'react'
import type { Matrix4, Vector3 } from 'three'
import type { MannequinPose, PartDef } from '../../shared/mannequin'
import type { PartGeometry } from '../../shared/mannequinModel'
import { curlDrag, curlStep, curlWords } from '../../shared/partCurl'
import './curlHandle.css'

const ARROWS: Record<string, { x: number; y: number }> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: 1 }, ArrowDown: { x: 0, y: -1 } }

/**
 * W232: the handle on the middle of a part that can curl. Pulling it curls the part that way on screen; the values stay
 * beside it. One drag, or one run of arrow keys, is one edit; Esc drops it.
 */
export function CurlHandle({ def, part, world, pose, at, locked, planeDelta, onPreview, onCommit, onLater, onDragging, tagged }: {
  def: PartDef
  /** The part as it stands now and its frame. */
  part: PartGeometry
  world: Matrix4
  /** The pose the edit starts from (as the key keeps it). */
  pose: MannequinPose
  at: { left: number | string; top: number | string }
  locked: boolean
  /** A move on screen (CSS pixels) in the model's own space. */
  planeDelta: (dx: number, dy: number) => Vector3 | null
  onPreview: (pose: MannequinPose | null) => void
  onCommit: (pose: MannequinPose) => void
  /** An arrow key pressed while locked, as what it does to a pose. */
  onLater: (change: (pose: MannequinPose) => MannequinPose) => void
  onDragging?: (on: boolean) => void
  /** The screen shows the values itself (`HandleTags`, key `curl`). */
  tagged?: boolean
}): React.JSX.Element {
  const edit = useRef<{ x: number; y: number; start: MannequinPose; part: PartGeometry; world: Matrix4; last: MannequinPose; keys: boolean } | null>(null)
  const [held, setHeld] = useState<MannequinPose | null>(null)
  const show = (next: MannequinPose): void => {
    if (edit.current) edit.current.last = next
    setHeld(next)
    onPreview(next)
  }
  const end = (save: boolean): void => {
    const done = edit.current
    if (!done) return
    edit.current = null
    setHeld(null)
    onDragging?.(false)
    if (save && done.last !== done.start) return onCommit(done.last)
    onPreview(null)
  }
  const endRef = useRef(end)
  endRef.current = end
  useEffect(() => {
    const cancel = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !edit.current) return
      event.preventDefault()
      event.stopPropagation()
      endRef.current(false)
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [])
  const begin = (x: number, y: number, keys: boolean): void => {
    edit.current = { x, y, start: pose, part, world: world.clone(), last: pose, keys }
    onDragging?.(true)
  }
  const words = curlWords(def, held ?? pose)
  return (
    <>
      <button type="button" className="mq-curl-handle" data-handle="curl" style={at} aria-label={`${def.label} 벤드 · ${words}`} title="끌어서 휘기 · 방향키 5°, Shift 15°" aria-disabled={locked}
        onPointerDown={(event) => {
          if (event.button !== 0 || locked || edit.current) return
          event.currentTarget.setPointerCapture(event.pointerId)
          begin(event.clientX, event.clientY, false)
        }}
        onPointerMove={(event) => {
          const now = edit.current
          if (!now || now.keys) return
          const delta = planeDelta(event.clientX - now.x, event.clientY - now.y)
          if (delta) show(curlDrag(def, now.part, now.world, now.start, delta))
        }}
        onPointerUp={() => { if (!edit.current?.keys) end(true) }}
        onPointerCancel={() => { if (!edit.current?.keys) end(false) }}
        onKeyDown={(event) => {
          const arrow = ARROWS[event.key]
          const right = planeDelta(1, 0), up = planeDelta(0, -1)
          if (!arrow || !right || !up || (edit.current && !edit.current.keys)) return
          event.preventDefault()
          event.stopPropagation()
          const degrees = event.shiftKey ? 15 : 5
          if (locked) return onLater((from) => curlStep(def, part, world, from, arrow, degrees, right.normalize(), up.normalize()))
          if (!edit.current) begin(0, 0, true)
          const now = edit.current!
          show(curlStep(def, now.part, now.world, now.last, arrow, degrees, right.normalize(), up.normalize()))
        }}
        onKeyUp={(event) => { if (ARROWS[event.key] && edit.current?.keys) end(true) }}
        onBlur={() => { if (edit.current?.keys) end(true) }} />
      {tagged ? null : <output className="mq-curl-value" style={at}>{words}</output>}
    </>
  )
}
