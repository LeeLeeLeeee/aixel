import { configurationRoot } from '../asset'

import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { CharacterTaskTarget, ConfirmTaskRequest, DesignPixelizationTake } from '../../shared/characterTasks'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { refuseHeld } from '../migrationHold'
import type { Rgba } from '../png'
import { documentHash, StageStore, type InputRef } from '../stage'
import { DESIGN, PIXEL, TOUCH, readCharacterSpec, stageContext, type StageContext } from './character'
import { confirmedRedraw, finishPixelizationTake, pendingPixelization, receivedRedraw, redrawRunning, rememberConfirmedRedraw, rememberReferenceFit, type RedrawPicture, type ReferenceFit } from './designRedraw'
import { gridFloor, gridPicture, usedColors } from './gridPicture'
import { pixelDocument } from './pictures'
import { savePixelHandoff } from './pixelHandoff'
import { candidatePng, recordCanvas } from './runs'
import { confirmPixelStageInLock, graphLock, readDraft, saveStageArtifacts, store, versionRef, type PixelDraft } from './state'

/** What 픽셀 손질 starts from: a picture at the game's size, never a scaled one. */
interface Handed { bytes: Buffer; image: Rgba; palette: string[]; fit?: ReferenceFit }

/** A 시안 already at the game's size, cell for cell on the canvas; one that does not fit is refused with the reason. */
async function asIsPicture(ctx: StageContext, candidateId: string): Promise<Handed> {
  const { candidate, png } = await candidatePng(ctx, candidateId)
  const { defaults } = await readCharacterSpec(ctx.asset)
  const { bytes, image, palette, fit } = gridPicture(png, { ...defaults, floor: gridFloor(ctx.asset.meta, defaults.canvas) })
  return { bytes, image, palette, fit: { ...fit, sourceHash: candidate.blob, width: image.width, height: image.height } }
}

const handoffPath = (dir: string): string => join(dir, '.design-handoff.json')

interface DesignHandoff {
  draftHash: string
  request: { candidateId: string }
  /** W79: the 다시 그린 안 (by its run) handed over; without it the 시안 goes over as it is. */
  redrawRunId?: string
  pixelization?: DesignPixelizationTake
}

/**
 * W79: the 다시 그린 안 taken with 받기, as the picture 픽셀 손질 starts from. Its PNG goes over as it is: the palette
 * is the asset's fixed one (a color outside it refuses), or the colors it uses when 02 picks one.
 */
async function redrawPicture(ctx: StageContext, picture: RedrawPicture): Promise<Handed> {
  const { bytes, image, referenceFit: fit } = picture
  const used = [...usedColors(image)].sort()
  const palette = picture.palette ?? (await readCharacterSpec(ctx.asset)).defaults.palette
  const fixed = palette?.map((c) => c.toLowerCase()) ?? null
  if (fixed && used.some((c) => !fixed.includes(c))) throw new Error('픽셀화 결과에 팔레트 밖 색이 있어 확정할 수 없습니다.')
  if (used.some((c) => c.length !== 7)) throw new Error('픽셀화 결과에 반투명 칸이 있어 확정할 수 없습니다.')
  return { bytes, image, palette: palette ?? used, fit }
}

export async function designHandoff(dir: string): Promise<DesignHandoff | null> {
  const path = handoffPath(dir)
  return await exists(path) ? await readJson(path) as DesignHandoff : null
}

export async function confirmDesignTask(
  target: CharacterTaskTarget, request: ConfirmTaskRequest, guard: () => void
): Promise<{ handedOff: boolean; message?: string }> {
  const design = await stageContext({ ...target, stageId: DESIGN })
  if (await redrawRunning(design.asset)) throw new Error('이미지 개선과 픽셀화가 끝난 뒤 확정해 주세요.')
  const handoff = await designHandoff(configurationRoot(design.asset))
  const resumed = handoff?.draftHash === request.confirmHash ? handoff : null
  const redrawRunId = request.redrawRunId ?? (request.asIs ? undefined : resumed?.redrawRunId)
  if (!redrawRunId && !request.asIs && !resumed) throw new Error('픽셀화 결과를 받거나 게임 크기로 그린 그림을 골라 확정해 주세요.')
  const resuming = !!redrawRunId && resumed?.redrawRunId === redrawRunId
  const pixelization = redrawRunId ? request.pixelization ?? (resuming ? resumed?.pixelization : undefined) : undefined
  return graphLock(design.asset, async () => {
    if (await redrawRunning(design.asset)) throw new Error('이미지 개선과 픽셀화가 끝난 뒤 확정해 주세요.')
    const draft = await readDraft(design)
    const candidateId = draft?.origin?.candidateId
    if (!draft || !draft.origin || !candidateId || draft.origin.pending || hashJson(draft) !== request.confirmHash) {
      throw new Error('시안 선택이 바뀌었습니다. 다시 확인한 뒤 확정해 주세요.')
    }
    const ctx = await stageContext({ ...target, stageId: PIXEL })
    const { candidate } = await candidatePng(ctx, candidateId)
    const designCtx = { ...design, asset: ctx.asset }
    const redraw = !redrawRunId ? null : pixelization
      ? await pendingPixelization(ctx.asset, candidateId, candidate.blob, redrawRunId, pixelization, resuming)
      : await receivedRedraw(ctx.asset, candidateId, redrawRunId)
    const picture = redraw ? await redrawPicture(ctx, redraw) : await asIsPicture(ctx, candidateId)
    await refuseHeld(ctx.asset.dir, 'edit')
    const pixel = await readDraft(ctx)
    if (pixel?.origin?.pending) throw new Error('픽셀 실행 결과를 먼저 처리해 주세요.')
    let saved = await store(designCtx).latestVersion()
    guard()
    const path = handoffPath(configurationRoot(ctx.asset))
    await writeJsonAtomic(path, { draftHash: request.confirmHash, request: { candidateId }, redrawRunId, pixelization } satisfies DesignHandoff)
    const sameSource = !!saved && saved.documentHash === documentHash(draft.document) && saved.candidateId === candidateId &&
      hashJson(saved.inputs) === hashJson(draft.origin.inputs)
    // 리뷰 1: the same 시안 with another 쓸 그림 (a 다시 그린 안 taken after 확정, or back to the 시안 as it is) is a new 판.
    const sameUse = !!saved && ((await confirmedRedraw(ctx.asset, saved.version).catch(() => null))?.runId ?? null) === (redraw?.runId ?? null)
    if (!sameSource || !sameUse) {
      try {
        await confirmPixelStageInLock(designCtx, documentHash(draft.document), request.note, sameSource)
      } catch (error) {
        await rm(path, { force: true })
        throw error
      }
      saved = await store(designCtx).latestVersion()
      if (saved) await rememberConfirmedRedraw(ctx.asset, saved.version, candidateId, redraw)
    }
    if (!saved) throw new Error('확정된 디자인 판을 읽지 못했습니다.')
    const ref = versionRef(ctx.asset, saved)
    try {
      await handPixel(ctx, ref, picture, pixel, guard)
      if (pixelization && redrawRunId) await finishPixelizationTake(ctx.asset, candidateId, redrawRunId)
      await rm(path, { force: true })
      return { handedOff: true }
    } catch {
      return { handedOff: false, message: '디자인 판을 저장했습니다. 픽셀 작업본 인계를 다시 시도해 주세요.' }
    }
  })
}

/** The pixel draft made from a confirmed design version; once 손질 has started it waits as a new design to choose. */
async function handPixel(
  ctx: StageContext, ref: InputRef, { bytes, image, palette, fit }: Handed, pixel: PixelDraft | null, guard: () => void
): Promise<void> {
  if (pixel?.origin?.inputs.some((existing) => hashJson(existing) === hashJson(ref))) {
    await recordCanvas(ctx, pixel.document)
    return
  }
  const doc = pixelDocument(image.width, image.height, palette, await ctx.asset.blobs.put(bytes, 'png'))
  await saveStageArtifacts(ctx, doc, { checks: [], proposals: [], skipped: [] })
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
 * draft from that confirmed version: its 다시 그린 안, or its 시안 as it is when that is already at the game's size.
 */
export async function pixelFromDesign(target: CharacterTaskTarget, guard: () => void): Promise<void> {
  const design = await stageContext({ ...target, stageId: DESIGN })
  const confirmed = await store(design).latestVersion()
  if (!confirmed?.candidateId) throw new Error('디자인 고르기를 먼저 확정해 주세요.')
  const handoff = await designHandoff(configurationRoot(design.asset))
  // 리뷰 2: a version confirmed with a 다시 그린 안 hands that very picture over, not the 시안.
  const redraw = await confirmedRedraw(design.asset, confirmed.version)
  const from = await stageContext({ ...target, stageId: PIXEL })
  const picture = redraw ? await redrawPicture(from, redraw) : await asIsPicture(from, confirmed.candidateId)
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
    await handPixel(ctx, versionRef(ctx.asset, saved), picture, null, guard)
    // 리뷰 3: a design confirm whose 인계 failed left its record; this made the same 인계, so the design task stops asking.
    if (handoff && handoff.request.candidateId === saved.candidateId) {
      if (handoff.pixelization && redraw && handoff.redrawRunId === redraw.runId) {
        await finishPixelizationTake(ctx.asset, handoff.request.candidateId, redraw.runId)
      }
      await rm(handoffPath(configurationRoot(ctx.asset)), { force: true })
    }
  })
}
