import { useState } from 'react'
import type { LayeredDoc, LayeredStageView } from '../../shared/layered/types'
import type { StageResult, StageTarget, StageView } from '../../shared/stages'
import { LayerEditor } from '../layers/LayerEditor'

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
}

/** M37 레이어 편집 단계: the layer editor (A3) saving each edit with `setLayered`. */
export function LayersStage({ target, view, seenHash, busy, onApply, onEditBase }: LayersStageProps): React.JSX.Element {
  const [saving, setSaving] = useState(false)
  const why = !seenHash ? '작업본이 없어 고칠 수 없습니다.' : saving || busy ? '저장하는 중입니다.' : null
  const save = (next: LayeredDoc, reason: string): void => {
    if (!seenHash || saving) return
    setSaving(true)
    void window.aixelStages.setLayered(target, seenHash, next, reason).then(onApply).finally(() => setSaving(false))
  }
  return <LayerEditor view={view} busy={why !== null} why={why} onChange={save} onEditBase={onEditBase} />
}
