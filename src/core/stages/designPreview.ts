import { configurationRoot } from '../asset'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assetBodyPlan, bodyPlanFor } from '../../shared/bodyPlan'
import type { CharacterTaskTarget, ConfirmTaskRequest, DesignPixelizationTake, DesignPreview, DesignPreviewRequest } from '../../shared/characterTasks'
import type { KindDesignPreview, KindDesignPreviewRequest, StageTarget } from '../../shared/stages'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson, sha256 } from '../hash'
import { refuseHeld } from '../migrationHold'
import { readPalette } from '../palette'
import { documentHash, StageStore, type InputRef } from '../stage'
import { DESIGN, PIXEL, TOUCH, stageContext, type StageContext } from './character'
import { pixelDocument, pngUrl } from './pictures'
import { designPixelizationSource, confirmedRedraw, finishPixelizationTake, pendingPixelization, receivedRedraw, redrawRunning, rememberConfirmedRedraw, rememberReferenceFit, usedColors, type RedrawPicture, type ReferenceFit } from './designRedraw'
import { readKindPixelization } from './kindPixelization'
import { measureKindDraft } from './pixelization'
import { savePixelHandoff } from './pixelHandoff'
import { candidatePng, kindPixelizationSettings, candidateConversion, checkPython, convertCharacterDesign, recordCanvas, type PrepareStageOptions } from './runs'
import { confirmPixelStageInLock, designSizesPath, graphLock, readDesignSizes, readDraft, saveStageArtifacts, store, versionRef, type PixelDraft } from './state'

export async function previewKindDesign(target: StageTarget, request: KindDesignPreviewRequest, options: PrepareStageOptions): Promise<KindDesignPreview> {
  const ctx = await stageContext({ ...target, stageId: DESIGN })
  const kind = await readKindPixelization(ctx.asset)
  if (!kind) throw new Error('이 종류의 디자인은 픽셀화할 수 없습니다.')
  const { candidate, png } = await candidatePng(ctx, request.candidateId)
  const source = await designPixelizationSource(ctx.asset, candidate.id, request.source,
    { hash: candidate.blob, ext: 'png', width: candidate.width, height: candidate.height, name: '시안' })
  const bytes = request.source === 'design' ? png : await ctx.asset.blobs.get(source)
  const dir = await mkdtemp(join(tmpdir(), 'aixel-kind-preview-'))
  try {
    const converted = await convertCharacterDesign(bytes, kindPixelizationSettings(ctx, kind), dir,
      options.resourceRoot ?? process.cwd(), options.pythonPath ?? 'python3', {})
    return {
      preview: pngUrl(converted.bytes), sourceHash: source.hash, fit: converted.fit,
      targetSize: measureKindDraft(converted.image, kind.targetSize, converted.palette)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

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
      const { bytes, image, palette, checks, colors, fit } = converted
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
        bodySize: spec.defaults.bodySize ?? null,
        bodyPlan: plan ? { ...plan, label: bodyPlanFor(plan).label } : null,
        paletteName,
        usedColors: colors,
        paletteSize: palette.length,
        checks: { subject: { kind: 'draft' }, documentHash: documentHash(document), checkedAt: new Date().toISOString(), checks },
        fit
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
  /** W79: the 다시 그린 안 (by its run) handed over instead of the 게임 크기 미리보기. */
  redrawRunId?: string
  pixelization?: DesignPixelizationTake
}

/**
 * W79: the 다시 그린 안 taken with 받기, as the conversion 픽셀 손질 starts from. Its PNG goes over as it is: the palette
 * is the asset's fixed one (a color outside it refuses), or the colors it uses when 02 picks one.
 */
function redrawConversion(input: Awaited<ReturnType<typeof conversion>>, picture: RedrawPicture): Converted {
  const { settings } = input
  const { bytes, image } = picture
  const used = [...usedColors(image)].sort()
  const palette = picture.palette ?? settings.palette
  const fixed = palette?.map((c) => c.toLowerCase()) ?? null
  if (fixed && used.some((c) => !fixed.includes(c))) throw new Error('픽셀화 결과에 팔레트 밖 색이 있어 확정할 수 없습니다.')
  if (used.some((c) => c.length !== 7)) throw new Error('픽셀화 결과에 반투명 칸이 있어 확정할 수 없습니다.')
  return { bytes, image, colors: used.length, palette: palette ?? used, checks: [], proposals: [], skipped: [], fit: null }
}

export async function designHandoff(dir: string): Promise<DesignHandoff | null> {
  const path = handoffPath(dir)
  return await exists(path) ? await readJson(path) as DesignHandoff : null
}

export async function confirmDesignTask(
  target: CharacterTaskTarget, request: ConfirmTaskRequest, options: PrepareStageOptions, guard: () => void
): Promise<{ handedOff: boolean; message?: string }> {
  const design = await stageContext({ ...target, stageId: DESIGN })
  if (await redrawRunning(design.asset)) throw new Error('이미지 개선과 픽셀화가 끝난 뒤 확정해 주세요.')
  const handoff = await designHandoff(configurationRoot(design.asset))
  const resumed = handoff?.draftHash === request.confirmHash ? handoff : null
  const redrawRunId = request.redrawRunId ?? (request.previewKey ? undefined : resumed?.redrawRunId)
  const previewKey = redrawRunId ? null : request.previewKey ?? (resumed
    ? (await previewDesign({ ...target, stageId: DESIGN }, resumed.request, options)).previewKey : null)
  const preview = previewKey ? await previews.get(previewKey) : null
  if (!redrawRunId && !preview) throw new Error('고른 시안을 다시 미리 본 뒤 확정해 주세요.')
  const resuming = !!redrawRunId && resumed?.redrawRunId === redrawRunId
  const pixelization = redrawRunId ? request.pixelization ?? (resuming ? resumed?.pixelization : undefined) : undefined
  return graphLock(design.asset, async () => {
    if (await redrawRunning(design.asset)) throw new Error('이미지 개선과 픽셀화가 끝난 뒤 확정해 주세요.')
    const draft = await readDraft(design)
    const candidateId = draft?.origin?.candidateId
    if (!draft || !draft.origin || !candidateId || draft.origin.pending || hashJson(draft) !== request.confirmHash) {
      throw new Error('시안 선택이나 변환 설정이 바뀌었습니다. 다시 미리 본 뒤 확정해 주세요.')
    }
    const conversionRequest = preview?.request ?? { candidateId }
    const input = await conversion({ ...target, stageId: PIXEL }, conversionRequest, options)
    const { ctx } = input
    if (candidateId !== input.candidate.id || (!redrawRunId && input.key !== previewKey)) {
      throw new Error('시안 선택이나 변환 설정이 바뀌었습니다. 다시 미리 본 뒤 확정해 주세요.')
    }
    const designCtx = { ...design, asset: ctx.asset }
    const redraw = !redrawRunId ? null : pixelization
      ? await pendingPixelization(ctx.asset, candidateId, input.candidate.blob, redrawRunId, pixelization, resuming)
      : await receivedRedraw(ctx.asset, candidateId, redrawRunId)
    const converted = redraw ? redrawConversion(input, redraw) : preview!.converted
    await refuseHeld(ctx.asset.dir, 'edit')
    const pixel = await readDraft(ctx)
    if (pixel?.origin?.pending) throw new Error('픽셀 실행 결과를 먼저 처리해 주세요.')
    let saved = await store(designCtx).latestVersion()
    guard()
    const path = handoffPath(configurationRoot(ctx.asset))
    await writeJsonAtomic(path, { draftHash: request.confirmHash, request: conversionRequest, redrawRunId, pixelization } satisfies DesignHandoff)
    const sameSource = !!saved && saved.documentHash === documentHash(draft.document) && saved.candidateId === input.candidate.id &&
      hashJson(saved.inputs) === hashJson(draft.origin.inputs)
    // 리뷰 1: the same 시안 with another 쓸 그림 (a 다시 그린 안 taken after 확정, or back to the 게임 크기 미리보기) is a new 판.
    const sameUse = !!saved && ((await confirmedRedraw(ctx.asset, saved.version).catch(() => null))?.runId ?? null) === (redraw?.runId ?? null)
    if (!sameSource || !sameUse) {
      try {
        await confirmPixelStageInLock(designCtx, documentHash(draft.document), request.note, sameSource)
      } catch (error) {
        await rm(path, { force: true })
        throw error
      }
      saved = await store(designCtx).latestVersion()
      if (saved) await rememberConfirmedRedraw(ctx.asset, saved.version, input.candidate.id, redraw)
    }
    if (!saved) throw new Error('확정된 디자인 판을 읽지 못했습니다.')
    await rememberSize(configurationRoot(ctx.asset), saved.version, conversionRequest)
    const ref = versionRef(ctx.asset, saved)
    try {
      await handPixel(ctx, ref, converted, pixel, guard, redraw ? redraw.referenceFit : previewReferenceFit(converted, input.candidate.blob))
      if (pixelization && redrawRunId) await finishPixelizationTake(ctx.asset, candidateId, redrawRunId)
      await rm(path, { force: true })
      return { handedOff: true }
    } catch {
      return { handedOff: false, message: '디자인 판을 저장했습니다. 픽셀 작업본 인계를 다시 시도해 주세요.' }
    }
  })
}

/**
 * 리뷰 1: the 그림 칸 크기 a design version was converted at, so 「확정 판과 견주기」 shows what 픽셀 손질 got, not
 * the 시안 at the automatic size. Nothing is kept for the automatic size.
 */
async function rememberSize(dir: string, version: number, request: DesignPreviewRequest): Promise<void> {
  const sizes = await readDesignSizes(dir)
  const key = String(version)
  if (!request.logicalSize && !(key in sizes)) return
  const next = { ...sizes }
  if (request.logicalSize) next[key] = request.logicalSize
  else delete next[key]
  await writeJsonAtomic(designSizesPath(dir), next)
}

/** The pixel draft made from a confirmed design version; once 손질 has started it waits as a new design to choose. */
function previewReferenceFit({ fit, image }: Converted, sourceHash: string): ReferenceFit | undefined {
  return fit ? { ...fit, sourceHash, width: image.width, height: image.height } : undefined
}

async function handPixel(
  ctx: StageContext, ref: InputRef, converted: Converted, pixel: PixelDraft | null, guard: () => void, fit?: ReferenceFit
): Promise<void> {
  if (pixel?.origin?.inputs.some((existing) => hashJson(existing) === hashJson(ref))) {
    await recordCanvas(ctx, pixel.document)
    return
  }
  const { bytes, image, palette, checks, proposals, skipped } = converted
  const doc = pixelDocument(image.width, image.height, palette, await ctx.asset.blobs.put(bytes, 'png'))
  await saveStageArtifacts(ctx, doc, { checks, proposals, skipped })
  await rememberReferenceFit(ctx.asset, ref.version, fit)
  const touch = new StageStore(ctx.asset, TOUCH)
  if (await touch.hasDraft() || await touch.latestVersion()) {
    await savePixelHandoff(ctx.asset, { design: ref, document: doc, before: pixel ?? null })
    return
  }
  await store(ctx).replaceDraft(doc, 'tool:stage', { inputs: [ref], startedFrom: ref }, pixel, guard)
  await recordCanvas(ctx, doc)
}

/**
 * fix5 (W2-01): a character whose design version was confirmed without a pixel draft (older libraries) makes its pixel
 * draft from that confirmed version, converted with the confirmed candidate and the remembered grid if it is the same one.
 */
export async function pixelFromDesign(target: CharacterTaskTarget, options: PrepareStageOptions, guard: () => void): Promise<void> {
  const design = await stageContext({ ...target, stageId: DESIGN })
  const confirmed = await store(design).latestVersion()
  if (!confirmed?.candidateId) throw new Error('디자인 고르기를 먼저 확정해 주세요.')
  const handoff = await designHandoff(configurationRoot(design.asset))
  const request = handoff?.request.candidateId === confirmed.candidateId ? handoff.request : { candidateId: confirmed.candidateId }
  // 리뷰 2: a version confirmed with a 다시 그린 안 hands that very picture over, not the 시안's 게임 크기 미리보기.
  const redraw = await confirmedRedraw(design.asset, confirmed.version)
  const converted = redraw ? redrawConversion(await conversion({ ...target, stageId: PIXEL }, request, options), redraw) : await (async () => {
    const { previewKey } = await previewDesign({ ...target, stageId: DESIGN }, request, options)
    const cached = previews.get(previewKey)
    if (!cached) throw new Error('디자인 판을 게임 크기로 바꾸지 못했습니다. 다시 시도해 주세요.')
    return (await cached).converted
  })()
  await graphLock(design.asset, async () => {
    const ctx = await stageContext({ ...target, stageId: PIXEL })
    await refuseHeld(ctx.asset.dir, 'edit')
    const saved = await store({ ...design, asset: ctx.asset }).latestVersion()
    if (saved?.version !== confirmed.version || saved.documentHash !== confirmed.documentHash) {
      throw new Error('확정한 디자인 판이 바뀌었습니다. 다시 확인해 주세요.')
    }
    const pixel = await readDraft(ctx)
    if (pixel?.origin?.pending) throw new Error('픽셀 실행 결과를 먼저 처리해 주세요.')
    if (pixel) throw new Error('픽셀 원본이 이미 있습니다.')
    guard()
    await rememberSize(configurationRoot(ctx.asset), saved.version, request)
    const designLayer = saved.document.layers.find((layer) => layer.kind === 'reference')
    const fit = redraw ? redraw.referenceFit : designLayer && previewReferenceFit(converted, designLayer.image.hash)
    await handPixel(ctx, versionRef(ctx.asset, saved), converted, null, guard, fit)
    // 리뷰 3: a design confirm whose 인계 failed left its record; this made the same 인계, so the design task stops asking.
    if (handoff && handoff.request.candidateId === saved.candidateId) {
      if (handoff.pixelization && redraw && handoff.redrawRunId === redraw.runId) {
        await finishPixelizationTake(ctx.asset, handoff.request.candidateId, redraw.runId)
      }
      await rm(handoffPath(configurationRoot(ctx.asset)), { force: true })
    }
  })
}
