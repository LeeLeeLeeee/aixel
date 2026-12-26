import { useRef, type KeyboardEvent } from 'react'
import { turnedBy, type ScreenTurn } from '../../../shared/mannequinHandles'
import { clamp, DragHandle } from '../../scene/DragHandle'
import './poseRings.css'

export interface PoseRing { key: string; label: string; min: number; max: number; value: number
  /** 이 방향에서 화면에서 도는 것으로 보이지 않으면 null. */
  turn: ScreenTurn | null }

const STEPS: Partial<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 1, ArrowDown: -1 }
const GAP = 16
/** 같은 부위의 다른 손잡이와 고리의 손잡이가 겹치지 않는 거리. */
const APART = 22
/** 안쪽부터 고리의 반지름. `clear`만큼 떨어진 다른 손잡이 자리는 건너뜁니다. */
function radiiOf(count: number, clear: readonly number[]): number[] {
  const others = [...clear].sort((a, b) => a - b)
  const radii: number[] = []
  for (let radius = 28; radii.length < count; radius += GAP) {
    for (const other of others) if (Math.abs(radius - other) < APART) radius = other + APART
    radii.push(radius)
  }
  return radii
}
const pointAt = (degrees: number, radius: number): { x: number; y: number } =>
  ({ x: radius * Math.sin(degrees * Math.PI / 180), y: -radius * Math.cos(degrees * Math.PI / 180) })

/** 고리 위의 자리: 팔다리와 함께 도는 각도는 팔다리 쪽, 아니면 0°가 위쪽인 눈금. */
const angleAt = ({ turn, value }: PoseRing, of: number): number => turn ? turn.at(of - value) : of

/**
 * 고른 관절을 둘러싼 각도 고리. 고리마다 각도 하나이고, 진한 호가 움직일 수 있는 범위입니다. 화면에서 도는 것으로 보이는 각도는
 * 손잡이가 팔다리 쪽에 있고 팔다리와 같은 쪽으로 돕니다. 나머지는 점선 고리와 네모 손잡이로 구별합니다.
 */
export function PoseRings({ rings, name, disabled, onTurn, onLater, onCancel, clear = [], height }: {
  rings: readonly PoseRing[]
  /** 고른 부위 이름. */
  name: string
  disabled: boolean
  onTurn: (key: string, value: number, commit: boolean) => void
  /** 잠긴 동안 누른 화살표. 바닥에서 높이의 `key`는 `height`입니다. */
  onLater: (key: string, steps: number) => void
  onCancel: () => void
  /** 같은 부위의 벤드와 끝 손잡이가 관절에서 떨어진 픽셀. */
  clear?: readonly number[]
  /** 몸 전체만: 바닥에서 높이. `start`는 끈 픽셀(위가 음수)을 받습니다. */
  height?: { start: () => (dy: number, commit: boolean, keyboard: boolean) => void }
}): React.JSX.Element {
  // 돌리는 동안에는 고리의 크기가 바뀌지 않습니다.
  const grabbed = useRef(false)
  const snap = useRef(false)
  const radii = useRef<number[]>([])
  if (!grabbed.current || radii.current.length !== rings.length) radii.current = radiiOf(rings.length, clear)
  const later = (key: string) => (event: KeyboardEvent): void => {
    const steps = STEPS[event.key]
    if (disabled && steps) onLater(key, steps)
  }
  const edge = (radii.current.at(-1) ?? 28 - GAP) + GAP
  const letGo = (): void => { grabbed.current = false; onCancel() }
  return <>
    <svg className="mp-rings" aria-hidden="true" width={edge * 2} height={edge * 2} viewBox={`${-edge} ${-edge} ${edge * 2} ${edge * 2}`}>
      {rings.map((ring, index) => {
        const { key, min, max, turn } = ring
        const radius = radii.current[index]
        const [start, end] = [angleAt(ring, min), angleAt(ring, max)]
        const [from, to] = [pointAt(start, radius), pointAt(end, radius)]
        const span = (((end - start) * (turn?.way ?? 1)) % 360 + 360) % 360
        return <g key={key} data-dial={!turn || undefined}><circle r={radius} />
          {max - min < 360 ? <path d={`M${from.x} ${from.y}A${radius} ${radius} 0 ${span > 180 ? 1 : 0} ${turn?.way === -1 ? 0 : 1} ${to.x} ${to.y}`} /> : null}</g>
      })}
    </svg>
    {rings.map((ring, index) => {
      const { key, label, min, max, value, turn } = ring
      const at = pointAt(angleAt(ring, value), radii.current[index])
      return <DragHandle key={key} data-handle={key} className="mp-knob" data-dial={!turn || undefined} aria-label={`${name} ${label} 끌기`} title={`${name} ${label} ${min}–${max}°${turn ? '' : ' · 이 방향에서는 도는 모습이 안 보여 눈금으로 돌림'}`}
        aria-disabled={disabled || undefined} style={{ left: at.x, top: at.y }} cancel={letGo}
        onKeyDownCapture={later(key)}
        onPointerMoveCapture={(event) => { snap.current = event.shiftKey }}
        start={() => {
          if (disabled) return null
          let last = angleAt(ring, value)
          let turned = 0
          let moved = false
          return (dx, dy, commit, keyboard) => {
            // 누르기만 하고 놓으면 그대로입니다.
            if (!keyboard && !dx && !dy && !moved) return commit ? letGo() : undefined
            if (keyboard) return onTurn(key, clamp(value + dx - dy, min, max), true)
            const now = Math.atan2(at.x + dx, -(at.y + dy)) * 180 / Math.PI
            // 한 바퀴를 넘어가는 자리에서 값이 튀지 않게 조금씩 더합니다.
            turned += ((now - last) % 360 + 540) % 360 - 180
            last = now
            moved = true
            grabbed.current = !commit
            const wanted = value + (turn ? turnedBy(turn, turned, min - value, max - value) : turned)
            onTurn(key, clamp(snap.current ? Math.round(wanted / 5) * 5 : Math.round(wanted), min, max), commit)
          }
        }} />
    })}
    {height ? <DragHandle data-handle="height" className="mp-knob mp-height" aria-label="바닥에서 높이 끌기" title="바닥에서 높이"
      aria-disabled={disabled || undefined} style={{ left: 0, top: edge }} cancel={onCancel}
      onKeyDownCapture={later('height')}
      start={() => {
        if (disabled) return null
        const update = height.start()
        return (dx, dy, commit, keyboard) => update(keyboard ? dy - dx : dy, commit, keyboard)
      }}>↕</DragHandle> : null}
  </>
}
