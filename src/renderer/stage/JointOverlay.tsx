import type { RunRigSnapshot } from '../../shared/runs'

/** Bone ids whose joint the run placed somewhere else (or newly): every bone when there were none before. */
export function movedJoints(before: RunRigSnapshot | null, after: RunRigSnapshot): Set<string> {
  const old = new Map((before?.bones ?? []).map((bone) => [bone.id, bone.pivot]))
  return new Set(after.bones.filter(({ id, pivot }) => {
    const was = old.get(id)
    return !was || was.x !== pivot.x || was.y !== pivot.y
  }).map(({ id }) => id))
}

/**
 * U2 (4): a 관절 run's joints drawn over its comparison picture. `after`: every joint with its bones, the moved
 * ones as big orange dots. `before`: the same bones as they were, the moved joints' old places as hollow orange dots.
 */
export function JointOverlay({ rig, moved, side, scale }: { rig: RunRigSnapshot; moved: Set<string>; side: 'before' | 'after'; scale: number }): React.JSX.Element {
  const at = new Map(rig.bones.map((bone) => [bone.id, bone.pivot]))
  const c = (v: number): number => (v + 0.5) * scale
  // Dots stay readable at a small zoom without covering the picture.
  const big = Math.max(4, Math.min(7, scale * 2))
  const small = Math.max(2.5, Math.min(4, scale))
  return (
    <svg className="joint-overlay" width={rig.width * scale} height={rig.height * scale} aria-hidden="true">
      {rig.bones.map(({ id, parent, pivot }) => {
        const from = parent ? at.get(parent) : null
        return from ? <line key={`b-${id}`} x1={c(from.x)} y1={c(from.y)} x2={c(pivot.x)} y2={c(pivot.y)} /> : null
      })}
      {rig.bones.map(({ id, pivot }) => {
        const on = moved.has(id)
        if (side === 'before' && on) return <circle key={id} className="joint-was" cx={c(pivot.x)} cy={c(pivot.y)} r={big} />
        return <circle key={id} className={side === 'after' && on ? 'joint-moved' : 'joint'} cx={c(pivot.x)} cy={c(pivot.y)} r={side === 'after' && on ? big : small} />
      })}
    </svg>
  )
}
