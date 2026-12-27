type Picture = { width: number; height: number; data: ArrayLike<number> }

/**
 * A generated design can contain nearly invisible specks far from the body. Measure whole
 * 8-connected pieces so even the faintest fringe stays attached, and keep dim clouds of light.
 * The old 02 placement still matches its pixelizer (alpha 128, at least three cells).
 */
export function designBox({ data, width, height }: Picture, mode: 'design' | 'legacy02' = 'design') {
  const cutoff = mode === 'legacy02' ? 128 : 1
  const seen = new Uint8Array(width * height)
  const piece = new Uint32Array(seen.length)
  let left = width
  let right = -1
  let top = height
  let bottom = -1
  for (let i = 0; i < seen.length; i += 1) {
    if (seen[i] || data[i * 4 + 3] < cutoff) continue
    let count = 1
    piece[0] = i
    seen[i] = 1
    for (let at = 0; at < count; at += 1) {
      const x = piece[at] % width
      const y = Math.floor(piece[at] / width)
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
          const n = ny * width + nx
          if (seen[n] || data[n * 4 + 3] < cutoff) continue
          seen[n] = 1
          piece[count++] = n
        }
      }
    }
    const dust = mode === 'legacy02' ? count <= 2
      : count < 16 && piece.subarray(0, count).every(cell => data[cell * 4 + 3] < 8)
    if (dust) {
      for (let k = 0; k < count; k++) seen[piece[k]] = 2
      continue
    }
    for (let k = 0; k < count; k++) {
      const cell = piece[k]
      const x = cell % width
      const y = Math.floor(cell / width)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  }
  return right < 0 ? null : { left, top, right, bottom, includes: (cell: number) => seen[cell] === 1 }
}
