import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import type { AssetHandle } from '../../src/core/asset'
import { completeKindStageCli, prepareKindStageCli } from '../../src/core/kinds/draw'
import { effectOpening } from '../../src/core/kinds/firstDraw'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { prepareStageRun } from '../../src/core/stages/runs'
import type { RedoRequest } from '../../src/shared/stages'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')
const options = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3' }
const worker = { type: 'cli' as const, choice: { tool: 'codex' as const, account: null, model: null, effort: null } }

const row = (cells: number): Buffer => {
  const image = blankImage(16, 16)
  for (let i = 0; i < cells; i++) setPixel(image, 4 + i % 8, 6 + Math.floor(i / 8), RED)
  return encodePng(image)
}

let asset: AssetHandle
let target: { root: string; assetId: string; stageId: string }

/** An effect whose first cut has 16 cells. */
async function effect(loop: boolean, frameCount: number): Promise<void> {
  const lib = await tempLibrary()
  asset = (await createKindAsset({ root: lib.root, name: '별', request: '별이 터져 흩어진다', gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount, durationMs: 100, loop } } })).asset
  const first = new StageStore<PixelDocument>(asset, '02-pixel')
  await first.createDraft(pixelDocument(16, 16, [DARK, RED], await asset.blobs.put(row(16), 'png')), 'human', { inputs: [], startedFrom: null })
  await first.commitVersion('human')
  target = { root: lib.root, assetId: asset.meta.assetId, stageId: '04-frames' }
}

async function drawing(redo?: RedoRequest) {
  const store = new StageStore<PixelDocument>(asset, '04-frames')
  const seenDraftHash = await store.hasDraft() ? documentHash((await store.readDraft()).document) : null
  const prepared = await prepareStageRun({ target, worker, seenDraftHash, task: redo ? { kind: 'redo', redo } : { kind: 'stage' } }, options)
  const folder = await tempDir()
  const run = await prepareKindStageCli(prepared, folder)
  if (!run || !('followUp' in run)) throw new Error('바로 그리는 요청이 아님')
  await mkdir(join(folder, 'out'), { recursive: true })
  return { prepared, folder, run, answer: (number: number, cells: number) => writeFile(join(folder, `out/cut-${number}.png`), row(cells)) }
}

beforeEach(() => registerBuiltinMethods())

it('시안과 픽셀은 요청 글 전체를 보존하고 첫 순간만 그리도록 별도로 지시한다', () => {
  const request = '소금바람. 옆모습 6컷 도트. 1~2컷 왼쪽 아래 모이고 3컷 터진 뒤 4~6컷 사라짐. 인물 없이 투명하게.'
  const start = effectOpening(request)
  expect(start).toContain(request)
  expect(start.replace(request, '')).toContain('첫 순간만')
  expect(effectOpening('푸른 불꽃 6컷')).toContain('푸른 불꽃 6컷')
})

it('두 컷으로 한 번 터지는 이펙트는 마지막 컷이 커도 다시 그리지 않는다', async () => {
  await effect(false, 2)
  const { run, answer } = await drawing()
  await answer(1, 24)
  expect(await run.followUp()).toBeNull()
})

it('마지막 컷의 칠한 칸 수를 가장 큰 앞 컷과 비교한다', async () => {
  await effect(false, 3)
  const { prepared, folder, run, answer } = await drawing()
  expect(run.prompt).toContain('base.png는 모양과 색의 참고로만 씁니다')
  expect(run.prompt).not.toContain('base.png에서 이어 갑니다')
  expect(run.prompt).not.toMatch(/undefined|\{\{/)
  await answer(1, 24)
  await answer(2, 24)
  expect(await run.followUp()).toContain('2컷: 마지막 컷인데 칠한 칸 24개로 가장 큰 앞 컷(24개)보다 줄지 않음')
  await answer(2, 16)
  expect(await run.followUp()).toBeNull()
  const notes: string[] = []
  expect((await completeKindStageCli(prepared, folder, () => {}, undefined, (note) => notes.push(note)))?.frames).toHaveLength(3)
  expect(notes).toEqual([])
})

it('되풀이되는 이펙트는 첫 컷에서 이어 가고, 마지막 컷이 줄지 않아도 된다', async () => {
  await effect(true, 3)
  const { run, answer } = await drawing()
  expect(run.prompt).toContain('base.png에서 이어 갑니다')
  expect(run.prompt).not.toContain('참고로만 씁니다')
  await answer(1, 16)
  await answer(2, 16)
  expect(await run.followUp()).toBeNull()
})

it('사이 컷은 앞 키컷을 기준으로 하고, 뒤 키컷을 함께 보여 준다', async () => {
  await effect(true, 4)
  const { prepared, folder, answer } = await drawing()
  for (const number of [1, 2, 3]) await answer(number, 16)
  const document = await completeKindStageCli(prepared, folder, () => {})
  if (!document) throw new Error('그린 문서가 필요합니다.')
  const store = new StageStore<PixelDocument>(asset, '04-frames')
  const draft = await store.readDraft()
  await store.replaceDraft(document, 'human', draft.origin ?? { inputs: [], startedFrom: null }, draft)
  const [first, , third, last] = document.frames
  const between = await drawing({ kind: 'cuts', frameIds: [third.id], reason: '더 밝게', overwriteHand: true, between: { leftId: first.id, rightId: last.id } })
  expect(between.run.prompt).toContain('base.png: 이 이펙트의 1번 컷')
  expect(between.run.prompt).toContain('out/cut-1.png · 3번 컷(200ms부터 100ms 동안)')
  expect(between.run.prompt).toContain('더 밝게')
  expect((await readdir(between.folder)).filter((name) => /^(near|drawn|pose)/.test(name)).sort()).toEqual(['drawn-3.png', 'near-2.png', 'near-4.png', 'pose-1.png'])
  expect(await readFile(join(between.folder, 'prompt.txt'), 'utf8')).toBe(between.run.prompt)
})
