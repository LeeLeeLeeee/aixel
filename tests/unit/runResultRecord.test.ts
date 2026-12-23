import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { openAiDraft } from '../../src/core/aiDraft'
import { openAsset } from '../../src/core/asset'
import * as fsx from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { importPicture } from '../../src/core/importPicture'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { parsePixelDocument, type PixelDocument, type RigPartLayer } from '../../src/core/methods/pixel/document'
import { paintDocumentFromPng, storePaintTile } from '../../src/core/methods/paint/tiles'
import { blankImage, encodePng, paste, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { versionRef } from '../../src/core/stages/state'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import { stagesBridge } from '../../src/main/runner/service'
import { defaultBridge, type PreparedRun, type ScriptResult, type StageBridge } from '../../src/main/runner/stageBridge'
import type { PaintDocument } from '../../src/shared/paint'
import type { RunAcceptRequest, RunActResult, RunResult, RunStartRequest } from '../../src/shared/runs'
import { seedTouch } from '../fixtures/rigCharacter'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const CLI = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } as const
const REASON = { kind: 'redo', redo: { kind: 'reason', reason: '빛을 더하기' } } as const
const PAINTED = { kind: 'redo', redo: { kind: 'painted', reason: '빛을 더하기', cells: [{ x: 0, y: 0 }] } } satisfies RunStartRequest['task']
const runners: Runner[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(runners.splice(0).map((runner) => runner.stopAll('시험 끝')))
})

async function cliProgram(output?: string, name = 'candidate-1.png'): Promise<string> {
  const program = join(await tempDir(), 'run-fixture')
  const draw = output ? `require('node:fs').copyFileSync(${JSON.stringify(output)}, 'out/${name}')\n` : ''
  await writeFile(program, `#!/usr/bin/env node\n${draw}console.log('{"type":"turn.completed"}')\n`, { mode: 0o755 })
  return program
}

function runnerFor<P extends PreparedRun, S extends ScriptResult>(bridge: StageBridge<P, S>, program?: string): Runner {
  const runner = createRunner({
    bridge, keys: new KeyRing(), mcpUrl: async () => 'http://127.0.0.1:9/mcp',
    toolPaths: { codex: program }, stopGraceMs: 100
  })
  runners.push(runner)
  return runner
}

async function pixelStage(stageId = '04-touch') {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const stage = new StageStore<PixelDocument>(asset, stageId)
  const base = (await new StageStore<PixelDocument>(asset, '04-touch').readDraft()).document
  if (stageId !== '04-touch') await stage.createDraft(base, 'human')
  return { stage, base, target: { root: lib.root, assetId, stageId } }
}

async function replace<D>(stage: StageStore<D>, document: D): Promise<void> {
  const draft = await stage.readDraft()
  await stage.replaceDraft(document, 'human', draft.origin ?? { inputs: [], startedFrom: null }, draft)
}

async function run(runner: Runner, request: RunStartRequest): Promise<string> {
  const started = await runner.start(request)
  if (!started.ok) throw new Error(started.error)
  const finished = await runner.settled(started.run.runId)
  expect(finished).toMatchObject({ state: 'done', decision: 'waiting', failure: null })
  return started.run.runId
}

async function display(runner: Runner, runId: string): Promise<RunResult> {
  const result = await runner.result(runId)
  if (!result) throw new Error('결과가 없습니다')
  expect(JSON.parse(JSON.stringify(result, (key, value: unknown) => {
    if (typeof value !== 'string') return value
    if (value.startsWith('data:image/png;base64,')) return `png:${sha256(Buffer.from(value.split(',')[1], 'base64'))}`
    if (key === 'runId' || key === 'id' && /^[a-f0-9-]{36}$/.test(value)) return '<id>'
    return value
  }))).toMatchSnapshot('읽은 결과')
  return result
}

function requestOf({ runId, aiHash, draftHash }: RunResult, options: Partial<RunAcceptRequest> = {}): RunAcceptRequest {
  return { runId, aiHash, draftHash, picks: [], ...options }
}

function recordDecision(result: RunActResult) {
  const { run, ...outcome } = result
  expect({ ...outcome, state: run?.state, decision: run?.decision }).toMatchSnapshot('결정')
}

function solidPng(size: number, rgba: readonly number[]): Buffer {
  const image = blankImage(size, size)
  for (let i = 0; i < image.data.length; i += 4) image.data.set(rgba, i)
  return encodePng(image)
}

describe('방식 실행 결과', () => {
  it.each(['받기', '버리기'] as const)('%s 및 두 번째 실행기의 결정 거절', async (action) => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, name: '시험 물약', request: '빛나는 물약', gameId: null, method: 'paint',
      settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } }
    })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '02-refine' }
    const stage = new StageStore<PaintDocument>(asset, target.stageId)
    const document = await paintDocumentFromPng(solidPng(12, [20, 210, 30, 255]), asset.blobs)
    document.layers[0].id = 'body'
    const mask = blankImage(12, 12)
    mask.data.set([0, 0, 0, 255], (2 * 12 + 2) * 4)
    const png = await storePaintTile(asset.blobs, document.canvas, { x: 0, y: 0 }, mask)
    if (!png) throw new Error('마스크가 없습니다')
    document.redrawMask = { layerId: 'body', tiles: [{ x: 0, y: 0, png }] }
    await stage.createDraft(document, 'human')
    const output = join(await tempDir(), 'drawn.png')
    await writeFile(output, solidPng(32, [230, 20, 10, 255]))
    const runner = runnerFor(defaultBridge, await cliProgram(output))
    const runId = await run(runner, {
      target, worker: CLI, seenDraftHash: documentHash(document),
      task: { kind: 'method', payload: { kind: 'paint-masked', reason: '물약 다시 그리기' } }
    })
    const result = await display(runner, runId)
    const request = requestOf(result, { detail: { picks: [] } })
    const second = runnerFor(defaultBridge)
    await second.assetRuns(lib.root, target.assetId)
    expect(second.get(runId)?.decision).toBe('waiting')
    const record = join(asset.dir, 'runs', runId, 'run.json')
    const lock = join(stage.dir, '.method-run.lock')
    const write = fsx.writeFileAtomic
    const competing: Promise<RunActResult>[] = []
    const lockDuringSave: boolean[] = []
    vi.spyOn(fsx, 'writeFileAtomic').mockImplementation(async (path, data) => {
      if (path === record && competing.length === 0) {
        lockDuringSave.push(await fsx.exists(lock))
        competing.push(action === '받기' ? second.discard(runId) : second.accept(request))
      }
      return write(path, data)
    })
    recordDecision(await (action === '받기' ? runner.accept(request) : runner.discard(runId)))
    expect(lockDuringSave).toEqual([true])
    expect(await Promise.all(competing)).toMatchObject([{ ok: false, error: '이미 받아들였거나 버린 실행입니다.' }])
    expect(documentHash((await stage.readDraft()).document) === result.draftHash).toBe(action === '버리기')
  })
})

function rigLayer(x: number): RigPartLayer {
  return {
    id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {},
    skeleton: {
      body: 'custom', groundY: 3, height: 3, ik: {}, tips: {}, rest: null,
      bones: [{ id: 'root', parent: null, pivot: { x, y: 1 }, radius: 1, partId: 'root' }]
    }
  }
}

describe('앱 스크립트 결과', () => {
  it.each(['05-joints', '04-touch'])('%s 실행을 다시 열고 받기', async (stageId) => {
    const { base, stage, target } = await pixelStage(stageId)
    const at = (x: number): PixelDocument => ({
      ...base, frames: [{ id: 'f1', durationMs: 100 + x }],
      layers: stageId === '05-joints' ? [...base.layers, rigLayer(x)] : base.layers
    })
    await replace(stage, at(0))
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (req) => ({
        ...await defaultBridge.prepare({ ...req, task: { kind: 'check', question: '시험' } }),
        task: req.task, baseDocument: at(1)
      }),
      serializePreparedRun: (prepared) => prepared.baseDocument,
      restorePreparedRun: async (raw) => ({
        ...await defaultBridge.prepare({ target, task: { kind: 'check', question: '시험' }, worker: CLI, seenDraftHash: null }),
        baseDocument: parsePixelDocument(raw)
      }),
      runPixelStage: async () => ({ document: at(2) }),
      parseScriptResult: (raw) => {
        if (!raw || typeof raw !== 'object' || !('document' in raw)) throw new Error('스크립트 결과가 없습니다')
        return { document: parsePixelDocument(raw.document) }
      },
      acceptPixelStage: async (_prepared, result, _runId, guard) => {
        guard?.()
        if (result.methodScript) throw new Error('픽셀 결과가 아닙니다')
        await replace(stage, result.document)
      }
    }
    const runId = await run(runnerFor(bridge), {
      target, task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: '시험' }, seenDraftHash: null
    })
    await replace(stage, at(3))
    const reopened = runnerFor(bridge)
    await reopened.assetRuns(target.root, target.assetId)
    const result = await display(reopened, runId)
    recordDecision(await reopened.accept(requestOf(result)))
    expect(documentHash((await stage.readDraft()).document)).toBe(result.aiHash)
  })
})

async function paint(stage: StageStore<PixelDocument>, x: number, author: 'human' | `run:${string}`): Promise<void> {
  const change: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x, y: 0, before: null, after: RED }] }
  await stage.applyEdit({ author, reason: '빛 한 칸', baseHash: documentHash((await stage.readDraft()).document), changes: [change] })
}

describe('AI 작업본 결과', () => {
  it.each(['보통', '칠한 곳', '새로 시작', '밑바탕', 'AI 작업본이 바뀜', '작업본이 바뀜'])('%s', async (scene) => {
    const { stage, base, target } = await pixelStage()
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (request) => {
        const prepared = await defaultBridge.prepare(request)
        return scene === '새로 시작' ? { ...prepared, aiDraft: { from: 'document', document: base, inputs: [] } } : prepared
      },
      prepareStageCli: async () => ({ prompt: '빛을 더하기', write: true }),
      completeStageCli: async (prepared, _dir, _message, guard, _first, runId) => {
        if (!runId) throw new Error('실행이 없습니다')
        guard()
        const ai = openAiDraft(prepared.asset, target.stageId, runId)
        await paint(ai, 0, `run:${runId}`)
        if (scene === '칠한 곳') await paint(ai, 3, `run:${runId}`)
        return null
      },
      acceptFreshDocument: async (_prepared, document, _runId, guard) => {
        guard?.()
        await replace(stage, document)
      }
    }
    const runner = runnerFor(bridge, await cliProgram())
    const runId = await run(runner, { target, worker: CLI, task: scene === '칠한 곳' ? PAINTED : REASON, seenDraftHash: documentHash(base) })
    const result = await display(runner, runId)
    if (scene === 'AI 작업본이 바뀜') await paint(openAiDraft(stage.asset, target.stageId, runId), 3, `run:${runId}`)
    if (scene === '작업본이 바뀜') await paint(stage, 3, 'human')
    const draftBefore = documentHash((await stage.readDraft()).document)
    const outcome = await runner.accept(requestOf(result, scene === '밑바탕' ? { destination: 'underlay' } : {}))
    recordDecision(outcome)
    const { document } = await stage.readDraft()
    if (!outcome.ok) expect(documentHash(document)).toBe(draftBefore)
    else if (scene === '밑바탕') {
      expect(document.layers.find((layer) => layer.kind === 'reference')).toMatchObject({ source: 'user', frameId: 'f1' })
      expect(document.layers.filter((layer) => layer.kind !== 'reference')).toEqual(base.layers)
    } else expect(documentHash(document)).toBe(result.aiHash)
  })

  it.each(['범위 밖 부위', '다른 레이어', '기준 자세 그림'])('%s 변경 거절', async (scene) => {
    const { stage, base, target } = await pixelStage('06-parts')
    const dot = await stage.asset.blobs.put(solidPng(1, [192, 96, 46, 255]), 'png')
    const arm = { id: 'arm', name: '팔', parent: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } }
    const rig: RigPartLayer = {
      id: 'rig', name: '부위', kind: 'rig-part', visible: true,
      parts: [{ ...arm, id: 'torso', name: '몸통' }, arm],
      shapes: [{ id: 'arm-shape', partId: 'arm', name: '팔 모양', image: dot }],
      frames: { f1: [{ partId: 'arm', shapeId: 'arm-shape', x: 0, y: 1, z: 0, swap: {} }] }
    }
    const start = { ...base, layers: [...base.layers, rig] }
    await replace(stage, start)
    const ai = structuredClone(start)
    const changedRig = ai.layers[1]
    if (changedRig.kind !== 'rig-part') throw new Error('부위 레이어가 없습니다')
    if (scene === '범위 밖 부위') changedRig.parts[0].name = '바뀐 몸통'
    if (scene === '다른 레이어') ai.layers[0].name = '바뀐 그림'
    if (scene === '기준 자세 그림') changedRig.frames.f1[0].x++
    const runner = runnerFor({
      ...defaultBridge,
      prepareStageCli: async () => ({ prompt: '부위 다시 그리기', write: true }),
      completeStageCli: async () => ai
    }, await cliProgram())
    const runId = await run(runner, {
      target, worker: CLI, task: { kind: 'stage', rig: { job: 'fix-look', parts: ['arm'] } }, seenDraftHash: documentHash(start)
    })
    const result = await display(runner, runId)
    recordDecision(await runner.accept(requestOf(result)))
    expect(documentHash((await stage.readDraft()).document)).toBe(result.draftHash)
  })
})

describe('부위 작업 결과 (M29)', () => {
  it('검토 없이 한 부위를 다시 그려 달라고 보내고 가려진 칸의 결과만 받는다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '시험', request: '두발', gameId: null, partRig: 'biped' })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '06-parts' }
    const stage = new StageStore<PixelDocument>(asset, target.stageId)
    await seedTouch(asset, blankImage(6, 6), [RED, DARK])
    const touch = (await new StageStore<PixelDocument>(asset, '04-touch').latestVersion())!
    const joints = new StageStore<PixelDocument>(asset, '05-joints')
    await joints.createDraft(touch.document, 'human', { inputs: [versionRef(asset, touch)], startedFrom: null })
    const jointsVersion = await joints.commitVersion('human')
    const picture = blankImage(2, 2)
    for (const [x, y] of [[0, 0], [0, 1], [1, 0], [1, 1]]) setPixel(picture, x, y, RED)
    const foreground = blankImage(1, 1)
    setPixel(foreground, 0, 0, DARK)
    const blobs = stage.asset.blobs
    const part = (id: string, name: string) => ({ id, name, parent: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } })
    const rig: RigPartLayer = {
      id: 'rig', name: '부위', kind: 'rig-part', visible: true, parts: [part('arm', '팔'), part('torso', '몸통')],
      shapes: [
        { id: 'arm.base', partId: 'arm', name: '팔 모양', image: await blobs.put(encodePng(picture), 'png') },
        { id: 'torso.base', partId: 'torso', name: '몸통 모양', image: await blobs.put(encodePng(foreground), 'png') }
      ],
      frames: { f1: [
        { partId: 'arm', shapeId: 'arm.base', x: 1, y: 1, z: 0, swap: {} },
        { partId: 'torso', shapeId: 'torso.base', x: 1, y: 1, z: 0, swap: {} }
      ] }
    }
    const document = { ...touch.document, layers: [rig] }
    await stage.createDraft(document, 'human', { inputs: [versionRef(asset, jointsVersion)], startedFrom: null })
    setPixel(picture, 0, 0, DARK)
    setPixel(picture, 0, 1, DARK)
    const output = join(await tempDir(), 'drawn.png')
    const canvas = blankImage(6, 6)
    paste(canvas, picture, 1, 1)
    await writeFile(output, encodePng(canvas))
    const runner = runnerFor(stagesBridge(async () => ({}), () => {}), await cliProgram(output, 'cut-1.png'))
    const request: RunStartRequest = { target, worker: CLI, task: { kind: 'stage', rig: { job: 'redraw-part', parts: ['arm'] } },
      seenDraftHash: documentHash(document) }
    const invalid = await runner.start({ ...request, task: { kind: 'stage', rig: { job: 'redraw-part', parts: ['arm', 'torso'] } } })
    expect(invalid).toMatchObject({ ok: false, error: '기준 자세에서 다시 그릴 부위 하나를 골라 주세요' })
    const runId = await run(runner, request)
    const result = await runner.result(runId)
    if (!result) throw new Error('한 부위 결과가 없습니다')
    expect(result.beforePreview).toBe(result.afterPreview)
    expect(result.partPictures?.pictures[0].cells).toEqual([{ x: 1, y: 1 }])
    expect(result.aiCells).toEqual([{ layerId: 'rig', frameId: 'f1', x: 1, y: 1, base: RED, ai: DARK }])
    expect(await runner.accept(requestOf(result))).toMatchObject({ ok: true, run: { decision: 'accepted' } })
    expect(documentHash((await stage.readDraft()).document)).toBe(result.aiHash)
  })

  it('가려진 칸만 바뀐 부위 결과도 받기 전에 그 부위만 따로 그려 바뀐 칸을 보인다', async () => {
    const { stage, base, target } = await pixelStage('06-parts')
    const red = await stage.asset.blobs.put(solidPng(2, [192, 96, 46, 255]), 'png')
    const dark = await stage.asset.blobs.put(solidPng(1, [20, 18, 26, 255]), 'png')
    const part = (id: string, name: string) => ({ id, name, parent: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } })
    // 팔이 먼저(뒤), 몸통이 그 위: 팔의 (0, 0) 칸은 합친 그림에서 몸통에 가려진다.
    const rig: RigPartLayer = {
      id: 'rig', name: '부위', kind: 'rig-part', visible: true,
      parts: [part('arm', '팔'), part('torso', '몸통')],
      shapes: [{ id: 'arm.base', partId: 'arm', name: 'base', image: red }, { id: 'torso.base', partId: 'torso', name: 'base', image: dark }],
      frames: { f1: [
        { partId: 'arm', shapeId: 'arm.base', x: 0, y: 0, z: 0, swap: {} },
        { partId: 'torso', shapeId: 'torso.base', x: 0, y: 0, z: 0, swap: {} }
      ] }
    }
    const start = { ...base, frames: [{ id: 'f1', durationMs: 100 }], layers: [rig] }
    await replace(stage, start)
    const drawn = blankImage(2, 2)
    for (let i = 0; i < drawn.data.length; i += 4) drawn.data.set([192, 96, 46, 255], i)
    drawn.data.set([20, 18, 26, 255], 0)
    const ai = structuredClone(start)
    const aiRig = ai.layers[0]
    if (aiRig.kind !== 'rig-part') throw new Error('부위 레이어가 없습니다')
    aiRig.shapes[0].image = await stage.asset.blobs.put(encodePng(drawn), 'png')
    const runner = runnerFor({
      ...defaultBridge,
      prepareStageCli: async () => ({ prompt: '가려진 곳 그리기', write: true }),
      completeStageCli: async () => ai
    }, await cliProgram())
    const runId = await run(runner, {
      target, worker: CLI, task: { kind: 'stage', rig: { job: 'fix-look', parts: ['arm'] } }, seenDraftHash: documentHash(start)
    })
    const result = await runner.result(runId)
    // 합친 그림은 그대로라 예전 비교에는 바뀐 칸이 없다.
    expect(result?.aiCells).toEqual([])
    expect(result?.partPictures).toMatchObject({ parts: ['arm'], pictures: [{ part: 'arm', cells: [{ x: 0, y: 0 }] }] })
    expect(result?.partPictures?.pictures[0].before).toMatch(/^data:image\/png;base64,/)
    expect(result?.partPictures?.pictures[0].after).not.toBe(result?.partPictures?.pictures[0].before)
  })

  it('여러 부위를 골라도 서로 가린 칸의 변경을 부위마다 따로 보인다 (M29 리뷰 1)', async () => {
    const { stage, base, target } = await pixelStage('06-parts')
    const red = await stage.asset.blobs.put(solidPng(2, [192, 96, 46, 255]), 'png')
    const dark = await stage.asset.blobs.put(solidPng(1, [20, 18, 26, 255]), 'png')
    const part = (id: string, name: string) => ({ id, name, parent: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } })
    // 팔이 먼저(뒤), 몸통이 그 위: 팔의 (0, 0) 칸은 합친 그림에서 몸통에 가려진다.
    const rig: RigPartLayer = {
      id: 'rig', name: '부위', kind: 'rig-part', visible: true,
      parts: [part('arm', '팔'), part('torso', '몸통')],
      shapes: [{ id: 'arm.base', partId: 'arm', name: 'base', image: red }, { id: 'torso.base', partId: 'torso', name: 'base', image: dark }],
      frames: { f1: [
        { partId: 'arm', shapeId: 'arm.base', x: 0, y: 0, z: 0, swap: {} },
        { partId: 'torso', shapeId: 'torso.base', x: 0, y: 0, z: 0, swap: {} }
      ] }
    }
    const start = { ...base, frames: [{ id: 'f1', durationMs: 100 }], layers: [rig] }
    await replace(stage, start)
    const drawn = blankImage(2, 2)
    for (let i = 0; i < drawn.data.length; i += 4) drawn.data.set([192, 96, 46, 255], i)
    drawn.data.set([20, 18, 26, 255], 0)
    const ai = structuredClone(start)
    const aiRig = ai.layers[0]
    if (aiRig.kind !== 'rig-part') throw new Error('부위 레이어가 없습니다')
    aiRig.shapes[0].image = await stage.asset.blobs.put(encodePng(drawn), 'png')
    const runner = runnerFor({
      ...defaultBridge,
      prepareStageCli: async () => ({ prompt: '가려진 곳 그리기', write: true }),
      completeStageCli: async () => ai
    }, await cliProgram())
    const runId = await run(runner, {
      target, worker: CLI, task: { kind: 'stage', rig: { job: 'draw-hidden', parts: ['arm', 'torso'] } }, seenDraftHash: documentHash(start)
    })
    const result = await runner.result(runId)
    // 합친 그림은 그대로라 예전 비교에는 바뀐 칸이 없다.
    expect(result?.aiCells).toEqual([])
    expect(result?.partPictures).toMatchObject({ parts: ['arm', 'torso'], pictures: [
      { part: 'arm', cells: [{ x: 0, y: 0 }] }, { part: 'torso', cells: [] }
    ] })
  })
})

describe('결정 기록 저장 순서', () => {
  it.each([
    { at: '첫 결정 저장', writes: 1 },
    { at: 'AI 작업본을 지운 뒤 저장', writes: 2 }
  ])('$at 직전 중단에서 다시 열기', async ({ writes }) => {
    const { stage, base, target } = await pixelStage()
    const runner = runnerFor(defaultBridge, await cliProgram())
    const runId = await run(runner, { target, worker: CLI, task: REASON, seenDraftHash: documentHash(base) })
    const runFile = join(stage.asset.dir, 'runs', runId, 'run.json')
    const aiDraft = openAiDraft(stage.asset, target.stageId, runId)
    const beforeRenames: { record: unknown; aiDraftExists: boolean }[] = []
    const write = fsx.writeFileAtomic
    const stopped = vi.spyOn(fsx, 'writeFileAtomic').mockImplementation((path, value, hooks) => {
      if (path !== runFile) return write(path, value, hooks)
      return write(path, value, {
        async beforeRename(finalPath) {
          await hooks?.beforeRename?.(finalPath)
          beforeRenames.push({ record: await fsx.readJson(runFile), aiDraftExists: await aiDraft.hasDraft() })
          if (beforeRenames.length === writes) throw new Error('결정 기록 저장 중단')
        }
      })
    })
    expect(await runner.discard(runId)).toMatchObject({ ok: false, error: '결정 기록 저장 중단' })
    stopped.mockRestore()

    const checkpoints = [
      { record: { view: { decision: 'waiting' }, aiDraft: aiDraft.stageId }, aiDraftExists: true },
      { record: { view: { decision: 'discarded' }, aiDraft: aiDraft.stageId }, aiDraftExists: false }
    ]
    expect(beforeRenames).toMatchObject(checkpoints.slice(0, writes))
    const last = checkpoints[writes - 1]
    expect(await fsx.readJson(runFile)).toMatchObject(last.record)
    expect(await aiDraft.hasDraft()).toBe(last.aiDraftExists)

    const reopened = runnerFor(defaultBridge)
    await reopened.assetRuns(target.root, target.assetId)
    expect(reopened.get(runId)?.decision).toBe(last.record.view.decision)
    expect(await aiDraft.hasDraft()).toBe(last.aiDraftExists)
    expect(await fsx.readJson(runFile)).toMatchObject({ aiDraft: last.aiDraftExists ? aiDraft.stageId : null })
  })
})

it.each(['즉시', '종료 시 재시도'])('종료 기록 저장이 실패하면 완료와 다음 실행을 보류하고 미결 작업본을 복구한다 (복구 기록 저장 %s)', async (backup) => {
  const { stage, base, target } = await pixelStage()
  const next = await pixelStage()
  const notifications: string[] = []
  const runner = createRunner({
    bridge: { ...defaultBridge, prepareStageCli: async () => ({ prompt: '빛을 더하기', write: true }) },
    keys: new KeyRing(), mcpUrl: async () => 'http://127.0.0.1:9/mcp', limit: 1,
    toolPaths: { codex: await cliProgram() }, onChanged: view => notifications.push(view.state)
  })
  runners.push(runner)
  const writeJson = fsx.writeJsonAtomic
  const backupFault = vi.spyOn(fsx, 'writeJsonAtomic').mockImplementation(async (path, data, hooks) => {
    if (backup === '종료 시 재시도' && path.endsWith('/ending.json')) throw new Error('복구 기록 쓰기 실패')
    return writeJson(path, data, hooks)
  })
  let saving = false
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const write = fsx.writeFileAtomic
  const fault = vi.spyOn(fsx, 'writeFileAtomic').mockImplementation(async (path, data, hooks) => {
    if (path.startsWith(stage.asset.dir + '/') && path.endsWith('/run.json') && JSON.parse(data.toString()).view.state === 'done') {
      saving = true
      await wait
      throw new Error('종료 기록 쓰기 실패')
    }
    return write(path, data, hooks)
  })
  const first = await runner.start({ target, worker: CLI, task: REASON, seenDraftHash: documentHash(base) })
  if (!first.ok) throw new Error(first.error)
  const { runId } = first.run
  const settled = vi.fn()
  void runner.settled(runId).then(settled)
  await vi.waitFor(() => expect(saving).toBe(true), { timeout: 5000 })
  const second = await runner.start({ target: next.target, worker: CLI, task: REASON, seenDraftHash: documentHash(next.base) })
  release()
  if (!second.ok) throw new Error(second.error)
  await vi.waitFor(() => expect(runner.get(runId)?.progress.lastLine).toContain('종료 기록을 저장하지 못했습니다'))
  expect(notifications).not.toContain('done')
  expect(settled).not.toHaveBeenCalled()
  expect(runner.get(runId)?.state).toBe('running')
  expect(runner.get(second.run.runId)?.state).toBe('queued')
  const file = join(stage.asset.dir, 'runs', runId, 'run.json')
  expect(await fsx.readJson(file)).toMatchObject({ view: { state: 'running' } })
  expect(await fsx.exists(join(stage.asset.dir, 'runs', runId, 'ending.json'))).toBe(backup === '즉시')
  backupFault.mockRestore()
  await runner.stopAll('앱 종료')
  const reopened = runnerFor(defaultBridge)
  await expect(reopened.assetRuns(target.root, target.assetId)).rejects.toThrow('종료 기록 쓰기 실패')
  expect(reopened.get(runId)?.state).toBe('running')
  expect(await openAiDraft(stage.asset, target.stageId, runId).hasDraft()).toBe(true)
  fault.mockRestore()
  await reopened.assetRuns(target.root, target.assetId)
  expect(reopened.get(runId)).toMatchObject({ state: 'done', decision: 'waiting' })
  expect(await fsx.readJson(file)).toMatchObject({ view: { state: 'done', decision: 'waiting' } })
  expect(await openAiDraft(stage.asset, target.stageId, runId).hasDraft()).toBe(true)
  expect(await reopened.result(runId)).not.toBeNull()
  expect((await reopened.discard(runId)).ok).toBe(true)
})
