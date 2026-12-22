import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { WEAPON_POSES, WEAPON_POSE_ANGLES, WEAPON_POSE_LABELS, type KindFinish, type KindPanelView, type PoseCell, type WeaponPose } from '../../../shared/kinds'
import type { CellPoint } from '../../../shared/stages'
import { loadImage, pixels } from '../../common/images'
import { ValueNumber } from '../../effects/ValueFields'
import { clamp, DragHandle } from '../../scene/DragHandle'
import type { FinishEditing } from '../../stage/kinds/KindCard'
import { measurePose, tipZone, toPainted, type Painted } from './poseMeasure'
import { StageWorkspace, type StageWorkspaceProps } from './StageWorkspace'
import './finishDirect.css'

type Poses = Extract<KindFinish, { kind: 'poses' }>
type Which = 'grip' | 'tip'
const POINTS = [['grip', '잡는 점'], ['tip', '끝점']] as const
const pointText = (at: CellPoint | null): string => at ? `${at.x}, ${at.y}` : '없음'

/** 06 자세: the four cuts side by side, with each one's grip and far end to drag. */
export function PosesWorkspace({ finish, view, size, edit, ...frame }: Omit<StageWorkspaceProps, 'canvas' | 'timeline' | 'tools' | 'info'> & {
  finish: Poses
  view: KindPanelView
  size: { width: number; height: number }
  edit: FinishEditing | null
}): React.JSX.Element {
  const [selected, setSelected] = useState<{ pose: WeaponPose; which: Which } | null>(null)
  const why = edit ? edit.why : '작업본 없음'
  const move = (pose: WeaponPose, which: Which, at: CellPoint | null): void => {
    if (why || JSON.stringify(finish.poses[pose][which]) === JSON.stringify(at)) return
    edit?.onSave({ kind: 'poses', poses: { ...finish.poses, [pose]: { ...finish.poses[pose], [which]: at } } })
  }
  const point = selected && finish.poses[selected.pose][selected.which]
  const placed = WEAPON_POSES.reduce((count, pose) => count + (finish.poses[pose].grip ? 1 : 0) + (finish.poses[pose].tip ? 1 : 0), 0)
  return <StageWorkspace {...frame} showCanvasBackground right="wide"
    undo={edit ? { id: 'undo', label: '되돌리기', disabledWhy: edit.undoWhy, run: edit.onUndo } : undefined}
    info={`${size.width} × ${size.height}px · 점 ${placed}/${WEAPON_POSES.length * 2}`}
    properties={<section className="f3-kind-properties" aria-label="자세 속성">
      <h2>자세 속성</h2>
      {selected ? <fieldset key={`${selected.pose}.${selected.which}`} className="fd-fields" disabled={!!why}
        aria-label={`${WEAPON_POSE_LABELS[selected.pose]} ${selected.which === 'grip' ? '잡는 점' : '끝점'}`}>
        <p>{WEAPON_POSE_LABELS[selected.pose]}<br /><strong>{selected.which === 'grip' ? '잡는 점' : '끝점'}</strong></p>
        {point ? <>
          <ValueNumber label="x" value={point.x} min={0} max={size.width - 1} step={1} slider={false}
            onValue={(x) => move(selected.pose, selected.which, { ...point, x: Math.round(x) })} />
          <ValueNumber label="y" value={point.y} min={0} max={size.height - 1} step={1} slider={false}
            onValue={(y) => move(selected.pose, selected.which, { ...point, y: Math.round(y) })} />
          <button type="button" className="ws-btn" onClick={() => move(selected.pose, selected.which, null)}>점 빼기</button>
        </> : <p>점을 그림 위로 끌어 놓으세요.</p>}
      </fieldset> : <dl className="f3-properties-values">
        <div><dt>그림판 크기</dt><dd>{size.width}×{size.height}px</dd></div>
        <div><dt>찍은 점</dt><dd>{placed}/{WEAPON_POSES.length * 2}</dd></div>
        {view.iconLength ? <div><dt>아이콘 길이</dt><dd>{view.iconLength.toFixed(1)}px</dd></div> : null}
      </dl>}
    </section>}
    canvas={<div className="fd-poses" onPointerDown={(event) => { if (event.target === event.currentTarget) setSelected(null) }}>
      {WEAPON_POSES.map((pose) => {
        const cell = finish.poses[pose]
        return <PoseCut key={pose} pose={pose} cell={cell} size={size} src={view.poseCuts?.find(({ id }) => id === cell.frameId)?.preview ?? null}
          iconLength={view.iconLength ?? null} selected={selected?.pose === pose ? selected.which : null} why={why}
          onSelect={(which) => setSelected({ pose, which })} onMove={(which, at) => move(pose, which, at)} />
      })}
    </div>} />
}

function usePainted(src: string | null): Painted {
  const [image, setImage] = useState<{ src: string; data: ImageData } | null>(null)
  useEffect(() => {
    if (!src) return
    let live = true
    void loadImage(src).then((loaded) => { if (live) setImage({ src, data: pixels(loaded) }) }, () => undefined)
    return () => { live = false }
  }, [src])
  const data = image?.src === src ? image.data : null
  return ({ x, y }) => !data || (x >= 0 && y >= 0 && x < data.width && y < data.height && data.data[(y * data.width + x) * 4 + 3] === 255)
}

function PoseCut({ pose, cell, size: { width, height }, src, iconLength, selected, why, onSelect, onMove }: {
  pose: WeaponPose
  cell: PoseCell
  size: { width: number; height: number }
  src: string | null
  iconLength: number | null
  selected: Which | null
  why: string | null
  onSelect: (which: Which) => void
  onMove: (which: Which, at: CellPoint) => void
}): React.JSX.Element {
  const picture = useRef<HTMLDivElement>(null)
  const alt = useRef(false)
  const painted = usePainted(src)
  // A dropped point stays where it was dropped until the save answers, so it never jumps back in between.
  const [drag, setDrag] = useState<{ base: PoseCell; which: Which; at: CellPoint | null } | null>(null)
  useEffect(() => { if (!why) setDrag(null) }, [why])
  const shown = drag?.base === cell ? { ...cell, [drag.which]: drag.at } : cell
  const angle = WEAPON_POSE_ANGLES[pose]
  const measured = measurePose(shown, angle, iconLength, painted)
  const name = WEAPON_POSE_LABELS[pose]
  const inside = (x: number, y: number): CellPoint => ({ x: clamp(x, 0, width - 1), y: clamp(y, 0, height - 1) })
  const snap = (at: CellPoint): CellPoint => alt.current ? at : toPainted(at, painted)
  const track = (event: PointerEvent): void => { alt.current = event.altKey }
  const start = (which: Which) => (element: HTMLButtonElement) => {
    if (why) return null
    const bounds = picture.current?.getBoundingClientRect()
    if (!bounds?.width) return null
    const scale = width / bounds.width
    const from = cell[which]
    const handle = element.getBoundingClientRect()
    const base = from ?? { x: (handle.left + handle.width / 2 - bounds.left) * scale - 0.5, y: (handle.top + handle.height / 2 - bounds.top) * scale - 0.5 }
    return (dx: number, dy: number, commit: boolean, keyboard: boolean): void => {
      let at: CellPoint | null
      if (keyboard) at = from ? inside(from.x + dx, from.y + dy) : { x: Math.floor(width / 2), y: Math.floor(height / 2) }
      else {
        const x = Math.round(base.x + dx * scale), y = Math.round(base.y + dy * scale)
        const outside = x < -1 || y < -1 || x > width || y > height
        at = !from && outside ? null : !dx && !dy ? from : snap(inside(x, y))
      }
      if (commit && (!at || (at.x === from?.x && at.y === from.y))) return setDrag(null)
      setDrag({ base: cell, which, at })
      if (commit && at) onMove(which, at)
    }
  }
  const zone = selected && shown.grip && iconLength ? tipZone(shown.grip, angle, iconLength) : null
  return <figure className="fd-pose" aria-label={name} onPointerDownCapture={track} onPointerMoveCapture={track} onPointerUpCapture={track}>
    <figcaption>{name}</figcaption>
    <div ref={picture} className="f3-picture fd-pose-picture" style={{ '--f3-w': width, '--f3-h': height } as CSSProperties}>
      {src ? <img src={src} alt={`${name} 자세`} draggable={false} style={selected && !why ? { cursor: 'crosshair' } : undefined}
        onClick={(event) => {
          if (!selected || why) return
          const bounds = event.currentTarget.getBoundingClientRect()
          onMove(selected, snap(inside(Math.floor((event.clientX - bounds.left) * width / bounds.width), Math.floor((event.clientY - bounds.top) * height / bounds.height))))
        }} /> : null}
      <svg className="fd-pose-lines" viewBox={`0 0 ${width} ${height}`} aria-hidden="true" data-bad={measured.problem ? '' : undefined}>
        {zone ? <path className="fd-zone" d={zone} /> : null}
        {shown.grip && shown.tip ? <line x1={shown.grip.x + 0.5} y1={shown.grip.y + 0.5} x2={shown.tip.x + 0.5} y2={shown.tip.y + 0.5} /> : null}
      </svg>
      {POINTS.map(([which, label], index) => {
        const at = shown[which]
        const other = shown[which === 'grip' ? 'tip' : 'grip']
        const above = !!at && (other ? at.y < other.y || (at.y === other.y && which === 'tip') : at.y > height / 2)
        return <DragHandle key={which} className={`f3-handle fd-point fd-${which}`} data-off={!at || undefined} data-on={selected === which || undefined} data-above={above || undefined}
          aria-label={`${name} · ${label} 끌기`} title={`${label} ${pointText(at)}`} aria-disabled={!!why}
          style={at ? { left: `${100 * (at.x + 0.5) / width}%`, top: `${100 * (at.y + 0.5) / height}%` } : { left: `${index ? 75 : 25}%`, top: 'calc(100% + 100px)' }}
          onFocus={() => onSelect(which)} start={start(which)} cancel={() => setDrag(null)}><span className="fd-tag">{label}</span></DragHandle>
      })}
      <p className="fd-pose-state" data-bad={measured.problem ? '' : undefined}>
        <strong>{measured.problem ?? '맞음'}</strong><span>{measured.angle}</span><span>{measured.length}</span>
      </p>
    </div>
  </figure>
}
