import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { WEAPON_POSES, WEAPON_POSE_ANGLES, WEAPON_POSE_LABELS, type KindFinish, type KindPanelView, type PoseCell, type WeaponPose } from '../../../shared/kinds'
import type { CellPoint } from '../../../shared/stages'
import { loadImage, pixels } from '../../common/images'
import { HandleTags, type HandleTag } from '../effects/HandleTags'
import { clamp, DragHandle } from '../../scene/DragHandle'
import type { FinishEditing } from '../../stage/kinds/KindCard'
import { defaultPoseCut, measurePose, poseDepth, tipZone, toPainted, type Painted } from './poseMeasure'
import { StageWorkspace, type StageWorkspaceProps } from './StageWorkspace'
import { HeldItem, HolderStage, useHolderView } from './HeldItem'
import { useFinishQueue } from './useFinishQueue'
import './finishDirect.css'

type Poses = Extract<KindFinish, { kind: 'poses' }>
type Which = 'grip' | 'tip'
const POINTS = [['grip', '잡는 점'], ['tip', '끝점']] as const
const pointText = (at: CellPoint | null): string => at ? `${at.x}, ${at.y}` : '없음'

/** 06 자세: the four cuts side by side, with each one's grip and far end to drag. */
export function PosesWorkspace({ finish: saved, view, size, edit, ...frame }: Omit<StageWorkspaceProps, 'canvas' | 'timeline' | 'tools' | 'info'> & {
  finish: Poses
  view: KindPanelView
  size: { width: number; height: number }
  edit: FinishEditing | null
}): React.JSX.Element {
  const [show, setShow] = useState(false)
  const { holder } = view
  const { choices, scene, cuts, loading } = useHolderView(frame.root ?? '', holder, show, true)
  const hold = view.poseHold
  const [indices, setIndices] = useState<Partial<Record<WeaponPose, number>>>({})
  const [selected, setSelected] = useState<{ pose: WeaponPose; which: Which } | null>(null)
  const { value: finish, locked, undoWhy, change, undo } = useFinishQueue(saved, edit?.writes ?? null)
  const move = (pose: WeaponPose, which: Which, at: CellPoint | null, byKey = false): void =>
    change({ kind: 'poses', poses: { ...finish.poses, [pose]: { ...finish.poses[pose], [which]: at } } }, byKey)
  const [drag, setDrag] = useState<{ key: string; at: CellPoint | null } | null>(null)
  const tags = WEAPON_POSES.flatMap((pose) => POINTS.flatMap(([which, label]): HandleTag[] => {
    const key = `${pose}.${which}`
    const at = drag?.key === key ? drag.at : finish.poses[pose][which]
    return at ? [{ key, label: `${WEAPON_POSE_LABELS[pose]} ${label}`, bare: true, numbers: [
      { name: 'X', value: at.x, min: 0, max: size.width - 1, save: (x) => move(pose, which, { ...at, x: Math.round(x) }) },
      { name: 'Y', value: at.y, min: 0, max: size.height - 1, save: (y) => move(pose, which, { ...at, y: Math.round(y) }) }
    ] }] : []
  }))
  const point = selected && finish.poses[selected.pose][selected.which]
  const placed = WEAPON_POSES.reduce((count, pose) => count + (finish.poses[pose].grip ? 1 : 0) + (finish.poses[pose].tip ? 1 : 0), 0)
  return <StageWorkspace {...frame} showCanvasBackground right="wide"
    undo={edit ? { id: 'undo', label: '되돌리기', disabledWhy: undoWhy, run: undo } : undefined}
    info={`${size.width} × ${size.height}px · 점 ${placed}/${WEAPON_POSES.length * 2}`}
    properties={<section className="f3-kind-properties" aria-label="자세 속성">
      <h2>자세 속성</h2>
      {holder && <button type="button" className="ws-btn" aria-pressed={show} onClick={() => setShow(!show)}>{show ? '잡는 점과 끝점' : '손에 쥔 참고'}</button>}
      {show ? <div className="f3-picture-tabs fd-motion">{choices}</div> : selected ? <fieldset key={`${selected.pose}.${selected.which}`} className="fd-fields" disabled={locked}
        aria-label={`${WEAPON_POSE_LABELS[selected.pose]} ${selected.which === 'grip' ? '잡는 점' : '끝점'}`}>
        <p>{WEAPON_POSE_LABELS[selected.pose]}<br /><strong>{selected.which === 'grip' ? '잡는 점' : '끝점'}</strong></p>
        {point ? <button type="button" className="ws-btn" onClick={() => move(selected.pose, selected.which, null)}>점 빼기</button> : <p>점을 그림 위로 끌어 놓으세요.</p>}
      </fieldset> : <dl className="f3-properties-values">
        <div><dt>그림판 크기</dt><dd>{size.width}×{size.height}px</dd></div>
        <div><dt>찍은 점</dt><dd>{placed}/{WEAPON_POSES.length * 2}</dd></div>
        {view.iconLength ? <div><dt>아이콘 길이</dt><dd>{view.iconLength.toFixed(1)}px</dd></div> : null}
      </dl>}
    </section>}
    canvas={show ? <div className="fd-held-poses">
      {WEAPON_POSES.map(pose => {
        const { frameId, grip } = finish.poses[pose]
        const cut = view.poseCuts?.find(cut => cut.id === frameId)
        const src = cut?.preview
        const matches = cuts.flatMap(picture => {
          const hand = hold?.hand ? picture.hands?.[hold.hand] ?? (picture.sideUnknown ? picture.hand : undefined) : picture.hand
          if (hand?.pose !== pose) return []
          const depth = grip && cut?.bottom ? poseDepth(hand.at.y, grip.y, cut.bottom, picture.foot) : 0
          return [{ picture, hand, depth, motion: picture.motion }]
        })
        const index = indices[pose] ?? defaultPoseCut(matches)
        const { picture, hand, depth } = matches[index] ?? matches[0] ?? {}
        return <div key={pose} className="f3-center">
          {!!matches.length && <select className="ws-btn" aria-label={`${WEAPON_POSE_LABELS[pose]} 동작 컷`} value={index}
            onChange={event => setIndices({ ...indices, [pose]: Number(event.target.value) })}>
            {matches.map(({ picture: cut }, i) => <option key={i} value={i}>{cut.motion} {cut.cut}컷</option>)}
          </select>}
          {picture && hand && src && grip ? <HolderStage picture={picture} scene={scene} name={holder?.name}>
            <HeldItem src={src} {...size} grip={grip} hand={hand.at} layer={hold?.layer ?? hand.layer}
              picture={picture} disabled side={null} onHand={() => {}} />
          </HolderStage> : <span>{loading ? '동작을 읽는 중' : grip ? '이 자세의 동작 없음' : '잡는 점 없음'}</span>}
          <strong>{WEAPON_POSE_LABELS[pose]}</strong>
          {!!depth && <span className="fd-depth-note">땅에 {depth}칸 묻힘</span>}
        </div>
      })}
    </div> : <div className="fd-poses" onPointerDown={(event) => { if (event.target === event.currentTarget) setSelected(null) }}>
      {WEAPON_POSES.map((pose) => {
        const cell = finish.poses[pose]
        return <PoseCut key={pose} pose={pose} cell={cell} size={size} src={view.poseCuts?.find(({ id }) => id === cell.frameId)?.preview ?? null}
          iconLength={view.iconLength ?? null} selected={selected?.pose === pose ? selected.which : null} locked={locked}
          onSelect={(which) => setSelected({ pose, which })} onMove={(which, at, byKey) => move(pose, which, at, byKey)}
          onDrag={(which, at) => setDrag(which ? { key: `${pose}.${which}`, at } : null)} />
      })}
      <HandleTags of="poses" tags={tags} held={drag?.key} disabled={locked} />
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

function PoseCut({ pose, cell, size: { width, height }, src, iconLength, selected, locked, onSelect, onMove, onDrag }: {
  pose: WeaponPose
  cell: PoseCell
  size: { width: number; height: number }
  src: string | null
  iconLength: number | null
  selected: Which | null
  locked: boolean
  onSelect: (which: Which) => void
  onMove: (which: Which, at: CellPoint, byKey?: boolean) => void
  onDrag: (which: Which | null, at: CellPoint | null) => void
}): React.JSX.Element {
  const picture = useRef<HTMLDivElement>(null)
  const alt = useRef(false)
  const painted = usePainted(src)
  const [drag, put] = useState<{ base: PoseCell; which: Which; at: CellPoint | null } | null>(null)
  const setDrag = (next: typeof drag): void => { put(next); onDrag(next?.which ?? null, next?.at ?? null) }
  const shown = drag?.base === cell ? { ...cell, [drag.which]: drag.at } : cell
  const angle = WEAPON_POSE_ANGLES[pose]
  const measured = measurePose(shown, angle, iconLength, painted)
  const name = WEAPON_POSE_LABELS[pose]
  const inside = (x: number, y: number): CellPoint => ({ x: clamp(x, 0, width - 1), y: clamp(y, 0, height - 1) })
  const snap = (at: CellPoint): CellPoint => alt.current ? at : toPainted(at, painted)
  const track = (event: PointerEvent): void => { alt.current = event.altKey }
  const start = (which: Which) => (element: HTMLButtonElement) => {
    if (locked) return null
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
      if (!commit) return setDrag({ base: cell, which, at })
      setDrag(null)
      if (at) onMove(which, at, keyboard)
    }
  }
  const zone = selected && shown.grip && iconLength ? tipZone(shown.grip, angle, iconLength) : null
  return <figure className="fd-pose" aria-label={name} onPointerDownCapture={track} onPointerMoveCapture={track} onPointerUpCapture={track}>
    <figcaption>{name}</figcaption>
    <div ref={picture} data-picture className="f3-picture fd-pose-picture" style={{ '--f3-w': width, '--f3-h': height } as CSSProperties}>
      {src ? <img src={src} alt={`${name} 자세`} draggable={false} style={selected && !locked ? { cursor: 'crosshair' } : undefined}
        onClick={(event) => {
          if (!selected || locked) return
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
        return <DragHandle key={which} data-handle={`${pose}.${which}`} className={`f3-handle fd-point fd-${which}`} data-off={!at || undefined} data-on={selected === which || undefined} data-above={above || undefined}
          aria-label={`${name} · ${label} 끌기`} title={`${label} ${pointText(at)}`} aria-disabled={locked}
          style={at ? { left: `${100 * (at.x + 0.5) / width}%`, top: `${100 * (at.y + 0.5) / height}%` } : { left: `${index ? 75 : 25}%`, top: 'calc(100% + 100px)' }}
          onFocus={() => onSelect(which)} start={start(which)} cancel={() => setDrag(null)}><span data-avoid className="fd-tag">{label}</span></DragHandle>
      })}
      <p data-avoid className="fd-pose-state" data-bad={measured.problem ? '' : undefined}>
        <strong>{measured.problem ?? '맞음'}</strong><span>{measured.angle}</span><span>{measured.length}</span>
      </p>
    </div>
  </figure>
}
