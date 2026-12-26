import { useState, type CSSProperties } from 'react'
import type { LayeredDoc, LoopLayer } from '../../../shared/layered/types'
import { LAYERED_LIMITS as LIMITS } from '../../../shared/layered/validate'
import { STAGE_H, STAGE_W } from '../../effects/EffectStage'
import { DragHandle, type HandleDrag } from './DragHandle'
import { useShown, type Draft } from './draft'
import { HandleTags, type HandleTag } from './HandleTags'
import type { TagNumber } from './placeTags'
import { flowTip, layerBox, moveAnchorTo, moveLayerTo, nudgeFlow, onAnchorLine, patchLayer, setFlow, setPattern, setScale, WAY_LABEL, type LayerSize } from './layerHandleModel'
import { clamp } from './valueHandleModel'

type Place = { x: number; y: number; scale: number; facing: 'left' | 'right' }
interface Handle {
  key: string; label: string; text: string; cursor: string
  note?: string
  numbers: (Omit<TagNumber, 'save'> & { set: (layer: LoopLayer, value: number) => LoopLayer })[]
  /** 무대 px. */
  x: number; y: number
  /** 끈 거리(캔버스 px). */
  drag: (layer: LoopLayer, dx: number, dy: number, alt: boolean) => LoopLayer
  nudge: (layer: LoopLayer, dx: number, dy: number, big: boolean) => LoopLayer
}
const setBody = (key: 'pxPerSec' | 'patternWidth' | 'patternHeight') => (layer: LoopLayer, value: number): LoopLayer =>
  layer.body.kind === 'scroll' ? { ...layer, body: { ...layer.body, [key]: Math.round(value) } } : layer
const inside = (value: number, size: number): number => clamp(value, 10, size - 10)
const cells = (big: boolean): number => big ? 8 : 1

/** 이펙트의 무대. */
const EFFECT_STAGE = { width: STAGE_W, height: STAGE_H }

/** 레이어의 그림 위 손잡이: 레이어 자리, 배율, 너비와 높이, 흐름, 무늬 한 장, 이펙트의 기준점. `prop`: 소품에는 배율과 기준점이 없고 바탕은 고르기만 합니다. */
export function LayerHandles({ place, draft, sizes, doc: saved, layerId, disabled, onPick, stage = EFFECT_STAGE, prop = false, solo = null }: {
  place: Place; draft: Draft<LayeredDoc>; sizes: Draft<LayerSize>; doc: LayeredDoc; layerId: string | null; disabled: boolean
  onPick: (id: string) => void
  stage?: { width: number; height: number }; prop?: boolean; solo?: string | null
}): React.JSX.Element {
  const doc = useShown(draft, saved)
  const size = useShown<LayerSize | null>(sizes as Draft<LayerSize | null>, null)
  const [held, setHeld] = useState<string | null>(null)
  // 무대는 저장된 기준점을 붙는 곳에 둡니다. 기준점을 끄는 동안에는 그림이 아니라 십자가 움직입니다.
  const origin = saved.anchor ?? { x: 0, y: 0 }
  const anchor = doc.anchor ?? origin
  const facing = place.facing === 'left' ? -1 : 1
  const percent = (x: number, y: number): CSSProperties => ({ left: `${x / stage.width * 100}%`, top: `${y / stage.height * 100}%` })
  const at = (x: number, y: number) => ({ x: place.x + facing * (x - origin.x) * place.scale, y: place.y + (y - origin.y) * place.scale })
  const sized = (layer: LoopLayer): LoopLayer => size?.id === layer.id && layer.body.kind !== 'values'
    ? { ...layer, body: { ...layer.body, width: size.width, height: size.height } } : layer
  const found = doc.layers.find(({ id }) => id === layerId)
  const layer = found && !(prop && found.base) ? sized(found) : null

  function begin(key: string, element: HTMLElement, move: (from: LayeredDoc, dx: number, dy: number, alt: boolean) => LayeredDoc, reason: string): HandleDrag | null {
    const from = draft.from(saved)
    if (!from) return null
    const box = element.closest('.d4-handles')!.getBoundingClientRect()
    setHeld(key)
    return {
      move: (dx, dy, { alt }) => draft.show(move(from, dx * stage.width / box.width / place.scale * facing, dy * stage.height / box.height / place.scale, alt)),
      end: () => { setHeld(null); draft.drop(reason) }, cancel: () => { setHeld(null); draft.cancel() }
    }
  }
  const nudge = (change: (from: LayeredDoc) => LayeredDoc): void => {
    const from = draft.from(saved)
    if (from) draft.show(change(from))
  }

  const area = (item: LoopLayer): React.JSX.Element => {
    const box = layerBox(sized(item))
    const [a, b] = [at(box.x, box.y), at(box.x + box.width, box.y + box.height)]
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    const width = Math.max(16, Math.abs(b.x - a.x)), height = Math.max(16, b.y - a.y)
    const reason = `${item.name} 위치 바꾸기`
    if (prop && item.base) return <button key={item.id} type="button" className="d4-layer-area" data-handle="base" aria-label={`${item.name} 고르기`} title={`${item.name} · 바탕 고정`}
      style={{ ...percent(middle.x, middle.y), width: `${width / stage.width * 100}%`, height: `${height / stage.height * 100}%`, cursor: 'pointer' }} onClick={() => onPick(item.id)} />
    return <DragHandle key={item.id} className="d4-layer-area" label={`${item.name} 옮기기`} value={`위치 ${item.x}, ${item.y}`} disabled={disabled}
      name={item.id === layerId ? 'picked' : 'layer'}
      style={{ ...percent(middle.x, middle.y), width: `${width / stage.width * 100}%`, height: `${height / stage.height * 100}%` }}
      start={(event) => {
        if (item.id !== layerId) onPick(item.id)
        return begin(`spot/${item.id}`, event.currentTarget, (from, dx, dy, alt) => {
          const start = from.layers.find(({ id }) => id === item.id)
          return !start || !dx && !dy ? from : moveLayerTo(from, item.id, start.x + dx, start.y + dy, prop || alt)
        }, reason)
      }}
      nudge={(dx, dy, big) => nudge((from) => {
        const start = from.layers.find(({ id }) => id === item.id)
        return start ? moveLayerTo(from, item.id, start.x + dx * facing * cells(big), start.y + dy * cells(big), true) : from
      })} settle={() => draft.drop(reason)} />
  }

  const handles: Handle[] = []
  const box = layer && layerBox(layer)
  const centre = box && { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  if (layer && box && centre) {
    const { body, scale = 1 } = layer
    const end = at(box.x + box.width, box.y + box.height)
    if (!prop) handles.push({ key: 'scale', label: '레이어 배율', text: `${Math.round(scale * 100)}%`,
      numbers: [{ unit: '%', value: Math.round(scale * 100), min: LIMITS.scale.min * 100, max: LIMITS.scale.max * 100, set: (from, value) => ({ ...from, scale: Math.round(value) / 100 }) }],
      cursor: facing < 0 ? 'nesw-resize' : 'nwse-resize', x: end.x + 9 * facing, y: end.y + 9,
      drag: (from, dx, dy, alt) => setScale(from, (from.scale ?? 1) + (dx / layerBox(from).width + dy / layerBox(from).height) / 2 * (from.scale ?? 1), alt ? 0.01 : 0.05),
      nudge: (from, dx, dy, big) => setScale(from, (from.scale ?? 1) + (dx || dy) * (big ? 0.4 : 0.05), 0.01) })
    if (body.kind === 'scroll') {
      const tip = flowTip(body.direction, body.pxPerSec)
      const head = at(centre.x + tip.x, centre.y + tip.y)
      const tile = at(box.x + body.patternWidth * scale, box.y + body.patternHeight * scale)
      // 무늬가 상자만큼 넓으면 너비 손잡이와 겹치므로 안쪽에 둡니다.
      const crowded = Math.abs((box.width - body.patternWidth * scale) * place.scale) < 10
      handles.push({ key: 'flow', label: '흐름 방향과 속도', text: `${WAY_LABEL[body.direction]} · ${body.pxPerSec}픽셀/초`, note: WAY_LABEL[body.direction],
        numbers: [{ unit: '픽셀/초', value: body.pxPerSec, ...LIMITS.pxPerSec, set: setBody('pxPerSec') }],
        cursor: 'grab', ...head,
        drag: (from, dx, dy, alt) => {
          if (from.body.kind !== 'scroll' || !dx && !dy) return from
          const start = flowTip(from.body.direction, from.body.pxPerSec)
          return setFlow(from, { x: start.x + dx, y: start.y + dy }, alt ? 1 : 4)
        },
        nudge: (from, dx, dy, big) => nudgeFlow(from, dx * facing, dy, big) },
      { key: 'pattern', label: '무늬 한 장', text: `${body.patternWidth} × ${body.patternHeight}`,
        numbers: [{ name: '가로', unit: 'px', value: body.patternWidth, ...LIMITS.pattern, set: setBody('patternWidth') },
          { name: '세로', unit: 'px', value: body.patternHeight, ...LIMITS.pattern, set: setBody('patternHeight') }],
        cursor: facing < 0 ? 'nesw-resize' : 'nwse-resize', y: tile.y, x: tile.x - (crowded ? 14 * facing : 0),
        drag: (from, dx, dy) => from.body.kind === 'scroll' ? setPattern(from, from.body.patternWidth + dx / scale, from.body.patternHeight + dy / scale) : from,
        nudge: (from, dx, dy, big) => from.body.kind === 'scroll'
          ? setPattern(from, from.body.patternWidth + dx * cells(big), from.body.patternHeight + dy * cells(big)) : from })
    }
  }
  const change = (handle: Handle, edit: (layer: LoopLayer) => LoopLayer) => (from: LayeredDoc): LayeredDoc => patchLayer(from, layerId ?? '', edit)
  const sides = layer && box && centre && layer.body.kind !== 'values' ? ([
    { key: 'width', label: '너비', cursor: 'ew-resize', ...at(box.x + box.width, centre.y) },
    { key: 'height', label: '높이', cursor: 'ns-resize', ...at(centre.x, box.y + box.height) }
  ] as const).map((side) => ({ ...side, value: layer.body.kind === 'values' ? 0 : layer.body[side.key] })) : []
  const resize = (from: LayerSize, key: 'width' | 'height', by: number): void =>
    sizes.show({ ...from, [key]: clamp(Math.round(from[key] + by), 1, LIMITS.box) })
  const sizeFrom = (): LayerSize | null => {
    const before = saved.layers.find(({ id }) => id === layerId)
    return before && before.body.kind !== 'values' ? sizes.from({ id: before.id, width: before.body.width, height: before.body.height }) : null
  }

  const save = (reason: string, change: (from: LayeredDoc) => LayeredDoc): void => { nudge(change); draft.drop(reason) }
  const saveSize = (key: 'width' | 'height', label: string, value: number): void => {
    const from = sizeFrom()
    if (!from) return
    sizes.show({ ...from, [key]: Math.round(value) })
    sizes.drop(`${label} 바꾸기`)
  }
  const tags: HandleTag[] = [
    ...layer ? [{ key: 'picked', label: '위치', numbers: (['x', 'y'] as const).map((axis) => ({ name: axis.toUpperCase(), value: layer[axis], ...LIMITS.position,
      save: (value: number) => save(`${layer.name} 위치 바꾸기`, (from) => patchLayer(from, layer.id, (item) => ({ ...item, [axis]: Math.round(value) }))) })) }] : [],
    ...handles.map((handle) => ({ key: handle.key, label: handle.label, note: handle.note, numbers: handle.numbers.map(({ set, ...number }) => ({ ...number,
      save: (value: number) => save(`${layer?.name} ${handle.label} 바꾸기`, change(handle, (item) => set(item, value))) })) })),
    ...sides.map(({ key, label, value }) => ({ key, label, numbers: [{ unit: 'px', value, min: 1, max: LIMITS.box, save: (next: number) => saveSize(key, label, next) }] })),
    ...prop ? [] : [{ key: 'anchor', label: '기준점', numbers: (['x', 'y'] as const).map((axis) => ({ name: axis.toUpperCase(), value: anchor[axis], ...LIMITS.position,
      save: (value: number) => save('기준점 바꾸기', (from) => ({ ...from, anchor: { x: 0, y: 0, ...from.anchor, [axis]: Math.round(value) } })) })) }]
  ]
  const cross = at(anchor.x, anchor.y)
  const corner = box && [at(box.x, box.y), at(box.x + box.width, box.y + box.height)]
  const flow = handles.find(({ key }) => key === 'flow')
  const tile = layer?.body.kind === 'scroll' && box ? at(box.x + layer.body.patternWidth * (layer.scale ?? 1), box.y + layer.body.patternHeight * (layer.scale ?? 1)) : null
  const middle = centre && at(centre.x, centre.y)
  return <div className="d4-handles d4-layer-handles">
    <div className="d4-layer-areas">{[...doc.layers].reverse().filter(({ id, hidden }) => id === layerId || (solo ? id === solo : !hidden)).map(area)}</div>
    <svg className="d4-guides" viewBox={`0 0 ${stage.width} ${stage.height}`} aria-hidden="true">
      {corner ? <rect data-picture x={Math.min(corner[0].x, corner[1].x)} y={corner[0].y} width={Math.abs(corner[1].x - corner[0].x)} height={corner[1].y - corner[0].y} /> : null}
      {corner && tile ? <rect className="d4-tile" x={Math.min(corner[0].x, tile.x)} y={corner[0].y} width={Math.abs(tile.x - corner[0].x)} height={tile.y - corner[0].y} /> : null}
      {flow && middle ? <line className="d4-flow" x1={middle.x} y1={middle.y} x2={flow.x} y2={flow.y} /> : null}
      {!prop && held === `spot/${layerId}` && layer && onAnchorLine(doc, layer) ? <line className="d4-snap" x1={cross.x} x2={cross.x} y1={0} y2={stage.height} /> : null}
    </svg>
    {sides.map(({ key, label, value, cursor, x, y }) => <DragHandle key={key} name={key} label={`${label} 손잡이`} value={`${value}px`} disabled={disabled}
      style={{ ...percent(inside(x, stage.width), inside(y, stage.height)), cursor }}
      start={(event) => {
        const from = sizeFrom()
        const box = event.currentTarget.closest('.d4-handles')!.getBoundingClientRect()
        if (!from) return null
        const cell = stage.width / box.width / place.scale / (layer?.scale ?? 1)
        setHeld(key)
        return { move: (dx, dy) => resize(from, key, (key === 'width' ? dx * facing : dy) * cell),
          end: () => { setHeld(null); sizes.drop(`${label} 바꾸기`) }, cancel: () => { setHeld(null); sizes.cancel() } }
      }}
      nudge={(dx, dy, big) => {
        const from = sizeFrom()
        if (from) resize(from, key, (key === 'width' ? dx * facing : dy) * cells(big))
      }} settle={() => sizes.drop(`${label} 바꾸기`)} />)}
    {handles.map((handle) => <DragHandle key={handle.key} name={handle.key} label={`${handle.label} 손잡이`} value={handle.text} disabled={disabled}
      style={{ ...percent(inside(handle.x, stage.width), inside(handle.y, stage.height)), cursor: handle.cursor }}
      start={(event) => begin(handle.key, event.currentTarget, (from, dx, dy, alt) => change(handle, (item) => handle.drag(item, dx, dy, alt))(from), `${layer?.name} ${handle.label} 바꾸기`)}
      nudge={(dx, dy, big) => nudge(change(handle, (item) => handle.nudge(item, dx, dy, big)))}
      settle={() => draft.drop(`${layer?.name} ${handle.label} 바꾸기`)} />)}
    {prop ? null : <DragHandle name="anchor" className="d4-anchor" label="기준점 손잡이" value={`${anchor.x}, ${anchor.y}`} disabled={disabled}
      style={percent(cross.x, cross.y)}
      start={(event) => begin('anchor', event.currentTarget, (from, dx, dy) => {
        const start = from.anchor ?? { x: 0, y: 0 }
        return moveAnchorTo(from, start.x + dx, start.y + dy)
      }, '기준점 바꾸기')}
      nudge={(dx, dy, big) => nudge((from) => moveAnchorTo(from, (from.anchor?.x ?? 0) + dx * facing * cells(big), (from.anchor?.y ?? 0) + dy * cells(big)))}
      settle={() => draft.drop('기준점 바꾸기')}><span aria-hidden="true" /></DragHandle>}
    <HandleTags of={layerId ?? ''} tags={tags} first={['picked', 'scale', layer?.body.kind === 'scroll' ? 'flow' : 'width']} held={held?.startsWith('spot/') ? 'picked' : held} disabled={disabled} />
  </div>
}
