import { drawingLimit } from '../ai/drawingLimit'
import { preserveCharacterComposition } from '../../shared/initialPose'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DIRECTION_WORDS, DIRECTIONS_STAGE, DIRECTION_SETS, withFlips, type Direction, type DirectionSet, type DirectionTarget } from '../../shared/rig'
import type { MannequinFit } from '../../shared/mannequin'
import { parseDirectionPlacement, parsePixelDocument, type PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { encodePng } from '../png'
import { magnify } from '../kinds/tileReferences'
import { largeScale } from '../ai/view'
import { outlineRule } from '../asset'
import { documentHash } from '../stage'
import { AGY_ONE_DIRECTION } from '../../shared/runs'
import { checkIsOff, skipPatterns } from '../../shared/checkSettings'
import { checkTrial, readCheckSettings } from '../checkSettings'
import { agyDrawSteps } from './agyDraw'
import { pinnedAssetInputs, readAssetOutput } from './assetInputs'
import { directionDefaults, PARTS } from './character'
import { completeRigDraw, prepareRigDraw } from './rigDraw'
import { completeRigRedraw, prepareRigRedraw, rigDrawing } from './rigRedraw'
import { completeRigLook, prepareRigLook } from './rigLook'
import { body, pixelDocument } from './pictures'
import { runRigPython } from './rigPython'
import { readRigCheckReport, rigCheck, setupInputs } from './rigStages'
import { assertStageInputs, type PixelStageOptions, type PreparedStageRun } from './runs'
import { directionGroundChecks, directionPlacements, initialDirectionSet, legacyDirectionPlacements, modelBehind, writeDirectionGuides } from './directionParts'
import { readJson, writeJsonAtomic } from '../fsx'
import { asRecord } from '../json'
import { wordJosa } from '../../shared/korean'
import { graphLock, readDraft, saveStageArtifacts } from './state'
import { bodyPartNames, stageBody } from '../../shared/bodyWords'

const directionNames = DIRECTION_WORDS
const PLACEMENTS_FILE = 'direction-placements.json'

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
  const floors = await directionGroundChecks(asset, baseDocument)
  const floorIds = new Set(floors.map(({ id }) => id))
  const artifacts = {
    checks: [...located.filter(({ id }) => !floorIds.has(id)), ...floors],
    skipped: skipped.filter(({ id }) => !floorIds.has(id)),
    proposals: []
  }
  await graphLock(asset, async () => {
    guard()
    await assertStageInputs(prepared)
    const current = await readDraft(ctx)
    if (!current || documentHash(current.document) !== source) throw new Error('검사하는 사이 방향 작업본이 바뀌었습니다')
    await saveStageArtifacts(ctx, baseDocument, artifacts)
  })
  return { document: baseDocument, ...artifacts }
}

export async function prepareRigStageCli(prepared: PreparedStageRun, dir: string) {
  if (prepared.ctx.id === PARTS && prepared.task.kind === 'check') return prepareRigLook(prepared, dir)
  if (prepared.ctx.id === PARTS && prepared.task.kind === 'stage' && prepared.task.rig?.job === 'draw-hidden') return prepareRigDraw(prepared, dir)
  if (prepared.ctx.id === PARTS && prepared.task.kind === 'stage' && prepared.task.rig?.job === 'redraw-part') return prepareRigRedraw(prepared, dir)
  if (prepared.ctx.id !== DIRECTIONS_STAGE) return null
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
  const images = []
  // M10f: with a 모형 the direction's guide replaces the stick-figure reference (design 7-3).
  const reference = model ? undefined : prepared.spec.references.find(({ name }) => /방향|각도|측면|후면|direction|turnaround/i.test(name))
    ?? prepared.spec.references[0]
  if (reference) {
    images.push(join(dir, 'reference-01.png'))
    await writeFile(images[0], await asset.blobs.get(reference.blob))
  }
  const setupPath = join(dir, 'reference-02.png')
  images.push(setupPath)
  const scale = largeScale(base.width, base.height)
  await writeFile(setupPath, encodePng(magnify(base, scale)))
  const placements = directionPlacements(model, set.base, selected, base)
  const written = await writeDirectionGuides(dir, placements, selected, base, 3)
  images.push(...written.images)
  const guides = written.lines
  await writeJsonAtomic(join(dir, PLACEMENTS_FILE), { set: set.set, base: set.base, placements })
  const design = (await pinnedAssetInputs(asset, prepared)).find(({ slot }) => slot === 'design')
  if (design?.pick) {
    const { output, source } = await readAssetOutput(asset.lib.root, design)
    if (output.shape === 'picture-set') {
      for (const [index, name] of selected.entries()) {
        const cut = design.pick.directions.find(({ id }) => id === name)?.frames[0]
        const guide = cut && output.set.directions.find(({ id }) => id === name)?.frames[cut.frame]
        if (!guide) continue
        const filename = `reference-${String(index + 3 + (model ? selected.length : 0)).padStart(2, '0')}-${name}.png`
        const path = join(dir, filename)
        await writeFile(path, await source.blobs.get(guide.blob))
        images.push(path)
        guides.push(`${filename} — ${directionNames[name]} 방향 참고 그림`)
      }
    }
  }
  const prompt = [
    prepared.prompt,
    ...guides,
    reference ? '첫 그림은 방향을 참고하는 데 쓰고, 둘째 그림이 실제 캐릭터입니다.' : model ? 'reference-02.png가 실제 캐릭터의 확정 그림입니다.' : '첨부된 확정 그림의 캐릭터를 사용하세요.',
    model ? '모형 가이드는 위치와 크기, 부위의 앞뒤만 알려 줍니다. 색, 옷, 얼굴은 확정 그림을 따르고 가이드의 부위 색을 그리지 마세요.' : '',
    `확정 그림은 ${directionNames[set.base]} 방향입니다. 얼굴, 장비, 기본 자세와 무기를 쥔 손을 유지하세요.`,
    '각 방향에서 앞에 보일 것과 뒤에 가려질 것을 먼저 정한 뒤, 방향 하나마다 투명 배경 PNG를 그리세요.',
    `reference-02.png는 실제 확정 그림을 ${scale}배 확대했습니다. 결과는 각 방향을 큰 투명 PNG로 그린 생성 원본 그대로 저장하고, 줄이는 프로그램을 실행하지 마세요. 앱이 ${setup.width}×${setup.height} 픽셀과 기준색, 발 줄에 맞춥니다. 원본 그림 둘레에는 투명 여백을 남기세요.`,
    drawingLimit(selected.length),
    '요청의 키는 몸 크기의 기준입니다. 방향별 줄 범위는 그 자세로 보이는 그림 전체가 차지할 범위입니다. 줄 번호는 0부터 셉니다.',
    ...selected.map((name, index) => {
      const { target } = placements[name]!
      const top = target.bottom - target.height
      const foot = target.bottom - 1
      return `out/candidate-${index + 1}.png · ${name}: ${top}~${foot}줄, 발 줄 ${foot} (${directionNames[name]})`
    })
  ].filter(Boolean).join('\n\n')
  await mkdir(join(dir, 'out'), { recursive: true })
  await writeFile(join(dir, 'prompt.txt'), prompt)
  if (prepared.worker.type === 'cli' && prepared.worker.choice.tool === 'agy') {
    // agy's pictures carry no direction; one direction a run is the only way each lands where it was asked.
    if (selected.length !== 1) throw new Error(AGY_ONE_DIRECTION)
    return { prompt: `${prompt}\n\n${agyDrawSteps(selected.length, images)}`, write: true, draws: selected.length }
  }
  return rigDrawing(prepared, dir, prompt, images, selected.length)
}

export async function completeRigStageCli(
  prepared: PreparedStageRun, dir: string, message: string | null, guard: () => void, first?: string | null, note?: (message: string) => void
): Promise<PixelDocument | null> {
  if (prepared.ctx.id === PARTS && prepared.task.kind === 'check') return completeRigLook(prepared, dir, message, first, guard)
  if (prepared.ctx.id === PARTS && prepared.task.kind === 'stage' && prepared.task.rig?.job === 'draw-hidden') return completeRigDraw(prepared, dir, guard, note)
  if (prepared.ctx.id === PARTS && prepared.task.kind === 'stage' && prepared.task.rig?.job === 'redraw-part') return completeRigRedraw(prepared, dir, guard)
  if (prepared.ctx.id !== DIRECTIONS_STAGE) return null
  const { asset, task, baseDocument, resourceRoot, pythonPath } = prepared
  if (!baseDocument) throw new Error('방향에 쓸 기준 그림이 없습니다')
  guard()
  await assertStageInputs(prepared)
  const source = documentHash(baseDocument)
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
  const work = join(dir, 'fit')
  await mkdir(work, { recursive: true })
  await writeFile(join(work, 'base.png'), encodePng(base))
  for (const [index, name] of selected.entries()) {
    guard()
    const candidate = join(dir, 'out', `candidate-${index + 1}.png`)
    if (!(await lstat(candidate).catch(() => null))?.isFile()) throw new Error(`${directionNames[name]} 방향의 후보 PNG가 없습니다`)
    await writeFile(join(work, 'candidate.png'), await readFile(candidate))
    const placement = parseDirectionPlacement(placements[name], setup.width, setup.height, `방향 배치 ${name}`)
    const { target } = placement
    const result = await runRigPython(work, 'direction-fit', source, { resourceRoot, pythonPath }, {
      direction: name, candidate: 'candidate.png', targetHeight: target.height, targetBottom: target.bottom, targetCx: target.cx
    }).catch((error: unknown) => {
      throw new Error(`${directionNames[name]} 그림 · ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    })
    const image = await result.read(`${name}.png`)
    let frameId = directions.drawn[name]
    if (frameId === undefined) {
      frameId = `dir-${name}`
      while (doc.frames.some(({ id }) => id === frameId)) frameId += '-new'
      doc.frames.push({ id: frameId, durationMs: 100 })
    }
    for (const item of doc.layers) if (item.kind === 'pixel' || item.kind === 'fx') delete item.cels[frameId]
    layer.cels[frameId] = { image: await asset.blobs.put(image, 'png'), x: 0, y: 0, z: 0 }
    directions.drawn[name] = frameId
    recorded[name] = placement
    delete directions.flip[name]
  }
  doc.directions = withFlips(directions)
  return parsePixelDocument(doc)
}
