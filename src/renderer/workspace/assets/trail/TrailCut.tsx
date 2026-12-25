import { useMemo, useRef, useState } from 'react'
import { fitZoom } from '../../../common/pictureZoom'
import { TRAIL_PARTS, trailWords, type TrailBox, type TrailKind, type TrailPartId, type TrailRigView, type TrailSourceView, type TrailTurns, type TrailView } from '../../../../shared/trail'
import { arrowMove, followPointer, useSize } from './trailDrag'
import { draggedBox, firstBoxes } from './trailGeometry'
import type { TrailAct } from './TrailStep'

const CORNERS = [[-1, -1, '왼쪽 위'], [1, -1, '오른쪽 위'], [-1, 1, '왼쪽 아래'], [1, 1, '오른쪽 아래']] as const
type Boxes = Partial<Record<TrailPartId, TrailBox>>

export interface TrailCutWork {
  kind: TrailKind
  source: TrailSourceView | undefined
  turns: TrailTurns
  /** W221: the parts of 06 or 08 are shown to pick from instead of a picture to cut. */
  rig: { rig: TrailRigView; turns: TrailTurns } | null
  boxes: Boxes
  /** The boxes shown are the ones the parts were cut by. */
  applied: boolean
  /** Another picture or way round was picked, and nothing is cut from it yet. */
  pending: boolean
  change: (id: TrailPartId, box: TrailBox) => void
  apply: () => Promise<boolean>
  bar: React.ReactNode
}

export function useTrailCut(view: TrailView | null, act: TrailAct): TrailCutWork {
  const [picked, pick] = useState<{ id: string; turns: TrailTurns } | null>(null)
  const [moved, setMoved] = useState<{ hash: string; boxes: Boxes } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const putting = useRef<TrailPartId>('head')
  const [fileError, setFileError] = useState<string | null>(null)
  /** W223: whether a picture drawn along a quarter view's floor is taken level; none: as the parts were made. */
  const [leveled, setLeveled] = useState<boolean | null>(null)

  const doc = view?.doc
  const kind = doc?.kind ?? 'snake'
  const words = trailWords(kind)
  const used = doc?.source ? `${doc.source.stageId}/${doc.source.frameId}` : null
  const reused = TRAIL_PARTS.flatMap((id) => { const from = doc?.parts[id]?.from; return from && 'shapeId' in from ? [from] : [] })
  const cutting = TRAIL_PARTS.some((id) => doc?.parts[id]?.box)
  const slanted = !!view && [...view.sources, ...view.rigs].some(({ tilt }) => tilt)
  const level = leveled ?? (cutting ? !!doc?.source?.tilt : reused.length ? reused.some(({ tilt }) => tilt) : true)
  /** One of the two a slanted picture comes as. */
  const shown = <T extends { stageId: string; label: string; tilt?: number }>(all: T[]): T[] =>
    all.filter((one) => !!one.tilt === level || !all.some((other) => other !== one && other.stageId === one.stageId && other.label === one.label))
  const [sources, rigs] = [shown(view?.sources ?? []), shown(view?.rigs ?? [])]
  const rig = rigs.find(({ stageId }) => stageId === (picked?.id ?? (cutting ? null : reused[0]?.stageId)))
  const rigTurns = rig && (picked?.turns ?? reused.find(({ stageId }) => stageId === rig.stageId)?.turns ?? rig.turns)
  const source = sources.find(({ id }) => id === (picked?.id ?? used)) ?? sources[0]
  const same = !!source && source.id === used && source.tilt === doc!.source!.tilt
  const turns = picked?.turns ?? (same ? doc!.source!.turns : source?.turns ?? 0)
  const from = same && turns === doc!.source!.turns
  const first = useMemo(() => source ? firstBoxes(source, turns, kind) : null, [source, turns, kind])
  const boxes: Boxes = {}
  for (const id of TRAIL_PARTS) {
    const part = doc?.parts[id]
    // A part put in as a PNG has no box on the picture.
    if (first && !(part && !part.box)) boxes[id] = (moved?.hash === view!.hash ? moved.boxes[id] : undefined) ?? (from ? part?.box : undefined) ?? first[id]
  }
  const applied = from && TRAIL_PARTS.every((id) => doc!.parts[id])
  const cut = (some: Boxes): Promise<boolean> => act(({ hash }) => source ? {
    kind: 'cut', hash, source: { stageId: source.stageId, frameId: source.frameId, turns, ...(source.tilt && { tilt: source.tilt }) }, boxes: some
  } : null)
  const put = (file: File | undefined): void => {
    if (!file) return
    void file.arrayBuffer().then((bytes) => act(({ hash }) => ({ kind: 'picture', hash, part: putting.current, png: new Uint8Array(bytes) })))
      .then(() => setFileError(null), () => setFileError('파일을 읽지 못했습니다. 다시 골라 주세요.'))
  }
  return {
    kind, source, turns, rig: rig ? { rig, turns: rigTurns! } : null, boxes, applied, pending: !from && Object.keys(boxes).length > 0,
    change: (id, box) => {
      const next = { ...boxes, [id]: box }
      setMoved({ hash: view!.hash, boxes: next })
      if (applied) void cut({ [id]: box })
    },
    apply: () => cut(boxes).then((ok) => { if (ok) pick(null); return ok }),
    bar: <>
      {sources.length + rigs.length > 1 && <div className="wa-seg" role="group" aria-label="자를 그림">
        {sources.map((item) => <button key={item.id} type="button" aria-pressed={!rig && item === source}
          onClick={() => { setMoved(null); pick({ id: item.id, turns: item.turns }) }}>{item.label}</button>)}
        {rigs.map((item) => <button key={item.stageId} type="button" aria-pressed={item === rig}
          onClick={() => { setMoved(null); pick({ id: item.stageId, turns: reused.find(({ stageId }) => stageId === item.stageId)?.turns ?? item.turns }) }}>{item.label}</button>)}
      </div>}
      {slanted && <button type="button" className="ws-btn" aria-pressed={level} title="바닥을 따라 비스듬히 그린 그림을 오른쪽을 보게 돌립니다. 게임에서 그 방향으로 가면 원래 그림대로 보입니다"
        onClick={() => { setMoved(null); setLeveled(!level) }}>대각선 펴기</button>}
      {(rig || source) && <button type="button" className="ws-btn" title={`${kind === 'walk' ? '앞이' : '머리가'} 오른쪽을 보게 돌립니다`}
        onClick={() => { setMoved(null); pick(rig ? { id: rig.stageId, turns: (rigTurns! + 1) % 4 as TrailTurns } : { id: source!.id, turns: (turns + 1) % 4 as TrailTurns }) }}>돌리기</button>}
      {!rig && TRAIL_PARTS.toReversed().map((id) => doc?.parts[id] && !doc.parts[id].box
        ? <button key={id} type="button" className="ws-btn" onClick={() => first && void cut({ [id]: first[id] })}>{words[id]} 다시 자르기</button>
        : <button key={id} type="button" className="ws-btn" onClick={() => { putting.current = id; input.current!.click() }}>{words[id]} PNG</button>)}
      <input ref={input} type="file" accept="image/png" hidden aria-label="부위 PNG"
        onChange={(event) => { put(event.currentTarget.files?.[0]); event.currentTarget.value = '' }} />
      {fileError && <span role="alert">{fileError}</span>}
    </>
  }
}

export function TrailCut({ cut: { kind, source, turns, boxes, change } }: { cut: TrailCutWork }): React.JSX.Element {
  const words = trailWords(kind)
  const [ref, room] = useSize()
  const [drag, setDrag] = useState<{ id: TrailPartId; box: TrailBox } | null>(null)
  if (!source) return <div ref={ref} className="trail-room"><p className="note">손질을 확정하면 그림을 나눌 수 있습니다.</p></div>
  const size = turns % 2 ? { width: source.height, height: source.width } : { width: source.width, height: source.height }
  const zoom = fitZoom(size, { width: room.width - 80, height: room.height - 80 })
  const grab = (id: TrailPartId, box: TrailBox, corner: readonly [number, number] | null) => ({
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      const at = (dx: number, dy: number): TrailBox => draggedBox(box, corner, Math.round(dx / zoom), Math.round(dy / zoom), size)
      followPointer(event, (dx, dy) => setDrag({ id, box: at(dx, dy) }), (moved) => {
        setDrag(null)
        const next = moved && at(...moved)
        if (next && JSON.stringify(next) !== JSON.stringify(box)) change(id, next)
      })
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      const by = arrowMove(event)
      if (by) change(id, draggedBox(box, corner, by[0], by[1], size))
    }
  })
  return <div ref={ref} className="trail-room">
    <div className="trail-picture" style={{ width: size.width * zoom, height: size.height * zoom }}>
      <img src={source.picture} alt={source.label} draggable={false} style={{
        width: source.width * zoom, height: source.height * zoom,
        left: (size.width - source.width) * zoom / 2, top: (size.height - source.height) * zoom / 2, transform: `rotate(${turns * 90}deg)`
      }} />
      {TRAIL_PARTS.map((id) => {
        const box = drag?.id === id ? drag.box : boxes[id]
        if (!box) return null
        const word = words[id]
        return <div key={id} className="trail-box" data-part={id} style={{ left: box.x * zoom, top: box.y * zoom, width: box.width * zoom, height: box.height * zoom }}>
          <button type="button" className="trail-box-move" aria-label={`${word} 상자`} {...grab(id, boxes[id]!, null)} />
          <span className="trail-tag">{word} {box.width}×{box.height}</span>
          {CORNERS.map(([x, y, name]) => <button key={name} type="button" className="trail-corner" aria-label={`${word} 상자 ${name}`}
            style={{ left: x < 0 ? 0 : '100%', top: y < 0 ? 0 : '100%' }} {...grab(id, boxes[id]!, [x, y])} />)}
        </div>
      })}
    </div>
    <p className="trail-way" aria-hidden="true">{kind === 'walk' ? '앞이' : '머리가'} 오른쪽을 보는 그림 →</p>
  </div>
}
