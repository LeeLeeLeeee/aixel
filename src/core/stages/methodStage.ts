import type { StageDef, StageView } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import { getMethod } from '../method'
import { documentHash, StageStore } from '../stage'
import { pngUrl } from './pictures'

/** Human stages supplied by a method work with its document, preview and checks. */
export async function viewMethodStage(asset: AssetHandle, def: StageDef): Promise<StageView> {
  const stage = new StageStore(asset, def.id)
  const method = getMethod(asset.meta.method)
  const versions = await Promise.all((await stage.listVersions()).map((n) => stage.readVersion(n)))
  const latest = versions.at(-1)
  const draft = await stage.hasDraft() ? await stage.readDraft() : null
  const hash = draft && documentHash(draft.document)
  const confirmedHash = draft && documentHash(method.versionDocument?.(draft.document) ?? draft.document)
  const changed = !!draft && confirmedHash !== latest?.documentHash
  const subject = draft ?? latest
  const ctx = { blobs: asset.blobs, stage: { asset, id: def.id } }
  const blockers = subject ? await method.commitBlockers?.(subject.document, ctx) ?? [] : []
  const picture = async (document: unknown) => {
    try {
      return pngUrl(await method.renderPreview(document, ctx))
    } catch (error) {
      if (document === subject?.document && blockers.length) return null
      throw error
    }
  }
  return {
    assetId: asset.meta.assetId, def, state: changed ? 'review' : latest ? 'confirmed' : 'empty',
    blocked: blockers.length,
    versions: await Promise.all(versions.map(async (version) => ({
      version: version.version, inputs: version.inputs, runId: version.runId ?? null, committedAt: version.committedAt,
      documentHash: version.documentHash, candidateId: null, exported: false, preview: await picture(version.document)
    }))),
    draft: draft && hash ? { documentHash: hash, startedFrom: draft.origin?.startedFrom ?? null, changedCells: 0, preview: await picture(draft.document) } : null,
    upstream: [], design: null, proposals: [], activeRunId: null,
    checks: subject ? {
      subject: draft ? { kind: 'draft' } : { kind: 'version', version: latest!.version },
      documentHash: documentHash(subject.document), checkedAt: new Date().toISOString(),
      checks: blockers.map((message, i) => ({
        id: `method-check-${i}`, label: '그림 검사', level: 'block', ok: false, text: message,
        amount: '고쳐야 함', cells: [], cellCount: 0, frameId: null, candidateId: null, proposalId: null
      }))
    } : null,
    confirmWhy: !draft ? '확정할 작업본이 없습니다.' : !changed ? '이미 확정한 판입니다.' : blockers[0] ?? null,
    redoWhy: '새 그림을 가져와 작업본을 바꿀 수 있습니다.'
  }
}
