import { useEffect, useState } from 'react'
import materialPattern from '../../../resources/rules/materialPattern.json'
import type { AixelStageSetupApi } from '../../shared/stageSetup'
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
export function WallMaterialNotice({ pattern }: { pattern: WallPattern | null }) {
  const error = pattern && 'error' in pattern ? pattern.error : undefined
  return <div className="material-pattern-notice">
    <span className="hint hint-warn" role="status" title={error}>
      {pattern && 'dense' in pattern && pattern.dense ? materialPattern.wallWarning : error !== undefined ? '무늬 검사 실패' : null}
    </span>
  </div>
}

/** The wall material check's answer: dense or not, or why it could not check (새 에셋 says 「무늬 검사 실패」 too). */
export type WallPattern = { dense: boolean } | { error: string }
type PatternResult = Awaited<ReturnType<AixelStageSetupApi['wallMaterialPattern']>>

const wallPatterns = new Map<string, Promise<WallPattern>>()

/**
 * The check for one material at one wall size, kept for the session. W99 g3 review 5: a check that failed (Python
 * settings, a dropped call) is not kept, so opening the wall again after fixing it checks again.
 */
export function checkWallPattern(key: string, run: () => Promise<PatternResult>): Promise<WallPattern> {
  const kept = wallPatterns.get(key)
  if (kept) return kept
  const pending = run().then((result): WallPattern => result.ok ? { dense: result.dense } : { error: result.error },
    (error: unknown): WallPattern => ({ error: String(error) }))
  wallPatterns.set(key, pending)
  void pending.then((pattern) => { if ('error' in pattern && wallPatterns.get(key) === pending) wallPatterns.delete(key) })
  return pending
}

/** The material the wall was made from, checked at the wall's size; null while checking or without one. */
export function useWallMaterialPattern(root: string, material: InputVersionRef | null,
  wall: Pick<BoxWallSettings, 'view' | 'tileSize' | 'variants'> | null): WallPattern | null {
  const key = material && wall ? JSON.stringify([root, material.assetId, material.hash, wall.view, wall.tileSize, wall.variants]) : null
  const [found, setFound] = useState<{ key: string; pattern: WallPattern } | null>(null)
  useEffect(() => {
    if (!key || !material || !wall) return
    let live = true
    void checkWallPattern(key, () => window.aixelStageSetup.wallMaterialPattern(root, material, wall))
      .then((pattern) => { if (live) setFound({ key, pattern }) })
    return () => { live = false }
  }, [key])
  return found?.key === key ? found.pattern : null
}
