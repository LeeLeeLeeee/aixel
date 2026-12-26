import { useState } from 'react'
import { quarterMapPoint, TEST_MAP_MAX, TEST_MAP_MIN, type TestMapGrow } from '../../../shared/tileTestMap'
import { DragHandle } from '../effects/DragHandle'
import type { HandleTag } from '../effects/HandleTags'

type Resize = (cols: number, rows: number, grow: TestMapGrow) => void
interface Size { cols: number; rows: number }

/** `across`: 가로 칸을 바꾸는 변. `far`: 오른쪽이나 아래. */
const EDGES = [
  { key: 'right', across: true, far: true, grow: 'right-down', flat: '가로', quarter: '가로' },
  { key: 'bottom', across: false, far: true, grow: 'right-down', flat: '세로', quarter: '세로' },
  { key: 'left', across: true, far: false, grow: 'left-down', flat: '왼쪽 가로', quarter: '왼쪽 위 가로' },
  { key: 'top', across: false, far: false, grow: 'right-up', flat: '위쪽 세로', quarter: '오른쪽 위 세로' }
] as const
const OUT = 9
/** 맞춰 보기에서 맵 양옆에 비워 두는 너비: 손잡이의 이름표가 맵을 덮지 않습니다. */
export const MAP_SIDES = 220

/**
 * 시험 맵의 크기를 맵의 네 변에서 끕니다. 끈 쪽으로 늘고 줄며, 놓을 때 저장합니다. `handles`는 맵 그림 안에, `tags`는 그 바깥의
 * `HandleTags`에 둡니다. `lost`: 그 크기에서 밖으로 나가는 것.
 */
export function useMapEdges(p: Size & { tileSize: number; scale: number; quarter: boolean; disabled: boolean
  lost(cols: number, rows: number, grow: TestMapGrow): string | null; onResize: Resize }): { handles: React.JSX.Element; tags: HandleTag[]; held: string | null } {
  const [drag, setDrag] = useState<{ edge: typeof EDGES[number]; size: number } | null>(null)
  const sizeOf = (edge: typeof EDGES[number], size: number): Size => edge.across ? { cols: size, rows: p.rows } : { cols: p.cols, rows: size }
  const at = (u: number, v: number): { x: number; y: number } => {
    const { x, y } = p.quarter ? quarterMapPoint(u, v, p.rows, p.tileSize) : { x: u * p.tileSize, y: v * p.tileSize }
    return { x: x * p.scale, y: y * p.scale }
  }
  const limit = (size: number): number => Math.max(TEST_MAP_MIN, Math.min(TEST_MAP_MAX, size))
  const resize = (edge: typeof EDGES[number], size: number): void => {
    const next = sizeOf(edge, limit(Math.round(size)))
    if (next.cols !== p.cols || next.rows !== p.rows) p.onResize(next.cols, next.rows, edge.grow)
  }
  const outline = (): string => {
    const { edge, size } = drag!
    const { cols, rows } = sizeOf(edge, size)
    const u = edge.far ? 0 : p.cols - cols, v = edge.far ? 0 : p.rows - rows
    return [at(u, v), at(u + cols, v), at(u + cols, v + rows), at(u, v + rows)].map(({ x, y }) => `${x},${y}`).join(' ')
  }
  const handles = <div className={p.quarter ? 'tm-edges tm-edges-quarter' : 'tm-edges'}>
    {drag ? <svg aria-hidden="true"><polygon points={outline()} /></svg> : null}
    {EDGES.map((edge) => {
      const from = edge.across ? p.cols : p.rows
      const sign = edge.far ? 1 : -1
      const u = edge.across ? (edge.far ? p.cols : 0) : p.cols / 2, v = edge.across ? p.rows / 2 : (edge.far ? p.rows : 0)
      const moved = drag?.edge === edge ? (drag.size - from) * sign : 0
      const on = at(u + (edge.across ? moved : 0), v + (edge.across ? 0 : moved))
      // 쿼터뷰의 가로 변은 오른쪽 아래와 왼쪽 위, 세로 변은 왼쪽 아래와 오른쪽 위를 봅니다.
      const out = p.quarter ? { x: (edge.across ? 1 : -1) * sign * OUT * 0.6, y: sign * OUT * 0.9 } : { x: edge.across ? sign * OUT : 0, y: edge.across ? 0 : sign * OUT }
      const label = p.quarter ? edge.quarter : edge.flat
      const cells = (dx: number, dy: number): number => {
        const T = p.tileSize * p.scale
        return sign * (p.quarter ? (edge.across ? dx : -dx) / T + dy * 2 / T : (edge.across ? dx : dy) / T)
      }
      return <DragHandle key={edge.key} name={`edge-${edge.key}`} label={`${label} 칸 수`} value={`${from}칸 · 끈 쪽으로 늘고 줄어듦`} disabled={p.disabled}
        className={`tm-edge tm-edge-${edge.across ? 'across' : 'down'}`} style={{ left: on.x + out.x, top: on.y + out.y }}
        start={() => {
          let size: number = from
          setDrag({ edge, size })
          return {
            move: (dx, dy) => { size = limit(Math.round(from + cells(dx, dy))); setDrag({ edge, size }) },
            end: () => { setDrag(null); resize(edge, size) },
            cancel: () => setDrag(null)
          }
        }}
        nudge={(dx, dy, big) => {
          const way = p.quarter ? cells(dx, dy) : edge.across ? dx * sign : dy * sign
          if (way) resize(edge, from + Math.sign(way) * (big ? 8 : 1))
        }} />
    })}
  </div>
  const tags = EDGES.map((edge): HandleTag => {
    const now = drag?.edge === edge ? drag.size : edge.across ? p.cols : p.rows
    const next = sizeOf(edge, now)
    return { key: `edge-${edge.key}`, label: p.quarter ? edge.quarter : edge.flat, note: drag?.edge === edge ? p.lost(next.cols, next.rows, edge.grow) ?? undefined : undefined,
      numbers: [{ unit: '칸', value: now, min: TEST_MAP_MIN, max: TEST_MAP_MAX, save: (value) => resize(edge, value) }] }
  })
  return { handles, tags, held: drag ? `edge-${drag.edge.key}` : null }
}
