export type RoomCell = { x: number; y: number; id: string }
export type RoomMotif = { key: string; score: number }

export function gameRoomZoom(height: number | undefined, screen: { width: number; height: number }) {
  if (!height) return 1
  return Math.max(1, Math.floor(Math.min(screen.width / Math.round(height * 16 / 9), screen.height / height)))
}

/** Keep one example per motif, at most two lines. Don't select every piece in a long run. */
export function repeatedLines(cells: RoomCell[], width: number, height: number, motif: (cell: RoomCell) => RoomMotif | undefined) {
  const patterns = new Map<string, { cell: RoomCell; pattern: RoomMotif }>()
  for (const cell of cells) {
    const pattern = motif(cell)
    if (pattern) patterns.set(`${cell.x},${cell.y}`, { cell, pattern })
  }
  const steps = width === height ? [[width, 0], [0, height]] : [[width / 2, height / 2], [-width / 2, height / 2]]
  const lines = new Map<string, { score: number; cells: RoomCell[] }>()
  for (const { cell, pattern } of patterns.values()) for (const [dx, dy] of steps) {
    const at = (i: number) => patterns.get(`${cell.x + dx * i},${cell.y + dy * i}`)
    if (at(-1)?.pattern.key === pattern.key) continue
    const run = [cell]
    for (let next = at(1); next?.pattern.key === pattern.key; next = at(run.length)) run.push(next.cell)
    const score = run.length * pattern.score
    if (run.length >= 3 && score > (lines.get(pattern.key)?.score ?? 0)) lines.set(pattern.key, { score, cells: run.slice(0, 3) })
  }
  return [...lines.values()].sort((a, b) => b.score - a.score).slice(0, 2).flatMap(line => line.cells)
}
