import { useEffect, useState } from 'react'
import materialPattern from '../../../resources/rules/materialPattern.json'
import type { InputVersionRef, StageCheck } from '../../shared/stages'
import type { BoxWallSettings } from '../../shared/tileKinds'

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

/**
 * W99 g3 (B04): a box wall's stages keep the material warning seen when the wall was made: the material's pattern as the
 * wall lays it is too fine (`wallMaterialPattern`, the same check as 새 에셋). The words come from the rule file.
 */
export function WallMaterialNotice({ dense }: { dense: boolean }) {
  return <div className="material-pattern-notice">
    <span className="hint hint-warn" role="status">{dense ? materialPattern.wallWarning : null}</span>
  </div>
}

const wallPatterns = new Map<string, Promise<boolean>>()

/** Whether the material the wall was made from is too fine at the wall's size; null while checking or without one. */
export function useWallMaterialDense(root: string, material: InputVersionRef | null,
  wall: Pick<BoxWallSettings, 'view' | 'tileSize' | 'variants'> | null): boolean | null {
  const key = material && wall ? JSON.stringify([root, material.assetId, material.hash, wall.view, wall.tileSize, wall.variants]) : null
  const [found, setFound] = useState<{ key: string; dense: boolean } | null>(null)
  useEffect(() => {
    if (!key || !material || !wall) return
    let live = true
    let pending = wallPatterns.get(key)
    if (!pending) {
      pending = window.aixelStageSetup.wallMaterialPattern(root, material, wall).then((result) => result.ok && result.dense)
      wallPatterns.set(key, pending)
    }
    void pending.then((dense) => { if (live) setFound({ key, dense }) }, () => undefined)
    return () => { live = false }
  }, [key])
  return found?.key === key ? found.dense : null
}
