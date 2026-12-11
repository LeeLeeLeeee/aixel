import { useState } from 'react'
import type { LayeredDoc, LoopLayerKind } from '../../shared/layered/types'
import {
  KIND_LABELS, addLayer, duplicateLayer, kindChip, layerState, moveLayer, removeLayer, removeWhy, renameLayer, toggleHidden, type Edit
} from './layerModel'
import { addEffectLayer, dropLayer, duplicateEffectLayer, effectLayerState, setBehind, stepLayer } from './effectLayerModel'

const KIND_CHIP: Readonly<Record<LoopLayerKind, string>> = { still: 'kind-still', frames: 'kind-frames', scroll: 'kind-scroll', values: 'kind-values' }

/**
 * Layer list: 보임/숨김 and 혼자 as words, drag to reorder (top = front), + 레이어, and 복제 / 이름 바꾸기 / 지우기 for the
 * picked layer. Hidden layers are preview-only; everything is sent.
 */
export function LayerList({ doc, palette, picked, solo, busy, onPick, onSolo, onEdit, effect = null, keys }: {
  doc: LayeredDoc
  /** The game palette: a new value layer's colours start in it. */
  palette: readonly string[]
  picked: string
  solo: string | null
  busy: boolean
  onPick: (id: string) => void
  onSolo: (id: string | null) => void
  onEdit: (edit: Edit) => void
  /** 이펙트 (m38 1-3): a fixed 「캐릭터」 row between front and behind layers, ↑↓, and the 「게임에서」 state line. */
  effect?: { castMs: number } | null
  /** M49: ←→↑↓ move the picked layer while the list has focus. */
  keys?: Pick<React.HTMLAttributes<HTMLElement>, 'onKeyDown' | 'onKeyUp' | 'onBlur'>
}): React.JSX.Element {
  const [dragging, setDragging] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const pickedLayer = doc.layers.find((layer) => layer.id === picked)
  const cantRemove = effect ? (pickedLayer ? null : '고른 레이어가 없습니다.') : removeWhy(doc, picked)
  const drop = (onto: string): void => {
    if (dragging && dragging !== onto) onEdit(effect ? dropLayer(doc, dragging, onto) : moveLayer(doc, dragging, doc.layers.findIndex((layer) => layer.id === onto)))
    setDragging(null)
  }
  const behindFrom = effect ? doc.layers.findIndex((layer) => layer.play?.behind) : -1
  const characterAt = effect ? (behindFrom < 0 ? doc.layers.length : behindFrom) : -1
  const characterRow = <li key="character" className="layer-row layer-row-character" data-testid="layer-row-character"
    onDragOver={(event) => { if (dragging) event.preventDefault() }}
    onDrop={() => {
      const moving = doc.layers.find((layer) => layer.id === dragging)
      if (moving) onEdit(setBehind(doc, moving.id, !moving.play?.behind))
      setDragging(null)
    }}>
    <span className="layer-pick"><span className="layer-text"><span className="layer-name">캐릭터</span>
      <span className="layer-state">옮길 수 없음 · 위는 캐릭터 앞, 아래는 캐릭터 뒤에 그립니다</span></span></span>
  </li>
  return (
    <section className="layer-list" aria-label="레이어" {...keys}>
      <div className="layer-head">
        <h3>레이어</h3>
        <button className="btn btn-sm" type="button" disabled={busy} aria-expanded={adding} onClick={() => setAdding(!adding)}>+ 레이어</button>
      </div>
      {/* 4-13: the arrow keys move the picked layer on the stage (M49); the order changes by dragging or the 「↑」「↓」 buttons. */}
      <p className="hint">{effect ? '위가 앞 · 끌거나 아래 「↑」「↓」 단추로 순서 바꾸기 · 캐릭터 줄을 넘기면 앞뒤가 바뀝니다. 화살표 키는 고른 레이어의 자리를 옮깁니다. 숨김은 미리 보기에만 씁니다.'
        : '위가 앞 · 끌어서 순서 바꾸기. 화살표 키는 고른 레이어의 자리를 옮깁니다. 숨김은 미리 보기에만 쓰고, 보낼 때는 모든 레이어가 들어갑니다.'}</p>
      <div className="layer-add" style={adding ? undefined : { display: 'none' }}>
        {(['frames', 'scroll', 'values', 'still'] as const).map((kind) => (
          <button key={kind} className="btn btn-sm" type="button" disabled={busy}
            onClick={() => {
              setAdding(false)
              const edit = effect ? addEffectLayer(doc, kind, palette, picked) : addLayer(doc, kind, palette)
              onEdit(edit)
              onPick(edit.doc.layers.find((layer) => !doc.layers.some((old) => old.id === layer.id))?.id ?? edit.doc.layers[0].id)
            }}>{KIND_LABELS[kind]}</button>
        ))}
      </div>
      <ol className="layer-rows">
        {doc.layers.flatMap((layer, index) => [...(index === characterAt ? [characterRow] : []), (
          <li key={layer.id} className={layer.id === picked ? 'layer-row layer-row-picked' : 'layer-row'} draggable={!busy}
            data-testid={`layer-row-${layer.id}`}
            onDragStart={() => setDragging(layer.id)} onDragEnd={() => setDragging(null)}
            onDragOver={(event) => { if (dragging && dragging !== layer.id) event.preventDefault() }}
            onDrop={() => drop(layer.id)}>
            <button type="button" className="layer-pick" onClick={() => onPick(layer.id)} aria-pressed={layer.id === picked}>
              <span className="layer-grip" aria-hidden>⋮⋮</span>
              <span className="layer-text">
                <span className="layer-name">{layer.name}</span>
                {effect
                  // 이펙트: 앞뒤와 얼마나 트나가 먼저, 좁으면 종류 칩이 잘립니다.
                  ? <span className="layer-state" title={effectLayerState(layer, effect.castMs)}>{effectLayerState(layer, effect.castMs)} <span className={`chip ${KIND_CHIP[layer.body.kind]}`}>{kindChip(layer)}</span></span>
                  : <span className="layer-state"><span className={`chip ${KIND_CHIP[layer.body.kind]}`}>{kindChip(layer)}</span> {layerState(layer)}</span>}
              </span>
            </button>
            <button type="button" className="btn btn-sm layer-toggle" disabled={busy} aria-label={`${layer.name} ${layer.hidden ? '보이기' : '숨기기'}`}
              onClick={() => onEdit(toggleHidden(doc, layer.id))}>{layer.hidden ? '숨김' : '보임'}</button>
            <button type="button" className={solo === layer.id ? 'btn btn-sm layer-toggle btn-on' : 'btn btn-sm layer-toggle'} aria-pressed={solo === layer.id}
              aria-label={`${layer.name} 혼자 보기`} onClick={() => onSolo(solo === layer.id ? null : layer.id)}>혼자</button>
          </li>
        )])}
        {characterAt === doc.layers.length ? characterRow : null}
      </ol>
      <div className="layer-actions">
        {effect ? null : <span className="layer-actions-name">{pickedLayer?.name ?? ''}</span>}
        {renaming === picked && pickedLayer ? (
          <form onSubmit={(event) => {
            event.preventDefault()
            const name = new FormData(event.currentTarget).get('name')
            if (typeof name === 'string' && name.trim() && [...name.trim()].length <= 40) onEdit(renameLayer(doc, picked, name.trim()))
            setRenaming(null)
          }}>
            <input className="input input-sm" name="name" defaultValue={pickedLayer.name} maxLength={40} aria-label="새 이름" autoFocus />
            <button className="btn btn-sm" type="submit">바꾸기</button>
          </form>
        ) : <>
          {effect ? <>
            <button className="btn btn-sm" type="button" disabled={busy || !pickedLayer} aria-label="위로" onClick={() => onEdit(stepLayer(doc, picked, -1))}>↑</button>
            <button className="btn btn-sm" type="button" disabled={busy || !pickedLayer} aria-label="아래로" onClick={() => onEdit(stepLayer(doc, picked, 1))}>↓</button>
          </> : null}
          <button className="btn btn-sm" type="button" disabled={busy || !pickedLayer || !!pickedLayer.base}
            onClick={() => onEdit(effect ? duplicateEffectLayer(doc, picked) : duplicateLayer(doc, picked))}>복제</button>
          <button className="btn btn-sm" type="button" disabled={busy || !pickedLayer} onClick={() => setRenaming(picked)}>이름 바꾸기</button>
          <button className="btn btn-sm" type="button" disabled={busy || !!cantRemove} title={cantRemove ?? undefined}
            onClick={() => { onEdit(removeLayer(doc, picked)); onPick(doc.layers.find((layer) => layer.id !== picked)?.id ?? '') }}>지우기</button>
        </>}
      </div>
    </section>
  )
}
