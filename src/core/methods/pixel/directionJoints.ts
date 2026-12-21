import type { Point, RigSkeleton } from './document'
import type { rigCutModel } from './mannequinRig'
import { pixelAt, type Rgba } from '../../png'

type Cut = ReturnType<typeof rigCutModel>

export const pairedPart = (id: string) => id.replace(/_[lr](?=_|$)/, '_side')
const offset = (point: Point, delta: Point | undefined): Point =>
  delta ? { x: point.x + delta.x, y: point.y + delta.y } : point

/** Use only colours that uniquely identify a visible part family in the confirmed basis. */
export function alignDirectionJoints(cut: Cut, skeleton: RigSkeleton, picture: Rgba, owners: ReadonlyMap<string, string>) {
  const review = new Set<string>()
  const shifts: Record<string, Point> = {}
  const colors = cut.mask.map((row, y) => row.map((_, x) => owners.get(pixelAt(picture, x, y) ?? '')))
  const width = cut.mask[0]?.length ?? 0
  const search = Math.max(5, Math.min(14, Math.round(skeleton.height / 4)))
  const pairs = new Map<string, typeof skeleton.bones>()
  const evidenceByBone = new Map<string, Set<number>>()
  for (const bone of skeleton.bones) {
    const { id, parent, partId, pivot, radius } = bone
    if (parent === null) continue
    const family = pairedPart(partId)
    if (family !== partId) {
      const pair = pairs.get(family) ?? []
      pair.push(bone)
      pairs.set(family, pair)
    }
    const cells = cut.silhouettes[id] ?? []
    const index = cut.parts.indexOf(id)
    const visible = cells.filter(([x, y]) => cut.mask[y]?.[x] === index)
    if (visible.length < Math.max(5, cells.length * (bone.side === 'far' ? 0.5 : 0.25))) {
      review.add(id)
      continue
    }
    const twinIndices = new Set(cut.parts.flatMap((part, i) => i !== index && pairedPart(part) === pairedPart(id) ? [i] : []))
    const weight = (x: number, y: number) => {
      const owner = colors[y]?.[x]
      if (owner === undefined) return 0
      return owner === family && !twinIndices.has(cut.mask[y][x]) ? 1 : -1
    }
    // A row prefix makes each contiguous run an exact constant-time sum for every candidate.
    const runs: { y: number; from: number; through: number }[] = []
    let minX = width, maxX = 0
    for (const [x, y] of visible.sort(([ax, ay], [bx, by]) => ay - by || ax - bx)) {
      const run = runs.at(-1)
      if (run?.y === y && run.through + 1 === x) run.through = x
      else runs.push({ y, from: x, through: x })
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
    }
    const left = Math.max(0, minX - search)
    const right = Math.min(width, maxX + search + 1)
    const top = Math.max(0, runs[0].y - search)
    const bottom = Math.min(colors.length, runs[runs.length - 1].y + search + 1)
    const prefix = Array.from({ length: bottom - top }, (_, row) => {
      const sums = new Int32Array(right - left + 1)
      for (let x = left; x < right; x++) sums[x - left + 1] = sums[x - left] + weight(x, row + top)
      return sums
    })
    const score = (dx: number, dy: number) => {
      let total = 0
      for (const { y, from, through } of runs) {
        const row = prefix[y + dy - top]
        const a = Math.max(left, from + dx)
        const b = Math.min(right, through + dx + 1)
        if (row && a < b) total += row[b - left] - row[a - left]
      }
      return total
    }
    const candidates: { x: number; y: number; score: number }[] = []
    for (let y = -search; y <= search; y++) for (let x = -search; x <= search; x++) {
      if (x * x + y * y > search * search || cut.mask[pivot.y + y]?.[pivot.x + x] === undefined) continue
      candidates.push({ x, y, score: score(x, y) })
    }
    candidates.sort((a, b) => b.score - a.score || Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))
    const best = candidates[0]
    const baseline = score(0, 0)
    const evidence = Math.max(4, Math.ceil(visible.length * 0.45))
    const fitsAtRest = baseline >= evidence && baseline >= (best?.score ?? 0) - 2
    const rival = best && candidates.find((p) => Math.hypot(p.x - best.x, p.y - best.y) > Math.max(2, radius))
    if (!fitsAtRest && (!best || best.score < evidence || best.score - baseline < 3 || best.score - (rival?.score ?? 0) < 3)) {
      review.add(id)
      continue
    }
    const dx = fitsAtRest ? 0 : best.x
    const dy = fitsAtRest ? 0 : best.y
    if (!fitsAtRest) shifts[id] = { x: dx, y: dy }
    if (family !== partId) {
      evidenceByBone.set(id, new Set(visible
        .filter(([x, y]) => weight(x + dx, y + dy) > 0)
        .map(([x, y]) => (y + dy) * width + x + dx)))
    }
  }
  for (const pair of pairs.values()) {
    if (new Set(pair.map(({ partId }) => partId)).size < 2) continue
    const claimed = new Map<number, string>()
    let ambiguous = pair.some(({ id }) => review.has(id))
    for (const { id, partId } of pair) for (const cell of evidenceByBone.get(id) ?? []) {
      const other = claimed.get(cell)
      if (other !== undefined && other !== partId) ambiguous = true
      claimed.set(cell, partId)
    }
    if (!ambiguous) continue
    for (const { id } of pair) {
      delete shifts[id]
      review.add(id)
    }
  }
  return { review: skeleton.bones.flatMap(({ id }) => review.has(id) ? [id] : []), shifts }
}

export function applyDirectionJoints(skeleton: RigSkeleton, shifts: Readonly<Record<string, Point>>) {
  for (const chain of Object.values(skeleton.ik)) {
    const lower = chain.bones[1]
    const end = skeleton.bones.find((bone) => bone.parent === lower && bone.pivot.x === chain.end.x && bone.pivot.y === chain.end.y)
    chain.end = offset(chain.end, shifts[end?.id ?? lower])
  }
  for (const bone of skeleton.bones) {
    bone.pivot = offset(bone.pivot, shifts[bone.id])
    if (skeleton.tips[bone.id]) skeleton.tips[bone.id] = offset(skeleton.tips[bone.id], shifts[bone.id])
  }
  if (skeleton.rest) {
    skeleton.rest = {
      pivots: Object.fromEntries(skeleton.bones.map(({ id, pivot }) => [id, pivot])),
      ends: Object.fromEntries(Object.entries(skeleton.ik).map(([id, { end }]) => [id, end]))
    }
  }
}

export function shiftedDirectionCut(cut: Cut, skeleton: RigSkeleton, picture: Rgba, shifts: Readonly<Record<string, Point>>, owners: ReadonlyMap<string, string>): Cut {
  const mask = cut.mask.map((row) => row.map((index) => shifts[cut.parts[index]] ? -1 : index))
  const silhouettes = { ...cut.silhouettes }
  const order = new Map((skeleton.slots ?? []).flatMap(({ bones }, i) => bones.map((bone) => [bone, i] as const)))
  for (const id of [...cut.parts].sort((a, b) => (order.get(a) ?? -1) - (order.get(b) ?? -1))) {
    const delta = shifts[id]
    if (!delta) continue
    const index = cut.parts.indexOf(id)
    const family = pairedPart(skeleton.bones.find((bone) => bone.id === id)?.partId ?? id)
    silhouettes[id] = (cut.silhouettes[id] ?? []).flatMap(([x, y]) => mask[y + delta.y]?.[x + delta.x] === undefined ? [] : [[x + delta.x, y + delta.y]])
    for (const [x, y] of silhouettes[id]) {
      const owner = owners.get(pixelAt(picture, x, y) ?? '')
      const current = mask[y][x]
      if (owner === family || (owner === undefined && (current < 0 || (order.get(cut.parts[current]) ?? -1) <= (order.get(id) ?? -1)))) {
        mask[y][x] = index
      }
    }
  }
  return { ...cut, mask, silhouettes }
}
