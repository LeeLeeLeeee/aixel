import { preserveCharacterComposition } from '../../shared/initialPose'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DIRECTION_WORDS, DIRECTIONS_STAGE, DIRECTION_SETS, withFlips, type Direction, type DirectionSet, type DirectionTarget } from '../../shared/rig'
import type { MannequinFit } from '../../shared/mannequin'
import { parseDirectionPlacement, parsePixelDocument, type PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { encodePng, type Rgba } from '../png'
import { outlineRule, type AssetHandle } from '../asset'
import { CheckSupersededError } from '../draftErrors'
import { documentHash, type InputRef } from '../stage'
import { checkIsOff, skipPatterns } from '../../shared/checkSettings'
import { checkTrial, readCheckSettings } from '../checkSettings'
import { pinnedAssetInputs, readAssetOutput } from './assetInputs'
import { DESIGN, directionDefaults, PARTS } from './character'
import { completeRigDraw, prepareRigDraw } from './rigDraw'
import { completeRigLook, prepareRigLook } from './rigLook'
import { body, pixelDocument } from './pictures'
import { runRigPython } from './rigPython'
import { readRigCheckReport, rigCheck, setupInputs } from './rigStages'
import { assertStageInputs, type PixelStageOptions, type PreparedStageRun } from './runs'
import { directionPictureChecks, directionGuide, directionPlacements, initialDirectionSet, legacyDirectionPlacements, modelBehind } from './directionParts'
import { readJson, writeJsonAtomic } from '../fsx'
import { asRecord } from '../../shared/json'
import { wordJosa } from '../../shared/korean'
import { graphLock, readDraft, readPinned, saveStageArtifacts } from './state'
import { AREA_SPARE } from './directDraw'
import { insideCanvas, prepareStills, readStills, stillZoom, writeLook, type StillJob } from './stillDraw'
import { resize } from '../methods/paint/runPixels'
import { bodyPartNames, stageBody } from '../../shared/bodyWords'

const directionNames = DIRECTION_WORDS
const PLACEMENTS_FILE = 'direction-placements.json'

/** 06 부위: the cells under other parts, filled for several parts or redrawn for one. */
const drawsParts = ({ ctx, task }: PreparedStageRun): boolean =>
  ctx.id === PARTS && task.kind === 'stage' && (task.rig?.job === 'draw-hidden' || task.rig?.job === 'redraw-part')

async function directionsOf(prepared: PreparedStageRun, model: MannequinFit | null, planned?: Pick<DirectionSet, 'set' | 'base'>): Promise<{ set: DirectionSet; selected: Direction[] }> {
  const picked = prepared.task.kind === 'stage' || prepared.task.kind === 'redo' ? prepared.task.directions : undefined
  const previous = prepared.baseDocument?.directions
  const set = previous ?? (planned ? { ...planned, drawn: {}, flip: {} } : initialDirectionSet(prepared.asset.meta, model, await directionDefaults(prepared.asset, prepared.spec)))
  const allowed: readonly Direction[] = DIRECTION_SETS[set.set].allowed
  const selected = picked ?? (previous ? Object.keys(previous.drawn) as Direction[] : [])
  if (!selected.length) throw new Error('그릴 방향을 하나 이상 골라 주세요.')
  if (selected.includes(set.base)) {
    throw new Error(`${directionNames[set.base]}${wordJosa(directionNames[set.base].replace(/\(.*\)$/, ''), '은', '는')} 기준 그림의 방향이라 그릴 방향에서 빼 주세요${model && !previous
      ? '. 기준 방향은 모형이 보는 방향입니다. 손질 그림이 다른 쪽을 보면 모형 단계에서 모형 방향을 고쳐 확정해 주세요' : ''}`)
  }
  if (new Set(selected).size !== selected.length || selected.some((name) => name === set.base || !allowed.includes(name))) {
    throw new Error('기준 방향과 겹치지 않는 같은 묶음의 방향을 골라 주세요')
  }
  return { set, selected }
}

/** The 시안 the pinned picture was made from. */
export async function usedDesign(asset: AssetHandle, input: InputRef): Promise<Buffer | null> {
  for (let at: InputRef | undefined = input; at; ) {
    const version: Awaited<ReturnType<typeof readPinned>> = await readPinned(asset, at)
    if (at.stageId === DESIGN) {
      const picture = version.document.layers.find((layer) => layer.kind === 'reference')
      return picture ? asset.blobs.get(picture.image) : null
    }
    at = version.inputs[0]
  }
  return null
}

function directionJob(base: Rgba, palette: string[], placements: NonNullable<DirectionSet['placements']>, selected: Direction[], omitPack = false): StillJob {
  const zoom = stillZoom(base)
  return { base, palette, zoom, stills: selected.map((name) => {
    const { target, fit } = placements[name]!
    const top = target.bottom - target.height
    return {
      id: name, name: directionNames[name], top, limit: { ...insideCanvas(base, target.bottom - 1), top: Math.max(0, top - Math.ceil(target.height * AREA_SPARE)) },
      guide: directionGuide(fit, base, zoom, omitPack)?.picture ?? resize(base, base.width * zoom, base.height * zoom, true)
    }
  }) }
}

export async function writeDirectionCheckInputs(prepared: PreparedStageRun, dir: string): Promise<string[]> {
  const { asset, baseDocument } = prepared
  if (!baseDocument?.directions) throw new Error('확인할 방향 그림을 먼저 만들어 주세요')
  const { setup } = await setupInputs(prepared)
  const base = await body(asset, setup)
  await mkdir(dir, { recursive: true })
  const images = [join(dir, 'base.png')]
  await writeFile(images[0], encodePng(base))
  const { base: facing, drawn, placements } = baseDocument.directions
  const drawnDirections = Object.keys(drawn) as Direction[]
  const legacy = drawnDirections.filter((name) => !placements?.[name])
  const model = legacy.length ? await modelBehind(asset, prepared.inputs[0], true).catch(() => null) : null
  const older = model ? legacyDirectionPlacements(model, facing, legacy, base) : {}
  const targets: Partial<Record<Direction, DirectionTarget>> = {}
  for (const name of drawnDirections) {
    const target = (placements?.[name] ?? older[name])?.target
    if (target) targets[name] = target
  }
  await writeJsonAtomic(join(dir, 'targets.json'), targets)
  for (const [name, cut] of Object.entries(baseDocument.directions.drawn)) {
    const path = join(dir, `${name}.png`)
    await writeFile(path, encodePng(await renderFrame(baseDocument, { blobs: asset.blobs }, cut, BODY_KINDS)))
    images.push(path)
  }
  return images
}

export async function runDirectionCheck(prepared: PreparedStageRun, dir: string, message: string | null, guard: () => void, options: PixelStageOptions = {}) {
  const { asset, ctx, baseDocument, resourceRoot, pythonPath } = prepared
  if (!baseDocument) throw new Error('확인할 방향 그림을 먼저 만들어 주세요')
  guard()
  const off = await readCheckSettings(asset)
  const trial = checkTrial()
  const source = documentHash(baseDocument)
  const result = await runRigPython(dir, 'direction-check', source, { resourceRoot, pythonPath: options.pythonPath ?? pythonPath, signal: options.signal }, {
    outline: outlineRule(asset.meta), skip: skipPatterns(ctx.id, off, trial)
  })
  const { checks, skipped } = readRigCheckReport(await result.json('checks.json'), bodyPartNames(stageBody(asset.meta)))
  const aiCheck = rigCheck('directions', false, message?.trim() ?? '')
  if (prepared.workerOverride || (prepared.worker.type === 'app' && checkIsOff(ctx.id, aiCheck, off, trial))) {
    skipped.push({ id: aiCheck.id, label: aiCheck.label, level: aiCheck.level })
  } else if (aiCheck.text) {
    checks.push(aiCheck)
  }
  const located = checks.map((check) => {
    const direction = check.id.split('-', 1)[0] as Direction
    const frameId = baseDocument.directions?.drawn[direction]
    return frameId ? { ...check, frameId } : check
  })
  const floors = await directionPictureChecks(asset, baseDocument, prepared.inputs[0])
  const floorIds = new Set(floors.map(({ id }) => id))
  const artifacts = {
    checks: [...located.filter(({ id }) => !id.endsWith('-pairHeight') && !floorIds.has(id)), ...floors],
    skipped: skipped.filter(({ id }) => !floorIds.has(id)),
    proposals: []
  }
  await graphLock(asset, async () => {
    guard()
    await assertStageInputs(prepared)
    const current = await readDraft(ctx)
    if (!current || documentHash(current.document) !== source) throw new CheckSupersededError('검사하는 사이 방향 작업본이 바뀌었습니다')
    await saveStageArtifacts(ctx, baseDocument, artifacts)
  })
  return { document: baseDocument, ...artifacts }
}

export async function prepareRigStageCli(prepared: PreparedStageRun, dir: string) {
  if (prepared.ctx.id === PARTS && prepared.task.kind === 'check') return prepareRigLook(prepared, dir)
  if (drawsParts(prepared)) return prepareRigDraw(prepared, dir)
  if (prepared.ctx.id !== DIRECTIONS_STAGE || prepared.aiDraft?.from === 'draft') return null
  const { asset, task, baseDocument } = prepared
  if (!baseDocument) throw new Error('방향에 쓸 기준 그림이 없습니다')
  if (task.kind === 'check') {
    if (!baseDocument.directions) throw new Error('확인할 방향 그림을 먼저 만들어 주세요')
    const aiCheck = rigCheck('directions', false, '')
    if (checkIsOff(prepared.ctx.id, aiCheck, await readCheckSettings(asset), checkTrial())) throw new Error('다른 모델의 검토 꺼 둠')
    const images = await writeDirectionCheckInputs(prepared, dir)
    const composition = preserveCharacterComposition(asset.meta.composition)
    return { prompt: [
      `첫 그림은 기준(${baseDocument.directions.base})입니다. 다음 그림은 ${Object.keys(baseDocument.directions.drawn).join(', ')} 방향입니다.`,
      '각 그림이 같은 캐릭터이며 표시한 방향인지 확인하세요. 얼굴, 장비, 실루엣과 무기 쥔 손을 보세요.',
      ...(composition ? [composition] : []),
      '문제의 방향과 근거를 짧은 한국어로 적고 그림을 고치지 마세요.',
      task.question
    ].join('\n'), imagesOnly: true, images }
  }

  const { setup } = await setupInputs(prepared)
  await mkdir(dir, { recursive: true })
  const base = await body(asset, setup)
  const model = await modelBehind(asset, prepared.inputs[0])
  const { set, selected } = await directionsOf(prepared, model)
  const crawling = model?.template === 'crawler' || asset.meta.bodyPlan?.id === 'crawler'
  const omitPack = crawling && (prepared.task.kind === 'stage' || prepared.task.kind === 'redo') && !!prepared.task.omitDirectionPack
  const placements = directionPlacements(model, set.base, selected, base, omitPack)
  await writeJsonAtomic(join(dir, PLACEMENTS_FILE), { set: set.set, base: set.base, placements })
  const job = directionJob(base, setup.palette, placements, selected, omitPack)
  const given: string[] = selected.map((name, index) => {
    const guide = directionGuide(placements[name]?.fit, base, job.zoom, omitPack)
    return `pose-${index + 1}.png: ${guide
      ? `${directionNames[name]} 방향으로 돌린 모형을 같은 판에서 ${job.zoom}배로 확대한 것입니다. 부위마다 색이 다르고 검은 점이 관절입니다.${guide.near}`
      : `base.png를 ${job.zoom}배로 확대한 것입니다. ${directionNames[name]} 방향에서도 이 키와 발 줄을 지킵니다.`}`
  })
  const design = await usedDesign(asset, prepared.inputs[0])
  if (design) {
    await writeFile(join(dir, 'design.png'), design)
    given.push('design.png: 이 캐릭터의 시안입니다. 옷과 물건이 무엇인지 자세히 볼 때 씁니다.')
  }
  const reference = model ? undefined : prepared.spec.references.find(({ name }) => /방향|각도|측면|후면|direction|turnaround/i.test(name))
    ?? prepared.spec.references[0]
  if (reference) {
    await writeFile(join(dir, 'reference.png'), await asset.blobs.get(reference.blob))
    given.push('reference.png: 방향을 참고하는 그림입니다. 실제 캐릭터는 base.png입니다.')
  }
  const picked = (await pinnedAssetInputs(asset, prepared)).find(({ slot }) => slot === 'design')
  if (picked?.pick) {
    const { output, source } = await readAssetOutput(asset.lib.root, picked)
    if (output.shape === 'picture-set') {
      for (const name of selected) {
        const frame = picked.pick.directions.find(({ id }) => id === name)?.frames[0]
        const guide = frame && output.set.directions.find(({ id }) => id === name)?.frames[frame.frame]
        if (!guide) continue
        await writeFile(join(dir, `design-${name}.png`), await source.blobs.get(guide.blob))
        given.push(`design-${name}.png: ${directionNames[name]} 방향 참고 그림입니다.`)
      }
    }
  }
  for (const [name, frameId] of Object.entries(baseDocument.directions?.drawn ?? {}) as [Direction, string][]) {
    const now = selected.includes(name)
    if (now && task.kind !== 'redo') continue
    await writeLook(dir, `drawn-${name}.png`, await renderFrame(baseDocument, { blobs: asset.blobs }, frameId, BODY_KINDS), job.zoom)
    given.push(`drawn-${name}.png: ${now ? `지금까지 그린 ${directionNames[name]} 그림입니다. 요청한 곳을 고칩니다.` : `이미 그린 ${directionNames[name]} 방향입니다. 옷과 물건이 이 그림과 이어져야 합니다.`}`)
  }
  if (omitPack) given.push('등 짐이 없는 몸입니다. 머리를 몸통 위에 얹지 말고 배와 같은 높이로 앞에 놓으세요. 등과 몸 옆이 넓게 보이게 그리세요.')
  return prepareStills(dir, job, prepared, {
    request: prepared.prompt, rules: [crawling ? '기는 방향' : '방향'], given,
    base: `확정한 캐릭터의 ${directionNames[set.base]} 방향 그림`,
    compare: crawling ? '엎드린 자세, 머리와 몸의 비율, 등과 꼬리 모양, 좌우의 키 차이' : '방향이 틀린 곳, 얼굴, 머리 크기, 옷차림 목록, 몸의 높이, 끊긴 관절'
  })
}

export async function completeRigStageCli(
  prepared: PreparedStageRun, dir: string, message: string | null, guard: () => void, first?: string | null, note?: (message: string) => void
): Promise<PixelDocument | null> {
  if (prepared.ctx.id === PARTS && prepared.task.kind === 'check') return completeRigLook(prepared, dir, message, first, guard)
  if (drawsParts(prepared)) return completeRigDraw(prepared, dir, guard, note)
  if (prepared.ctx.id !== DIRECTIONS_STAGE || prepared.aiDraft?.from === 'draft') return null
  const { asset, task, baseDocument } = prepared
  if (!baseDocument) throw new Error('방향에 쓸 기준 그림이 없습니다')
  guard()
  await assertStageInputs(prepared)
  if (task.kind === 'check') {
    await runDirectionCheck(prepared, dir, message, guard)
    return null
  }

  const { setup } = await setupInputs(prepared)
  const saved = asRecord(await readJson(join(dir, PLACEMENTS_FILE)).catch(() => {
    throw new Error('이 실행의 방향 배치가 없습니다. 07에서 방향을 다시 요청해 주세요.')
  }), '방향 배치')
  const savedSet = saved.set === 'quarter' || saved.set === 'top-down' ? saved.set : null
  if (!savedSet || !DIRECTION_SETS[savedSet].bases.some((name) => name === saved.base)) throw new Error('이 실행의 기준 방향을 읽을 수 없습니다')
  const { set, selected } = await directionsOf(prepared, null, { set: savedSet, base: saved.base as Direction })
  if (set.base !== saved.base || set.set !== savedSet) throw new Error('실행을 시작한 뒤 방향 묶음이 바뀌었습니다')
  const placements = asRecord(saved.placements, '방향 배치')
  const base = await body(asset, setup)
  const previous = baseDocument.directions
  const doc = previous ? structuredClone(baseDocument) : pixelDocument(setup.width, setup.height, setup.palette)
  if (!previous) doc.frames = []
  let layer = doc.layers.find((item) => item.kind === 'pixel' && item.id === 'generated-directions')
  if (!layer) {
    layer = { id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: {} }
    doc.layers = previous ? [...doc.layers, layer] : [layer]
  }
  if (layer.kind !== 'pixel') throw new Error('방향 픽셀 레이어를 만들지 못했습니다')
  const directions: DirectionSet = structuredClone(set)
  const recorded = directions.placements ??= {}
  const fits = Object.fromEntries(selected.map((name) => [name, parseDirectionPlacement(placements[name], setup.width, setup.height, `방향 배치 ${name}`)]))
  const pictures = await readStills(dir, directionJob(base, setup.palette, fits, selected), prepared, note)
  for (const [index, name] of selected.entries()) {
    guard()
    let frameId = directions.drawn[name]
    if (frameId === undefined) {
      frameId = `dir-${name}`
      while (doc.frames.some(({ id }) => id === frameId)) frameId += '-new'
      doc.frames.push({ id: frameId, durationMs: 100 })
    }
    for (const item of doc.layers) if (item.kind === 'pixel' || item.kind === 'fx') delete item.cels[frameId]
    layer.cels[frameId] = { image: await asset.blobs.put(pictures[index], 'png'), x: 0, y: 0, z: 0 }
    directions.drawn[name] = frameId
    recorded[name] = fits[name]
    delete directions.flip[name]
  }
  doc.directions = withFlips(directions)
  return parsePixelDocument(doc)
}
