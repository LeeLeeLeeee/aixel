import type { RoomCell } from '../../../shared/roomSample'

export function RoomTools(p: {
  gameZoom?: number; zoom: number; onZoom(value: number): void
  repeats: RoomCell[]; marked: boolean; onMark(value: boolean): void
  disabled: boolean; onPick(): void
}) {
  const levels = new Set([1, 2, 3, p.gameZoom ?? 1])
  return <>
    {[...levels].map(z => <button key={z} type="button" className="ws-btn" aria-pressed={p.zoom === z}
      onClick={() => p.onZoom(z)}>{z === p.gameZoom ? '게임 전체 화면 · ' : ''}{z}배</button>)}
    {p.repeats.length ? <>
      <button type="button" className="ws-btn" aria-pressed={p.marked} onClick={() => p.onMark(!p.marked)}
        title="주황색 점은 눈에 띄는 무늬가 세 칸 이상 이어진 줄의 예입니다.">반복 표시 · {p.repeats.length}칸</button>
      <button type="button" className="ws-btn" disabled={p.disabled} onClick={p.onPick}>무늬 더 만들기</button>
    </> : null}
  </>
}

export function RoomDots({ cells, width, height, zoom }: { cells: RoomCell[]; width: number; height: number; zoom: number }) {
  return <>{cells.map(({ x, y }) => <i key={x + ',' + y} className="tw-room-dot" aria-hidden="true" style={{
    left: (x + width / 2) * zoom, top: (y + height / 2) * zoom, width: zoom <= 1 ? 3 : 6, height: zoom <= 1 ? 3 : 6
  }} />)}</>
}
