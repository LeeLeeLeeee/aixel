import type { RunRigSnapshot } from '../../shared/runs'

function rigPoints(rig: RunRigSnapshot | null) {
  if (!rig) return []
  return [
    ...rig.bones.map(({ id, pivot, parent }) => ({ id, point: pivot, from: parent, end: false })),
    ...(rig.ikEnds ?? []).map(({ id, boneId, point }) => ({ id: `ik:${id}`, point, from: boneId, end: true })),
    ...Object.entries(rig.tips ?? {}).map(([id, point]) => ({ id: `tip:${id}`, point, from: id, end: true }))
  ]
}

/** Pivots, limb endpoints and tips moved, added or removed between the two poses. */
export function movedJoints(before: RunRigSnapshot | null, after: RunRigSnapshot | null): Set<string> {
  const old = new Map(rigPoints(before).map(({ id, point }) => [id, point]))
  const moved = new Set<string>()
  for (const { id, point } of rigPoints(after)) {
    const was = old.get(id)
    if (!was || was.x !== point.x || was.y !== point.y) moved.add(id)
    old.delete(id)
  }
  for (const id of old.keys()) moved.add(id)
  return moved
}

/**
 * U2 (4): a 관절 run's joints drawn over its comparison picture. `after`: every joint with its bones, the moved
 * ones as big orange dots. `before`: the same bones as they were, the moved joints' old places as hollow orange dots.
 */
export function JointOverlay({ rig, moved, side, scale, focus = null }: {
  rig: RunRigSnapshot
  moved: Set<string>
  side: 'before' | 'after'
  scale: number
  /** W74 C3: the picked or hovered part's joint, drawn big and last so no other dot covers it. */
  focus?: string | null
}): React.JSX.Element {
  const at = new Map(rig.bones.map((bone) => [bone.id, bone.pivot]))
  const points = rigPoints(rig)
  const c = (v: number): number => (v + 0.5) * scale
  // Dots stay readable at a small zoom without covering the picture.
  const big = Math.max(4, Math.min(7, scale * 2))
  const small = Math.max(2.5, Math.min(4, scale))
  return (
    <svg className="joint-overlay" width={rig.width * scale} height={rig.height * scale} aria-hidden="true">
      {points.map(({ id, from: source, point, end }) => {
        const from = source ? at.get(source) : null
        return from ? <line key={id} className={end ? "joint-end-link" : undefined} x1={c(from.x)} y1={c(from.y)} x2={c(point.x)} y2={c(point.y)} /> : null
      })}
      {[...points.filter(({ id }) => !moved.has(id) && id !== focus), ...points.filter(({ id }) => moved.has(id) && id !== focus),
        ...points.filter(({ id }) => id === focus)].map(({ id, point, end }) => {
        const on = moved.has(id) || id === focus
        const className = id === focus ? 'joint-focus' : on ? (side === 'before' ? 'joint-was' : 'joint-moved') : end ? 'joint-end' : 'joint'
        return <circle key={id} className={className} cx={c(point.x)} cy={c(point.y)} r={on ? big : small} />
      })}
    </svg>
  )
}
