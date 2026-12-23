import { drawingLimit } from '../ai/drawingLimit'
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PROP_STATES_STAGE, WEAPON_POSES, WEAPON_POSE_ANGLES, WEAPON_POSE_LABELS, type KindSettings, type PoseCell } from '../../shared/kinds'
import { calculatesItemPoses, MissingFinishValuesError, RUN_TOOL_LABELS, type RunTask } from '../../shared/runs'
import { itemPointsSubmissionPath, openAiDraft } from '../aiDraft'
import { exists, writeJsonAtomic } from '../fsx'
import type { PixelDocument } from '../methods/pixel/document'
import { newCutId } from '../methods/pixel/frameChanges'
import { blankImage, decodePng, encodePng, paste, setPixel } from '../png'
import { agyDrawSteps } from '../stages/agyDraw'
import { pixelDocument } from '../stages/pictures'
import type { PreparedStageRun } from '../stages/runs'
import { readPinned } from '../stages/state'
import { readKindRequest } from '../stages/kinds'
import type { DrawFramesInput } from './registry'
import { framePng, holderPicture, prepareKindPython, runKindFinishing, runKindPython } from './run'
import { pythonToolsError } from '../pythonTools'
import { EFFECT_MAX_CUTS } from '../../shared/effectStage'
import { betweenRedo, effectCutRedo, extendEffectCuts, hasPixels } from './effectBetween'
import { largeScale } from '../ai/view'
import { magnify } from './tileReferences'
import { completeStateDrawing, prepareStateDrawing } from './propStateDraw'
import { FRAME_GUIDE_DETAIL, frameGuideSheet } from '../pathAttach'

const exec = promisify(execFile)
export const sheetColumns = (count: number): number => Math.ceil(Math.sqrt(count))

export async function writeDrawSheet(folder: string, reference: Uint8Array, palette: string[], input: Pick<DrawFramesInput, 'rows' | 'maxCuts' | 'firstCut'> & Partial<DrawFramesInput>, rows = input.rows): Promise<void> {
  if (input.rows.length < 1 || input.rows.length > input.maxCuts || rows.length < 1 || rows.length > input.maxCuts) {
    throw new Error(`시트의 컷 수는 1장부터 ${input.maxCuts}장까지입니다.`)
  }
  await mkdir(join(folder, 'out'), { recursive: true })
  await Promise.all([
    writeFile(join(folder, 'reference-01.png'), reference),
    writeJsonAtomic(join(folder, 'motion.json'), { palette, rows, columns: sheetColumns(rows.length), firstCut: input.firstCut })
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

function pointGuide(size: number, poses: (typeof WEAPON_POSES)[number][]): Buffer {
  const columns = sheetColumns(poses.length)
  const sheet = blankImage(size * columns, size * Math.ceil(poses.length / columns))
  for (const [i, pose] of poses.entries()) {
    const radians = WEAPON_POSE_ANGLES[pose] * Math.PI / 180
    const x = Math.cos(radians)
    const y = -Math.sin(radians)
    const span = Math.floor(size * 0.75)
    const middle = Math.floor(size / 2)
    const frame = blankImage(size, size)
    for (let j = 0; j <= span; j++) {
      setPixel(frame, Math.round(middle + x * (j - span / 2)), Math.round(middle + y * (j - span / 2)),
        j < 3 ? '#ff73bc' : j > span - 3 ? '#ffe15e' : '#4ba3ff')
    }
    paste(sheet, frame, i % columns * size, Math.floor(i / columns) * size)
  }
  return encodePng(sheet)
}

function selectedCuts(prepared: PreparedStageRun): string[] | null {
  const { task } = prepared
  return task.kind === 'redo' && task.redo.kind === 'cuts' ? task.redo.frameIds : null
}

/** 06 「정한 컷만 다시」 on the person's draft: draws the chosen poses into the run's copy of it. */
function redrawsPoses(prepared: PreparedStageRun): boolean {
  return prepared.ctx.id === '06-poses' && prepared.aiDraft?.from === 'draft' && selectedCuts(prepared) !== null
}

function effectInput(prepared: PreparedStageRun, document: PixelDocument, settings: Extract<KindSettings, { kind: 'effect' }>): DrawFramesInput {
  return {
    source: prepared.inputs[0], firstCut: 'source', maxCuts: EFFECT_MAX_CUTS,
    rows: document.frames.map(({ durationMs }, i) => ({ pose: i === 0 ? '기준 그림' : `이펙트가 이어지는 ${i + 1}번째 순간`, durationMs })),
    request: { name: prepared.asset.meta.name, description: prepared.spec.request, loop: settings.effect.loop }
  }
}

export async function motionScript(prepared: PreparedStageRun, folder: string, mode: 'guide' | 'import', fit: boolean): Promise<void> {
  try {
    await exec(prepared.pythonPath ?? 'python3', ['-B', join(prepared.resourceRoot, 'python/motion.py'), mode, folder, ...(fit ? ['--fit'] : [])], { cwd: folder })
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr
    const reason = /^ValueError: (.+)$/m.exec(stderr ?? '')?.[1]
    if (reason) throw new Error(reason, { cause: error })
    throw pythonToolsError(error) ?? error
  }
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
  const redo = task.kind === 'redo' ? task.redo : null
  const between = betweenRedo(redo)
  const extension = effectCutRedo(redo)?.extendFrom
  const referenceId = between?.between.leftId ?? extension
  const reference = referenceId
    ? await framePng(prepared.asset, document, referenceId, true)
    : await framePng(prepared.asset, source)
  let rows: DrawFramesInput['rows']
  let detail: string
  const referenceNames = ['reference-01.png', 'reference-02-guide.png']
  if (ctx.id === '06-poses' && document.finish?.kind === 'poses') {
    const finish = document.finish
    const poses = WEAPON_POSES.filter((pose) => !cuts || cuts.includes(finish.poses[pose].frameId))
    rows = poses.map((pose) => ({ pose: WEAPON_POSE_LABELS[pose], durationMs: 100 }))
    await writeDrawSheet(folder, reference, source.palette, {
      source: prepared.inputs[0], firstCut: 'draw', maxCuts: 4, rows,
      request: { name: prepared.asset.meta.name, description: prepared.spec.request, loop: false }
    })
    await writeFile(join(folder, 'reference-02-guide.png'), pointGuide(96, poses))
    detail = '첫 참조는 확정 아이콘입니다. 두 번째 참조의 분홍은 잡는 점, 노랑은 끝점, 파랑은 두 점 사이의 방향입니다. 물건의 모양과 색을 유지하고 표시를 그림에 넣지 마세요.'
  } else if (kindRequest?.settings.kind === 'effect') {
    const input = effectInput(prepared, document, kindRequest.settings)
    const rowIndexes = input.rows.flatMap((_, i) => i > 0 && (!cuts || cuts.includes(document.frames[i].id)) ? [i] : [])
    rows = rowIndexes.map((i) => input.rows[i])
    detail = '첫 참조는 02의 첫 컷입니다. 시트에는 첫 컷 다음에 이어질 그림만 넣습니다. 기준점과 색을 유지하고, 중심에서 퍼지거나 사라지는 변화를 그려 주세요.'
    if (between) {
      const { leftId, rightId } = between.between
      const left = document.frames.findIndex(({ id }) => id === leftId)
      const right = document.frames.findIndex(({ id }) => id === rightId)
      const timeAt = (i: number) => document.frames.slice(left, i).reduce((ms, frame) => ms + frame.durationMs, 0)
      rows = rowIndexes.map((i) => ({ ...input.rows[i], pose: `컷 ${i + 1} · 앞 키컷부터 ${timeAt(i)}ms / ${timeAt(right)}ms` }))
      await writeFile(join(folder, 'reference-04-end.png'), await framePng(prepared.asset, document, rightId, true))
      const columns = sheetColumns(rows.length)
      const current = blankImage(document.width * columns, document.height * Math.ceil(rows.length / columns))
      for (const [i, index] of rowIndexes.entries()) {
        const image = decodePng(await framePng(prepared.asset, document, document.frames[index].id, true))
        paste(current, image, (i % columns) * document.width, Math.floor(i / columns) * document.height)
      }
      referenceNames.push('reference-04-end.png')
      detail = 'reference-01-large.png는 앞 키컷, reference-04-end.png는 뒤 키컷입니다. 색과 기준 위치를 유지하며 두 그림을 시간 순서대로 이어 주세요. 키컷은 출력에 넣지 않습니다.'
      if (hasPixels(current)) {
        await writeFile(join(folder, 'reference-05-current.png'), encodePng(current))
        referenceNames.push('reference-05-current.png')
        detail += ' reference-05-current.png는 요청한 컷의 현재 그림입니다. 빈칸은 그리고, 이미 그려진 칸은 요청대로 손질합니다.'
      }
    }
    if (extension) detail = '첫 참조는 기존 컷 중 마지막으로 그린 컷입니다. 색과 기준 위치를 유지하며 뒤에 이어질 새 컷만 그려 주세요.'
    await writeDrawSheet(folder, reference, referenceId ? document.palette : source.palette, input, rows)
    await motionScript(prepared, folder, 'guide', false)
    // The AI sees and draws the cuts large (W107); motion.py keeps reading reference-01.png at the frame's size.
    const scale = largeScale(document.width, document.height)
    await writeFile(join(folder, 'reference-01-large.png'), encodePng(magnify(decodePng(reference), scale)))
    referenceNames[0] = 'reference-01-large.png'
    detail += ` 첫 참조가 ${scale}배 확대되어 있습니다. 시트를 큰 투명 PNG로 그려 생성 원본 그대로 저장하세요. 컷을 자르거나 줄이는 프로그램을 실행하지 마세요. 앱이 컷의 칸을 읽고 기준 캔버스로 줄입니다.`
    // M33e 밑그림: 시간 있는 경로면 컷마다 그 컷 시각까지 지난 길을 세 번째 참조로.
    const guide = await frameGuideSheet(prepared.asset, document.frames.map(({ durationMs }) => durationMs), rowIndexes,
      sheetColumns(rows.length), document.width, document.height)
    if (guide) {
      await writeFile(join(folder, 'reference-03-path.png'), guide)
      referenceNames.push('reference-03-path.png')
      detail += ` ${FRAME_GUIDE_DETAIL}`
    }
    await writeFile(join(folder, 'generation-references.txt'), `${referenceNames.join('\n')}\n`)
  } else return null
  const columns = sheetColumns(rows.length)
  const layout = `${columns}열 × ${Math.ceil(rows.length / columns)}행의 같은 크기 칸에, 왼쪽 위부터 행 순으로 ${rows.length}장을 놓습니다. 남는 칸은 비우고 배경·테두리·글자는 투명하게 둡니다.`
  const correction = task.kind === 'redo' ? task.redo.reason?.trim() : null
  if (correction) detail += ` 다시 요청한 내용을 반영합니다. ${correction}`
  const prompt = `${prepared.prompt}\n\n${detail}\n${layout}\n${rows.map(({ pose }, i) => `${i + 1}. ${pose}`).join('\n')}\nPNG를 out/candidate-1.png에 저장합니다.\n${drawingLimit(1)}`
  await writeFile(join(folder, 'prompt.txt'), prompt)
  const command = [join(prepared.resourceRoot, 'resources/stages/gen.sh'), folder, '1']
  const references = referenceNames.map((name) => join(folder, name))
  if (worker.choice.tool === 'agy') return { write: true, draws: 1, prompt: `${prompt}\n\n${agyDrawSteps(1, references)}` }
  return worker.choice.tool === 'claude'
    ? { write: true, draws: 1, command, prompt: `${prompt}\n"${command[0]}" "${folder}" 1 명령을 한 번 실행하세요.` }
    : { write: true, draws: 1, images: references, prompt: `${prompt}\n첨부 참조를 내장 image_gen에 전달해 직접 그립니다.` }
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
    const finish = document.finish
    const poses = WEAPON_POSES.filter((pose) => !cuts || cuts.includes(finish.poses[pose].frameId))
    frames = poses.map((pose) => document.frames.find(({ id }) => id === finish.poses[pose].frameId)!)
    const sheet = decodePng(await readFile(join(folder, 'out/candidate-1.png')))
    const columns = sheetColumns(poses.length)
    const rows = Math.ceil(poses.length / columns)
    const input = await prepareKindPython(prepared, document, 'poses-prepare')
    input.request.args.poses = poses
    for (const [i, pose] of poses.entries()) {
      const col = i % columns
      const row = Math.floor(i / columns)
      const left = Math.round(col * sheet.width / columns)
      const top = Math.round(row * sheet.height / rows)
      const tile = blankImage(Math.round((col + 1) * sheet.width / columns) - left, Math.round((row + 1) * sheet.height / rows) - top)
      paste(tile, sheet, -left, -top, undefined, true)
      input.pictures[`sources/${pose}.png`] = encodePng(tile)
    }
    const output = await runKindPython(folder, input.request, input.pictures, { resourceRoot: prepared.resourceRoot, pythonPath: prepared.pythonPath })
    if (!output.result.ok) throw new Error(output.checks.filter(({ ok, level }) => !ok && level === 'block').map(({ text }) => text).join(' ') || '자세 그림 변환을 마치지 못했습니다.')
    source = poses.map((pose) => {
      const name = output.result.frames?.[pose]
      const bytes = name && output.pictures.get(name)
      if (!bytes) throw new Error(`${WEAPON_POSE_LABELS[pose]} 그림이 없습니다.`)
      return bytes
    })
    // A redrawn pose's points were marked on the old picture: they go empty with it (2-1절).
    for (const pose of poses) finish.poses[pose] = { ...finish.poses[pose], grip: null, tip: null }
  } else {
    await motionScript(prepared, folder, 'import', true)
    source = await Promise.all(frames.map((_, i) => readFile(join(folder, `frame-${i + 1}.png`))))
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
