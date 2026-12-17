import { useEffect, useRef, useState } from 'react'
import type { GuideShape } from '../../../shared/partGuides'
import { dragGuide, newGuideShape } from '../../editor/useRigTools'
import { guideHandles, guidePath, type GuideHandle } from '../../editor/RigHandles'
import type { EditorRig, EditorRigJoint, EditorRigPart } from '../../../shared/editor'
import { Icon, IconButton } from '../../common/IconButton'
import './partRows.css'

export function bodyGroup(id: string): string {
  if (/^(head|ear|muzzle)(_|$)/.test(id)) return '머리'
  const side = id.split('_').find((word) => ['r', 'l', 'near', 'far'].includes(word))
  const prefix = side === 'r' ? '오른' : side === 'l' ? '왼' : side === 'near' ? '가까운 ' : side === 'far' ? '먼 ' : ''
  if (/^(arm|hand|shoulder|wrist|f[12]|wing|fl)(_|$)/.test(id)) return prefix + (id.startsWith('fl') ? '앞다리' : '팔')
  if (/^(leg\d*|foot|hip\d*|ankle|hl)(_|$)/.test(id)) return prefix + (id.startsWith('hl') ? '뒷다리' : '다리')
  return '몸통'
}

const colors = ['#ffac19', '#61a8ff', '#ff77ae', '#36dea5', '#22d5f3', '#b497ff']

interface PickItem {
  id: string
  group: string
  name: string
  kind?: string
  visible?: boolean
  pick: () => void
  toggle?: () => void
}

function PickRows({ title, items, picked, fencing, onHover, onFocus, children }: {
  fencing?: boolean
  onHover?: (id: string | null) => void
  onFocus?: (id: string | null) => void
  title: string
  items: PickItem[]
  picked: string | null
  children: React.ReactNode
}): React.JSX.Element {
  const [expanded, setExpanded] = useState<string | null>()
  useEffect(() => setExpanded(undefined), [picked, fencing])
  const groups = new Map<string, PickItem[]>()
  for (const item of items) {
    const rows = groups.get(item.group) ?? []
    rows.push(item)
    groups.set(item.group, rows)
  }
  const current = items.find((item) => item.id === picked) ?? items[0]
  return <div className="wa-picks" aria-label={title}>
    <strong>{title} {items.length}</strong>
    {[...groups].map(([name, rows], i) => {
      const open = (expanded === undefined ? current?.group : expanded) === name
      const page = open && current?.group === name ? Math.floor(rows.indexOf(current) / 6) : 0
      return <div key={name}>
        <button type="button" className="wa-pick-group" aria-expanded={open} onClick={() => {
          onHover?.(null)
          onFocus?.(null)
          if (open) return setExpanded(null)
          if (fencing || current?.group === name) return setExpanded(name)
          setExpanded(undefined)
          rows[0].pick()
        }}>
          <Icon name={open ? 'down' : 'chev_r'} size={16} /><i style={{ background: colors[i % colors.length] }} />
          <b>{name}</b><span>{rows.length}</span>
        </button>
        {open && rows.slice(page * 6, page * 6 + 6).map((item) => (
          <div className="wa-pick-row" key={item.id} data-picked={picked === item.id}
            onMouseEnter={onHover ? () => onHover(item.id) : undefined} onMouseLeave={onHover ? () => onHover(null) : undefined}
            onFocus={onFocus ? () => onFocus(item.id) : undefined}
            onBlur={onFocus ? (event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) onFocus(null)
            } : undefined}>
            {item.toggle ? <IconButton icon={item.visible ? 'eye' : 'eye_off'} label={item.name + (item.visible ? ' · 보임' : ' · 숨김')}
              onClick={item.toggle} tip="above" /> : null}
            <button type="button" aria-pressed={picked === item.id} data-kind={item.kind} title={item.name} onClick={item.pick}>
              <b>{item.name}</b><span>{picked === item.id ? '고름' : ''}</span>
            </button>
          </div>
        ))}
        {open && rows.length > 6 ? <div className="wa-pick-pages">
          <IconButton icon="chev_l" tip="above" label="이전 목록" disabledWhy={!page ? '첫 목록' : null} onClick={() => rows[page * 6 - 6].pick()} />
          {page + 1} / {Math.ceil(rows.length / 6)}
          <IconButton icon="chev_r" tip="above" label="다음 목록" disabledWhy={!rows[page * 6 + 6] ? '마지막 목록' : null} onClick={() => rows[page * 6 + 6].pick()} />
        </div> : null}
      </div>
    })}
    <footer>{children}</footer>
  </div>
}

export function JointRows({ rig, picked, onPick }: {
  rig: EditorRig
  picked: EditorRigJoint | null
  onPick: (joint: EditorRigJoint) => void
}): React.JSX.Element {
  const id = (j: EditorRigJoint): string => j.kind + ':' + j.name
  return <PickRows title="관절" picked={picked && id(picked)} items={rig.joints.map((j) => ({
    id: id(j), group: bodyGroup(j.name), name: j.label, kind: j.kind, pick: () => onPick(j)
  }))}>
    {picked ? <><strong>{picked.label} · 픽셀 {picked.x}, {picked.y}</strong>
      <div>{picked.kind === 'pivot' ? '도는 점' : '끝 점'}</div></> : '그림에서 관절 고르기'}
  </PickRows>
}

export function PartRows({ rig, owners, picked, hidden, onPick, onOrder, onVisible, onHover, onFocus, fencing }: {
  rig: EditorRig
  owners: EditorRig['owners']
  picked: EditorRigPart | null
  hidden: ReadonlySet<string>
  onPick: (partId: string) => void
  onHover?: (id: string | null) => void
  onFocus?: (id: string | null) => void
  onOrder: (part: EditorRigPart, delta: 1 | -1) => void
  onVisible: (partId: string, visible: boolean) => void
  fencing: boolean
}): React.JSX.Element {
  const placed = rig.parts.filter((p) => p.frameOrder !== null)
  const visible = picked ? owners.filter((id) => id === picked.id).length : 0
  const covered = picked ? picked.cells.filter(Boolean).length - visible : 0
  const why = !picked ? '부위 고르기 먼저' : picked.frameOrder === null ? '이 컷에 없는 부위' : null
  return <PickRows title="부위" fencing={fencing} onHover={onHover} onFocus={onFocus} picked={picked?.id ?? null} items={rig.parts.map((p) => ({
    id: p.id, group: bodyGroup(p.id), name: p.name, pick: () => onPick(p.id),
    visible: !hidden.has(p.id), toggle: () => onVisible(p.id, hidden.has(p.id))
  }))}>
    <strong>{fencing ? '자를 부위' : '고른 부위'} · {picked?.name}</strong>
    <div>{why ?? ('보이는 픽셀 ' + visible + ' · 가려진 픽셀 ' + covered)}</div>
    {fencing ? '다른 부위 · 관절 · 손수정 그대로' : <div>
      <IconButton icon="up" label="앞으로" tip="above" disabledWhy={why ?? (picked?.frameOrder === placed.length - 1 ? '맨 앞 부위' : null)} onClick={() => picked && onOrder(picked, 1)} />
      <IconButton icon="down" label="뒤로" tip="above" disabledWhy={why ?? (picked?.frameOrder === 0 ? '맨 뒤 부위' : null)} onClick={() => picked && onOrder(picked, -1)} />
    </div>}
  </PickRows>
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


type Cell = { x: number; y: number }

export function usePartFence(partId: string | undefined, zoom: number, width: number, flip: boolean) {
  const [kind, setKind] = useState<GuideShape['kind'] | null>(null)
  const [shapes, setShapes] = useState<GuideShape[]>([])
  const [includeHidden, setHidden] = useState(false)
  const [preview, setPreview] = useState<GuideShape | null>(null)
  const drag = useRef<{ start: Cell; shape: GuideShape; handle?: GuideHandle } | null>(null)
  const cancel = (): void => {
    drag.current = null
    setPreview(null)
  }
  const clear = (): void => {
    cancel()
    setKind(null)
    setShapes([])
    setHidden(false)
  }
  useEffect(clear, [partId])
  useEffect(cancel, [zoom, flip, kind])
  const last = shapes.at(-1)
  const onCell = (event: 'down' | 'move' | 'up', raw: Cell): void => {
    if (!kind) return
    const x = raw.x / zoom - .5
    const pointer = { x: flip ? width - 1 - x : x, y: raw.y / zoom - .5 }
    const start = { x: Math.round(pointer.x * 2) / 2, y: Math.round(pointer.y * 2) / 2 }
    if (event === 'down') {
      const handle = last && guideHandles(last).map(({ id, point }) => ({ id, d: Math.hypot(point.x - pointer.x, point.y - pointer.y) * zoom }))
        .filter(({ d }) => d <= 7).sort((a, b) => a.d - b.d)[0]?.id
      const shape = handle && last ? last : newGuideShape(kind, start, start)
      drag.current = { start, shape, handle }
      return setPreview(shape)
    }
    const active = drag.current
    if (!active) return
    const delta = { x: start.x - active.start.x, y: start.y - active.start.y }
    if (active.handle && !delta.x && !delta.y) {
      if (event === 'up') return cancel()
      return setPreview(active.shape)
    }
    const next = active.handle ? dragGuide(active.shape, active.handle, start, delta) : newGuideShape(kind, active.start, start)
    if (event === 'move') return setPreview(next)
    cancel()
    setShapes([...shapes.slice(0, active.handle ? -1 : shapes.length), next])
  }
  const drawn = preview ? [...shapes.slice(0, drag.current?.handle ? -1 : shapes.length), preview] : shapes
  return { kind, setKind, shapes, includeHidden, setHidden, clear, cancel, onCell, drawn,
    remove: () => setShapes(shapes.slice(0, -1)) }
}

export function FenceOverlay({ shapes, width, height, zoom, flip }: {
  shapes: GuideShape[]; width: number; height: number; zoom: number; flip: boolean
}): React.JSX.Element {
  const last = shapes.at(-1)
  return <svg className="ed-guide-overlay" aria-label="부위 울타리" width={width * zoom} height={height * zoom} viewBox={`-.5 -.5 ${width} ${height}`}>
    <g transform={flip ? `translate(${width - 1} 0) scale(-1 1)` : undefined}>
      {shapes.map((shape, index) => <g key={index} className="ed-guide-line ed-guide-line-selected">
        <path d={guidePath(shape)} vectorEffect="non-scaling-stroke" />
        <path d={guidePath(shape)} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
      </g>)}
      {last && guideHandles(last).map(({ id, point }) => <circle key={id} className="ed-guide-handle"
        cx={point.x} cy={point.y} r={4 / zoom} vectorEffect="non-scaling-stroke" />)}
    </g>
  </svg>
}
