import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { pieceWallGuide } from '../../src/core/kinds/tileReferences'
import { framePng } from '../../src/core/kinds/run'
import { openLibrary, type Library } from '../../src/core/library'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { appendDesignCandidates, confirmStage, openStage, pickCandidate, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { prepareDesignRun, readDesignOutputs } from '../../src/core/stages/runs'
import type { RunTask } from '../../src/shared/runs'
import type { TileKindSettings } from '../../src/shared/tileKinds'
import { requirePrereqs } from '../testPrereqs'
import { tempDir, tempLibrary } from './helpers'

requirePrereqs('python')
const pythonPath = process.env.AIXEL_TEST_PYTHON

const bricks = (width: number, height: number): Rgba => {
  const image = blankImage(width, height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) setPixel(image, x, y, y % 8 === 0 ? '#5a3830' : y % 8 === 1 ? '#c07860' : '#a05c48')
  return image
}
const at = (lib: Library, asset: AssetHandle, stageId: string) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
const design = (lib: Library, asset: AssetHandle, task: RunTask, hash: string | null) => prepareStageRun({ target: at(lib, asset, '01-design'),
  worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: 'high' } }, task, seenDraftHash: hash }, { pythonPath })
async function pick(lib: Library, asset: AssetHandle, index: number) {
  const target = at(lib, asset, '01-design')
  const view = await openStage(target)
  return pickCandidate(target, view.design!.candidates[index].id)
}
const append = async (lib: Library, asset: AssetHandle, files: Awaited<ReturnType<typeof readDesignOutputs>>) =>
  appendDesignCandidates(at(lib, asset, '01-design'), await Promise.all(files.map(async ({ file, ...rest }) => ({ ...rest, bytes: await readFile(file), tool: 'codex', runId: 'run-1' }))))
async function pixels(lib: Library, asset: AssetHandle) {
  const target = at(lib, asset, '01-design')
  await confirmStage(target, (await openStage(target)).draft!.documentHash)
  const prepared = await prepareStageRun({ target: at(lib, asset, '02-pixel'), worker: { type: 'app', job: 'script', name: '픽셀 변환' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
  const result = await runPixelStage(prepared, await tempDir())
  if (result.methodScript) throw new Error('픽셀 결과가 아닙니다')
  return result.document
}

const PASTED: [string, TileKindSettings, number, string, string, number][] = [
  ['벽', { kind: 'wall', wall: { view: 'top-down', shape: 'box', tileSize: 16, actor: null, floor: null, material: { source: 'words', description: '붉은 벽돌' } } },
    256, '이 재질은 64칸입니다.', '16칸 벽에 맞게 새로 그리기', 64]
]

it.each(PASTED)('붙인 큰 %s 그림은 줄이지 않고 칸에 새로 그리는 요청으로 잇는다', async (_name, settings, size, text, label, width) => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '벽돌', request: '붉은 벽돌', gameId: null, settings, startingPng: encodePng(bricks(size, size)) })
  await pick(lib, asset, 0)
  const view = await openStage(at(lib, asset, '01-design'))
  expect(view.gridRedraw).toEqual({ text, label })
  await expect(pixels(lib, asset)).rejects.toThrow(text)

  const opened = await openStage(at(lib, asset, '01-design'))
  const prepared = await design(lib, asset, { kind: 'redo', redo: { kind: 'reason', reason: label }, design: { count: 1, fromCandidate: opened.design!.pickedId! } }, opened.draft!.documentHash)
  const folder = await tempDir()
  const job = await prepareDesignRun(prepared, folder)
  expect(job).toMatchObject({ direct: true })
  expect(job.prompt).toContain('do not paste or scale it')
  expect(decodePng(await readFile(join(folder, 'source-candidate.png'))).width).toBe(size)
  await mkdir(join(folder, 'out'), { recursive: true })
  await writeFile(join(folder, 'out', 'candidate-1.png'), encodePng(bricks(width, 16)))
  await append(lib, asset, await readDesignOutputs(prepared, folder))
  await pick(lib, asset, 1)
  expect((await openStage(at(lib, asset, '01-design'))).gridRedraw).toBeUndefined()
  const made = await pixels(lib, asset)
  // Nothing in the wall is a mixture: every material row keeps the drawn bricks at 1×.
  expect(made.boxWallTexture?.scale).toBe(1)
})

it.each([['상자 벽 재질', '32칸', '16칸 벽'], ['상자 벽 쿼터뷰', '32칸', '16칸 벽'], ['문 탑다운', '32칸', '16칸 문짝'], ['문 쿼터뷰', '64칸', '16칸 문짝']])(
  '아직 02를 확정하지 않은 옛 「%s」는 새로 그리기로 이어진다', async (name, cell, part) => {
    const dir = await tempDir()
    execFileSync('tar', ['xzf', join(process.cwd(), 'tests/fixtures/w185/old-walls.tgz'), '-C', dir])
    const root = join(dir, 'old-library')
    const lib = await openLibrary(root)
    const asset = await openAsset(lib, JSON.parse(await readFile(join(root, 'w185.json'), 'utf8'))[name])
    for (const stage of ['02-pixel', '03-clean', '04-touch', '05-wall', '05-door']) await rm(join(asset.dir, 'stages', stage), { recursive: true, force: true })
    const view = await openStage(at(lib, asset, '01-design'))
    expect(view.gridRedraw).toEqual({ text: `이 재질은 ${cell}입니다.`, label: `${part}에 맞게 새로 그리기` })
    const prepared = await design(lib, asset, { kind: 'redo', redo: { kind: 'reason', reason: view.gridRedraw!.label }, design: { count: 1, fromCandidate: view.design!.pickedId! } }, view.draft!.documentHash)
    expect(await prepareDesignRun(prepared, await tempDir())).toMatchObject({ direct: true })
  })

const PIECES: [string, Extract<TileKindSettings, { kind: 'wall' }>][] = [
  ['앞면만', { kind: 'wall', wall: { view: 'top-down', tileSize: 16, frontHeight: 1, actor: null } }],
  ['기존 조각', { kind: 'wall', wall: { view: 'quarter', tileSize: 16, height: 2, layout: 6, actor: null } }]
]
it.each(PIECES)('「%s」은 조각 틀에 그린 그림을 픽셀까지 그대로 받고, 모양이 다르면 돌려보낸다', async (_name, settings) => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '벽', request: '회색 돌벽', gameId: null, settings })
  const prepared = await design(lib, asset, { kind: 'stage', design: { count: 1 } }, null)
  const folder = await tempDir()
  const job = await prepareDesignRun(prepared, folder)
  expect(job).toMatchObject({ direct: true })
  const sheet = pieceWallGuide(settings.wall as Parameters<typeof pieceWallGuide>[0])
  expect(decodePng(await readFile(join(folder, 'mask.png')))).toEqual({ ...sheet, data: expect.anything() })
  expect(Buffer.from(decodePng(await readFile(join(folder, 'mask.png'))).data).equals(Buffer.from(sheet.data))).toBe(true)
  await mkdir(join(folder, 'out'), { recursive: true })
  const file = join(folder, 'out', 'candidate-1.png')

  const solid = Array.from({ length: sheet.width * sheet.height }, (_, i) => i).find((i) => sheet.data[i * 4 + 3])!
  const holed = { ...sheet, data: sheet.data.slice() }
  holed.data[solid * 4 + 3] = 0
  await writeFile(file, encodePng(holed))
  await expect(readDesignOutputs(prepared, folder)).rejects.toThrow('시안 1')
  expect(await job.followUp!()).toContain('Correct the following')
  await writeFile(file, encodePng(blankImage(sheet.width * 2, sheet.height * 2)))
  await expect(readDesignOutputs(prepared, folder)).rejects.toThrow(`${sheet.width}×${sheet.height}px`)

  await writeFile(file, encodePng(sheet))
  expect(await job.followUp!()).toBeNull()
  await append(lib, asset, await readDesignOutputs(prepared, folder))
  await pick(lib, asset, 0)
  const made = await pixels(lib, asset)
  const frame = decodePng(await framePng(asset, made))
  expect([frame.width, frame.height]).toEqual([sheet.width, sheet.height])
  for (let y = 0; y < sheet.height; y++) for (let x = 0; x < sheet.width; x++) if (pixelAt(frame, x, y) !== pixelAt(sheet, x, y)) throw new Error(`${x},${y}`)
})
