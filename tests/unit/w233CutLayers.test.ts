import { cp, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, decodePng, encodePng, paste, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, type StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import type { AssetHandle } from '../../src/core/asset'
import { cutLayersAction, keepCutLayers, partShift, touchedMost, type KeptLayer } from '../../src/core/stages/cutLayers'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun } from '../../src/core/stages/motionRuns'
import type { CutLayersJob } from '../../src/shared/cutLayers'
import type { StageTarget } from '../../src/shared/stages'
import { oldPlan, planCuts } from '../fixtures/oldPlan'
import { seedTouch } from '../fixtures/rigCharacter'
import { requirePrereqs } from '../testPrereqs'
import { tempDir, tempLibrary } from './helpers'

requirePrereqs('python')

const SKIN = '#f2c199', HAIR = '#4a342f', BODY = '#282b4e', CLOTH = '#85838d', GREEN = '#30a040'
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath: process.env.AIXEL_TEST_PYTHON! }

function rows(top: number, left: number, lines: string[], colors: Record<string, string>): Rgba {
  const image = blankImage(24, 24)
  lines.forEach((line, y) => [...line].forEach((letter, x) => { if (colors[letter]) setPixel(image, left + x, top + y, colors[letter]) }))
  return image
}
const HEAD = ['hhhhh', 'hhhss', 'hhses', '.sss.'], TURNED_HEAD = ['.hhh.', 'hhhhh', 'shhhs', 'sesss']
const COLORS = { h: HAIR, s: SKIN, e: BODY, c: CLOTH, b: BODY, g: GREEN }

/** Body, head and scarf, back to front, with the head `dy` lower. */
const figure = (dy: number, head = HEAD): KeptLayer[] => [
  { id: 'torso', name: '몸통', image: rows(12, 9, Array(8).fill('bbbbb'), COLORS) },
  { id: 'head', name: '머리', image: rows(8 + dy, 9, head, COLORS) },
  { id: 'scarf', name: '두건', image: rows(7 + dy, 9, ['ccccc', 'cc'], COLORS) }
]
function join_(layers: KeptLayer[]): Rgba {
  const image = blankImage(24, 24)
  for (const layer of layers) paste(image, layer.image, 0, 0)
  return image
}
const HAT = ['..ggg..', '.ggggg.', 'ggggggg']

describe('W233 기준 부위의 위치 차이', () => {
  it('보이는 칸으로 옮긴 만큼을 찾고, 가려진 칸을 다르게 그린 것은 세지 않는다', () => {
    const from = figure(0), to = figure(2)
    // Under the scarf the other drawing guessed other hair.
    setPixel(to[1].image, 9, 10, SKIN)
    expect(partShift(from, from[1], to, to[1])).toEqual({ x: 0, y: 2, miss: 0 })
  })
  it('머리가 돌면 많이 다르다고 말한다', () => {
    const from = figure(0), to = figure(1, TURNED_HEAD)
    expect(partShift(from, from[1], to, to[1]).miss).toBeGreaterThan(0.15)
  })
  it('두건이 가장 많이 닿은 부위는 머리다', () => {
    const layers = figure(0)
    expect(touchedMost(layers, layers[2])?.id).toBe('head')
  })
})

describe('W233 동작에서 부위 바꾸기', () => {
  let asset: AssetHandle, stage: StageStore<PixelDocument>, target: StageTarget
  const cuts = planCuts(3)
  const action = (what: Parameters<typeof cutLayersAction>[1]) => cutLayersAction(target, what, options.resourceRoot)
  const view = async () => (await action({ type: 'read' })).view!
  const pictures = async () => {
    const { document } = await stage.readDraft()
    return Promise.all(document.frames.map(({ id }) => renderFrame(document, { blobs: asset.blobs }, id, BODY_KINDS)))
  }
  /** Runs the AI's part with `answer` as what it left in its folder. */
  const run = async (job: CutLayersJob, answer: (folder: string) => Promise<void>) => {
    const { document } = await stage.readDraft()
    const prepared = await prepareMotionRun({ target, task: { kind: 'stage', cutLayers: job }, worker: { type: 'cli', choice: { tool: 'claude', account: null, model: null, effort: null } }, seenDraftHash: documentHash(document) }, options)
    const folder = await tempDir()
    const cli = await prepareMotionCli(prepared, folder)
    await mkdir(join(folder, 'out'), { recursive: true })
    await answer(folder)
    return { prepared, folder, prompt: cli!.prompt, done: () => completeMotionCli(prepared, folder, '', () => undefined, undefined, 'run-1') }
  }
  const hatOn = (n: number, top: number) => (folder: string) => writeFile(join(folder, `out/new-${n}.png`), encodePng(rows(top, 8, HAT, COLORS)))

  beforeEach(async () => {
    registerBuiltinMethods()
    const lib = await tempLibrary()
    ;({ asset } = await createCharacter(lib.root, { name: '톨', request: '정비공', gameId: null }))
    await seedTouch(asset, join_(figure(0)))
    const made = await oldPlan(lib, asset.meta.assetId, { name: '걷기', cuts, loop: true })
    stage = made.stage
    target = { root: lib.root, assetId: asset.meta.assetId, stageId: made.stageId }
    // Three cuts: the head as it stands, two lower, and turned.
    const draft = await stage.readDraft()
    const layer = draft.document.layers[0]
    if (layer.kind !== 'pixel') throw new Error('그림 레이어가 아닙니다')
    const poses = [figure(0), figure(2), figure(1, TURNED_HEAD)]
    const cels = Object.fromEntries(await Promise.all(poses.map(async (pose, i) => [cuts[i].cutId, { image: await asset.blobs.put(encodePng(join_(pose)), 'png'), x: 0, y: 0, z: 0 }])))
    await stage.replaceDraft({ ...draft.document, layers: [{ ...layer, cels }] }, 'human', draft.origin!, draft)
    for (const pose of poses) await keepCutLayers(asset, stage, pose)
  })

  it('합친 그림이 지금 컷과 같을 때만 보관한 레이어를 쓴다', async () => {
    expect((await view()).cuts.map(({ layers }) => layers?.length)).toEqual([3, 3, 3])
    const draft = await stage.readDraft()
    const next = structuredClone(draft.document)
    const layer = next.layers[0]
    if (layer.kind !== 'pixel') throw new Error('그림 레이어가 아닙니다')
    const painted = decodePng(await asset.blobs.get(layer.cels[cuts[1].cutId].image))
    setPixel(painted, 0, 0, GREEN)
    layer.cels[cuts[1].cutId].image = await asset.blobs.put(encodePng(painted), 'png')
    await stage.replaceDraft(next, 'human', draft.origin!, draft)
    expect((await view()).cuts.map(({ layers }) => layers?.length)).toEqual([3, undefined, 3])
  })

  it('W240: 다른 동작에서 붙인 컷은 그 동작에 보관한 레이어를 쓰고, 크기가 다르면 쓰지 않는다', async () => {
    const other = join(stage.dir, '..', 'motion-other')
    await mkdir(other)
    await rename(join(stage.dir, 'cut-layers'), join(other, 'cut-layers'))
    expect((await view()).cuts[0].layers?.map(({ id }) => id)).toEqual(['torso', 'head', 'scarf'])
    const draft = await stage.readDraft()
    await stage.applyEdit({ author: 'human', baseHash: documentHash(draft.document), reason: '넓히기', changes: [{ type: 'value', path: ['width'], before: 24, after: 26 }] })
    expect((await view()).cuts[0].layers).toBeNull()
  })

  it('이 컷만 그린 모자를 다른 컷의 머리 위치로 옮기고, 머리가 돈 컷은 남긴다. 되돌리면 옛 레이어가 다시 맞는다', async () => {
    const one = await run({ job: 'redraw', cutIds: [cuts[0].cutId], layerId: 'scarf', request: '초록 모자' }, hatOn(1, 5))
    expect(one.prompt).toContain('초록 모자')
    expect(one.prompt).not.toContain('sample.png')
    await acceptMotion(one.prepared, (await one.done())!, 'run-1')
    const { draftHash, samples } = await view()
    expect(samples.scarf.map(({ label, sure }) => [label, sure])).toEqual([['1컷', true]])
    const move = { type: 'move', layerId: 'scarf', sample: { from: 'cut', cutId: cuts[0].cutId }, draftHash } as const
    expect((await action(move)).move).toMatchObject({ anchorId: 'head', cuts: [{ why: 'sample' }, { why: null }, { why: 'turned' }] })
    const before = await pictures()
    await action({ ...move, apply: true })
    const after = await pictures()
    expect(after.map((image, i) => Buffer.from(image.data).equals(Buffer.from(before[i].data)))).toEqual([true, false, true])
    expect(Buffer.from(after[1].data)).toEqual(Buffer.from(join_([...figure(2).slice(0, 2), { id: 'scarf', name: '두건', image: rows(7, 8, HAT, COLORS) }]).data))
    await stage.undo()
    expect((await view()).cuts.every(({ layers }) => layers)).toBe(true)
  })

  it('이미 바꾼 컷이 있으면 다음 컷에 견본으로 보내고, 다른 물건이라고 하면 보내지 않는다', async () => {
    const first = await run({ job: 'redraw', cutIds: [cuts[0].cutId], layerId: 'scarf', request: '초록 모자' }, hatOn(1, 5))
    await acceptMotion(first.prepared, (await first.done())!, 'run-1')
    const job: CutLayersJob = { job: 'redraw', cutIds: [cuts[2].cutId], layerId: 'scarf', request: '' }
    const second = await run(job, hatOn(3, 6))
    expect(second.prompt).toContain('sample.png')
    expect(decodePng(await readFile(join(second.folder, 'sample.png')))).toEqual(rows(5, 8, HAT, COLORS))
    await expect(run({ ...job, sample: null }, hatOn(3, 6))).rejects.toThrow('무엇으로 바꿀지')
    expect((await run({ ...job, sample: null, request: '빨간 띠' }, hatOn(3, 6))).prompt).not.toContain('sample.png')
  })

  it('AI가 다른 레이어를 고쳤거나 그림이 잘못되면 받지 않는다', async () => {
    const job: CutLayersJob = { job: 'redraw', cutIds: [cuts[0].cutId], layerId: 'scarf', request: '초록 모자' }
    const touched = await run(job, async (folder) => {
      await hatOn(1, 5)(folder)
      await cp(join(folder, 'layers/1-01-torso.png'), join(folder, 'layers/1-02-head.png'))
    })
    await expect(touched.done()).rejects.toThrow('고치면 안 되는 「머리」')
    await expect((await run(job, async () => undefined)).done()).rejects.toThrow('out/new-1.png가 없음')
  })

  it('레이어가 없는 컷을 나누면 그림은 그대로이고 레이어만 생긴다', async () => {
    const draft = await stage.readDraft()
    const lone = join_(figure(3)), next = structuredClone(draft.document)
    const layer = next.layers[0]
    if (layer.kind !== 'pixel') throw new Error('그림 레이어가 아닙니다')
    layer.cels[cuts[1].cutId].image = await asset.blobs.put(encodePng(lone), 'png')
    await stage.replaceDraft(next, 'human', draft.origin!, draft)
    expect((await view()).cuts[1].layers).toBeNull()
    const split = await run({ job: 'split', cutId: cuts[1].cutId }, async (folder) => {
      for (const { id, image } of figure(3)) await writeFile(join(folder, `out/${id}.png`), encodePng(image))
      await writeFile(join(folder, 'out/layers.json'), JSON.stringify(figure(3).map(({ id, name }) => ({ id, name }))))
    })
    expect(split.prompt).toContain('- scarf: 두건')
    expect(await split.done()).toBeNull()
    expect((await view()).cuts[1].layers?.map(({ name }) => name)).toEqual(['몸통', '머리', '두건'])
    expect(documentHash((await stage.readDraft()).document)).toBe(documentHash(next))
  })
})
