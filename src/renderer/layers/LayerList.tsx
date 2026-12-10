import { useState } from 'react'
import type { LayeredDoc, LoopLayerKind } from '../../shared/layered/types'
import {
  KIND_LABELS, addLayer, duplicateLayer, kindChip, layerState, moveLayer, removeLayer, removeWhy, renameLayer, toggleHidden, type Edit
} from './layerModel'

const KIND_CHIP: Readonly<Record<LoopLayerKind, string>> = { still: 'kind-still', frames: 'kind-frames', scroll: 'kind-scroll', values: 'kind-values' }

/**
 * Layer list: 보임/숨김 and 혼자 as words, drag to reorder (top = front), + 레이어, and 복제 / 이름 바꾸기 / 지우기 for the
 * picked layer. Hidden layers are preview-only; everything is sent.
 */
export function LayerList({ doc, palette, picked, solo, busy, onPick, onSolo, onEdit }: {
  doc: LayeredDoc
  /** The game palette: a new value layer's colours start in it. */
  palette: readonly string[]
  picked: string
  solo: string | null
  busy: boolean
  onPick: (id: string) => void
  onSolo: (id: string | null) => void
  onEdit: (edit: Edit) => void
}): React.JSX.Element {
  const [dragging, setDragging] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const pickedLayer = doc.layers.find((layer) => layer.id === picked)
  const cantRemove = removeWhy(doc, picked)
  return (
    <section className="layer-list" aria-label="레이어">
      <div className="layer-head">
        <h3>레이어</h3>
        <button className="btn btn-sm" type="button" disabled={busy} aria-expanded={adding} onClick={() => setAdding(!adding)}>+ 레이어</button>
      </div>
      <p className="hint">위가 앞 · 끌어서 순서 바꾸기. 숨김은 미리 보기에만 쓰고, 보낼 때는 모든 레이어가 들어갑니다.</p>
      <div className="layer-add" style={adding ? undefined : { display: 'none' }}>
        {(['frames', 'scroll', 'values', 'still'] as const).map((kind) => (
          <button key={kind} className="btn btn-sm" type="button" disabled={busy}
            onClick={() => { setAdding(false); const edit = addLayer(doc, kind, palette); onEdit(edit); onPick(edit.doc.layers[0].id) }}>{KIND_LABELS[kind]}</button>
        ))}
      </div>
      <ol className="layer-rows">
        {doc.layers.map((layer, index) => (
          <li key={layer.id} className={layer.id === picked ? 'layer-row layer-row-picked' : 'layer-row'} draggable={!busy}
            data-testid={`layer-row-${layer.id}`}
            onDragStart={() => setDragging(layer.id)} onDragEnd={() => setDragging(null)}
            onDragOver={(event) => { if (dragging && dragging !== layer.id) event.preventDefault() }}
            onDrop={() => { if (dragging && dragging !== layer.id) onEdit(moveLayer(doc, dragging, index)); setDragging(null) }}>
            <button type="button" className="layer-pick" onClick={() => onPick(layer.id)} aria-pressed={layer.id === picked}>
              <span className="layer-grip" aria-hidden>⋮⋮</span>
              <span className="layer-text">
                <span className="layer-name">{layer.name}</span>
                <span className="layer-state"><span className={`chip ${KIND_CHIP[layer.body.kind]}`}>{kindChip(layer)}</span> {layerState(layer)}</span>
              </span>
            </button>
            <button type="button" className="btn btn-sm layer-toggle" disabled={busy} aria-label={`${layer.name} ${layer.hidden ? '보이기' : '숨기기'}`}
              onClick={() => onEdit(toggleHidden(doc, layer.id))}>{layer.hidden ? '숨김' : '보임'}</button>
            <button type="button" className={solo === layer.id ? 'btn btn-sm layer-toggle btn-on' : 'btn btn-sm layer-toggle'} aria-pressed={solo === layer.id}
              aria-label={`${layer.name} 혼자 보기`} onClick={() => onSolo(solo === layer.id ? null : layer.id)}>혼자</button>
          </li>
        ))}
      </ol>
      <div className="layer-actions">
        <span className="layer-actions-name">{pickedLayer?.name ?? ''}</span>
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
          <button className="btn btn-sm" type="button" disabled={busy || !!pickedLayer?.base} onClick={() => onEdit(duplicateLayer(doc, picked))}>복제</button>
          <button className="btn btn-sm" type="button" disabled={busy} onClick={() => setRenaming(picked)}>이름 바꾸기</button>
          <button className="btn btn-sm" type="button" disabled={busy || !!cantRemove} title={cantRemove ?? undefined}
            onClick={() => { onEdit(removeLayer(doc, picked)); onPick(doc.layers.find((layer) => layer.id !== picked)?.id ?? '') }}>지우기</button>
        </>}
      </div>
    </section>
  )
}
