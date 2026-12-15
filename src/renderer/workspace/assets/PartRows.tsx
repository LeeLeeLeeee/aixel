import type { EditorRig, EditorRigPart } from '../../../shared/editor'
import { WorkspaceTimeline } from '../timeline/WorkspaceTimeline'

/**
 * W81 F 자세 확인: the parts as the timeline's rows (front first, as they are stacked), one column for the one
 * picture. Picking a row picks the part to edit; the head moves the picked part in front or behind.
 */
export function PartRows({ rig, frameId, picked, onPick, onOrder }: {
  rig: EditorRig
  frameId: string
  picked: EditorRigPart | null
  onPick: (partId: string) => void
  onOrder: (part: EditorRigPart, delta: 1 | -1) => void
}): React.JSX.Element {
  const shown = rig.parts.filter((p) => p.frameOrder !== null)
  const parts = [...rig.parts].sort((a, b) => (b.frameOrder ?? -1) - (a.frameOrder ?? -1))
  const frontWhy = !picked ? '부위 고르기 먼저' : picked.frameOrder === null ? '이 컷에 없는 부위' : picked.frameOrder === shown.length - 1 ? '맨 앞 부위' : null
  const backWhy = !picked ? '부위 고르기 먼저' : picked.frameOrder === null ? '이 컷에 없는 부위' : picked.frameOrder === 0 ? '맨 뒤 부위' : null
  return (
    <WorkspaceTimeline
      axis={{ kind: 'columns', columns: [{ id: frameId, label: '그림 한 장' }], columnWidth: 1000 }}
      rows={parts.map((part) => ({ id: part.id, name: part.name, note: part.placed ? undefined : '이 컷에 없음' }))}
      selection={{ rowId: picked?.id ?? null, cutId: frameId }}
      head={<div className="wa-part-head">
        <span>부위 {rig.parts.length}</span>
        <button type="button" className="ws-btn" disabled={!!frontWhy} title={frontWhy ?? undefined} onClick={() => picked && onOrder(picked, 1)}>앞으로</button>
        <button type="button" className="ws-btn" disabled={!!backWhy} title={backWhy ?? undefined} onClick={() => picked && onOrder(picked, -1)}>뒤로</button>
      </div>}
      onCommand={(command) => {
        if (command.type === 'selectRow' || command.type === 'selectCell') onPick(command.rowId)
      }}
    />
  )
}

/** 「몸 틀 겹치기」: a line from each part's 붙는 점 to its parent's, drawn over the picture. */
export function BodyLines({ rig, width, height, zoom, flip }: { rig: EditorRig; width: number; height: number; zoom: number; flip: boolean }): React.JSX.Element {
  const byName = new Map(rig.parts.map((p) => [p.name, p]))
  const x = (v: number): number => (flip ? width - 1 - v : v) + 0.5
  return (
    <svg className="wa-body-lines" aria-label="몸 틀" width={width * zoom} height={height * zoom} viewBox={`0 0 ${width} ${height}`}>
      {rig.parts.map((part) => {
        const parent = part.parentName ? byName.get(part.parentName) : null
        return parent ? <line key={part.id} x1={x(parent.anchor.x)} y1={parent.anchor.y + 0.5} x2={x(part.anchor.x)} y2={part.anchor.y + 0.5} /> : null
      })}
      {rig.parts.map((part) => <circle key={`${part.id}-dot`} cx={x(part.anchor.x)} cy={part.anchor.y + 0.5} r={0.6} />)}
    </svg>
  )
}
