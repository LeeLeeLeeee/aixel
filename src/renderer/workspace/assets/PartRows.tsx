import type { EditorRig, EditorRigJoint, EditorRigPart } from '../../../shared/editor'
import { WorkspaceTimeline } from '../timeline/WorkspaceTimeline'

/**
 * W81 F 자세 확인: the parts as the timeline's rows (front first, as they are stacked), one column for the one
 * picture. Picking a row picks the part to edit; the head moves the picked part in front or behind.
 */
export function PartRows({ rig, frameId, picked, hidden, onPick, onOrder, onVisible }: {
  rig: EditorRig
  frameId: string
  picked: EditorRigPart | null
  /** W81 F2b: parts hidden from view (보기만). */
  hidden: ReadonlySet<string>
  onPick: (partId: string) => void
  onOrder: (part: EditorRigPart, delta: 1 | -1) => void
  onVisible: (partId: string, visible: boolean) => void
}): React.JSX.Element {
  const shown = rig.parts.filter((p) => p.frameOrder !== null)
  const parts = [...rig.parts].sort((a, b) => (b.frameOrder ?? -1) - (a.frameOrder ?? -1))
  const frontWhy = !picked ? '부위 고르기 먼저' : picked.frameOrder === null ? '이 컷에 없는 부위' : picked.frameOrder === shown.length - 1 ? '맨 앞 부위' : null
  const backWhy = !picked ? '부위 고르기 먼저' : picked.frameOrder === null ? '이 컷에 없는 부위' : picked.frameOrder === 0 ? '맨 뒤 부위' : null
  return (
    <WorkspaceTimeline
      axis={{ kind: 'columns', columns: [{ id: frameId, label: '그림 한 장' }], columnWidth: 1000 }}
      rows={parts.map((part) => ({ id: part.id, name: part.name, visible: !hidden.has(part.id), note: part.placed ? undefined : '이 컷에 없음' }))}
      selection={{ rowId: picked?.id ?? null, cutId: frameId }}
      head={<div className="wa-part-head">
        <span>부위 {rig.parts.length}</span>
        <button type="button" className="ws-btn" disabled={!!frontWhy} title={frontWhy ?? undefined} onClick={() => picked && onOrder(picked, 1)}>앞으로</button>
        <button type="button" className="ws-btn" disabled={!!backWhy} title={backWhy ?? undefined} onClick={() => picked && onOrder(picked, -1)}>뒤로</button>
      </div>}
      onCommand={(command) => {
        if (command.type === 'selectRow' || command.type === 'selectCell') onPick(command.rowId)
        if (command.type === 'setRowVisible') onVisible(command.rowId, command.visible)
      }}
    />
  )
}

/** The front-most shown part at each cell (null: none), the hidden parts left out. */
function shownOwners(rig: EditorRig, hidden: ReadonlySet<string>): (EditorRigPart | null)[] {
  const front = rig.parts.filter((p) => p.frameOrder !== null && !hidden.has(p.id)).sort((a, b) => (b.frameOrder ?? 0) - (a.frameOrder ?? 0))
  return rig.owners.map((_, i) => front.find((part) => part.cells[i]) ?? null)
}

/** The rig picture without the hidden parts: each cell from the front-most shown part that has it. */
export function partsPicture(rig: EditorRig, hidden: ReadonlySet<string>): (string | null)[] {
  return shownOwners(rig, hidden).map((part, i) => part?.cells[i] ?? null)
}

/** 리뷰 5: the rig as the view shows it with parts hidden (its parts and owners), for the part range, outlines and picking. */
export function withoutParts(rig: EditorRig, hidden: ReadonlySet<string>): EditorRig {
  return { ...rig, parts: rig.parts.filter((p) => !hidden.has(p.id)), owners: shownOwners(rig, hidden).map((part) => part?.id ?? null) }
}

const JOINT_KINDS: Record<EditorRigJoint['kind'], string> = { pivot: '도는 점', end: '끝 점', tip: '끝 점' }
/** W81 F2b 관절: the joints as the timeline's rows (in skeleton order); picking one brings its point forward. */
export function JointRows({ rig, frameId, picked, onPick }: {
  rig: EditorRig
  frameId: string
  picked: string | null
  onPick: (joint: EditorRigJoint) => void
}): React.JSX.Element {
  const id = (j: EditorRigJoint): string => `${j.kind}:${j.name}`
  return (
    <WorkspaceTimeline
      axis={{ kind: 'columns', columns: [{ id: frameId, label: '모형' }], columnWidth: 1000 }}
      rows={rig.joints.map((j) => ({ id: id(j), name: j.label, note: JOINT_KINDS[j.kind] }))}
      selection={{ rowId: picked, cutId: frameId }}
      head={<div className="wa-part-head"><span>관절 {rig.joints.length}</span></div>}
      onCommand={(command) => {
        if (command.type !== 'selectRow' && command.type !== 'selectCell') return
        const joint = rig.joints.find((j) => id(j) === command.rowId)
        if (joint) onPick(joint)
      }}
    />
  )
}

/**
 * 「몸 틀 겹치기」: a line from each part's 붙는 점 to its parent's, drawn over the picture. On a motion cut (`posed`,
 * 리뷰 9) every bone of the cut's pose: a line from each bone's turned point to its parent bone's.
 */
export function BodyLines({ rig, width, height, zoom, flip, posed = false }: { rig: EditorRig; width: number; height: number; zoom: number; flip: boolean; posed?: boolean }): React.JSX.Element {
  const x = (v: number): number => (flip ? width - 1 - v : v) + 0.5
  const points: { id: string; at: { x: number; y: number }; from: { x: number; y: number } | null }[] = []
  if (posed) {
    const bones = rig.parts.flatMap((p) => p.turnBones)
    const byId = new Map(bones.map((b) => [b.id, b.pivot]))
    for (const bone of bones) points.push({ id: bone.id, at: bone.pivot, from: bone.parent ? byId.get(bone.parent) ?? null : null })
  } else {
    const byName = new Map(rig.parts.map((p) => [p.name, p.anchor]))
    for (const part of rig.parts) points.push({ id: part.id, at: part.anchor, from: part.parentName ? byName.get(part.parentName) ?? null : null })
  }
  return (
    <svg className="wa-body-lines" aria-label="몸 틀" width={width * zoom} height={height * zoom} viewBox={`0 0 ${width} ${height}`}>
      {points.map(({ id, at, from }) => from ? <line key={id} x1={x(from.x)} y1={from.y + 0.5} x2={x(at.x)} y2={at.y + 0.5} /> : null)}
      {points.map(({ id, at }) => <circle key={`${id}-dot`} cx={x(at.x)} cy={at.y + 0.5} r={0.6} />)}
    </svg>
  )
}

