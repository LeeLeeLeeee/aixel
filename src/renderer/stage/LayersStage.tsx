import { useState } from 'react'
import type { LayeredDoc, LayeredStageView } from '../../shared/layered/types'
import type { LayerPictureResize } from '../../shared/layered/pictureRequests'
import type { LayerPaintPart } from '../../shared/layered/paint'
import type { StageResult, StageTarget, StageView } from '../../shared/stages'
import { LayerEditor } from '../layers/LayerEditor'
import { LayerPictureRequests } from '../layers/LayerPictureRequests'

/** What the stage screen hands the layer editor (m37-layers.md 3-5). */
export interface LayersStageProps {
  target: StageTarget
  stage: StageView
  view: LayeredStageView
  /** The draft the screen shows; every save sends it as `seenHash`. Null before the draft exists. */
  seenHash: string | null
  busy: boolean
  /** Hands a save's reply back to the stage screen (`StageScreen` `applyStage`). */
  onApply: (result: StageResult) => void
  /** Opens the 2D editor on this stage's draft (the base picture). */
  onEditBase?: () => void
  /** Opens the 2D editor on a scratch stage holding one layer picture (M37f 직접 그리기). */
  onEditPaint?: (stageId: string) => void
  /** W232: the prop's layers are changed on the picture. */
  direct?: boolean
}

/** 「템플릿으로 저장」: this prop's layers, pictures left out, as my own template (`aixelPropTemplates.saveFrom`). */
function SaveTemplate({ target, effect }: { target: StageTarget; effect: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const ok = name.trim().length > 0 && [...name.trim()].length <= 40
  const save = (): void => {
    if (!ok || saving) return
    setSaving(true)
    const templates = effect ? window.aixelEffectTemplates : window.aixelPropTemplates
    void templates.saveFrom(target.root, { assetId: target.assetId, name: name.trim() })
      .then((reply) => {
        setNote(reply.ok ? `「${reply.value.name}」 템플릿으로 저장함 · 레이어${effect ? '·캔버스·기준점' : ''} 저장 · 그림 제외` : reply.error)
        if (reply.ok) { setOpen(false); setName('') }
      })
      .finally(() => setSaving(false))
  }
  return (
    <span className="layer-template">
      {open ? <form onSubmit={(event) => { event.preventDefault(); save() }}>
        <input className="input input-sm" value={name} maxLength={40} placeholder="템플릿 이름" aria-label="템플릿 이름" autoFocus
          onChange={(event) => setName(event.target.value)} />
        <button className="btn btn-sm" type="submit" disabled={!ok || saving}>저장</button>
        <button className="btn btn-sm" type="button" onClick={() => setOpen(false)}>그만두기</button>
      </form> : <button className="btn btn-sm" type="button" onClick={() => { setNote(null); setOpen(true) }}>템플릿으로 저장</button>}
      <span className="hint layer-template-note" role="status">{note ?? ''}</span>
    </span>
  )
}

/** M37 레이어 편집 단계: the layer editor (A3) saving each edit with `setLayered`. */
export function LayersStage({ target, stage, view, seenHash, busy, onApply, onEditBase, onEditPaint, direct }: LayersStageProps): React.JSX.Element {
  const [saving, setSaving] = useState(false)
  const why = !seenHash ? '작업본 없음' : saving || busy ? '저장 중' : null
  const save = (next: LayeredDoc, reason: string): void => {
    if (!seenHash || saving) return
    setSaving(true)
    void window.aixelStages.setLayered(target, seenHash, next, reason).then(onApply).finally(() => setSaving(false))
  }
  const resize = (layerId: string, change: LayerPictureResize): void => {
    if (!seenHash || saving || busy) return
    setSaving(true)
    void window.aixelStages.resizeLayerPicture(target, seenHash, layerId, change).then(onApply).finally(() => setSaving(false))
  }
  // 되돌리기: the draft's newest edit when it was a layer edit (`undoFinish` takes `['layered']` on this stage).
  const last = stage.kindPanel?.lastFinishEdit ?? null
  const undo = (): void => {
    if (!seenHash || saving || !last) return
    setSaving(true)
    void window.aixelStages.undoFinish(target, seenHash).then(onApply).finally(() => setSaving(false))
  }
  // 직접 그리기: the layer's picture copied into a scratch draft, then the 2D editor on it. A refusal shows on the top row.
  const [paintError, setPaintError] = useState<string | null>(null)
  const paint = (layerId: string, part: LayerPaintPart): void => {
    if (!seenHash || saving || !onEditPaint) return
    setSaving(true)
    setPaintError(null)
    void window.aixelEditor.openLayerPaint(target, seenHash, layerId, part)
      .then((reply) => reply.ok ? onEditPaint(reply.stageId) : setPaintError(reply.error))
      .finally(() => setSaving(false))
  }
  const undoButton = <button className="btn btn-sm" type="button" disabled={why !== null || !last} onClick={undo}
    title={why ?? (!last ? '되돌릴 편집 없음' : undefined)}>{last ? `되돌리기 · ${last}` : '되돌리기'}</button>
  return <LayerEditor direct={direct} locked={!seenHash} view={view} host={target} busy={why !== null} why={why ?? paintError} onChange={save} onEditBase={onEditBase}
    onResize={resize} onPaint={onEditPaint ? paint : undefined} pickKey={target.assetId} actions={<>{undoButton}<SaveTemplate target={target} effect={view.kind === 'effect'} /></>}
    renderRequest={seenHash ? (layerId, close) => <LayerPictureRequests target={target} seenHash={seenHash} view={view} layerId={layerId} onClose={close}
      onApplied={(stage) => { onApply({ ok: true, stage, message: null }); close() }} /> : undefined} />
}
