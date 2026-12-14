import { EFFECT_VALUES_STAGE } from '../../shared/effects/editor'

export async function startRequestedValueCandidates(root: string, assetId: string, request: string): Promise<string | undefined> {
  if (!request) return
  try {
    const opened = await window.aixelEffectEditor.open({ root, assetId, stageId: EFFECT_VALUES_STAGE })
    if (!opened.ok) throw new Error(opened.error)
    const started = await window.aixelValueCandidates.start({ root, assetId, request, base: opened.value.document })
    if (!started.ok) throw new Error(started.error)
  } catch (error) {
    return `값 후보 요청 실패 · ${error instanceof Error ? error.message : String(error)}`
  }
}
