import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { callTool } from '../../src/core/ai/tools'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { pixelDocument } from '../../src/core/stages/pictures'
import { keepCut, measurePolish, outdatedCuts, recordPolish, readPolish, savePolish, syncPolishCuts } from '../../src/core/stages/motionPolishState'
import { runMotionPolish, type PolishPlan } from '../../src/core/stages/motionPolish'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

async function setup(n: number) {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const mask = blankImage(6, 4)
  setPixel(mask, 1, 1, DARK)
  const image = await asset.blobs.put(encodePng(mask), 'png')
  const raw = pixelDocument(6, 4, [DARK, RED])
  raw.frames = Array.from({ length: n }, (_, i) => ({ id: `f${i + 1}`, durationMs: 100 }))
  const body = raw.layers[0]
  if (body.kind !== 'pixel') throw new Error()
  for (const f of raw.frames) body.cels[f.id] = { x: 0, y: 0, z: 0, image }
  const plan: PolishPlan = {
    action: '걷기', direction: 'se', loop: true, raw, shaded: raw, reference: image,
    info: { body: { bone: 'pelvis' } }, allowed: { body: [DARK, RED] },
    cuts: raw.frames.map(({ id }, i) => ({ id, key: i % 2 === 0, poseHash: 'test', pose: image, anchors: [], rear: [], feet: {}, support: [] }))
  }
  const keys = new KeyRing()
  const job = { cuts: raw.frames.map(f => f.id) }
  async function options(runId: string, edit: Parameters<typeof runMotionPolish>[3]['edit']) {
    const folder = join(asset.dir, 'runs', runId, 'work')
    await mkdir(folder, { recursive: true })
    return { asset, keys, folder, runId, stageId: '04-touch', resourceRoot: process.cwd(), edit,
      signal: new AbortController().signal, progress: () => {}, shade: async () => 7 }
  }
  return { asset, plan, raw, keys, job, options }
}

it('키 컷이 완성된 뒤 양옆 그림을 보내고, 중단 후에는 남은 컷만 부른다', async () => {
  const { asset, plan, raw, keys, job, options } = await setup(4)
  const calls: string[] = []
  const tokens: string[] = []
  const first = await options('first', async ({ token, images }) => {
    const key = keys.resolve(token)
    const frame = key.cuts![0]
    calls.push(frame)
    tokens.push(token)
    if (frame === 'f3' && key.runId === 'first') throw new Error('호출 실패')
    expect(images).toHaveLength(frame === 'f1' || frame === 'f3' ? 4 : 6)
    for (const neighbor of images.slice(4)) expect(pixelAt(decodePng(await readFile(neighbor)), 1, 1)).toBe(RED)
    const base = (await new StageStore<PixelDocument>(asset, key.aiDraft!).readDraft()).document
    await callTool({ key, isLive: () => keys.isLive(token) }, 'pixel_set_cells', {
      layer: 'body', frame, baseHash: documentHash(base), reason: '시험', cells: [{ x: 1, y: 1, before: DARK, after: RED }]
    })
  })
  await expect(runMotionPolish(plan, raw, job, first)).rejects.toThrow('1/4컷')
  expect(calls.sort()).toEqual(['f1', 'f3'])
  const resume = { ...job, resume: 'first' }
  const second = await options('second', first.edit)
  await expect(runMotionPolish(plan, raw, { ...resume, reason: '다른 요청' }, second)).rejects.toThrow('기준')
  const { result, shadeSkipped } = await runMotionPolish(plan, raw, resume, second)
  expect(shadeSkipped).toEqual(Object.fromEntries(job.cuts.map(id => [id, 7])))
  expect(calls[2]).toBe('f3')
  expect(calls.slice(3).sort()).toEqual(['f2', 'f4'])
  expect(tokens.some(t => keys.isLive(t))).toBe(false)
  expect(result).not.toEqual(raw)
})

it('여러 방향에서 동시에 요청해도 8개까지만 돌리고, 멈춘 대기 컷은 시작하지 않는다', async () => {
  const { plan, raw, job, options } = await setup(8)
  plan.cuts.forEach(c => { c.key = true })
  let unblock!: () => void
  const wait = new Promise<void>(resolve => { unblock = resolve })
  let ready!: () => void
  const full = new Promise<void>(resolve => { ready = resolve })
  let count = 0
  const first = await options('se', async () => {
    if (++count === 8) ready()
    await wait
  })
  const second = await options('ne', async () => { count++ })
  const controller = new AbortController()
  const work = runMotionPolish(plan, raw, job, first)
  await full
  const other = runMotionPolish({ ...plan, direction: 'ne' }, raw, job, { ...second, signal: controller.signal, progress: () => setImmediate(() => controller.abort()) })
  await expect(other).rejects.toThrow(/abort/i)
  unblock()
  await work
  expect(count).toBe(8)
})

it('새 구성에서는 새 컷과 자세가 달라진 컷만 다시 다듬고 빠진 컷은 기록에서도 뺀다', async () => {
  const { asset, plan, job, raw } = await setup(5)
  const state = recordPolish(null, plan, job.cuts, raw, raw, 'codex')
  const body = state.shaded.layers[0]
  if (body.kind !== 'pixel') throw new Error()
  body.cels.f5 = { ...body.cels.f5, x: 2 }
  const next = structuredClone(plan)
  next.cuts = [next.cuts[4], next.cuts[0], { ...next.cuts[2], poseHash: 'changed' }, { ...next.cuts[3], id: 'new' }]
  next.raw.frames = next.cuts.map(({ id }) => ({ id, durationMs: 200 }))
  const base = next.raw.layers[0]
  if (base.kind !== 'pixel') throw new Error()
  base.cels.new = base.cels.f4
  delete base.cels.f2
  delete base.cels.f4
  const stage = new StageStore<PixelDocument>(asset, 'motion-' + randomUUID())
  const draft = structuredClone(next.raw)
  const layer = draft.layers[0]
  if (layer.kind !== 'pixel') throw new Error()
  delete layer.cels.new
  layer.cels.f5.x = 3
  await stage.createDraft(draft, 'human')
  await savePolish(stage, state)
  await syncPolishCuts(stage, state, next)
  expect((await stage.readDraft()).document.layers[0]).toMatchObject({ cels: { f5: { x: 3 }, new: { x: 0 } } })
  const updated = (await readPolish(stage))!
  expect(updated.shaded.frames).toEqual(next.raw.frames)
  expect(updated.shaded.layers[0]).toMatchObject({ cels: { f5: { x: 2 }, new: { x: 0 } } })
  expect(updated.shaded.layers[0]).not.toHaveProperty('cels.f4')
  expect(Object.keys(updated.received)).toEqual(['f5', 'f1', 'f3'])
  expect(outdatedCuts(updated)).toEqual(['f3'])
  expect(updated.tool).toBe('codex')
  await stage.undo()
  expect((await readPolish(stage))!.plan.cuts).toEqual(plan.cuts)
  expect((await stage.readDraft()).document.layers[0]).not.toHaveProperty('cels.new')
  await stage.redo()
  expect((await readPolish(stage))!.plan.cuts).toEqual(next.cuts)
})

it('키가 바뀌면 앞뒤 사이 컷을 포함하고 한 컷 손질 뒤 그 컷만 다시 잰다', async () => {
  const { asset, plan, raw, job } = await setup(6)
  const stage = new StageStore<PixelDocument>(asset, '04-touch')
  const state = recordPolish(null, plan, job.cuts, raw, raw, 'codex')
  const updated = structuredClone(plan)
  updated.cuts[0].anchors = [{ x: 1, y: 1 }]
  expect(outdatedCuts(state, updated)).toEqual(['f1', 'f2', 'f6'])
  const after = recordPolish(state, updated, ['f1'], raw, raw, 'claude')
  expect(outdatedCuts(after)).toEqual(['f2', 'f6'])
  const kept = keepCut(after, updated, 'f2')
  expect(outdatedCuts(kept)).toEqual(['f6'])
  expect(kept.shaded).toBe(after.shaded)
  expect(kept.raw).toBe(after.raw)
  expect(() => keepCut(kept, updated, 'f2')).toThrow('다시 골라')
  const before = await measurePolish(stage, plan, raw)
  expect(before.map(c => c.checks.중심)).toEqual([0, 0, 0, 0, 0, 0])
  const edited = structuredClone(raw)
  const layer = edited.layers[0]
  if (layer.kind !== 'pixel') throw new Error()
  delete layer.cels.f3
  const checks = await measurePolish(stage, plan, edited)
  expect(checks.map(c => c.checks.중심)).toEqual([0, 0, 1, 0, 0, 0])
})
