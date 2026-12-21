import type { Point, RigSkeleton } from './document'
import type { rigCutModel } from './mannequinRig'
import { pixelAt, type Rgba } from '../../png'

type Cut = ReturnType<typeof rigCutModel>

export const pairedPart = (id: string) => id.replace(/_[lr](?=_|$)/, '_side')
const offset = (point: Point, delta: Point | undefined): Point =>
  delta ? { x: point.x + delta.x, y: point.y + delta.y } : point

/** Use only colours that uniquely identify a visible part family in the confirmed basis. */
export function alignDirectionJoints(cut: Cut, skeleton: RigSkeleton, picture: Rgba, owners: ReadonlyMap<string, string>) {
  const review: string[] = []
  const shifts: Record<string, Point> = {}
  const colors = cut.mask.map((row, y) => row.map((_, x) => owners.get(pixelAt(picture, x, y) ?? '')))
  for (const bone of skeleton.bones) {
    const { id, parent, partId, pivot, radius } = bone
    if (parent === null || !cut.silhouettes[id]?.length) continue
    const cells = cut.silhouettes[id]
    const index = cut.parts.indexOf(id)
    const visible = cells.filter(([x, y]) => cut.mask[y]?.[x] === index)
    if (visible.length < Math.max(5, cells.length * (bone.side === 'far' ? 0.5 : 0.25))) {
      review.push(id)
      continue
    }
    const family = pairedPart(partId)
    const twinIndices = new Set(cut.parts.flatMap((part, i) => i !== index && pairedPart(part) === pairedPart(id) ? [i] : []))
    const score = (dx: number, dy: number) => {
      let matches = 0
      let conflicts = 0
      for (const [x, y] of visible) {
        const owner = colors[y + dy]?.[x + dx]
        if (owner === family && !twinIndices.has(cut.mask[y + dy]?.[x + dx])) matches++
        else if (owner !== undefined) conflicts++
      }
      return matches - conflicts
    }
    const search = Math.max(5, Math.min(14, Math.round(skeleton.height / 4)))
    const candidates: { x: number; y: number; score: number }[] = []
    for (let y = -search; y <= search; y++) for (let x = -search; x <= search; x++) {
      if (x * x + y * y > search * search || cut.mask[pivot.y + y]?.[pivot.x + x] === undefined) continue
      candidates.push({ x, y, score: score(x, y) })
    }
    candidates.sort((a, b) => b.score - a.score || Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))
    const best = candidates[0]
    const baseline = score(0, 0)
    const evidence = Math.max(4, Math.ceil(visible.length * 0.45))
    if (baseline >= evidence && baseline >= (best?.score ?? 0) - 2) continue
    const rival = best && candidates.find((p) => Math.hypot(p.x - best.x, p.y - best.y) > Math.max(2, radius))
    if (!best || best.score < evidence || best.score - baseline < 3 || best.score - (rival?.score ?? 0) < 3) {
      review.push(id)
      continue
    }
    shifts[id] = { x: best.x, y: best.y }
  }
  return { review, shifts }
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
