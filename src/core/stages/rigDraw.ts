import { resolvePoseRigInputs } from './taskInputs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyValueChange, isValueChange } from '../edits'
import { asBool, asRecord } from '../json'
import { paintShape } from '../methods/pixel/rigChanges'
import type { RigFolderPart } from '../methods/pixel/rigFolder'
import { rowsToImage, writeRigFolder } from '../methods/pixel/rigFolderIo'
import { decodePng, encodePng, pixelAt } from '../png'
import { writeJsonAtomic } from '../fsx'
import { rigCutModel } from '../methods/pixel/mannequinRig'
import { documentHash } from '../stage'
import { body } from './pictures'
import { rigFileName, runRigPython, writeRigInputs } from './rigPython'
import { rigLayer, setupInputs } from './rigStages'
import { assertStageInputs, type PreparedStageRun } from './runs'

async function drawingInputs(prepared: PreparedStageRun, folder: string) {
  const { asset, task, baseDocument, resourceRoot, pythonPath } = prepared
  const layer = baseDocument && rigLayer(baseDocument)
  if (!baseDocument || !layer || task.kind !== 'stage' || task.rig?.job !== 'draw-hidden') throw new Error('가려진 곳을 그릴 부위 작업본이 없습니다')
  const { parts } = task.rig
  const frameId = baseDocument.frames[0].id
  const ctx = { blobs: asset.blobs }
  const files = await writeRigFolder(baseDocument, layer, ctx, { char: asset.meta.name, frameId, moves: layer.moves ?? [] })
  const { setup, model } = await (prepared.pose ? resolvePoseRigInputs(asset, prepared.ctx.id, prepared.pose.source) : setupInputs(prepared))
  const picture = await body(asset, setup)
  await writeRigInputs(folder, files)
  await writeFile(join(folder, 'base.png'), encodePng(picture))
  if (model) await writeJsonAtomic(join(folder, 'model.json'), rigCutModel(model, picture, layer.skeleton))
  const source = documentHash(baseDocument)
  const options = { resourceRoot, pythonPath }
  const result = await runRigPython(folder, 'draw-hidden', source, options, { parts })
  const names = parts.map((id) => ({ id, name: `${rigFileName(id)}-v1` }))
  for (const { id, name } of names) {
    if (!result.files.includes(`draw/${name}.in.png`)) throw new Error(`${id}에는 현재 그림 AI로 채울 가려진 칸이 없습니다`)
  }
  return { baseDocument, layer, frameId, ctx, files, source, options, result, names }
}

async function withDrawingInputs<T>(prepared: PreparedStageRun, use: (folder: string, inputs: Awaited<ReturnType<typeof drawingInputs>>) => Promise<T>) {
  const folder = await mkdtemp(join(tmpdir(), 'aixel-draw-hidden-'))
  try {
    return await use(folder, await drawingInputs(prepared, folder))
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

export async function prepareRigDraw(prepared: PreparedStageRun, dir: string) {
  return withDrawingInputs(prepared, async (_folder, { result, names }) => {
    const whole = join(dir, 'reference-00.png')
    const images = [whole]
    await writeFile(whole, await result.read('draw/whole.png'))
    const instructions = []
    for (const [index, { name }] of names.entries()) {
      const file = `reference-0${index + 1}.png`
      const path = join(dir, file)
      images.push(path)
      await writeFile(path, await result.read(`draw/${name}.in.png`))
      const shape = result.files.includes(`draw/${name}.shape.png`) ? `reference-0${index + 1}-shape.png` : null
      if (shape) {
        images.push(join(dir, shape))
        await writeFile(join(dir, shape), await result.read(`draw/${name}.shape.png`))
      }
      const text = (await result.read(`draw/${name}.prompt.txt`)).toString('utf8')
        .replace('The first image', `The image in ${file}`).replace('The second image', 'The image in reference-00.png')
      // M29: the outline sentence goes only with its picture (the AI read "The image in null" and drew without it).
      const prompt = shape ? text.replace('The third image', `The image in ${shape}`) : text.replace(/\s*The third image[\s\S]*$/, '')
      const seeShape = shape ? ` ${shape}는 모형에서 이 부위만 그린 실루엣(같은 크기, 같은 자리)이니 가려진 곳의 모양을 맞추는 데 쓰세요.` : ''
      instructions.push(`${file}에서 부위만 손질하고 reference-00.png는 캐릭터 전체를 보는 데 쓰세요.${seeShape} 결과는 out/candidate-${index + 1}.png로 저장하세요.\n${prompt}`)
    }
    const prompt = instructions.join('\n\n')
    await writeFile(join(dir, 'prompt.txt'), prompt)
    await mkdir(join(dir, 'out'), { recursive: true })
    return { prompt, write: true, images, command: [join(prepared.resourceRoot, 'resources', 'stages', 'gen.sh'), dir, String(names.length)] }
  })
}

export async function completeRigDraw(prepared: PreparedStageRun, dir: string, guard: () => void) {
  guard()
  await assertStageInputs(prepared)
  return withDrawingInputs(prepared, async (folder, { baseDocument, layer, frameId, ctx, files, source, options, result, names }) => {
    // Recreate the recipe outside the provider's writable folder. Only the candidate PNGs come back from there.
    const draw = join(folder, 'draw')
    await mkdir(draw)
    for (const { name } of names) await writeFile(join(draw, `${name}.in.json`), await result.read(`draw/${name}.in.json`))
    const out = join(await realpath(dir), 'out')
    let document = baseDocument
    for (const [index, { id, name }] of names.entries()) {
      guard()
      const candidate = join(out, `candidate-${index + 1}.png`)
      const info = await lstat(candidate).catch(() => null)
      if (!info?.isFile() || info.size > 32 * 1024 * 1024 || await realpath(candidate) !== candidate) {
        throw new Error(`${id}의 후보 PNG가 없거나 읽을 수 있는 크기를 넘었습니다`)
      }
      await writeFile(join(draw, `${name}.png`), await readFile(candidate))
      const taken = await runRigPython(folder, 'take-drawn', source, options, { name })
      const report = asRecord(await taken.json(`draw/${name}.take.json`), '가려진 곳 채움 결과')
      if (report.part !== id || !asBool(report.ok, '보이는 칸 일치 여부')) {
        throw new Error(`${id}의 후보가 보이는 칸과 85% 이상 일치하지 않아 받지 않았습니다`)
      }
      const placement = layer.frames[frameId]?.find(({ partId }) => partId === id)
      const shape = layer.shapes.find(({ id: shapeId }) => shapeId === placement?.shapeId)
      if (!placement || !shape) throw new Error(`${id}의 기준 모양을 찾을 수 없습니다`)
      const filled = await taken.json(`parts/${id}.json`) as RigFolderPart
      const before = decodePng(await ctx.blobs.get(shape.image))
      const after = rowsToImage(filled.rows, files.rig.symbols, id)
      const changes = []
      for (let y = 0; y < before.height; y++) {
        for (let x = 0; x < before.width; x++) {
          const ax = x + placement.x - filled.at[0], ay = y + placement.y - filled.at[1]
          const old = pixelAt(before, x, y)
          const color = ax < 0 || ay < 0 || ax >= after.width || ay >= after.height ? null : pixelAt(after, ax, ay)
          if (old !== color) changes.push({ x, y, before: old, after: color })
        }
      }
      if (changes.length) {
        const edits = await paintShape(document, ctx, layer.id, shape.id, changes, { mode: 'setup', setupFrameId: frameId })
        document = edits.filter(isValueChange).reduce((doc, edit) => applyValueChange(doc, edit, 'forward'), document)
      }
    }
    guard()
    return document
  })
}
