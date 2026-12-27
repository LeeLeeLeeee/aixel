import { repeatedLines, type RoomCell, type RoomMotif } from '../../shared/roomSample'
import type { Rgba } from '../png'

export type { RoomCell }

/** Look for a compact, contrasting patch enclosed by the ground, away from seams. */
export function roomMotif(image: Rgba, left = 0, top = 0, width = image.width, height = image.height): RoomMotif | undefined {
  const levels = new Int16Array(width * height).fill(-1)
  const histogram = new Uint32Array(256)
  let count = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (width !== height && Math.abs((x + .5) / width - .5) + Math.abs((y + .5) / height - .5) > .5) continue
    const i = ((top + y) * image.width + left + x) * 4
    const { data } = image
    if (!data[i + 3]) continue
    const level = Math.round((3 * data[i] + 6 * data[i + 1] + data[i + 2]) / 10)
    levels[y * width + x] = level
    histogram[level]++
    count++
  }
  let median = 0, remaining = count / 2
  while (remaining > histogram[median]) remaining -= histogram[median++]
  const seen = new Uint8Array(levels.length)
  let best: RoomMotif | undefined
  for (let start = 0; start < levels.length; start++) {
    const sign = Math.sign(levels[start] - median)
    if (seen[start] || levels[start] < 0 || Math.abs(levels[start] - median) < 26) continue
    const patch = [start]
    seen[start] = 1
    let score = 0, edge = false
    for (const i of patch) {
      score += Math.abs(levels[i] - median)
      if (i % width === 0 || i % width === width - 1) edge = true
      for (const j of [i - width, i + width, i - 1, i + 1]) {
        if (j < 0 || j >= levels.length || levels[j] < 0) { edge = true; continue }
        if (seen[j] || sign * (levels[j] - median) < 26) continue
        seen[j] = 1
        patch.push(j)
      }
    }
    if (edge || patch.length < Math.max(2, count / 64) || patch.length > count / 8) continue
    if (!best || score > best.score) best = { key: sign + ':' + patch.join(','), score }
  }
  return best
}

export function roomRepeats(room: Rgba, cells: RoomCell[], width: number, height: number) {
  return repeatedLines(cells, width, height, cell => cell.id.startsWith('mask-') ? undefined : roomMotif(room, cell.x, cell.y, width, height))
}
