import materialPattern from '../../../resources/rules/materialPattern.json'
import type { StageCheck } from '../../shared/stages'

export function MaterialPatternNotice({ checks, disabled, onRedo }: {
  checks?: StageCheck[]
  disabled: boolean
  onRedo: (reason: string) => void
}) {
  const dense = checks?.some(({ id, ok }) => !ok && (id === materialPattern.densityCheck.id || id === materialPattern.motifCheck.id))
  return <div className="material-pattern-notice">
    <span className="hint hint-warn" role="status">{dense ? materialPattern.warning : null}</span>
    {dense ? <>
      <span aria-hidden="true">·</span>
      <button type="button" className="ws-btn" disabled={disabled} onClick={() => onRedo(materialPattern.redo.reason)}>
        {materialPattern.redo.label}
      </button>
    </> : null}
  </div>
}
