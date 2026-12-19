import { useRef, useState, type CSSProperties } from 'react'
import { PROP_LIGHT_COLORS, type EdgeBox, type HolderFacing, type HoldSide, type ItemHold, type KindFinish, type KindPanelView } from '../../../shared/kinds'
import { UNKNOWN_HAND_SIDE_NOTE } from '../../../shared/heldArm'
import type { PropCanvasSize } from '../../../shared/propCanvas'
import type { CellPoint, StageTarget } from '../../../shared/stages'
import { clamp, DragHandle } from '../../scene/DragHandle'
import type { FinishEditing } from '../../stage/kinds/KindCard'
import { Icon } from '../../common/IconButton'
import { ToolGroup } from '../WorkspaceTools'
import { placeOf, rememberPlace } from '../place'
import { StageWorkspace, type StageWorkspaceProps } from './StageWorkspace'

type Finish = Extract<KindFinish, { kind: 'item' | 'prop' }>
type Size = { width: number; height: number }
type Tool = 'anchor' | 'collision' | 'light' | 'grip'
const TOOLS = { anchor: '기준점', collision: '충돌 모양', light: '빛 위치', grip: '잡는 점' }
const HAND_NAMES = { left: '왼손', right: '오른손' }
const FACING_NAMES = { front: '정면', back: '뒷면' }
const LAYER_NAMES = { front: '캐릭터 앞', back: '캐릭터 뒤' }
const SIDES = ['left', 'right'] as const
const FACINGS = ['front', 'back'] as const
const ICONS = { anchor: 'anchor', collision: 'rect', light: 'light', grip: 'hand' } as const

export function useItemAnchor(target: StageTarget, enabled: boolean, finishEditId: string | null) {
  const { root, assetId, stageId } = target
  const [, refresh] = useState(0)
  const place = enabled ? placeOf(root, assetId, stageId) : null
  const history = place?.itemAnchorUndo ?? []
  const last = history.at(-1)
  const save = (point: CellPoint, itemAnchorUndo: typeof history) => {
    rememberPlace(root, { ...placeOf(root, assetId, stageId), assetId, stageId, itemAnchor: point, itemAnchorUndo })
    refresh((revision) => revision + 1)
  }
  return {
    point: place?.itemAnchor,
    undo: last && (!finishEditId || last.finishEditId === finishEditId)
      ? () => save(last.point, history.slice(0, -1)) : undefined
  }
}

export function KindWorkspace({ target, finish, view, size, src, edit, onSize, propSize, legacyAnchor, ...frame }: Omit<StageWorkspaceProps, 'canvas' | 'timeline' | 'tools' | 'info'> & {
  target: StageTarget
  finish: Finish
  view: KindPanelView
  size: Size
  src: string
  edit: FinishEditing | null
  onSize?: () => void
  propSize?: PropCanvasSize
  legacyAnchor?: CellPoint
}) {
  const { width, height } = size
  const picture = useRef<HTMLDivElement>(null)
  const [tool, setTool] = useState<Tool>(finish.kind === 'item' && view.held ? 'grip' : 'anchor')
  const [reference, setReference] = useState(false)
  const { root, assetId, stageId } = target
  const [facing, setFacing] = useState(() => placeOf(root, assetId, stageId)?.itemFacing)
  const chooseFacing = (itemFacing: HolderFacing) => {
    rememberPlace(root, { ...placeOf(root, assetId, stageId), assetId, stageId, itemFacing })
    setFacing(itemFacing)
  }
  const [grid, setGrid] = useState(false)
  const [drag, setDrag] = useState<{ base: Finish; value: Finish } | null>(null)
  const shown = drag?.base === finish ? drag.value : finish
  const disabled = !edit || !!edit.why
  const position = (at: CellPoint, offset = 0): CSSProperties => ({
    left: `${100 * (at.x + offset) / width}%`, top: `${100 * (at.y + offset) / height}%`
  })
  const sizeStyle = (box: EdgeBox): CSSProperties => ({
    ...position(box), width: `${100 * box.width / width}%`, height: `${100 * box.height / height}%`
  })
  const move = (at: CellPoint, x: number, y: number, maxX = width, maxY = height): CellPoint =>
    ({ x: clamp(Math.round(at.x + x), 0, maxX), y: clamp(Math.round(at.y + y), 0, maxY) })
  const grip = shown.kind === 'item' ? shown.grip : null
  const save = (value: Finish) => {
    setDrag(null)
    if (!disabled && JSON.stringify(value) !== JSON.stringify(finish)) edit?.onSave(value)
  }
  const handle = (label: string, at: CellPoint, update: (x: number, y: number, commit: boolean) => void,
    symbol: string, offset = 0) =>
    <DragHandle className={`f3-handle f3-mark-${tool}`} aria-label={label} title={label} style={position(at, offset)} disabled={disabled}
      start={() => {
        const bounds = picture.current?.getBoundingClientRect()
        if (!bounds?.width || !bounds.height) return null
        return (dx, dy, commit, keyboard) => {
          update(keyboard ? dx : dx * width / bounds.width, keyboard ? dy : dy * height / bounds.height, commit)
        }
      }} cancel={() => setDrag(null)}>{symbol}</DragHandle>
  const finishHandle = (label: string, at: CellPoint, update: (x: number, y: number) => Finish, symbol: string, offset = 0, saveOnClick = false) =>
    handle(label, at, (x, y, commit) => {
      if (commit && !x && !y && !saveOnClick) { setDrag(null); return }
      const value = update(x, y)
      if (commit) save(value)
      else setDrag({ base: finish, value })
    }, symbol, offset)

  const holder = view.holder
  const held = shown.kind === 'item' && !!view.held
  const facingChoice = facing && holder?.facings?.[facing] ? facing
    : FACINGS.find(value => holder?.base && holder.facings?.[value] === holder.base)
  const referencePicture = (facingChoice && holder?.facings?.[facingChoice]) || holder?.base
  const sides = SIDES.filter(side => referencePicture?.hands?.[side])
  const hold = shown.kind === 'item' ? shown.hold : undefined
  const sideUnknown = referencePicture?.sideUnknown
  const chosenGrip = hold?.hand
    ? referencePicture?.hands?.[hold.hand] ?? (sideUnknown ? referencePicture?.hand : undefined)
    : referencePicture?.hand
  const hand = chosenGrip?.at
  const layer = hold?.layer ?? chosenGrip?.layer
  const saveHold = (side: HoldSide | undefined, depth: ItemHold['layer']) => {
    if (finish.kind !== 'item') return
    const { hold: _old, ...item } = finish
    save({ ...item, ...(side || depth ? { hold: { ...(side && { hand: side }), ...(depth && { layer: depth }) } } : {}) })
  }
  const light = shown.kind === 'prop' ? shown.light : null
  const savedAnchor = shown.kind === 'item' ? (shown.anchor === undefined ? legacyAnchor : shown.anchor) : null
  const itemAnchor = move(savedAnchor ?? { x: Math.floor(width / 2), y: height }, 0, 0)
  const unsavedAnchor = shown.kind === 'item' && !savedAnchor
  const displayAnchor = shown.kind === 'prop' ? shown.anchor : itemAnchor
  const toolList: Tool[] = shown.kind === 'prop' ? ['anchor', 'collision', 'light'] : held ? ['anchor', 'grip'] : ['anchor']
  const selectTool = (key: Tool) => { setTool(key); setReference(false) }
  const title = shown.kind === 'prop' ? '소품 속성' : '아이템 속성'
  const pointText = ({ x, y }: CellPoint) => `${x}, ${y}`
  const radius = light ? sizeStyle({
    x: light.at.x - light.radius, y: light.at.y - light.radius, width: 2 * light.radius, height: 2 * light.radius
  }) : undefined

  return <StageWorkspace {...frame} showCanvasBackground right={shown.kind === 'prop' ? 'wide' : 'list'}
    undo={edit ? { id: 'undo', label: '되돌리기', disabledWhy: edit.undoWhy, run: edit.onUndo } : undefined}
    info={`${width} × ${height}px · 기준점 ${displayAnchor.x}, ${displayAnchor.y}${unsavedAnchor ? ' (저장 전)' : ''}${grip ? ` · 잡는 점 ${grip.x}, ${grip.y}` : held ? ' · 잡는 점 없음' : ''}`}
    tools={<ToolGroup tools={toolList.map((key) => ({
      id: key, icon: ICONS[key], label: TOOLS[key], pressed: !reference && tool === key,
      run: () => selectTool(key)
    }))} />}
    bar={<>
      {shown.kind === 'item' && <div className="f3-picture-tabs" role="group" aria-label="그림 선택">
        <button type="button" className="ws-btn" aria-pressed={!reference} onClick={() => setReference(false)}>아이콘</button>
        {held && <button type="button" className="ws-btn" aria-pressed={reference} onClick={() => setReference(true)}>
          <Icon name="person" size={16} /> 손에 쥔 참고
        </button>}
      </div>}
      {reference && holder?.base && <div className="f3-picture-tabs" role="group" aria-label="캐릭터 방향">
        {FACINGS.map(value => <button key={value} className="ws-btn" type="button" disabled={!holder.facings?.[value]}
          aria-pressed={facingChoice === value} onClick={() => chooseFacing(value)}>{FACING_NAMES[value]}</button>)}
        {!holder.facings?.front && !holder.facings?.back && <span>확정한 정면·뒷면 없음</span>}
      </div>}
      {shown.kind === 'prop' && view.tileSize && <button type="button" className="ws-btn" aria-pressed={grid}
        onClick={() => setGrid(!grid)}>격자</button>}
    </>}
    properties={<section className="f3-kind-properties" aria-label={title}>
      <h2>{title}</h2>
      <dl className="f3-properties-values">
        <div><dt>그림판 크기</dt><dd>{width}×{height}px</dd></div>
        {shown.kind === 'prop' && <>
          {view.tileSize && <div><dt>한 칸</dt><dd>{view.tileSize}px</dd></div>}
          {propSize && <>
            <div><dt>바닥 칸</dt><dd>{propSize.cols}×{propSize.rows}칸</dd></div>
            <div><dt>위쪽 여유</dt><dd>{propSize.heightAllowance}칸</dd></div>
          </>}
          <div><dt>충돌 모양</dt><dd>사각형</dd></div>
          <div><dt>충돌 크기</dt><dd>{shown.collision.width}×{shown.collision.height}px</dd></div>
          <div><dt>빛 위치</dt><dd>{light ? pointText(light.at) : '빛 없음'}</dd></div>
          <div><dt>빛 반지름</dt><dd>{light ? `${light.radius}px` : '—'}</dd></div>
          <div><dt>빛 색</dt><dd>{light ? <><span className="f3-light-color" style={{ background: light.color }} /> {light.color}</> : '—'}</dd></div>
        </>}
        <div><dt>기준점</dt><dd>{pointText(displayAnchor)}{unsavedAnchor && ' (저장 전)'}</dd></div>
        {held && <>
          <div><dt>잡는 점</dt><dd>{grip ? pointText(grip) : '없음'}</dd></div>
          {holder && <div><dt>들 캐릭터</dt><dd>{holder.name}</dd></div>}
        </>}
      </dl>
      {reference && held && <>
        <label>쥐는 손
          <select className="input" value={hold?.hand ?? ''} disabled={disabled || (!sideUnknown && !sides.length && !hold?.hand)}
            onChange={event => saveHold(event.target.value === 'left' || event.target.value === 'right' ? event.target.value : undefined, hold?.layer)}>
            <option value="">캐릭터 기본값</option>
            {SIDES.map(side => <option key={side} value={side} disabled={!sideUnknown && !sides.includes(side)}>{HAND_NAMES[side]}</option>)}
          </select>
        </label>
        {(sideUnknown || sides.length < 2) && <p className="f3-hold-note">{sideUnknown ? UNKNOWN_HAND_SIDE_NOTE : sides.length
          ? `이 그림에는 ${HAND_NAMES[sides[0]]} 자리만 있음`
          : referencePicture?.hand ? '기본 손 자리만 있음' : '이 그림에 확정한 손 자리 없음'}</p>}
        <label>그리는 순서
          <select className="input" value={hold?.layer ?? ''} disabled={disabled}
            onChange={event => saveHold(hold?.hand, event.target.value === 'front' || event.target.value === 'back' ? event.target.value : undefined)}>
            <option value="">캐릭터 기본값</option>
            {FACINGS.map(value => <option key={value} value={value}>{LAYER_NAMES[value]}</option>)}
          </select>
        </label>
      </>}
      {shown.kind === 'prop' && <div className="f3-side-actions">
        <button className="ws-btn" type="button" aria-pressed={tool === 'collision'} onClick={() => selectTool('collision')}>충돌 편집</button>
        <button className="ws-btn" type="button" disabled={disabled} onClick={() => {
          setTool('light')
          save({ ...shown, light: light ? null : { at: shown.anchor, radius: 96, color: PROP_LIGHT_COLORS.warm } })
        }}>{light ? '빛 끄기' : '빛 켜기'}</button>
        <button className="ws-btn" type="button" disabled={!light} aria-pressed={!!light && tool === 'light'}
          onClick={() => selectTool('light')}>빛 위치 편집</button>
      </div>}
      {onSize && <button className="ws-btn" type="button" onClick={onSize}>그림판 크기</button>}
    </section>}
    canvas={reference ? <div className="f3-center f3-holder-preview">
      <span className="f3-preview-label">보기 전용</span>
      {referencePicture ? <div className="f3-picture" style={{ '--f3-w': referencePicture.width, '--f3-h': referencePicture.height } as CSSProperties}>
        <img src={referencePicture.preview} alt={holder?.name} draggable={false} style={{ position: 'relative', zIndex: 1 }} />
        {hand && grip && <img className="f3-held-item" src={src} alt="손에 쥔 아이템" draggable={false} style={{
          zIndex: layer === 'back' ? 0 : 2,
          left: `${(hand.x - grip.x) * 100 / referencePicture.width}%`,
          top: `${(hand.y - grip.y) * 100 / referencePicture.height}%`,
          width: `${width * 100 / referencePicture.width}%`, height: `${height * 100 / referencePicture.height}%`
        }} />}
        {hand && grip && <span className="f3-mark f3-mark-anchor" title="기준점" style={{
          zIndex: 3,
          left: `${(hand.x - grip.x + itemAnchor.x) * 100 / referencePicture.width}%`,
          top: `${(hand.y - grip.y + itemAnchor.y) * 100 / referencePicture.height}%`
        }} />}
        {!(hand && grip) && <p className="f3-caption">{grip ? '확정한 손 위치 없음' : '아이템의 잡는 점을 먼저 정해 주세요'}</p>}
      </div> : <p>{holder ? `${holder.name} · 확정 그림 없음` : '들 캐릭터를 지정하지 않았습니다'}</p>}
    </div> : <div className="f3-center">
      <div ref={picture} className="f3-picture" style={{ '--f3-w': width, '--f3-h': height } as CSSProperties}>
        <img src={src} alt={shown.kind === 'item' ? '아이템 작업본' : '소품 작업본'} draggable={false}
          style={finish.kind === 'item' && !disabled ? { cursor: 'crosshair' } : undefined}
          onClick={(event) => {
            if (finish.kind !== 'item' || disabled) return
            const bounds = event.currentTarget.getBoundingClientRect()
            const x = (event.clientX - bounds.left) * width / bounds.width
            const y = (event.clientY - bounds.top) * height / bounds.height
            if (tool === 'anchor') save({ ...finish, anchor: move({ x: 0, y: 0 }, x, y) })
            if (tool === 'grip' && held) save({ ...finish, grip: {
              x: clamp(Math.floor(x), 0, width - 1), y: clamp(Math.floor(y), 0, height - 1)
            } })
          }} />
        {shown.kind === 'item' && <>
          {tool === 'anchor'
            ? finishHandle('기준점 끌기', itemAnchor, (x, y) => ({ ...shown, anchor: move(itemAnchor, x, y) }), '+', 0, unsavedAnchor)
            : <span className="f3-mark f3-mark-anchor" title="기준점" style={position(itemAnchor)} />}
          {held && grip && (tool === 'grip'
            ? finishHandle('잡는 점 끌기', grip, (x, y) => ({ ...shown, grip: move(grip, x, y, width - 1, height - 1) }), '+', 0.5)
            : <span className="f3-mark" title="잡는 점" style={position(grip, 0.5)} />)}
        </>}
        {shown.kind === 'prop' && <>
          <div className="f3-prop-overlays" aria-hidden="true">
            {grid && view.tileSize && <div className="f3-prop-grid" style={{
              backgroundSize: `${100 * view.tileSize / width}% ${100 * view.tileSize / height}%`
            }} />}
            <div className="f3-collision" style={sizeStyle(shown.collision)} />
            {light && <div className="f3-light-radius" style={radius} />}
          </div>
          {tool === 'anchor' && finishHandle('기준점 끌기', shown.anchor, (x, y) => ({ ...shown, anchor: move(shown.anchor, x, y) }), '+')}
          {tool !== 'anchor' && <span className="f3-mark f3-mark-anchor" title="기준점" style={position(shown.anchor)} />}
          {tool !== 'light' && light && <span className="f3-mark f3-mark-light" title="빛 위치" style={position(light.at)} />}
          {tool === 'collision' && <>
            {finishHandle('충돌 모양 옮기기', { x: shown.collision.x + shown.collision.width / 2, y: shown.collision.y + shown.collision.height / 2 },
              (x, y) => ({ ...shown, collision: { ...shown.collision, ...move(shown.collision, x, y, width - shown.collision.width, height - shown.collision.height) } }), '↔')}
            {finishHandle('충돌 모양 크기', { x: shown.collision.x + shown.collision.width, y: shown.collision.y + shown.collision.height },
              (x, y) => ({ ...shown, collision: { ...shown.collision,
                width: clamp(Math.round(shown.collision.width + x), 1, width - shown.collision.x),
                height: clamp(Math.round(shown.collision.height + y), 1, height - shown.collision.y) } }), '↘')}
          </>}
          {tool === 'light' && light && finishHandle('빛 위치 끌기', light.at, (x, y) => ({
            ...shown, light: { ...light, at: move(light.at, x, y) }
          }), '☀')}
        </>}
      </div>
    </div>} />
}
