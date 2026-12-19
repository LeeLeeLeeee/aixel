import { useEffect, useRef, useState } from 'react'
import { DOOR_STATE_LABELS, type DoorState } from '../../../shared/tileKinds'

const quarterRooms = ['사각 방', 'ㄱ자 방', '십자 방']
const topRooms = ['네 방향 문 방']

/** Each turn uses a fresh rendering of the rotated plan. Quarter rooms have a second row with the front walls low. */
export function SampleRoom({ sheet, quarter = true, states }: { sheet: string; quarter?: boolean; states?: readonly DoorState[] }) {
  const rooms = quarter ? quarterRooms : topRooms
  const stateCount = states?.length ?? 1
  const rowsPerPlan = quarter ? 2 : 1
  const [plan, setPlan] = useState(0)
  const [low, setLow] = useState(false)
  const [turn, setTurn] = useState(0)
  const [state, setState] = useState(0)
  const canvas = useRef<HTMLCanvasElement>(null)
  const start = useRef(0)
  useEffect(() => {
    const image = new Image()
    image.onload = () => {
      const target = canvas.current
      if (!target) return
      const w = image.naturalWidth / (4 * stateCount)
      const h = image.naturalHeight / (rowsPerPlan * rooms.length)
      target.width = w
      target.height = h
      target.getContext('2d')?.drawImage(image, w * (turn * stateCount + state), h * (rowsPerPlan * plan + Number(low)), w, h, 0, 0, w, h)
    }
    image.src = sheet
    return () => { image.onload = null }
  }, [sheet, plan, low, turn, state, stateCount, rowsPerPlan, rooms.length])
  return <>
    <div className="tw-room-bar">
      {quarter && rooms.map((name, i) => <button key={name} className="ws-btn" aria-pressed={plan === i} onClick={() => setPlan(i)}>{name}</button>)}
      {quarter && <button className="ws-btn" aria-pressed={low} onClick={() => setLow(!low)}>앞벽 낮게</button>}
      <button className="ws-btn" onClick={() => setTurn((turn + 1) % 4)} title="시계 방향으로 90° 돌리기">끌어서 돌리기 · {turn * 90}°</button>
      {states && <div className="tw-room-states" role="group" aria-label="문틀 상태">
        {states.map((value, i) => <button key={value} className="ws-btn" aria-pressed={state === i} onClick={() => setState(i)}>
          {DOOR_STATE_LABELS[value]}
        </button>)}
      </div>}
    </div>
    <div className="tw-preview">
      <canvas ref={canvas} className="tw-quarter-room" role="img" aria-label={`견본 방 · ${rooms[plan]} · ${turn * 90}°${states ? ` · ${DOOR_STATE_LABELS[states[state]]}` : ''}`}
        onPointerDown={(e) => {
          if (e.pointerType !== 'mouse' || e.button !== 0) return
          start.current = e.clientX
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerUp={(e) => {
          if (e.pointerType !== 'mouse' || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          const dx = e.clientX - start.current
          if (Math.abs(dx) >= 16) setTurn((turn + Math.sign(dx) + 4) % 4)
        }} />
    </div>
  </>
}
