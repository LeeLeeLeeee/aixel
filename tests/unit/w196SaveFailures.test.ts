/** W196: a save that fails part way leaves things as they were, so the person can do it again. */
import { mkdir, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** A disk write a test makes fail. */
const broken = vi.hoisted(() => ({ write: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const open = async (...args: Parameters<typeof real.open>) => {
    const handle = await real.open(...args)
    if (broken.write) handle.writeFile = async () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) }
    return handle
  }
  return { ...real, open, default: { ...real, open } }
})

import { KeyRing } from '../../src/core/ai/keys'
import * as aiDraft from '../../src/core/aiDraft'
import { openAsset } from '../../src/core/asset'
import { createBodySketch } from '../../src/core/bodySketchStore'
import { previewCleanup } from '../../src/core/cleanup'
import type { EditChange } from '../../src/core/edits'
import * as fsx from '../../src/core/fsx'
import { gameExportDir, publishedDir, publishedGameDir } from '../../src/core/gameExport'
import { importPicture } from '../../src/core/importPicture'
import { doorCellId } from '../../src/core/kinds/doorExport'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter, pickCandidate } from '../../src/core/stages'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import { defaultBridge } from '../../src/main/runner/stageBridge'
import type { RunStartRequest } from '../../src/shared/runs'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const runners: Runner[] = []
afterEach(async () => {
  broken.write = false
  vi.restoreAllMocks()
  await Promise.all(runners.splice(0).map((runner) => runner.stopAll('end')))
})

async function touched() {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: 't', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  return { lib, asset, assetId, stage: new StageStore<PixelDocument>(asset, '04-touch') }
}

/** Writes of a file whose path ends with `name` fail until the mocks are restored. */
function failWrites(name: string) {
  const [json, file] = [fsx.writeJsonAtomic, fsx.writeFileAtomic]
  const stop = (path: string): void => { if (path.endsWith(name)) throw new Error('ENOSPC') }
  vi.spyOn(fsx, 'writeJsonAtomic').mockImplementation(async (path, ...rest) => { stop(path); return json(path, ...rest) })
  vi.spyOn(fsx, 'writeFileAtomic').mockImplementation(async (path, ...rest) => { stop(path); return file(path, ...rest) })
}

describe('작업본과 함께 바뀌는 파일', () => {
  const paint = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 0, y: 0, before: null, after: RED }] } as unknown as EditChange

  async function edited() {
    const { stage } = await touched()
    const files = ['drawn.json', 'motion.json'].map((name) => join(stage.dir, name))
    for (const file of files) await fsx.writeJsonAtomic(file, { v: 1 })
    const read = async () => ({ hash: documentHash((await stage.readDraft()).document), files: await Promise.all(files.map(fsx.readJson)) })
    const before = await read()
    const save = () => stage.saveEdit({ author: 'human', baseHash: before.hash, changes: [paint],
      linked: [{ name: 'drawn.json', after: { v: 2 } }, { name: 'motion.json', after: { v: 2 } }] })
    return { stage, read, before, save }
  }

  it('저장, 되돌리기, 다시 하기에서 파일 하나를 쓰지 못하면 작업본과 다른 파일도 그대로다', async () => {
    const { stage, read, before, save } = await edited()
    failWrites('motion.json')
    await expect(save()).rejects.toThrow('ENOSPC')
    expect(await read()).toEqual(before)

    vi.restoreAllMocks()
    await save()
    const after = await read()
    failWrites('motion.json')
    await expect(stage.undoEdit()).rejects.toThrow('ENOSPC')
    expect(await read()).toEqual(after)

    vi.restoreAllMocks()
    await stage.undoEdit()
    expect(await read()).toEqual(before)
    failWrites('motion.json')
    await expect(stage.redo()).rejects.toThrow('ENOSPC')
    expect(await read()).toEqual(before)

    vi.restoreAllMocks()
    await stage.redo()
    expect(await read()).toEqual(after)
  })
})

describe('실행 기록', () => {
  async function cli(body = ''): Promise<string> {
    const path = join(await tempDir(), 'cli')
    await writeFile(path, `#!/usr/bin/env node\n${body}\nconsole.log('{"type":"turn.completed"}')\n`, { mode: 0o755 })
    return path
  }
  async function runnerWith(path: string): Promise<Runner> {
    const bridge = { ...defaultBridge, prepareStageCli: async () => ({ prompt: 'x', write: true }) } as unknown as typeof defaultBridge
    const runner = createRunner({ bridge, keys: new KeyRing(), mcpUrl: async () => 'http://127.0.0.1:9/mcp', toolPaths: { codex: path }, stopGraceMs: 100 })
    runners.push(runner)
    return runner
  }
  const worker = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } as const
  async function ended() {
    const { lib, asset, assetId, stage } = await touched()
    const runner = await runnerWith(await cli())
    const target = { root: lib.root, assetId, stageId: '04-touch' }
    const request: RunStartRequest = { target, worker, task: { kind: 'redo', redo: { kind: 'reason', reason: 'x' } }, seenDraftHash: documentHash((await stage.readDraft()).document) }
    const started = await runner.start(request)
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run!
    await runner.settled(runId)
    const saved = async () => await fsx.readJson(join(asset.dir, 'runs', runId, 'run.json')) as { view: { decision: string }; aiDraft: string | null }
    return { lib, runner, runId, stage, saved }
  }

  it('버리기를 저장하지 못하면 결과가 남아 다시 버릴 수 있다', async () => {
    const { runner, runId, saved } = await ended()
    failWrites('run.json')
    expect(await runner.discard(runId)).toMatchObject({ ok: false, error: 'ENOSPC' })
    expect(runner.get(runId)?.decision).toBe('waiting')
    vi.restoreAllMocks()
    expect(await runner.discard(runId)).toMatchObject({ ok: true })
    expect((await saved()).view.decision).toBe('discarded')
  })

  it('받기를 저장하지 못하면 다시 받아도 작업본에 한 번만 들어간다', async () => {
    const { lib, asset, assetId, stage } = await touched()
    const runner = await runnerWith(await cli())
    const target = { root: lib.root, assetId, stageId: '04-touch' }
    const before = documentHash((await stage.readDraft()).document)
    const started = await runner.start({ target, worker, task: { kind: 'redo', redo: { kind: 'reason', reason: 'x' } }, seenDraftHash: before })
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run!
    const ai = aiDraft.openAiDraft(asset, '04-touch', runId)
    await ai.saveEdit({ author: `run:${runId}`, reason: '한 칸', baseHash: documentHash((await ai.readDraft()).document),
      changes: [{ type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 0, y: 0, before: null, after: RED }] } as unknown as EditChange] })
    await runner.settled(runId)
    const seen = (await runner.result(runId))!
    const accept = () => runner.accept({ runId, aiHash: seen.aiHash, draftHash: seen.draftHash, picks: [] })
    failWrites('run.json')
    expect(await accept()).toMatchObject({ ok: false, error: 'ENOSPC' })
    vi.restoreAllMocks()
    expect(await accept()).toMatchObject({ ok: true })
    expect(runner.get(runId)?.decision).toBe('accepted')
    expect((await stage.readDraft()).history.done).toHaveLength(1)
  })

  it('AI 작업본을 지우지 못하면 기록에 남겨 앱을 다시 열 때 지운다', async () => {
    const { lib, runner, runId, stage, saved } = await ended()
    vi.spyOn(aiDraft, 'removeAiDraft').mockRejectedValue(new Error('EBUSY'))
    expect(await runner.discard(runId)).toMatchObject({ ok: true })
    expect((await saved()).aiDraft).not.toBeNull()
    vi.restoreAllMocks()
    await (await runnerWith(await cli())).queue(lib.root)
    expect((await saved()).aiDraft).toBeNull()
    expect(await readdir(join(stage.dir, 'ai')).catch(() => [])).toEqual([])
  })

  it('취소한 실행의 AI 작업본도 앱을 다시 열 때 지운다', async () => {
    const { lib, asset, assetId, stage } = await touched()
    const runner = await runnerWith(await cli('setTimeout(() => {}, 60000)'))
    const target = { root: lib.root, assetId, stageId: '04-touch' }
    const started = await runner.start({ target, worker, task: { kind: 'redo', redo: { kind: 'reason', reason: 'x' } }, seenDraftHash: documentHash((await stage.readDraft()).document) })
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run!
    vi.spyOn(aiDraft, 'removeAiDraft').mockRejectedValue(new Error('EBUSY'))
    expect(await runner.cancel(runId)).toMatchObject({ ok: true })
    expect(runner.get(runId)?.state).toBe('canceled')
    vi.restoreAllMocks()
    await (await runnerWith(await cli())).queue(lib.root)
    expect(await fsx.readJson(join(asset.dir, 'runs', runId, 'run.json'))).toMatchObject({ aiDraft: null })
    expect(await readdir(join(stage.dir, 'ai')).catch(() => [])).toEqual([])
  })

  it('몸 그림 요청을 저장하지 못하면 대기열과 폴더에 남기지 않는다', async () => {
    const lib = await tempLibrary()
    const { sketchId } = await createBodySketch(lib.root, 'a', 'a')
    const runner = await runnerWith(await cli())
    failWrites('run.json')
    expect(await runner.startBodySketch({ root: lib.root, bodySketch: { sketchId } }, { kind: 'bodySketch', count: 1, request: 'a' })).toMatchObject({ ok: false, error: 'ENOSPC' })
    vi.restoreAllMocks()
    const { waiting, running } = await runner.queue(lib.root)
    expect([...waiting, ...running]).toEqual([])
    expect(await readdir(join(lib.root, 'mannequin', 'sketches', sketchId, 'runs')).catch(() => [])).toEqual([])
  })
})

it('아직 받거나 버리지 않은 실행이 가리키는 시안은 정리하지 않는다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: 'k', request: 'k', gameId: null })
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
  const picture = (color: string) => {
    const image = blankImage(16, 16)
    for (let n = 4; n < 12; n++) setPixel(image, n, n, color)
    return encodePng(image)
  }
  const [first] = await appendDesignCandidates(target, [{ bytes: picture('#aa3030') }])
  const [second] = await appendDesignCandidates(target, [{ bytes: picture('#30aa30') }])
  await pickCandidate(target, second.id)
  const now = new Date(Date.now() + 10 * 86_400_000)
  const unused = async (decision: string | null) => {
    await fsx.writeJsonAtomic(join(asset.dir, 'runs', 'r1', 'run.json'), { view: { state: 'done', decision }, request: { task: { candidateId: first.id } } })
    return (await previewCleanup(lib.root, { olderThanDays: 7, now })).preview.targets.filter(({ category }) => category === 'unused-design').length
  }
  expect(await unused('waiting')).toBe(0)
  expect(await unused(null)).toBe(0)
  expect(await unused('discarded')).toBe(1)
})

it('묶음을 옮기던 중에 꺼져도 기본 폴더와 문 묶음의 직전 판을 찾는다', async () => {
  const { lib, asset, assetId } = await touched()
  const aside = async (id: string, kind: string, name: string) => {
    const dir = gameExportDir(lib.root, id)
    await fsx.writeJsonAtomic(join(dir, 'export.json'), { libraryId: lib.info.libraryId, assetId: id, kind, exportVersion: 3 })
    await rename(dir, join(dir, '..', name))
    return join(dir, '..', name)
  }
  const other = join(gameExportDir(lib.root, assetId), '..', '.old-00000000')
  await fsx.writeJsonAtomic(join(other, 'export.json'), { libraryId: lib.info.libraryId, assetId, kind: asset.meta.kind, targetProfile: { gameId: 'B' }, exportVersion: 9 })
  const old = await aside(assetId, asset.meta.kind, '.old-abc12345')
  expect(await publishedGameDir(asset, null)).toBe(old)
  const cell = doorCellId(assetId, 'up', 'closed')
  const oldCell = await aside(cell, 'prop', `.old-${cell}-abc12345`)
  expect(await publishedDir(lib, cell, 'prop', null)).toBe(oldCell)
})

it('파일을 쓰지 못하면 임시 파일을 남기지 않는다', async () => {
  const dir = join(await tempDir(), 'files')
  await mkdir(dir)
  broken.write = true
  await expect(fsx.writeFileAtomic(join(dir, 'a.json'), '{}')).rejects.toThrow('ENOSPC')
  expect(await readdir(dir)).toEqual([])
})
