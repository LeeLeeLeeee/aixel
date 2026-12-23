import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PROP_STATES_STAGE, WEAPON_POSES, type KindSettings, type PoseCell, type WeaponPose } from '../../shared/kinds'
import { calculatesItemPoses, MissingFinishValuesError, RUN_TOOL_LABELS, type RunTask } from '../../shared/runs'
import { itemPointsSubmissionPath, openAiDraft } from '../aiDraft'
import { exists, writeJsonAtomic } from '../fsx'
import type { PixelDocument } from '../methods/pixel/document'
import { newCutId } from '../methods/pixel/frameChanges'
import { decodePng } from '../png'
import { pixelDocument } from '../stages/pictures'
import type { PreparedStageRun } from '../stages/runs'
import { readPinned } from '../stages/state'
import { readKindRequest } from '../stages/kinds'
import type { DrawFramesInput } from './registry'
import { framePng, holderPicture, runKindFinishing } from './run'
import { effectCutRedo, extendEffectCuts } from './effectBetween'
import { prepareEffectDrawing, readEffectDrawing } from './effectDraw'
import { completeStateDrawing, prepareStateDrawing } from './propStateDraw'
import { preparePoseDrawing, readPoseDrawing } from './poseDraw'

export const sheetColumns = (count: number): number => Math.ceil(Math.sqrt(count))

export async function writeDrawSheet(folder: string, reference: Uint8Array, palette: string[], input: Pick<DrawFramesInput, 'rows' | 'maxCuts'> & Partial<DrawFramesInput>, rows = input.rows): Promise<void> {
  if (input.rows.length < 1 || input.rows.length > input.maxCuts || rows.length < 1 || rows.length > input.maxCuts) {
    throw new Error(`시트의 컷 수는 1장부터 ${input.maxCuts}장까지입니다.`)
  }
  await mkdir(join(folder, 'out'), { recursive: true })
  await Promise.all([
    writeFile(join(folder, 'reference-01.png'), reference),
    writeJsonAtomic(join(folder, 'motion.json'), { palette, rows, columns: sheetColumns(rows.length) })
  ])
}

export function prepareKindDraft(stage: string, settings: KindSettings, base: PixelDocument, old: PixelDocument | null, task: RunTask): PixelDocument | null {
  if (stage !== '06-poses' && stage !== '04-frames') return null
  const redo = task.kind === 'redo' ? task.redo : null
  const cuts = redo?.kind === 'cuts' ? redo.frameIds : null
  if (redo?.kind === 'cuts' && redo.extendFrom !== undefined) {
    if (!old || stage !== '04-frames' || settings.kind !== 'effect' || redo.between) throw new Error('그림 이펙트에 추가할 컷을 다시 확인해 주세요.')
    return extendEffectCuts(old, redo.frameIds)
  }
  if (cuts && (!old || !cuts.length || new Set(cuts).size !== cuts.length || cuts.some((id) => !old.frames.some((f) => f.id === id)))) {
    throw new Error('작업본에 있는 서로 다른 컷을 한 장 이상 골라 주세요.')
  }
  if (stage === '06-poses') {
    const finish = old?.finish
    if (finish?.kind === 'poses' && redo?.kind !== 'restart') {
      // Points runs and 「정한 컷만 다시」 work on a copy of the person's draft: the result is compared with the draft now
      // (cells and points apart), and the drawing clears the redrawn poses' points when it comes back.
      if (cuts?.some((id) => !WEAPON_POSES.some((pose) => finish.poses[pose].frameId === id))) throw new Error('자세에 묶인 컷만 골라 주세요.')
      return null
    }
    if (cuts) throw new Error('네 자세를 작업본에 먼저 넣어 주세요.')
    const size = settings.kind === 'item' && calculatesItemPoses(task) ? settings.item.size : null
    const next = pixelDocument(size ?? base.width, size ?? base.height, base.palette)
    next.frames = WEAPON_POSES.map(() => ({ id: newCutId(), durationMs: 100 }))
    const cell = (i: number): PoseCell => ({ frameId: next.frames[i].id, grip: null, tip: null })
    next.finish = { kind: 'poses', poses: { held: cell(0), raised: cell(1), swing_a: cell(2), swing_b: cell(3) } }
    return next
  }
  if (settings.kind !== 'effect' || redo?.kind === 'reason' || redo?.kind === 'painted') return null
  const { durationMs, frameCount } = settings.effect
  if (cuts && old) {
    if (cuts.includes(old.frames[0].id)) throw new Error('첫 컷은 픽셀 단계에서 확정한 그림입니다. 두 번째 이후 컷을 골라 주세요.')
    return structuredClone(old)
  }
  const next = structuredClone(base)
  next.frames = [{ ...base.frames[0], durationMs },
    ...Array.from({ length: frameCount - 1 }, () => ({ id: newCutId(), durationMs }))]
  next.tags = []
  return next
}

/** The poses a run draws: the ones of the chosen cuts, or all four. */
function drawnPoses({ finish }: PixelDocument, cuts: string[] | null): WeaponPose[] {
  return finish?.kind === 'poses' ? WEAPON_POSES.filter((pose) => !cuts || cuts.includes(finish.poses[pose].frameId)) : []
}

function selectedCuts(prepared: PreparedStageRun): string[] | null {
  const { task } = prepared
  return task.kind === 'redo' && task.redo.kind === 'cuts' ? task.redo.frameIds : null
}

/** 06 「정한 컷만 다시」 on the person's draft: draws the chosen poses into the run's copy of it. */
function redrawsPoses(prepared: PreparedStageRun): boolean {
  return prepared.ctx.id === '06-poses' && prepared.aiDraft?.from === 'draft' && selectedCuts(prepared) !== null
}

/**
 * What 05 아이템 and the 06 점 찍기 run compare against (흠 5): the holder's name, height and picture, and for 06 the
 * confirmed 05 icon with its grip, its far end (the opaque cell farthest from the grip, as kinds_item.py) and length.
 */
async function itemFacts(prepared: PreparedStageRun, folder: string, icon: boolean): Promise<{ lines: string[]; images: string[] }> {
  const settings = (await readKindRequest(prepared.asset))?.settings
  if (settings?.kind !== 'item') return { lines: [], images: [] }
  const lines: string[] = []
  const images: string[] = []
  const { madeFor } = settings.item
  if (madeFor) {
    const holder = await holderPicture(prepared.asset, madeFor)
    if (holder.png) {
      const path = join(folder, 'character.png')
      await writeFile(path, holder.png)
      images.push(path)
      lines.push(`들 캐릭터: ${holder.name} · 확정 그림 ${path}${holder.height ? ` · 그린 키 ${holder.height}px` : ''}`)
    } else {
      lines.push(`들 캐릭터: ${holder.name} · 확정한 그림이 없어 키를 견줄 수 없습니다`)
    }
  }
  const input = icon ? prepared.inputs.find(({ stageId }) => stageId === '05-item') : undefined
  if (input) {
    const document = (await readPinned(prepared.asset, input)).document
    const png = await framePng(prepared.asset, document)
    const path = join(folder, 'icon.png')
    await writeFile(path, png)
    images.push(path)
    const grip = document.finish?.kind === 'item' ? document.finish.grip : null
    const { data, width } = decodePng(png)
    let tip: { x: number; y: number } | null = null
    let far = -1
    for (let i = 0; grip && i < data.length / 4; i++) {
      if (data[i * 4 + 3] !== 255) continue
      const x = i % width
      const y = Math.floor(i / width)
      const d = (x - grip.x) ** 2 + (y - grip.y) ** 2
      if (d > far) [far, tip] = [d, { x, y }]
    }
    lines.push(`05 확정 아이콘: ${path} · ${document.width}×${document.height}` + (grip && tip
      ? ` · 잡는 점 (${grip.x}, ${grip.y}) · 끝점 (${tip.x}, ${tip.y}) · 두 점 사이 ${Math.sqrt(far).toFixed(1)}칸`
      : ' · 잡는 점이 없습니다'))
  }
  return { lines, images }
}

export async function prepareKindStageCli(prepared: PreparedStageRun, folder: string) {
  const { ctx, task, aiDraft, worker } = prepared
  if (worker.type !== 'cli') return null
  if (ctx.id === PROP_STATES_STAGE && task.kind === 'redo') return prepareStateDrawing(prepared, folder)
  if (ctx.id === '06-poses' && task.kind === 'check' && prepared.baseDocument?.finish?.kind === 'poses') {
    const drawnBy = /^run:([0-9]{14}-[a-f0-9]{8})$/.exec(prepared.draft?.createdBy ?? '')?.[1]
    if (drawnBy) {
      const maker = await readFile(join(prepared.asset.dir, 'runs', drawnBy, 'run.json'), 'utf8').then(
        (raw) => (JSON.parse(raw) as { request: { worker: PreparedStageRun['worker'] } }).request.worker,
        (error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error }
      )
      if (maker?.type === 'cli' && maker.choice.tool === worker.choice.tool && maker.choice.model === worker.choice.model) {
        throw new Error(`자세를 그린 ${RUN_TOOL_LABELS[worker.choice.tool]} 모델과 다른 모델을 골라 검토해 주세요.`)
      }
    }
    const result = await runKindFinishing(prepared, folder, {}, false)
    const reviews = (result.kind?.review ?? []).filter(({ label }) => !label.includes('지금 그림 / 제안'))
    const images = await Promise.all(reviews.map(async ({ blob }, i) => {
      const path = join(folder, `review-${i + 1}.png`)
      await writeFile(path, await prepared.asset.blobs.get(blob))
      return path
    }))
    const labels = reviews.map(({ label }, i) => `review-${i + 1}.png · ${label}`).join('\n')
    return { imagesOnly: true, repeatOnce: true, images, prompt: `${prepared.prompt}\n${labels}\n분홍 표시는 잡는 점, 노랑 표시는 끝점입니다. 네 자세가 아이콘의 실루엣과 색을 지키는지, 두 점을 같은 부위에 찍었는지 확인해 주세요. 자세 이름과 확인한 까닭을 한국어로 남겨 주세요.` }
  }
  if (ctx.id === '05-item' && task.kind !== 'check' && prepared.baseDocument) {
    const result = await runKindFinishing({ ...prepared, task: { kind: 'check', question: '잡는 점 후보' } }, folder, {}, false)
    const images = await Promise.all((result.kind?.review ?? []).map(async ({ blob }, i) => {
      const path = join(folder, `grip-review-${i + 1}.png`)
      await writeFile(path, await prepared.asset.blobs.get(blob))
      return path
    }))
    const facts = await itemFacts(prepared, folder, false)
    return { withMcp: true, images: [...images, ...facts.images], prompt: [prepared.prompt, ...facts.lines].join('\n') }
  }
  // 06 점 찍기: the points are judged against the 05 icon and the holder, so the run gets them (흠 5).
  if (ctx.id === '06-poses' && task.kind !== 'check' && aiDraft?.from === 'draft' && !redrawsPoses(prepared)) {
    const facts = await itemFacts(prepared, folder, true)
    if (facts.lines.length > 0) return { withMcp: true, images: facts.images, prompt: [prepared.prompt, ...facts.lines].join('\n') }
  }
  const cuts = selectedCuts(prepared)
  if (task.kind === 'check' || !aiDraft || !['04-frames', '06-poses'].includes(ctx.id)) return null
  const document = aiDraft.from === 'document' ? aiDraft.document : redrawsPoses(prepared) ? prepared.baseDocument : null
  if (!document) return null
  const kindRequest = await readKindRequest(prepared.asset)
  const source = (await readPinned(prepared.asset, prepared.inputs[0])).document
  if (document.finish?.kind === 'poses') {
    const poses = drawnPoses(document, cuts)
    const { finish } = document
    const now = cuts ? await Promise.all(poses.map(async (pose) => decodePng(await framePng(prepared.asset, document, finish.poses[pose].frameId)))) : []
    return preparePoseDrawing(prepared, folder, source, poses, now)
  }
  if (kindRequest?.settings.kind !== 'effect') return null
  return prepareEffectDrawing(prepared, folder, document, source, cuts, kindRequest.settings.effect.loop)
}

export async function completeKindStageCli(
  prepared: PreparedStageRun, folder: string, guard: () => void, runId?: string, note?: (text: string) => void
): Promise<PixelDocument | null> {
  if (prepared.ctx.id === PROP_STATES_STAGE && prepared.task.kind === 'redo' && runId) return completeStateDrawing(prepared, folder, runId, guard, note)
  const pointRun = prepared.ctx.id === '05-item' || (prepared.ctx.id === '06-poses' && prepared.aiDraft?.from === 'draft' && !redrawsPoses(prepared))
  if (runId && pointRun && prepared.task.kind !== 'check') {
    const draft = openAiDraft(prepared.asset, prepared.ctx.id, runId)
    const { document } = await draft.readDraft()
    guard()
    if (prepared.ctx.id === '05-item') {
      const settings = (await readKindRequest(prepared.asset))?.settings
      const submission = itemPointsSubmissionPath(draft.dir, document.finish)
      if (settings?.kind === 'item' && settings.item.held && (!submission || !await exists(submission))) {
        throw new MissingFinishValuesError('AI 작업본에 저장되지 않은 값 · 잡는 점, 기준점. 캔버스에서 점을 찍거나 다시 요청해 주세요.')
      }
    }
    await runKindFinishing({ ...prepared, baseDocument: document, task: { kind: 'check', question: '실행 결과 검사' } }, folder, {}, true, guard)
    return null
  }
  if (prepared.task.kind === 'check' || !prepared.aiDraft || !['04-frames', '06-poses'].includes(prepared.ctx.id)) return null
  let document: PixelDocument
  if (prepared.aiDraft.from === 'document') document = structuredClone(prepared.aiDraft.document)
  else if (redrawsPoses(prepared) && runId) document = (await openAiDraft(prepared.asset, prepared.ctx.id, runId).readDraft()).document
  else return null
  const layer = document.layers.find((entry) => entry.kind === 'pixel' && entry.visible)
  if (layer?.kind !== 'pixel') throw new Error('그림을 넣을 보이는 레이어가 없습니다.')
  const cuts = selectedCuts(prepared)
  let frames = document.frames.slice(1).filter(({ id }) => !cuts || cuts.includes(id))
  let source: Uint8Array[]
  if (document.finish?.kind === 'poses') {
    const { finish } = document
    const poses = drawnPoses(document, cuts)
    frames = poses.map((pose) => document.frames.find(({ id }) => id === finish.poses[pose].frameId)!)
    const drawn = await readPoseDrawing(prepared, folder, (await readPinned(prepared.asset, prepared.inputs[0])).document, poses, note)
    source = drawn.map(({ png }) => png)
    // The app told the AI where both points go: they are marked where it finds them (2-1절).
    for (const [i, pose] of poses.entries()) finish.poses[pose] = { ...finish.poses[pose], grip: drawn[i].grip, tip: drawn[i].tip }
  } else {
    source = await readEffectDrawing(prepared, folder, document, (await readPinned(prepared.asset, prepared.inputs[0])).document, cuts, note)
  }
  for (const [i, frame] of frames.entries()) {
    guard()
    const bytes = source[i]
    const image = decodePng(bytes)
    const number = document.frames.findIndex(({ id }) => id === frame.id) + 1
    if (image.width !== document.width || image.height !== document.height) {
      throw new Error(`${number}번 컷의 캔버스 크기가 다릅니다.`)
    }
    if (!image.data.some((value, j) => j % 4 === 3 && value)) {
      const text = `${number}번 컷이 비었습니다.`
      if (prepared.ctx.id === '06-poses' || effectCutRedo(prepared.task.kind === 'redo' ? prepared.task.redo : null)) throw new Error(text)
      note?.(text)
    }
    for (const entry of document.layers) if (entry.visible && (entry.kind === 'pixel' || entry.kind === 'fx')) delete entry.cels[frame.id]
    layer.cels[frame.id] = { image: await prepared.asset.blobs.put(bytes, 'png'), x: 0, y: 0, z: 0 }
  }
  return document
}
