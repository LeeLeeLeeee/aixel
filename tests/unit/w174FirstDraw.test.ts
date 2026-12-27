import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareFirstPicture, readFirstPicture, type FirstPicture } from '../../src/core/kinds/firstDraw'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { saveAssetMeta } from '../../src/core/asset'
import { framePng } from '../../src/core/kinds/run'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { prepareItemCanvas, readDesignRedraw, runDesignPixelization } from '../../src/core/stages/designRedraw'
import { drawnOutlineRule, readKindPixelization } from '../../src/core/stages/kindPixelization'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { inspectPixelization } from '../../src/core/stages/pixelization'
import { prepareStageRun, runPixelStage } from '../../src/core/stages/runs'
import { appendDesignCandidates, pickCandidate, versionRef } from '../../src/core/stages/state'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')
const tools = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3' }
const worker = { type: 'cli' as const, choice: { tool: 'codex' as const, account: null, model: null, effort: null } }

function block(width: number, height: number, [left, top, right, bottom]: number[], color = RED): Buffer {
  const image = blankImage(width, height)
  for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) setPixel(image, x, y, color)
  return encodePng(image)
}

async function started(picture: FirstPicture) {
  const folder = await tempDir()
  const run = await prepareFirstPicture(folder, picture, { ...tools, worker })
  await mkdir(join(folder, 'out'), { recursive: true })
  return { folder, run, answer: (png: Buffer) => writeFile(join(folder, 'out/cut-1.png'), png) }
}

const design = block(200, 200, [20, 20, 179, 179])

it('물약(16칸)은 시안만 받아 작은 크기의 규칙으로 그리고, 앱은 가운데로 옮기기만 한다', async () => {
  const picture: FirstPicture = { size: { kind: 'item', width: 16, height: 16 }, design, palette: [RED, DARK], maxColors: 32, request: '그릴 것 · 물약' }
  const { folder, run, answer } = await started(picture)
  expect((await readdir(folder)).filter((name) => name.endsWith('.png'))).toEqual(['design.png'])
  expect(run.prompt).toContain('그릴 것 · 물약')
  expect(run.prompt).toContain('윤곽과 알아볼 특징 한두 개')
  expect(run.prompt).toContain('10색까지만')
  expect(run.prompt).toContain('긴 변 11칸 이상 · 한계 x 1~14, y 1~14')
  expect(run.prompt).not.toMatch(/undefined|\{\{|바닥 줄 \d/)

  await answer(block(16, 16, [6, 6, 11, 11]))
  expect(await run.followUp()).toContain('긴 변 6칸(11칸 이상이어야 함)')
  await answer(block(16, 16, [1, 1, 6, 12]))
  expect(await run.followUp()).toBeNull()
  const { png, palette, warnings } = await readFirstPicture(folder, picture, tools)
  expect(inspectPixelization(decodePng(png), palette, 'item')).toMatchObject({ left: 5, right: 10, first: 2, last: 13, outside: 0 })
  expect(warnings).toEqual([])
})

it('캐릭터가 드는 아이템은 네 자세로 돌려도 그림판에 들어가는 자리에 그린다', async () => {
  const { run, answer } = await started({ size: { kind: 'item', width: 32, height: 32 }, design, palette: [RED, DARK], maxColors: 32, turned: true, request: '그릴 것 · 칼' })
  expect(run.prompt).toContain('긴 변 18칸 이상 · 한계 x 5~26, y 5~26')
  await answer(block(32, 32, [1, 1, 30, 30]))
  expect(await run.followUp()).not.toBeNull()
  await answer(block(32, 32, [5, 5, 26, 26]))
  expect(await run.followUp()).toBeNull()
})

it('상자(32칸)는 맨 아랫줄에 놓고, 팔레트가 없으면 그린 색을 팔레트로 쓴다', async () => {
  const picture: FirstPicture = { size: { kind: 'prop', width: 32, height: 32 }, design, palette: null, maxColors: 32, request: '그릴 것 · 상자' }
  const { folder, run, answer } = await started(picture)
  expect(run.prompt).toContain('바닥 줄 31, 긴 변 25칸 이상 · 한계 x 1~30, y 1~31')
  expect(run.prompt).toContain('시안에서 재질마다 대표색을 골라 16색까지만')
  await answer(block(32, 32, [2, 10, 29, 28]))
  expect(await run.followUp()).toContain('바닥 줄(31)보다 3줄 떠 있음')
  const { png, palette, warnings } = await readFirstPicture(folder, picture, tools)
  expect(palette).toEqual([RED])
  expect(inspectPixelization(decodePng(png), palette, 'prop')).toMatchObject({ left: 2, right: 29, first: 13, last: 31, actual: 19 })
  expect(warnings).toEqual([expect.stringContaining('떠 있음')])
})

it('한 번 재생하는 이펙트의 작은 첫 순간은 시작 위치에 그대로 둔다', async () => {
  const picture: FirstPicture = { size: { kind: 'effect', width: 24, height: 24 }, opening: true, design, palette: [RED, DARK], maxColors: 32, request: '왼쪽 아래 작은 불꽃' }
  const { folder, run, answer } = await started(picture)
  await answer(block(24, 24, [2, 18, 5, 21]))
  expect(await run.followUp()).toBeNull()
  const { png, palette } = await readFirstPicture(folder, picture, tools)
  expect(inspectPixelization(decodePng(png), palette, 'effect')).toMatchObject({ left: 2, right: 5, first: 18, last: 21 })
})

it('이펙트(24칸)는 가운데로 옮기고, 떨어진 불꽃을 지우지 않는다', async () => {
  const picture: FirstPicture = { size: { kind: 'effect', width: 24, height: 24 }, design, palette: [RED, DARK], maxColors: 32, request: '그릴 것 · 불꽃' }
  const { folder, run, answer } = await started(picture)
  expect(run.prompt).toContain('이 그림이 첫 컷이고')
  expect(run.prompt).toContain('긴 변 18칸 이상 · 한계 x 1~22, y 1~22')
  expect(run.prompt).not.toMatch(/undefined|\{\{|바닥 줄 \d/)
  const flame = decodePng(block(24, 24, [1, 1, 14, 14]))
  setPixel(flame, 18, 18, DARK)
  await answer(encodePng(flame))
  expect(await run.followUp()).toBeNull()
  const { png, palette } = await readFirstPicture(folder, picture, tools)
  expect(inspectPixelization(decodePng(png), palette, 'effect')).toMatchObject({ left: 3, right: 20, first: 3, last: 20, edge: false })
})

it('초상(64칸)은 테두리 한 칸을 비우고 아래에 놓는다', async () => {
  const picture: FirstPicture = { size: { kind: 'character', width: 64, height: 64 }, design, palette: [RED, DARK], maxColors: 32, request: '그릴 것 · 상인', face: true }
  const { folder, run, answer } = await started(picture)
  expect(run.prompt).toContain('얼굴부터 자리를 잡습니다')
  // 가렸거나 그리지 않는 얼굴에는 눈과 표정을 그리라고 하지 않는다.
  expect((await started({ ...picture, face: false })).run.prompt).not.toMatch(/얼굴부터 자리를|눈꺼풀|눈의 높이|표정/)
  expect(run.prompt).toContain('바닥 줄 62, 긴 변 52칸 이상 · 한계 x 1~62, y 1~62')
  expect(run.prompt).not.toMatch(/undefined|\{\{/)
  await answer(block(64, 64, [4, 5, 59, 60]))
  expect(await run.followUp()).toContain('바닥 줄(62)보다 2줄 떠 있음')
  const { png, palette } = await readFirstPicture(folder, picture, tools)
  expect(inspectPixelization(decodePng(png), palette, 'character')).toMatchObject({ left: 4, right: 59, first: 7, last: 62, edge: false })
})

it('바로 그린 그림은 정리가 검사만 하고, 줄여 만든 그림은 지금처럼 외곽선을 메운다', async () => {
  const { root } = await tempLibrary()
  const cleaned = async (drawn: boolean, outline?: boolean) => {
    const { asset } = await createKindAsset({ root, name: '물약', request: '물약', gameId: null, settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } } })
    if (outline !== undefined) asset.meta.outline = outline
    await saveAssetMeta(asset)
    const image = block(16, 16, [4, 2, 11, 13])
    const blob = await asset.blobs.put(image, 'png')
    const picture = { ...blob, ext: 'png' as const, width: 16, height: 16, name: '그림' }
    const doc = pixelDocument(16, 16, [RED, DARK], blob)
    const design = new StageStore<PixelDocument>(asset, '01-design')
    if (!await design.hasDraft()) await design.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    const designRef = versionRef(asset, await design.commitVersion('human', undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
      runId: 'r', settingsHash: '', targetSize: { kind: 'item', width: 16, height: 16 }, sourceKind: 'design', source: picture, result: picture, palette: [RED, DARK],
      ...(drawn && { drawn: true })
    }))
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    await pixel.createDraft(doc, 'human', { inputs: [designRef], startedFrom: designRef })
    await pixel.commitVersion('human')
    const prepared = await prepareStageRun({ worker: { type: 'app', job: 'script', name: '정리' }, target: { root, assetId: asset.meta.assetId, stageId: '03-clean' }, task: { kind: 'stage' }, seenDraftHash: null }, tools)
    const result = await runPixelStage(prepared, await tempDir(), tools)
    return { rule: await drawnOutlineRule(asset), same: (await framePng(asset, result.document)).equals(await framePng(asset, doc)) }
  }
  expect(await cleaned(true)).toEqual({ rule: null, same: true })
  expect(await cleaned(false)).toEqual({ rule: 'darkest', same: false })
  // 「검은 외곽선 두르기」를 직접 켜면 바로 그린 그림에도 두른다.
  expect(await cleaned(true, true)).toEqual({ rule: 'darkest', same: false })
})

it('열쇠를 돌릴 여백만 더하면 원래 픽셀과 확정 전의 크기 설정을 보존한다', async () => {
  const { root } = await tempLibrary()
  const item = { size: 32, held: true, madeFor: null } as const
  const { asset } = await createKindAsset({ root, name: '열쇠', request: '열쇠', gameId: null, settings: { kind: 'item', item } })
  const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
  const bytes = block(32, 32, [1, 12, 30, 19])
  const [{ id: candidateId }] = await appendDesignCandidates(target, [{ bytes }])
  const design = { ...await asset.blobs.put(bytes, 'png'), ext: 'png' as const, width: 32, height: 32, name: '시안' }
  const { targetSize, settingsHash } = (await readKindPixelization(asset))!
  await runDesignPixelization(asset, { ...target, candidateId, runId: 'r', source: 'design', features: [] }, design, targetSize,
    new AbortController().signal, async () => ({ result: design, palette: [RED], settingsHash }))
  await expect(prepareItemCanvas(target, candidateId, 'r', { ...item, size: 16 })).rejects.toThrow('픽셀화')
  await prepareItemCanvas(target, candidateId, 'r', { ...item, size: 48 })
  const last = (await readDesignRedraw(target)).candidates[candidateId].pixelization.last
  if (last?.state !== 'ready') throw new Error('결과 없음')
  expect(decodePng(Buffer.from(last.result.split(',')[1], 'base64'))).toEqual(decodePng(block(48, 48, [9, 20, 38, 27])))
  expect((await readKindPixelization(asset))!.targetSize.width).toBe(32)
})

it('현재 16칸인 병에서 손 설정을 저장하지 않던 32칸 확정판을 다시 불러온다', async () => {
  const { root } = await tempLibrary()
  const item = { size: 16, held: false, madeFor: null } as const
  const { asset } = await createKindAsset({ root, name: '병', request: '병', gameId: null, settings: { kind: 'item', item } })
  const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
  const bytes = block(32, 32, [6, 2, 25, 29])
  const [{ id: candidateId }] = await appendDesignCandidates(target, [{ bytes }])
  await pickCandidate(target, candidateId)
  const source = { ...await asset.blobs.put(bytes, 'png'), ext: 'png' as const, width: 32, height: 32, name: '시안' }
  const large = { ...item, size: 32 } as const
  const old = (await readKindPixelization(asset, large))!
  await new StageStore(asset, '01-design').commitVersion('human', undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
    runId: 'old', settingsHash: old.settingsHash, targetSize: { kind: 'item', width: 32, height: 32 },
    sourceKind: 'design', source, result: source, palette: [RED]
  })
  const result = { ...source, ...await asset.blobs.put(block(16, 16, [3, 1, 12, 14]), 'png'), ext: 'png' as const, width: 16, height: 16 }
  const { targetSize, settingsHash } = (await readKindPixelization(asset))!
  await runDesignPixelization(asset, { ...target, candidateId, runId: 'small', source: 'design', features: [] }, source, targetSize,
    new AbortController().signal, async () => ({ result, palette: [RED], settingsHash }))
  await prepareItemCanvas(target, candidateId, 'small', large, 1)
  expect((await readDesignRedraw(target)).candidates[candidateId].pixelization.last).toMatchObject({
    state: 'ready', result: 'data:image/png;base64,' + bytes.toString('base64'), targetSize: { width: 32, item: large }
  })
  expect((await readKindPixelization(asset))!.targetSize.width).toBe(16)
})
