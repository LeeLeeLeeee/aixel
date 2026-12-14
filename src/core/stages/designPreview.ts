import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assetBodyPlan, bodyPlanFor } from '../../shared/bodyPlan'
import type { CharacterTaskTarget, ConfirmTaskRequest, DesignPreview, DesignPreviewRequest } from '../../shared/characterTasks'
import type { StageTarget } from '../../shared/stages'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson, sha256 } from '../hash'
import { refuseHeld } from '../migrationHold'
import { readPalette } from '../palette'
import { documentHash, StageStore } from '../stage'
import { DESIGN, PIXEL, TOUCH, stageContext } from './character'
import { pixelDocument, pngUrl } from './pictures'
import { savePixelHandoff } from './pixelHandoff'
import { candidateConversion, checkPython, convertCharacterDesign, recordCanvas, type PrepareStageOptions } from './runs'
import { confirmPixelStageInLock, graphLock, readDraft, saveStageArtifacts, store, versionRef } from './state'

async function conversion(target: StageTarget, request: DesignPreviewRequest, options: PrepareStageOptions) {
  const ctx = await stageContext({ ...target, stageId: PIXEL })
  const input = await candidateConversion(ctx, request.candidateId, request.logicalSize)
  const plan = assetBodyPlan(ctx.asset.meta)
  const python = options.pythonPath ?? 'python3'
  const resourceRoot = resolve(options.resourceRoot ?? process.cwd())
  const key = hashJson({
    converter: 1, asset: ctx.asset.dir, candidate: input.candidate.id, source: sha256(input.png),
    settings: input.settings, plan, palette: input.spec.palette, python, resourceRoot
  })
  return { ctx, ...input, plan, python, resourceRoot, key }
}

type Converted = Awaited<ReturnType<typeof convertCharacterDesign>>
type SavedPreview = { request: DesignPreviewRequest; view: DesignPreview; converted: Converted }
const previews = new Map<string, Promise<SavedPreview>>()
let queue: Promise<unknown> = Promise.resolve()

export async function previewDesign(target: StageTarget, request: DesignPreviewRequest, options: PrepareStageOptions): Promise<DesignPreview> {
  const input = await conversion(target, request, options)
  const known = previews.get(input.key)
  if (known) return (await known).view
  const work = queue.then(async () => {
    const { ctx, candidate, plan, spec, python, resourceRoot, settings, png } = input
    const probe = await checkPython(python)
    if (!probe.ok) throw new Error(probe.error)
    const dir = await mkdtemp(join(tmpdir(), 'aixel-design-preview-'))
    try {
      const converted = await convertCharacterDesign(png, settings, dir, resourceRoot, python, {})
      const { bytes, image, palette, checks, colors } = converted
      const document = pixelDocument(image.width, image.height, palette, { hash: sha256(bytes), ext: 'png' })
      const paletteRef = spec.palette
      const paletteName = paletteRef?.paletteId
        ? (await readPalette(ctx.asset.lib, paletteRef.paletteId, paletteRef.version).catch(() => null))?.name ?? paletteRef.paletteId
        : settings.palette ? '게임 팔레트' : null
      const view: DesignPreview = {
        candidateId: candidate.id,
        previewKey: input.key,
        preview: pngUrl(bytes),
        sourceSize: { width: candidate.width, height: candidate.height },
        gameSize: { width: image.width, height: image.height },
        characterHeight: settings.characterHeight,
        bodyPlan: plan ? { ...plan, label: bodyPlanFor(plan).label } : null,
        paletteName,
        usedColors: colors,
        paletteSize: palette.length,
        checks: { subject: { kind: 'draft' }, documentHash: documentHash(document), checkedAt: new Date().toISOString(), checks }
      }
      return { request, view, converted }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  queue = work.catch(() => {})
  previews.set(input.key, work)
  try {
    return (await work).view
  } catch (error) {
    previews.delete(input.key)
    throw error
  } finally {
    if (previews.size > 32) {
      const oldest = previews.keys().next().value
      if (oldest) previews.delete(oldest)
    }
  }
}

const handoffPath = (dir: string): string => join(dir, '.design-handoff.json')

interface DesignHandoff {
  draftHash: string
  request: DesignPreviewRequest
}

export async function designHandoff(dir: string): Promise<DesignHandoff | null> {
  const path = handoffPath(dir)
  return await exists(path) ? await readJson(path) as DesignHandoff : null
}

export async function confirmDesignTask(
  target: CharacterTaskTarget, request: ConfirmTaskRequest, options: PrepareStageOptions, guard: () => void
): Promise<string | undefined> {
  const design = await stageContext({ ...target, stageId: DESIGN })
  const handoff = await designHandoff(design.asset.dir)
  const previewKey = request.previewKey ?? (handoff?.draftHash === request.confirmHash
    ? (await previewDesign({ ...target, stageId: DESIGN }, handoff.request, options)).previewKey : null)
  const cached = previewKey && previews.get(previewKey)
  if (!cached) throw new Error('고른 시안을 다시 미리 본 뒤 확정해 주세요.')
  const cachedResult = await cached
  return graphLock(design.asset, async () => {
    const input = await conversion({ ...target, stageId: PIXEL }, cachedResult.request, options)
    const { ctx } = input
    const designCtx = { ...design, asset: ctx.asset }
    const draft = await readDraft(designCtx)
    if (!draft || draft.origin?.pending || draft.origin?.candidateId !== input.candidate.id ||
        hashJson(draft) !== request.confirmHash || input.key !== previewKey) {
      throw new Error('시안 선택이나 변환 설정이 바뀌었습니다. 다시 미리 본 뒤 확정해 주세요.')
    }
    await refuseHeld(ctx.asset.dir, 'edit')
    const pixel = await readDraft(ctx)
    if (pixel?.origin?.pending) throw new Error('픽셀 실행 결과를 먼저 처리해 주세요.')
    let saved = await store(designCtx).latestVersion()
    guard()
    const path = handoffPath(ctx.asset.dir)
    await writeJsonAtomic(path, { draftHash: request.confirmHash, request: cachedResult.request } satisfies DesignHandoff)
    if (!saved || saved.documentHash !== documentHash(draft.document) || saved.candidateId !== input.candidate.id ||
        hashJson(saved.inputs) !== hashJson(draft.origin.inputs)) {
      try {
        await confirmPixelStageInLock(designCtx, documentHash(draft.document), request.note)
      } catch (error) {
        await rm(path, { force: true })
        throw error
      }
      saved = await store(designCtx).latestVersion()
    }
    if (!saved) throw new Error('확정된 디자인 판을 읽지 못했습니다.')
    const ref = versionRef(ctx.asset, saved)
    try {
      if (pixel?.origin?.inputs.some((existing) => hashJson(existing) === hashJson(ref))) {
        await recordCanvas(ctx, pixel.document)
        await rm(path, { force: true })
        return
      }
      const { bytes, image, palette, checks, proposals, skipped } = cachedResult.converted
      const doc = pixelDocument(image.width, image.height, palette, await ctx.asset.blobs.put(bytes, 'png'))
      await saveStageArtifacts(ctx, doc, { checks, proposals, skipped })
      const touch = new StageStore(ctx.asset, TOUCH)
      if (await touch.hasDraft() || await touch.latestVersion()) {
        await savePixelHandoff(ctx.asset, { design: ref, document: doc, before: pixel ?? null })
        await rm(path, { force: true })
        return
      }
      await store(ctx).replaceDraft(doc, 'tool:stage', { inputs: [ref], startedFrom: ref }, pixel, guard)
      await recordCanvas(ctx, doc)
      await rm(path, { force: true })
    } catch {
      return '디자인 판을 저장했습니다. 픽셀 작업본 인계를 다시 시도해 주세요.'
    }
  })
}
