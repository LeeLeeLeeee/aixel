import type { PaintDocument } from '../../shared/paint'
import type { StageCheck, StageDef, StageView, UpstreamChoice } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import { offRowsFor, offRowsOf, readCheckSettings } from '../checkSettings'
import { hashJson } from '../hash'
import { getMethod } from '../method'
import { bundleExportedAs } from '../sendToGame'
import { documentHash, StageStore, type InputRef, type VersionFile } from '../stage'
import { pngUrl } from './pictures'

function pin(asset: AssetHandle, version: VersionFile<unknown>): InputRef {
  return { assetId: asset.meta.assetId, stageId: version.stageId, version: version.version, hash: version.documentHash }
}

export async function ensureMethodInput(asset: AssetHandle, def: StageDef) {
  const stage = new StageStore(asset, def.id)
  if (await stage.hasDraft() || await stage.latestVersion()) return
  const source = await new StageStore(asset, def.inputs[0]).latestVersion()
  if (!source) return
  const ref = pin(asset, source)
  await stage.createDraft(source.document, 'human', { inputs: [ref], startedFrom: ref })
}

export async function chooseMethodUpstream(asset: AssetHandle, def: StageDef, input: string, choice: UpstreamChoice) {
  if (!def.inputs.includes(input)) throw new Error('이 단계의 앞 판을 골라 주세요.')
  const stage = new StageStore(asset, def.id)
  const draft = await stage.readDraft()
  const source = await new StageStore(asset, input).latestVersion()
  const origin = draft.origin
  if (!source || !origin) throw new Error('고를 수 있는 앞 판이 없습니다.')
  const ref = pin(asset, source)
  if (choice === 'keep') {
    await stage.updateOrigin(origin, { ...origin, kept: [...(origin.kept ?? []).filter((entry) => entry.stageId !== input), ref] })
    return
  }
  if (choice !== 'restart' || !def.copyInput) throw new Error('쓸 앞 판을 골라 스크립트를 실행해 주세요.')
  const copied = getMethod(asset.meta.method).copyInput?.(source, draft.document) ?? { document: source.document }
  await stage.replaceDraft(copied.document, 'human', {
    inputs: [ref], startedFrom: ref, ...(copied.warnings?.length && { inputCopyWarnings: copied.warnings })
  }, draft)
}

/** Human stages supplied by a method work with its document, preview and checks. */
export async function viewMethodStage(asset: AssetHandle, def: StageDef): Promise<StageView> {
  const stage = new StageStore(asset, def.id)
  const method = getMethod(asset.meta.method)
  const versions = await Promise.all((await stage.listVersions()).map((n) => stage.readVersion(n)))
  const latest = versions.at(-1)
  const draft = await stage.hasDraft() ? await stage.readDraft() : null
  const hash = draft && documentHash(draft.document)
  const inputPins = draft?.origin?.inputs ?? latest?.inputs ?? []
  const pickedId = draft?.origin?.candidateId ?? null
  const candidates = def.candidates ? await method.design?.candidates(asset) ?? [] : null
  const newestCandidate = candidates?.at(-1)
  const hasNewCandidate = !!newestCandidate && !!latest && (latest.candidateCount === undefined
    ? newestCandidate.createdAt > latest.committedAt : newestCandidate.number > latest.candidateCount)
  const confirmedHash = draft && documentHash(method.versionDocument?.(draft.document) ?? draft.document)
  const changed = !!draft && (confirmedHash !== latest?.documentHash || hashJson(inputPins) !== hashJson(latest?.inputs ?? []) ||
    pickedId !== (latest?.candidateId ?? null))
  const background = asset.meta.kind === 'background' ? draft?.document as PaintDocument | undefined : undefined
  const subject = draft ?? latest
  const checksOff = await readCheckSettings(asset)
  const ctx = { blobs: asset.blobs, stage: { asset, id: def.id }, checksOff }
  const skipped = new Set<string>()
  const checks: StageCheck[] = []
  if (subject) {
    const rows = method.stageChecks ? await method.stageChecks(subject.document, { ...ctx, onCheckSkipped: (key) => skipped.add(key) }) :
      (await method.commitBlockers?.(subject.document, ctx) ?? []).map((text, i) => ({ id: `method-check-${i}`, level: 'block' as const, text, marks: [] }))
    for (const { id, level, text, marks } of rows) {
      checks.push({
        id, label: level === 'block' ? '그림 검사' : '그림 확인', level: level === 'block' ? 'block' : 'notice',
        ok: false, text, amount: marks.length ? `표시 ${marks.length}곳` : '위치 표시 없음', cells: [], areas: marks,
        cellCount: marks.length, frameId: null, candidateId: null, proposalId: null
      })
    }
  }
  const blockers = checks.filter(({ level }) => level === 'block')
  const warnings = checks.filter(({ level }) => level === 'notice')
  const picture = async (document: unknown, id = def.id) => {
    try {
      return pngUrl(await method.renderPreview(document, { ...ctx, stage: { asset, id } }))
    } catch (error) {
      if (document === subject?.document && blockers.length) return null
      throw error
    }
  }
  const inputs = def.inputs.map((id) => new StageStore(asset, id))
  const upstream = (await Promise.all(inputs.map(async (input) => {
    const current = await input.latestVersion()
    if (!current) return []
    const held = draft?.origin?.kept?.find((ref) => ref.stageId === current.stageId)
    const used = inputPins.find((ref) => ref.stageId === current.stageId)
    if (!used || used.version >= current.version || held?.version === current.version) return []
    return [{ stageId: current.stageId, used, latest: pin(asset, current), changedCells: [] }]
  }))).flat()
  const script = def.runner === 'script' ? method.stageScript : undefined
  const scriptInputs = script && inputs[0] ? await Promise.all((await inputs[0].listVersions()).map(async (n) => {
    const version = await inputs[0].readVersion(n)
    return { version: n, preview: await picture(version.document, version.stageId), panel: await script.panel?.(version.document, ctx) }
  })) : null
  return {
    assetId: asset.meta.assetId, def, state: upstream.length ? 'upstream-changed' :
      changed || hasNewCandidate || (!latest && candidates?.length) ? 'review' : latest ? 'confirmed' : 'empty',
    blocked: blockers.length,
    versions: await Promise.all(versions.map(async (version) => {
      const exportVersion = await bundleExportedAs(stage, version.version, version.version === latest?.version)
      return {
        version: version.version, inputs: version.inputs, runId: version.runId ?? null, committedAt: version.committedAt,
        documentHash: version.documentHash, candidateId: version.candidateId ?? null, exported: exportVersion !== null, exportVersion,
        confirmNote: version.confirmNote, ...(version.outputChange && { outputChange: version.outputChange }),
        ...(version.checksOff ? { checksOff: offRowsOf(version.checksOff) } : {}), preview: await picture(version.document)
      }
    })),
    draft: draft && hash ? { documentHash: hash, layered: background?.schemaVersion === 2 || undefined,
      originalSize: background?.originalSize, matchesLatest: !changed, startedFrom: draft.origin?.startedFrom ?? null, changedCells: 0, preview: await picture(draft.document) } : null,
    upstream, design: candidates && {
      candidates, pickedId,
      confirmed: versions.flatMap(({ version, candidateId }) => candidateId ? [{ version, candidateId }] : [])
    },
    proposals: [], activeRunId: null,
    checksOff: offRowsFor(def.id, [...skipped]),
    ...(subject && await method.stageView?.(subject.document, { asset, history: draft?.history ?? null })),
    ...(draft?.origin?.inputCopyWarnings && { inputCopyWarnings: draft.origin.inputCopyWarnings }),
    ...(scriptInputs ? { methodScript: { inputs: scriptInputs } } : {}),
    checks: subject ? {
      subject: draft ? { kind: 'draft' } : { kind: 'version', version: latest!.version },
      documentHash: documentHash(subject.document), checkedAt: new Date().toISOString(), checks
    } : null,
    confirmWhy: upstream.length ? '새 앞 판을 쓸지 지금 작업본을 유지할지 골라 주세요.' :
      !draft ? def.candidates ? '시안을 골라야 확정할 수 있습니다.' : '확정할 작업본이 없습니다.' :
        !changed ? '이미 확정한 판입니다.' : blockers[0]?.text ?? null,
    ...(script?.confirmWarnings?.(def.id) && warnings.length && !blockers.length ? {
      confirmReason: { checks: warnings.map(({ id }) => id), text: '가장자리를 확인하고 이 그림을 사용할 까닭을 적어 주세요.' }
    } : {}),
    redoWhy: script ? scriptInputs?.length ? null : '앞 단계의 판을 먼저 확정해 주세요.' : def.candidates ? null : '새 그림을 가져와 작업본을 바꿀 수 있습니다.'
  }
}
