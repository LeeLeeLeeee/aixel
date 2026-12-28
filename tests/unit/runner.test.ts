import { spawn } from 'node:child_process'
import { access, chmod, copyFile, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CheckSupersededError } from '../../src/core/draftErrors'
import type { AnyRunView, RunStartRequest, RunView } from '../../src/shared/runs'
import { compareRun, createAiDraft, openAiDraft, outsidePainted, readAiBase, takeRun } from '../../src/core/aiDraft'
import { KeyRing } from '../../src/core/ai/keys'
import { startAiHttpServer, type AiHttpServer } from '../../src/core/ai/mcp'
import { callTool, toolsFor } from '../../src/core/ai/tools'
import { openAsset } from '../../src/core/asset'
import * as fsx from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import { stageClaims } from '../../src/core/runClaims'
import { createCharacter } from '../../src/core/stages/character'
import { switchRigConfiguration } from '../../src/core/stages/rigConfigurations'
import { libraryPaths, type Library } from '../../src/core/library'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { parsePixelDocument, type PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, pickCandidate } from '../../src/core/stages'
import { readCandidates } from '../../src/core/stages/state'
import { runMotionPolish } from '../../src/core/stages/motionPolish'
import { createKindAsset } from '../../src/core/stages/kinds'
import { codexArgs, type LaunchSpec } from '../../src/main/runner/launch'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import { stagesBridge } from '../../src/main/runner/service'
import { defaultBridge, paintedArea, type PreparedRun, type ScriptResult, type StageBridge } from '../../src/main/runner/stageBridge'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const BLUE = '#2a5a7a'
const FAKE = resolve(__dirname, '../fixtures/fake-cli.mjs')

interface Setup {
  lib: Library
  assetId: string
  stage: StageStore<PixelDocument>
}

async function setup(): Promise<Setup> {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED, BLUE] })
  return { lib, assetId, stage: new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch') }
}

const hashOf = async (stage: StageStore<PixelDocument>): Promise<string> => documentHash((await stage.readDraft()).document)

async function cell(stage: StageStore<PixelDocument>, x: number, y: number): Promise<string | null> {
  const layer = (await stage.readDraft()).document.layers[0]
  if (layer.kind !== 'pixel') throw new Error('no pixel layer')
  const cel = layer.cels.f1
  return pixelAt(decodePng(await stage.asset.blobs.get(cel.image)), x - cel.x, y - cel.y)
}

async function paint(stage: StageStore<PixelDocument>, x: number, y: number, before: string | null, after: string | null, author: 'human' | `run:${string}` = 'human'): Promise<void> {
  const change: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x, y, before, after }] }
  await stage.applyEdit({ author, reason: '시험', baseHash: await hashOf(stage), changes: [change] })
}

describe('AI draft: copy, compare, take in (plan 4-6)', () => {
  it('splits AI cells, the person cells and overlaps, and takes only what was picked', async () => {
    const s = await setup()
    const base = (await s.stage.readDraft()).document
    await createAiDraft(s.stage.asset, '04-touch', 'r1', base)
    const ai = openAiDraft(s.stage.asset, '04-touch', 'r1')
    await paint(ai, 0, 0, null, RED, 'run:r1') // AI only
    await paint(ai, 5, 3, null, RED, 'run:r1') // overlap
    await paint(ai, 0, 3, null, BLUE, 'run:r1') // both the same colour: no overlap
    await paint(s.stage, 5, 3, null, BLUE) // person, same cell
    await paint(s.stage, 3, 0, null, DARK) // person only
    await paint(s.stage, 0, 3, null, BLUE)
    const ctx = { blobs: s.stage.asset.blobs }
    const aiDoc = (await ai.readDraft()).document
    const mine = (await s.stage.readDraft()).document
    const cmp = await compareRun(await readAiBase(s.stage.asset, '04-touch', 'r1'), aiDoc, mine, ctx)
    expect(cmp.aiCells.map((c) => [c.x, c.y, c.ai])).toEqual([[0, 0, RED]])
    expect(cmp.mineCount).toBe(1)
    expect(cmp.overlaps).toEqual([{ layerId: 'body', frameId: 'f1', x: 5, y: 3, base: null, ai: RED, mine: BLUE, layers: [{ layerId: 'body', base: null, ai: RED, mine: BLUE }] }])
    expect(outsidePainted(cmp.aiCells, [{ x: 0, y: 0 }])).toEqual([])
    expect(outsidePainted(cmp.aiCells, [{ x: 1, y: 0 }])).toEqual([{ x: 0, y: 0 }])

    const draftHash = documentHash(mine)
    const input = { stage: s.stage, base, ai: aiDoc, ctx, runId: 'r1', draftHash, reason: '받아들임' }
    await expect(takeRun({ ...input, picks: [] })).rejects.toThrow('겹친 칸 1개를 아직 고르지 않았습니다')
    const taken = await takeRun({ ...input, picks: [{ layerId: 'body', frameId: 'f1', x: 5, y: 3, keep: 'mine' }] })
    expect(taken.taken).toBe(1)
    expect(taken.bundle?.author).toBe('run:r1')
    expect(await cell(s.stage, 0, 0)).toBe(RED)
    expect(await cell(s.stage, 5, 3)).toBe(BLUE)
    expect(await cell(s.stage, 3, 0)).toBe(DARK)
    // The same result looked at before that change is refused now.
    await expect(takeRun({ ...input, picks: [{ layerId: 'body', frameId: 'f1', x: 5, y: 3, keep: 'ai' }] })).rejects.toThrow('결과를 본 뒤 작업본이 바뀌었습니다')
  })

  it('binds a key to the AI draft: tools edit the copy, never the stage draft', async () => {
    const s = await setup()
    const before = await hashOf(s.stage)
    const baseHash = await createAiDraft(s.stage.asset, '04-touch', 'r2', (await s.stage.readDraft()).document)
    const keys = new KeyRing()
    const key = keys.issue({ runId: 'r2', libraryRoot: s.lib.root, assets: [s.assetId], stageId: '04-touch', permission: 'edit', aiDraft: openAiDraft(s.stage.asset, '04-touch', 'r2').stageId })
    const out = await callTool({ key, isLive: () => keys.isLive(key.token) }, 'pixel_set_cells', { layer: 'body', baseHash, reason: 'AI', cells: [{ x: 0, y: 0, before: null, after: RED }] })
    expect(out.text).toContain('고쳤습니다')
    expect(await hashOf(s.stage)).toBe(before)
    expect(await cell(openAiDraft(s.stage.asset, '04-touch', 'r2'), 0, 0)).toBe(RED)
    const read = await callTool({ key, isLive: () => true }, 'pixel_read', { layer: 'body' })
    expect(read.text).toContain('이 실행의 AI 작업본(사본)')
  })

  it('allows editor selection edits only within the requested cut, layer and cells', async () => {
    const s = await setup()
    const original = (await s.stage.readDraft()).document
    const doc: PixelDocument = {
      ...original,
      frames: [...original.frames, { id: 'f2', durationMs: 100 }],
      layers: [...original.layers, { id: 'detail', name: '장식', kind: 'pixel', visible: true, cels: {} }]
    }
    const baseHash = await createAiDraft(s.stage.asset, '04-touch', 'r2', doc)
    const keys = new KeyRing()
    const key = keys.issue({
      runId: 'r2', libraryRoot: s.lib.root, assets: [s.assetId], stageId: '04-touch', permission: 'edit',
      aiDraft: openAiDraft(s.stage.asset, '04-touch', 'r2').stageId,
      cuts: ['f2'], scope: { cells: true, finish: null, durations: false, painted: [{ x: 0, y: 0 }], layerId: 'detail' }
    })
    const set = (frameId: string, layer: string, x: number) => callTool(
      { key, isLive: () => keys.isLive(key.token) },
      'pixel_set_cells',
      { frame: frameId, layer, baseHash, reason: 'AI', cells: [{ x, y: 0, before: null, after: RED }] }
    )
    expect(toolsFor(key).filter((tool) => !tool.readOnly).map((tool) => tool.name)).toEqual([
      'pixel_set_cells', 'pixel_replace_color', 'pixel_fill', 'pixel_copy_region', 'pixel_undo'
    ])
    await expect(set('f1', 'detail', 0)).rejects.toThrow('잠겨 있습니다')
    await expect(set('f2', 'body', 0)).rejects.toThrow('고른 레이어만')
    await expect(set('f2', 'detail', 1)).rejects.toThrow('고른 칸만')
    await expect(set('f2', 'detail', 0)).resolves.toMatchObject({ text: expect.stringContaining('고쳤습니다') })
  })
})

// ---------- the runner with a fake CLI ----------

let servers: AiHttpServer[] = []
afterEach(async () => {
  await Promise.all(servers.map((s) => s.close()))
  servers = []
  delete process.env.FAKE_PLAN
  vi.unstubAllEnvs()
})

async function makeRunner(opts: { limit?: number; termDelayMs?: number; codexReconnectMs?: number; agyPath?: string; bridge?: StageBridge<PreparedRun, ScriptResult> } = {}): Promise<{ runner: Runner; keys: KeyRing; changes: AnyRunView[] }> {
  await chmod(FAKE, 0o755)
  const keys = new KeyRing()
  const changes: AnyRunView[] = []
  const box: { runner: Runner | null } = { runner: null }
  const server = await startAiHttpServer(keys, { onToolError: (key, tool, message) => box.runner?.noteRefused(key.runId, tool, message) })
  servers.push(server)
  const runner = createRunner({
    bridge: opts.bridge ?? defaultBridge,
    keys,
    mcpUrl: async () => server.url,
    limit: opts.limit,
    termDelayMs: opts.termDelayMs,
    codexReconnectMs: opts.codexReconnectMs,
    stopGraceMs: 2000,
    toolPaths: { claude: FAKE, codex: FAKE, ...(opts.agyPath && { agy: opts.agyPath }) },
    onChanged: (run) => changes.push(run)
  })
  box.runner = runner
  keys.onLateCall = (runId) => runner.noteLateCall(runId)
  return { runner, keys, changes }
}

function request(s: Setup, tool: 'claude' | 'codex' | 'agy', seen: string | null, task: RunStartRequest['task'] = { kind: 'redo', redo: { kind: 'reason', reason: '눈을 밝게' } }): RunStartRequest {
  return { target: { root: s.lib.root, assetId: s.assetId, stageId: '04-touch' }, task, worker: { type: 'cli', choice: { tool, account: null, model: null, effort: null } }, seenDraftHash: seen }
}

describe('runner: body configurations', () => {
  const change = {
    expected: 1, body: { partRig: 'quadruped' as const },
    initialPose: { description: '네 발로 서기' }, reuseBasis: false
  }

  async function character() {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, {
      name: '실행 시험', gameId: null, request: '사람', partRig: 'biped', initialPose: 'down'
    })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const block: RunStartRequest = {
      target: { ...target, stageId: 'mannequin' },
      task: { kind: 'blocks', job: 'a'.repeat(64) }, seenDraftHash: null,
      worker: { type: 'cli', choice: { tool: 'claude', account: null, model: null, effort: null } }
    }
    return { asset, target, block }
  }

  it('덩어리 실행 저장 도중 종료하면 설정 전환을 막고 보류 기록과 잠금을 정리한다', async () => {
    const { asset, target, block } = await character()
    const { runner } = await makeRunner()
    const write = fsx.writeFileAtomic
    let release: () => void = () => undefined
    let entered: () => void = () => undefined
    const hold = new Promise<void>(resolve => { release = resolve })
    const writing = new Promise<void>(resolve => { entered = resolve })
    const spy = vi.spyOn(fsx, 'writeFileAtomic').mockImplementation(async (file, data) => {
      if (file.startsWith(join(asset.dir, 'runs')) && file.endsWith('/run.json')) {
        entered()
        await hold
      }
      return write(file, data)
    })
    try {
      const start = runner.start(block)
      await Promise.race([writing, start.then(result => { throw new Error(JSON.stringify(result)) })])
      await expect(switchRigConfiguration(target, change, claims => runner.startsGoing(claims))).rejects.toThrow('준비 중인 실행')
      let stopped = false
      const stop = Promise.resolve(runner.stopAll('시험 종료')).then(() => { stopped = true })
      await Promise.resolve()
      expect(stopped).toBe(false)
      release()
      await expect(start).resolves.toMatchObject({ ok: false, error: '앱을 닫는 중입니다.' })
      await stop
      expect(await readdir(join(asset.dir, 'runs'))).toEqual([])
      expect(await stageClaims(asset.dir)).toEqual([])
      await expect(switchRigConfiguration(target, change)).resolves.toBe('01-design')
    } finally {
      release()
      await runner.stopAll('시험 끝')
      spy.mockRestore()
    }
  })

  it('기다리는 덩어리 실행을 취소한 뒤에만 몸 설정을 바꿀 수 있다', async () => {
    const { asset, target, block } = await character()
    const other = await setup()
    const { runner } = await makeRunner({ limit: 1 })
    process.env.FAKE_PLAN = JSON.stringify({ holdMs: 20_000 })
    try {
      const first = await runner.start(request(other, 'claude', null))
      if (!first.ok) throw new Error(first.error)
      const reply = await runner.start(block)
      if (!reply.ok) throw new Error(reply.error)
      expect(runner.get(reply.run.runId)?.state).toBe('queued')
      await expect(switchRigConfiguration(target, change)).rejects.toThrow('실행을 끝내고')
      await runner.cancel(reply.run.runId)
      expect(runner.get(reply.run.runId)?.state).toBe('canceled')
      expect(await stageClaims(asset.dir)).toEqual([])
      await expect(switchRigConfiguration(target, change)).resolves.toBe('01-design')
      expect(await runner.assetRuns(target.root, target.assetId)).toEqual([])
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  it('최근 시안 실패는 설정을 복원하면 이전 설정의 실행에서 고른다', async () => {
    const { asset, target, block } = await character()
    const { runner } = await makeRunner()
    await switchRigConfiguration(target, change)
    const reply = await runner.start(block)
    if (!reply.ok) throw new Error(reply.error)
    await runner.stopAll('시험 종료')
    const file = join(asset.dir, 'runs', reply.run.runId, 'run.json')
    const saved = JSON.parse(await readFile(file, 'utf8'))
    saved.view.target.stageId = saved.request.target.stageId = '01-design'
    saved.view.state = 'failed'
    saved.view.endedAt = '2026-12-21T01:00:00.000Z'
    await fsx.writeJsonAtomic(file, saved)
    const reopened = (await makeRunner()).runner
    expect((await reopened.queue(target.root)).designFailures).toEqual({ [target.assetId]: saved.view.endedAt })
    await switchRigConfiguration(target, { expected: 2, restore: 1 })
    expect((await reopened.queue(target.root)).designFailures).toEqual({})
  })
})

describe('runner: one run, one AI draft', () => {
  it('logs a failed count save and publishes the new count only after a write succeeds', async () => {
    const s = await setup()
    const { runner, changes } = await makeRunner({
      bridge: { ...defaultBridge, prepareStageCli: async () => ({ prompt: '시험', generationLimit: 1, draws: 1 }) }
    })
    const gate = join(await tempDir(), 'continue')
    const image = (id: string) => ({ type: 'item.completed', item: { type: 'tool_call', tool: 'image_generation', id, status: 'completed' } })
    process.env.FAKE_PLAN = JSON.stringify({
      codexEvents: [{ event: image('first') }, { waitForFile: gate, event: image('second') }],
      holdMs: 20_000
    })
    const write = fsx.writeFileAtomic
    let releaseSave: () => void = () => undefined
    const saveGate = new Promise<void>((resolve) => { releaseSave = resolve })
    let savingSecond = false
    const spy = vi.spyOn(fsx, 'writeFileAtomic').mockImplementation(async (file, data) => {
      if (file.endsWith('/run.json')) {
        const count = JSON.parse(String(data)).view?.progress?.generation?.count
        if (count === 1) throw new Error('시험용 저장 오류')
        if (count === 2) {
          savingSecond = true
          await saveGate
        }
      }
      return write(file, data)
    })
    try {
      const reply = await runner.start(request(s, 'codex', await hashOf(s.stage)))
      if (!reply.ok) throw new Error(reply.error)
      const { runId } = reply.run
      const folder = join(s.stage.asset.dir, 'runs', runId)
      await vi.waitFor(async () => {
        expect(await readFile(join(folder, 'activity.log'), 'utf8'))
          .toContain('그림 생성 횟수를 저장하지 못했습니다. 시험용 저장 오류')
      }, { timeout: 5000 })
      await writeFile(gate, '')
      await vi.waitFor(() => expect(savingSecond).toBe(true))
      expect(changes.every((run) => run.progress.generation === undefined)).toBe(true)
      expect(runner.get(runId)?.progress.generation).toBeUndefined()
      expect(JSON.parse(await readFile(join(folder, 'run.json'), 'utf8')).view.progress.generation).toBeUndefined()
      releaseSave()
      await vi.waitFor(() => expect(changes.at(-1)?.progress.generation).toEqual({ count: 2, limit: 1 }))
      expect(JSON.parse(await readFile(join(folder, 'run.json'), 'utf8')).view.progress.generation).toEqual({ count: 2, limit: 1 })
    } finally {
      releaseSave()
      await runner.stopAll('시험 끝')
      spy.mockRestore()
    }
  })

  const countRun = async (failing: (count: number) => boolean) => {
    const s = await setup()
    const made = await makeRunner({
      bridge: { ...defaultBridge, prepareStageCli: async () => ({ prompt: '시험', generationLimit: 1, draws: 1 }) }
    })
    const image = { type: 'item.completed', item: { type: 'tool_call', tool: 'image_generation', id: 'first', status: 'completed' } }
    process.env.FAKE_PLAN = JSON.stringify({ codexEvents: [{ event: image }], holdMs: 20_000 })
    const write = fsx.writeFileAtomic
    const spy = vi.spyOn(fsx, 'writeFileAtomic').mockImplementation(async (file, data) => {
      if (!file.endsWith('/run.json')) return write(file, data)
      const count = JSON.parse(String(data)).view?.progress?.generation?.count
      if (typeof count === 'number' && failing(count)) throw new Error('시험용 저장 오류')
      return write(file, data)
    })
    const reply = await made.runner.start(request(s, 'codex', await hashOf(s.stage)))
    if (!reply.ok) throw new Error(reply.error)
    const folder = join(s.stage.asset.dir, 'runs', reply.run.runId)
    return { ...made, s, spy, runId: reply.run.runId, folder }
  }

  it('issue 73: a count that failed to save is said on the run and written again without another event', async () => {
    let failures = 0
    const { runner, changes, spy, runId, folder } = await countRun(() => failures++ < 2)
    try {
      await vi.waitFor(() => expect(changes.some((run) => run.progress.generationUnsaved?.includes('그림 생성 1번(요청 1장)을 실행 기록에 저장하지 못해'))).toBe(true), { timeout: 5000 })
      await vi.waitFor(async () => expect(JSON.parse(await readFile(join(folder, 'run.json'), 'utf8')).view.progress.generation).toEqual({ count: 1, limit: 1 }), { timeout: 8000 })
      expect(failures).toBe(3)
      expect(runner.get(runId)?.progress).toMatchObject({ generation: { count: 1, limit: 1 } })
      expect(runner.get(runId)?.progress.generationUnsaved).toBeUndefined()
      expect(changes.at(-1)?.progress.generationUnsaved).toBeUndefined()
      expect(await readFile(join(folder, 'run.json'), 'utf8')).not.toContain('generationUnsaved')
      expect((await readFile(join(folder, 'activity.log'), 'utf8')).match(/그림 생성 횟수를 저장하지 못했습니다/g)).toHaveLength(1)
    } finally {
      await runner.stopAll('시험 끝')
      spy.mockRestore()
    }
   }, 20_000)

  it('review-runexit 1: when run.json and the first ending.json backups both fail, the quit retries the backup before it ends', async () => {
    let disk = false
    let backups = 0
    const writeJson = fsx.writeJsonAtomic
    const backup = vi.spyOn(fsx, 'writeJsonAtomic').mockImplementation(async (file, value) => {
      if (!disk && file.endsWith('/ending.json') && backups++ < 2) throw new Error('시험용 복구 기록 오류')
      return writeJson(file, value)
    })
    const { runner, changes, s, spy, runId, folder } = await countRun(() => !disk)
    try {
      await vi.waitFor(() => expect(changes.some((run) => run.progress.generationUnsaved)).toBe(true), { timeout: 5000 })
      await runner.stopAll('앱 종료')
      expect(backups).toBe(3)
      expect(JSON.parse(await readFile(join(folder, 'ending.json'), 'utf8')).view).toMatchObject({ state: 'canceled', progress: { generation: { count: 1, limit: 1 } } })
    } finally {
      disk = true
      spy.mockRestore()
      backup.mockRestore()
    }
    const later = (await makeRunner()).runner
    const run = (await later.assetRuns(s.lib.root, s.assetId)).find((r) => r.runId === runId)
    expect(run).toMatchObject({ state: 'canceled', progress: { generation: { count: 1, limit: 1 } } })
  }, 20_000)

  it('issue 73: a count still unsaved when the app quits is kept and read back on the next open', async () => {
    let disk = false
    const { runner, changes, s, spy, runId, folder } = await countRun(() => !disk)
    try {
      await vi.waitFor(() => expect(changes.some((run) => run.progress.generationUnsaved)).toBe(true), { timeout: 5000 })
      // The quit waits for the ending: when run.json cannot be written, it is backed up before the app may go.
      await runner.stopAll('앱 종료')
      expect(await fsx.exists(join(folder, 'ending.json'))).toBe(true)
      const ending = JSON.parse(await readFile(join(folder, 'ending.json'), 'utf8'))
      expect(ending.view).toMatchObject({ state: 'canceled', progress: { generation: { count: 1, limit: 1 } } })
      expect(JSON.stringify(ending)).not.toContain('generationUnsaved')
    } finally {
      disk = true
      spy.mockRestore()
    }
    const later = (await makeRunner()).runner
    const run = (await later.assetRuns(s.lib.root, s.assetId)).find((r) => r.runId === runId)
    expect(run).toMatchObject({ state: 'canceled', progress: { generation: { count: 1, limit: 1 } } })
    expect(JSON.parse(await readFile(join(folder, 'run.json'), 'utf8')).view.progress.generation).toEqual({ count: 1, limit: 1 })
   }, 20_000)

  it.each([
    [{ type: 'error', message: 'Selected model is at capacity. Please try a different model.' }, 'modelCapacity'],
    [{ type: 'turn.failed', error: { message: 'Rate limit exceeded' } }, 'rateLimited'],
    [{ type: 'error', message: 'Quota exceeded. Check your plan and billing details.' }, 'rateLimited'],
    [{ type: 'error', message: 'Flex capacity unavailable.' }, 'modelCapacity'],
    [{ type: 'error', message: 'Policy-restricted capacity is unavailable. Please try again later.' }, 'modelCapacity'],
    [{ type: 'error', message: 'Your API project has reached its spend limit.' }, 'rateLimited']
  ] as const)('ends a terminal Codex error while the CLI is still running', async (event, issue) => {
    const s = await setup()
    const { runner } = await makeRunner()
    const png = await writeSamplePng(await tempDir())
    process.env.FAKE_PLAN = JSON.stringify({ codexEvents: [{ event }], savedOriginal: png, holdMs: 20_000 })
    const reply = await runner.start(request(s, 'codex', await hashOf(s.stage)))
    if (!reply.ok) throw new Error(reply.error)
    try {
      await vi.waitFor(() => expect(runner.get(reply.run.runId)).toMatchObject({ state: 'failed', failure: { codexIssue: issue } }), { timeout: 3000 })
      const original = join(libraryPaths.asset(s.lib.root, s.assetId), 'runs', reply.run.runId, 'work', 'out', 'candidate-1.png')
      expect(await readFile(original)).toEqual(await readFile(png))
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  it('issue 59: a cancel while the CLI is stopping after a terminal error keeps that error as the reason', async () => {
    const s = await setup()
    const { runner } = await makeRunner()
    const stopping = join(await tempDir(), 'stopping')
    process.env.FAKE_PLAN = JSON.stringify({
      codexEvents: [{ event: { type: 'error', message: 'Selected model is at capacity. Please try a different model.' } }],
      ignoreTerm: true, termFile: stopping, holdMs: 20_000
    })
    const reply = await runner.start(request(s, 'codex', await hashOf(s.stage)))
    if (!reply.ok) throw new Error(reply.error)
    const folder = join(libraryPaths.asset(s.lib.root, s.assetId), 'runs', reply.run.runId)
    try {
      // The error ends the run; the CLI ignores SIGTERM, so it waits out the stop grace before SIGKILL.
      await vi.waitFor(() => access(stopping), { timeout: 5000 })
      expect(runner.get(reply.run.runId)?.state).toBe('running')
      const canceled = await runner.cancel(reply.run.runId)
      await vi.waitFor(() => expect(['done', 'failed', 'canceled']).toContain(runner.get(reply.run.runId)?.state), { timeout: 5000 })
      expect(runner.get(reply.run.runId)).toMatchObject({ state: 'failed', failure: { codexIssue: 'modelCapacity' } })
      expect(canceled).toMatchObject({ ok: true, message: expect.stringContaining('취소 전에 실패로 끝났습니다') })
      expect(await readFile(join(folder, 'activity.log'), 'utf8')).toContain('이미 실패로 끝난 실행이라 실패 이유를 남깁니다')
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  const codexRun = async (plan: Record<string, unknown>) => {
    const s = await setup()
    const { runner } = await makeRunner()
    process.env.FAKE_PLAN = JSON.stringify(plan)
    const reply = await runner.start(request(s, 'codex', await hashOf(s.stage)))
    if (!reply.ok) throw new Error(reply.error)
    const folder = join(libraryPaths.asset(s.lib.root, s.assetId), 'runs', reply.run.runId)
    const output = async (text: string) => vi.waitFor(async () => expect(await readFile(join(folder, 'output.log'), 'utf8')).toContain(text), { timeout: 5000 })
    const settled = async () => vi.waitFor(() => expect(['done', 'failed', 'canceled']).toContain(runner.get(reply.run.runId)?.state), { timeout: 8000 })
    return { runner, runId: reply.run.runId, folder, output, settled }
  }

  it('review-runexit 2: a failure before the cancel keeps its reason when a success comes after it', async () => {
    const gate = join(await tempDir(), 'late-success')
    const { runner, runId, output, settled } = await codexRun({ codexEvents: [
      { event: { type: 'turn.failed', error: { message: '도구가 멈춤' } } },
      { waitForFile: gate, event: { type: 'turn.completed' } }
    ], ignoreTerm: true })
    try {
      await output('turn.failed')
      const canceling = runner.cancel(runId)
      await writeFile(gate, '')
      await canceling
      await settled()
      expect(runner.get(runId)).toMatchObject({ state: 'failed', failure: { reason: 'AI가 일을 끝내지 못하고 멈췄습니다.', detail: expect.stringContaining('도구가 멈춤') } })
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  it('review-runexit 3: a failure reported after the first cancel stays a cancel when the app cancels again', async () => {
    const gate = join(await tempDir(), 'fail-after-cancel')
    const { runner, runId, output, settled } = await codexRun({ codexEvents: [
      { event: { type: 'thread.started', thread_id: 'x' } },
      { waitForFile: gate, event: { type: 'turn.failed', error: { message: '취소 신호로 멈춤' } } }
    ], ignoreTerm: true, holdMs: 20_000 })
    try {
      await output('thread.started')
      const first = runner.cancel(runId)
      await vi.waitFor(() => expect(runner.get(runId)?.stopping).toBe(true))
      await writeFile(gate, '')
      await output('turn.failed')
      await runner.stopAll('앱 종료')
      await first
      await settled()
      expect(runner.get(runId)).toMatchObject({ state: 'canceled', failure: null })
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  it('review-runexit 4: a failing exit after a success report, before the cancel, ends as that failure', async () => {
    const pidFile = join(await tempDir(), 'pid')
    const { runner, runId, output, settled } = await codexRun({ codexEvents: [{ event: { type: 'turn.completed' } }], pipeHolderMs: 20_000, codexExitCode: 3, pidFile })
    try {
      await output('turn.completed')
      // The CLI has exited with 3; its helper holds the pipes until the stop grace runs out.
      const pid = Number(await readFile(pidFile, 'utf8'))
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow('ESRCH'), { timeout: 5000 })
      expect(runner.get(runId)?.state).toBe('running')
      await runner.cancel(runId)
      await settled()
      expect(runner.get(runId)).toMatchObject({ state: 'failed', failure: { reason: expect.stringContaining('끝 코드 3') } })
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  it.each([
    { name: 'file change', item: { type: 'file_change', status: 'completed', changes: [] }, known: false },
    { name: 'completed command', item: { type: 'command_execution', status: 'failed', command: 'printf ready', exit_code: 1 }, known: false },
    { name: 'completed MCP call', item: { type: 'mcp_tool_call', status: 'failed', server: 'aixel', tool: 'pixel_read' }, known: false },
    { name: 'network timeout', item: null, known: false },
    { name: 'model capacity timeout', item: null, known: true }
  ])('settles a Codex reconnect after $name', async ({ item, known }) => {
    const s = await setup()
    const { runner, changes } = await makeRunner({ codexReconnectMs: 500 })
    const network = { type: 'error', message: 'Reconnecting... waiting for network' }
    const capacity = 'Selected model is at capacity.'
    process.env.FAKE_PLAN = JSON.stringify({ codexEvents: [
      { event: known ? { type: 'error', message: `Reconnecting... 1/5 (${capacity})` } : network },
      { delayMs: 40, event: network },
      ...(item ? [
        { delayMs: 40, event: { type: 'item.completed', item } },
        { delayMs: 600, event: { type: 'turn.completed' } }
      ] : [])
    ], holdMs: item ? 0 : 20_000 })
    const reply = await runner.start(request(s, 'codex', await hashOf(s.stage)))
    if (!reply.ok) throw new Error(reply.error)
    try {
      const failure = known
        ? { code: 'unknown', codexIssue: 'modelCapacity', detail: expect.stringContaining(capacity) }
        : { code: 'timeout', codexIssue: 'reconnectTimeout' }
      await vi.waitFor(() => expect(runner.get(reply.run.runId)).toMatchObject(item
        ? { state: 'done', failure: null }
        : { state: 'failed', failure }), { timeout: 3000 })
      expect(changes.some((run) => run.state === 'running' && run.progress.reconnecting)).toBe(true)
      expect(runner.get(reply.run.runId)?.progress.reconnecting).toBeUndefined()
      if (item) expect(changes.at(-2)?.progress.reconnecting).toBeUndefined()
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  it('writes an irregular area without filling its gaps or listing its cells in the prompt', async () => {
    const dir = await tempDir()
    const cells = [{ x: 3, y: 4 }, { x: 1, y: 3 }, { x: 2, y: 3 }, { x: 3, y: 3 }, { x: 1, y: 4 }, { x: 1, y: 4 }]
    expect(await paintedArea(cells, dir)).toContain('painted-cells.txt')
    expect(await readFile(join(dir, 'painted-cells.txt'), 'utf8')).toBe('y 3: x 1–3\ny 4: x 1, 3\n')
  })

  it.each([
    { kind: 'redo', redo: { kind: 'reason', reason: '눈을 밝게' } },
    { kind: 'redo', redo: { kind: 'painted', reason: '눈을 밝게', cells: [{ x: 0, y: 0 }] } }
  ] satisfies RunStartRequest['task'][])('offers and accepts an ordinary $redo.kind result as an underlay', async (task) => {
    const s = await setup()
    const { runner } = await makeRunner()
    process.env.FAKE_PLAN = JSON.stringify({ edits: [[{ x: 0, y: 0, before: null, after: RED }]] })
    const started = await runner.start(request(s, 'codex', await hashOf(s.stage), task))
    if (!started.ok) throw new Error(started.error)
    await runner.settled(started.run.runId)
    const result = await runner.result(started.run.runId)
    expect(result?.canTakeUnderlay).toBe(true)
    if (!result) throw new Error('결과가 없습니다')
    const accepted = await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], destination: 'underlay' })
    expect(accepted.ok).toBe(true)
    expect((await s.stage.readDraft()).document.layers.find((layer) => layer.kind === 'reference')).toMatchObject({ source: 'user' })
  })

  it('does not offer a fresh result as an underlay, including after reopening the run', async () => {
    const s = await setup()
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (req) => {
        const prepared = await defaultBridge.prepare(req)
        if (!prepared.draft) throw new Error('작업본이 없습니다')
        return { ...prepared, aiDraft: { from: 'document', document: prepared.draft.document, inputs: [] } }
      }
    }
    const { runner } = await makeRunner({ bridge })
    process.env.FAKE_PLAN = JSON.stringify({ edits: [[{ x: 0, y: 0, before: null, after: RED }]] })
    const started = await runner.start(request(s, 'codex', await hashOf(s.stage)))
    if (!started.ok) throw new Error(started.error)
    await runner.settled(started.run.runId)
    const result = await runner.result(started.run.runId)
    expect(result?.canTakeUnderlay).toBe(false)
    if (!result) throw new Error('결과가 없습니다')
    expect(await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], destination: 'underlay' })).toMatchObject({ ok: false })
    const later = (await makeRunner({ bridge })).runner
    await later.assetRuns(s.lib.root, s.assetId)
    expect((await later.result(started.run.runId))?.canTakeUnderlay).toBe(false)
  })

  it.each([
    [new CheckSupersededError('검사하는 사이 리그 작업본이 바뀌었습니다'), 'canceled'],
    [new Error('실제 검사 오류'), 'failed']
  ])('records check error %s as %s', async (error, state) => {
    const s = await setup()
    const worker = { type: 'app', job: 'script', name: '검사' } as const
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (req) => ({ ...(await defaultBridge.prepare(req)), workerOverride: worker }),
      runPixelStage: async () => { throw error }
    }
    const { runner } = await makeRunner({ bridge })
    const started = await runner.start(request(s, 'codex', await hashOf(s.stage), { kind: 'check', question: '검사' }))
    if (!started.ok) throw new Error(started.error)
    const result = await runner.settled(started.run.runId)
    expect(result).toMatchObject({ state, failure: state === 'canceled' ? null : { detail: error.message } })
  })

  it('does not offer an app worker result as an underlay', async () => {
    const s = await setup()
    const bridge: StageBridge = {
      ...defaultBridge,
      runPixelStage: async (prepared) => {
        if (!prepared.draft) throw new Error('작업본이 없습니다')
        return { document: prepared.draft.document }
      }
    }
    const { runner } = await makeRunner({ bridge })
    const started = await runner.start({ ...request(s, 'codex', await hashOf(s.stage)), worker: { type: 'app', job: 'script', name: '시험' } })
    if (!started.ok) throw new Error(started.error)
    await runner.settled(started.run.runId)
    const result = await runner.result(started.run.runId)
    expect(result?.canTakeUnderlay).toBe(false)
    if (!result) throw new Error('결과가 없습니다')
    expect(await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], destination: 'underlay' })).toMatchObject({ ok: false })
  })

  it('does not offer an underlay when a CLI run has no AI draft', async () => {
    const s = await setup()
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (req) => ({ ...(await defaultBridge.prepare(req)), aiDraft: null })
    }
    const { runner } = await makeRunner({ bridge })
    const started = await runner.start(request(s, 'codex', await hashOf(s.stage)))
    if (!started.ok) throw new Error(started.error)
    await runner.settled(started.run.runId)
    const result = await runner.result(started.run.runId)
    if (!result) throw new Error('결과가 없습니다')
    expect(result.canTakeUnderlay).toBe(false)
    expect(await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], destination: 'underlay' })).toMatchObject({ ok: false })
  })

  it('does not offer an underlay if the current draft has no drawing layer', async () => {
    const s = await setup()
    const { runner } = await makeRunner()
    const started = await runner.start(request(s, 'codex', await hashOf(s.stage)))
    if (!started.ok) throw new Error(started.error)
    await runner.settled(started.run.runId)
    const draft = await s.stage.readDraft()
    const body = draft.document.layers[0]
    if (body.kind !== 'pixel') throw new Error('그림 레이어가 없습니다')
    const design = { id: 'design', name: '시안', kind: 'reference', visible: true, image: body.cels.f1.image, x: 0, y: 0 }
    await s.stage.applyEdit({ author: 'tool:test', reason: '그림 레이어 제거', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers'], before: draft.document.layers as never, after: [design] as never }] })
    const result = await runner.result(started.run.runId)
    if (!result) throw new Error('결과가 없습니다')
    expect(result.canTakeUnderlay).toBe(false)
    expect(await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], destination: 'underlay' })).toMatchObject({ ok: false })
  })

  for (const tool of ['claude', 'codex'] as const) {
    it(`${tool}: 다듬기는 한 컷 사본만 고치고 받기 전까지 작업본을 보존한다`, async () => {
      const s = await setup()
      const { runner } = await makeRunner({ bridge: { ...defaultBridge, async polishMotion(prepared, live) {
        const raw = prepared.draft!.document
        const body = raw.layers.find(l => l.kind === 'pixel')!
        const pose = body.cels.f1.image
        const { result } = await runMotionPolish({
          action: '걷기', direction: 'se', loop: true, reference: pose, raw, shaded: raw,
          cuts: [{ id: 'f1', key: true, poseHash: 'test', pose, anchors: [], feet: {}, support: [], rear: [] }],
          info: { body: { bone: 'pelvis' } }, allowed: { body: [RED, DARK] }
        }, raw, { cuts: ['f1'] }, { ...live, asset: prepared.asset, stageId: '04-touch', resourceRoot: process.cwd(), shade: async () => 0 })
        return result
      } } })
      process.env.FAKE_PLAN = JSON.stringify({ polish: { cells: [{ x: 0, y: 0, before: null, after: RED }] } })
      const started = await runner.start(request(s, tool, await hashOf(s.stage), { kind: 'stage', polish: { cuts: ['f1'] } }))
      if (!started.ok) throw new Error(started.error)
      const ended = await runner.settled(started.run.runId)
      expect(ended, JSON.stringify(ended)).toMatchObject({ state: 'done', decision: 'waiting', progress: { done: 1, total: 1 } })
      expect(await cell(s.stage, 0, 0)).toBeNull()
      const result = await runner.result(started.run.runId)
      if (!result) throw new Error('결과가 없습니다.')
      expect(await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })).toMatchObject({ ok: true })
      expect(await cell(s.stage, 0, 0)).toBe(RED)
    })

    it(`${tool}: a person editing the same cell meanwhile shows as an overlap to pick`, async () => {
      const s = await setup()
      const { runner } = await makeRunner()
      process.env.FAKE_PLAN = JSON.stringify({ edits: [[{ x: 0, y: 0, before: null, after: RED }], [{ x: 5, y: 0, before: null, after: RED }]] })
      const started = await runner.start(request(s, tool, await hashOf(s.stage)))
      expect(started.ok).toBe(true)
      if (!started.ok) return
      // The person paints (0,0) in the stage draft while the run works on its copy.
      await paint(s.stage, 0, 0, null, BLUE)
      const ended = await runner.settled(started.run.runId)
      expect(ended?.state).toBe('done')
      expect(ended?.decision).toBe('waiting')
      expect(ended?.message).toBe(tool === 'claude' ? '가짜 실행을 끝냈습니다' : '편집 2')
      expect(await cell(s.stage, 5, 0)).toBeNull() // nothing reached the stage draft yet
      const result = await runner.result(started.run.runId)
      expect(result?.aiCells.map((c) => [c.x, c.y])).toEqual([[5, 0]])
      expect(result?.mineCount).toBe(0)
      expect(result?.overlaps.map((o) => [o.x, o.y, o.ai, o.mine])).toEqual([[0, 0, RED, BLUE]])
      expect(result?.edits.map((e) => e.reason)).toEqual(['가짜 편집 1', '가짜 편집 2'])
      expect(result?.afterPreview?.startsWith('data:image/png;base64,')).toBe(true)
      if (!result) return
      const missing = await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })
      expect(missing.ok).toBe(false)
      const accepted = await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [{ layerId: 'body', frameId: 'f1', x: 0, y: 0, keep: 'mine' }] })
      expect(accepted).toMatchObject({ ok: true, message: `실행 ${started.run.number}의 결과를 받아들였습니다(1칸)` })
      expect(await cell(s.stage, 0, 0)).toBe(BLUE)
      expect(await cell(s.stage, 5, 0)).toBe(RED)
      expect(await openAiDraft(s.stage.asset, '04-touch', started.run.runId).hasDraft()).toBe(false)
      expect((await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })).ok).toBe(false)
      const record = JSON.parse(await readFile(join(s.stage.asset.dir, 'runs', started.run.runId, 'run.json'), 'utf8'))
      expect(record.view.decision).toBe('accepted')
    })

    it(`${tool}: a canceled run's late calls and result are refused; the stage draft stays as it was`, async () => {
      const s = await setup()
      const { runner } = await makeRunner({ termDelayMs: 1500 })
      process.env.FAKE_PLAN = JSON.stringify({ edits: [[{ x: 0, y: 0, before: null, after: RED }], [{ x: 5, y: 0, before: null, after: RED }]], waitAfterFirstMs: 600 })
      const before = await hashOf(s.stage)
      const started = await runner.start(request(s, tool, before))
      if (!started.ok) throw new Error(started.error)
      const ai = openAiDraft(s.stage.asset, '04-touch', started.run.runId)
      while ((await ai.readDraft()).history.done.length === 0) await new Promise((r) => setTimeout(r, 50))
      const canceled = await runner.cancel(started.run.runId)
      expect(canceled.ok).toBe(true)
      const ended = await runner.settled(started.run.runId)
      expect(ended?.state).toBe('canceled')
      expect(ended?.cancelReason).toBe('사람이 취소함')
      expect(ended?.lateResultRefused).toBe(true)
      expect(await hashOf(s.stage)).toBe(before)
      expect(await ai.hasDraft()).toBe(false)
      expect(await runner.result(started.run.runId)).toBeNull()
      expect((await runner.log(started.run.runId))?.lines.some((l) => l.text.includes('받지 않았습니다'))).toBe(true)
    })
  }

  it('a new run of the same stage cuts the old one; the queue keeps its limit', async () => {
    const s = await setup()
    const { runner } = await makeRunner({ limit: 1 })
    process.env.FAKE_PLAN = JSON.stringify({ edits: [[{ x: 0, y: 0, before: null, after: RED }]], waitAfterFirstMs: 3000 })
    const first = await runner.start(request(s, 'claude', null))
    if (!first.ok) throw new Error(first.error)
    // Another asset waits behind it.
    const other = await setup()
    const otherLib = other.lib
    const waiting = await runner.start({ ...request(other, 'codex', null), target: { root: otherLib.root, assetId: other.assetId, stageId: '04-touch' } })
    if (!waiting.ok) throw new Error(waiting.error)
    expect(runner.get(waiting.run.runId)?.state).toBe('queued')
    expect(runner.get(waiting.run.runId)?.ahead).toBe(0)
    const redo = await runner.start(request(s, 'codex', null, { kind: 'redo', redo: { kind: 'reason', reason: '다시' } }))
    if (!redo.ok) throw new Error(redo.error)
    expect(redo.message).toContain(`실행 ${first.run.number}`)
    expect(runner.get(first.run.runId)).toMatchObject({ state: 'canceled', cancelReason: '다시 요청으로 끊음' })
    expect(runner.active({ root: s.lib.root, assetId: s.assetId, stageId: '04-touch' })?.runId).toBe(redo.run.runId)
    await runner.cancel(redo.run.runId)
    await runner.cancel(waiting.run.runId)
  })

  it('runs five AI jobs and one app script independently, with FIFO waits for each', async () => {
    const [script, ...aiAssets] = await Promise.all(Array.from({ length: 7 }, () => setup()))
    const draft = (await script.stage.readDraft()).document
    const worker = { type: 'app', job: 'script', name: '시험 스크립트' } as const
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (req) => {
        const prepared = await defaultBridge.prepare(req)
        return req.task.kind === 'check' ? { ...prepared, workerOverride: worker } : prepared
      },
      runPixelStage: async ({ task }, _dir, { signal }) => {
        if (task.kind === 'check' && task.question === 'hold') {
          await new Promise<void>((_resolve, reject) => {
            signal.throwIfAborted()
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          })
        }
        return { document: draft }
      }
    }
    const { runner, changes } = await makeRunner({ bridge })
    process.env.FAKE_PLAN = JSON.stringify({ edits: [[{ x: 0, y: 0, before: null, after: RED }]], waitAfterFirstMs: 30000 })
    const ids: string[] = []
    const start = async (req: RunStartRequest) => {
      const result = await runner.start(req)
      if (!result.ok) throw new Error(result.error)
      ids.push(result.run.runId)
      return result.run
    }
    const check = (question: string) => start(request(script, 'codex', null, { kind: 'check', question }))
    try {
      const aiRuns = []
      for (const [index, asset] of aiAssets.entries()) {
        aiRuns.push(await start(request(asset, index === 0 ? 'claude' : 'codex', null)))
      }
      const app1 = await check('hold')
      expect(app1).toMatchObject({ state: 'running', worker })
      const app2 = await check('next')
      const app3 = await check('last')
      expect(app2).toMatchObject({ state: 'queued', ahead: 0 })
      expect(app3).toMatchObject({ state: 'queued', ahead: 1 })

      await runner.cancel(app1.runId)
      expect(await runner.settled(app3.runId)).toMatchObject({ state: 'done' })
      const started = changes.filter((run) => run.state === 'running').map((run) => run.runId)
      expect(started.indexOf(app2.runId)).toBeGreaterThan(-1)
      expect(started.indexOf(app2.runId)).toBeLessThan(started.indexOf(app3.runId))
      expect(aiRuns.slice(0, 5).map(({ runId }) => runner.get(runId)?.state)).toEqual(Array(5).fill('running'))
      expect(runner.get(aiRuns[5].runId)).toMatchObject({ state: 'queued', ahead: 0 })
    } finally {
      for (const id of ids.reverse()) {
        const state = runner.get(id)?.state
        if (state === 'queued' || state === 'running') await runner.cancel(id)
      }
    }
  })

  it('W59d: a waiting review starts before waiting draft runs; the run menu shows that order', async () => {
    const lib = await tempLibrary()
    const png = await writeSamplePng(await tempDir())
    const asset = async (name: string): Promise<Setup> => {
      const { assetId } = await importPicture(lib, png, { name, palette: [DARK, RED, BLUE] })
      return { lib, assetId, stage: new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch') }
    }
    const [holder, a, b, c, reviewed] = [await asset('잡기'), await asset('가'), await asset('나'), await asset('다'), await asset('검토')]
    const { runner } = await makeRunner({ limit: 1 })
    process.env.FAKE_PLAN = JSON.stringify({ edits: [[{ x: 0, y: 0, before: null, after: RED }]], waitAfterFirstMs: 30000 })
    const ids: string[] = []
    const start = async (req: RunStartRequest) => {
      const result = await runner.start(req)
      if (!result.ok) throw new Error(result.error)
      ids.push(result.run.runId)
      return result.run
    }
    try {
      const first = await start(request(holder, 'codex', null))
      const drafts = [await start(request(a, 'codex', null)), await start(request(b, 'codex', null)), await start(request(c, 'codex', null))]
      const review = await start(request(reviewed, 'claude', null, { kind: 'check', question: '그림 검토' }))
      expect(runner.get(review.runId)).toMatchObject({ state: 'queued', ahead: 0 })
      expect(drafts.map((d) => runner.get(d.runId)?.ahead)).toEqual([1, 2, 3])
      expect((await runner.queue(lib.root)).waiting.map((v) => v.runId)).toEqual([review.runId, ...drafts.map((d) => d.runId)])

      await runner.cancel(first.runId)
      expect(runner.get(review.runId)?.state).toBe('running')
      expect(drafts.map((d) => runner.get(d.runId)?.state)).toEqual(['queued', 'queued', 'queued'])
      expect(drafts.map((d) => runner.get(d.runId)?.ahead)).toEqual([0, 1, 2])
    } finally {
      for (const id of ids.reverse()) {
        const state = runner.get(id)?.state
        if (state === 'queued' || state === 'running') await runner.cancel(id)
      }
    }
  })

  it('W55b: an AI 동작 초안 beside the stage run does not cut it; a new 초안 cuts the old 초안', async () => {
    const s = await setup()
    // The bridge prepares the 초안 as a plain run of the stage: only the runner's rule about which runs cut which is tested.
    const bridge: StageBridge<PreparedRun, ScriptResult> = {
      ...defaultBridge,
      prepare: (req) => defaultBridge.prepare(req.task.kind === 'motionDraft' ? { ...req, task: { kind: 'redo', redo: { kind: 'reason', reason: '초안' } } } : req)
    }
    const { runner } = await makeRunner({ bridge })
    process.env.FAKE_PLAN = JSON.stringify({ edits: [[{ x: 0, y: 0, before: null, after: RED }]], waitAfterFirstMs: 3000 })
    const stage = await runner.start(request(s, 'claude', null))
    if (!stage.ok) throw new Error(stage.error)
    const ask = { kind: 'motionDraft' as const, name: '공격', request: '내려 벤다', cuts: 3, loop: false }
    const draft = await runner.start(request(s, 'codex', null, ask))
    if (!draft.ok) throw new Error(draft.error)
    expect(runner.get(stage.run.runId)?.state).not.toBe('canceled')
    const again = await runner.start(request(s, 'codex', null, { ...ask, reason: '더 크게' }))
    if (!again.ok) throw new Error(again.error)
    expect(runner.get(draft.run.runId)).toMatchObject({ state: 'canceled', cancelReason: '다시 요청으로 끊음' })
    expect(runner.get(stage.run.runId)?.state).not.toBe('canceled')
    await runner.cancel(again.run.runId)
    await runner.cancel(stage.run.runId)
  })

  it('refuses cuts (M4), zero painted cells, agy, and a stale seen hash', async () => {
    const s = await setup()
    const { runner } = await makeRunner()
    expect(await runner.start(request(s, 'claude', null, { kind: 'redo', redo: { kind: 'cuts', reason: 'x', frameIds: ['f1'] } }))).toMatchObject({ ok: false })
    expect(await runner.start(request(s, 'claude', null, { kind: 'redo', redo: { kind: 'painted', reason: 'x', cells: [] } }))).toMatchObject({ ok: false, error: '칠한 곳이 없어 다시 요청할 수 없습니다' })
    const agy = request(s, 'claude', null)
    expect(await runner.start({ ...agy, worker: { type: 'cli', choice: { tool: 'agy', account: null, model: null, effort: null } } })).toMatchObject({ ok: false })
    expect(await runner.start(request(s, 'claude', 'not-the-hash'))).toMatchObject({ ok: false })
    expect(await runner.queue(s.lib.root)).toMatchObject({ running: [], waiting: [] })
  })

  it('a failed run keeps only its record; its AI draft is thrown away', async () => {
    const s = await setup()
    const { runner } = await makeRunner()
    process.env.FAKE_PLAN = JSON.stringify({ edits: [[{ x: 0, y: 0, before: null, after: RED }]], exitCode: 3, noEnd: true })
    const started = await runner.start(request(s, 'claude', null))
    if (!started.ok) throw new Error(started.error)
    const ended = await runner.settled(started.run.runId)
    expect(ended?.state).toBe('failed')
    expect(ended?.failure?.reason).toContain('끝 코드 3')
    expect(await openAiDraft(s.stage.asset, '04-touch', started.run.runId).hasDraft()).toBe(false)
    expect(await cell(s.stage, 0, 0)).toBeNull()
  })

  it('retries a login failure with the original request and refuses duplicate retries', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
    const s = await setup()
    const requests: RunStartRequest[] = []
    const { runner } = await makeRunner({ bridge: { ...defaultBridge, prepare: (req) => {
      requests.push(req)
      return defaultBridge.prepare(req)
    } } })
    process.env.FAKE_PLAN = JSON.stringify({ loginRequired: true, expectedEffort: 'medium' })
    const original = request(s, 'claude', await hashOf(s.stage))
    const started = await runner.start(original)
    if (!started.ok) throw new Error(started.error)
    const failed = await runner.settled(started.run.runId)
    expect(failed).toMatchObject({ state: 'failed' })
    expect(failed).not.toHaveProperty('accountOverride')
    expect(failed?.failure?.detail).toContain('Not logged in')
    process.env.FAKE_PLAN = JSON.stringify({ expectedEffort: 'medium', edits: [[{ x: 0, y: 0, before: null, after: RED }]] })
    const [retry, duplicate] = await Promise.all([runner.retry(started.run.runId), runner.retry(started.run.runId)])
    if (!retry.ok) throw new Error(retry.error)
    expect(await runner.settled(retry.run.runId)).toMatchObject({
      state: 'done', worker: { type: 'cli', choice: { effort: 'medium' } }
    })
    expect(duplicate.ok).toBe(false)
    expect(requests).toEqual([requests[0], requests[0]])
    expect(await runner.retry(started.run.runId)).toMatchObject({ ok: false })
  })

  it.each(['inherited', 'selected'])('records the Claude config directory when the account is %s', async (source) => {
    const s = await setup()
    const { runner } = await makeRunner()
    const account = join(await tempDir(), 'claude-override')
    vi.stubEnv('CLAUDE_CONFIG_DIR', source === 'selected' ? join(await tempDir(), 'inherited') : account)
    process.env.FAKE_PLAN = JSON.stringify({ loginRequired: true, expectedAccount: account })
    const original = request(s, 'claude', await hashOf(s.stage))
    const started = await runner.start({
      ...original,
      worker: { type: 'cli', choice: { tool: 'claude', account: source === 'selected' ? account : null, model: null, effort: null } }
    })
    if (!started.ok) throw new Error(started.error)
    const failed = await runner.settled(started.run.runId)
    expect(failed).toMatchObject({ state: 'failed', accountOverride: account, failure: { detail: expect.stringContaining('Not logged in') } })
  })

  it('numbers runs per library and closes runs an earlier app session left going', async () => {
    const s = await setup()
    const { runner } = await makeRunner()
    process.env.FAKE_PLAN = JSON.stringify({ edits: [], waitAfterFirstMs: 0 })
    const a = await runner.start(request(s, 'claude', null, { kind: 'check', question: '눈이 보이나요?' }))
    if (!a.ok) throw new Error(a.error)
    await runner.settled(a.run.runId)
    const b = await runner.start(request(s, 'claude', null))
    if (!b.ok) throw new Error(b.error)
    expect(b.run.number).toBe(a.run.number + 1)
    await runner.settled(b.run.runId)
    // An app that quit while a run was going: its record says running.
    const file = join(s.stage.asset.dir, 'runs', b.run.runId, 'run.json')
    const record = JSON.parse(await readFile(file, 'utf8'))
    record.view.state = 'running'
    await (await import('node:fs/promises')).writeFile(file, JSON.stringify(record))
    const later = (await makeRunner()).runner
    const runs = await later.assetRuns(s.lib.root, s.assetId)
    expect(runs.map((r) => r.number)).toEqual([b.run.number, a.run.number])
    expect(runs[0]).toMatchObject({ state: 'failed', failure: { reason: '앱이 꺼져 실행이 끝난 것을 확인하지 못했습니다.' } })
  })
})

describe('runner: the stage functions it calls', () => {
  it.each([
    { extraStart: false, truncated: false },
    { extraStart: false, truncated: true },
    { extraStart: true, truncated: true }
  ])('agy 시안 2장 중복 시작과 후보 수집 (초과 $extraStart, 잘린 PNG $truncated)', async ({ extraStart, truncated }) => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, gameId: null, name: '물약', request: '빛나는 물약',
      settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } }
    })
    const dir = await tempDir()
    const agy = join(dir, 'agy')
    await copyFile(resolve(__dirname, '../fixtures/fake-agy.mjs'), agy)
    await chmod(agy, 0o755)
    const first = await writeSamplePng(dir)
    const second = join(dir, 'second.png')
    const bytes = await readFile(first)
    await writeFile(second, truncated ? bytes.subarray(0, 40) : bytes)
    const plan = join(dir, 'plan.json')
    await writeFile(plan, JSON.stringify({ pictures: [first, second], repeatStart: true, extraStart }))
    vi.stubEnv('AIXEL_AGY_BRAIN', dir)
    vi.stubEnv('AIXEL_FAKE_AGY_PLAN', plan)
    const runner = createRunner({
      bridge: stagesBridge(async () => ({ agyDraw: true }), () => {}), keys: new KeyRing(),
      mcpUrl: async () => '', toolPaths: { agy, claude: FAKE, codex: FAKE }
    })
    const started = await runner.start({
      target: { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' },
      task: { kind: 'stage', design: { count: 2 } }, seenDraftHash: null,
      worker: { type: 'cli', choice: { tool: 'agy', account: null, model: null, effort: null } }
    })
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run
    const run = await runner.settled(runId)
    if (!run) throw new Error('시안 실행 기록이 없습니다.')
    const count = extraStart ? 3 : 2
    expect(run.progress.generation).toEqual({ count: null, limit: 2, started: count, attempted: count })
    const folder = join(asset.dir, 'runs', runId)
    expect(await readFile(join(folder, 'work/out/candidate-2.png'))).toEqual(await readFile(second))
    if (truncated && !extraStart) {
      expect(run.state).toBe('failed')
      expect(await runner.result(runId)).toBeNull()
      return
    }
    expect(run).toMatchObject({ state: 'done', decision: 'accepted', failure: null, progress: { done: truncated ? 1 : 2 } })
    expect((await runner.result(runId))?.candidateIds).toHaveLength(truncated ? 1 : 2)
    if (!extraStart) {
      expect(run.progress.designNotice).toBeUndefined()
      return
    }
    expect(run.progress.designNotice).toContain('추가 생성이 시작돼 비용이 들었을 수 있습니다.')
    expect(run.progress.designNotice).toContain('미확인')
    expect(await readFile(join(folder, 'activity.log'), 'utf8')).toContain('out/candidate-2.png')
  }, 12_000)

  it('01 시안 세 장을 저장하고 네 번째 완료 신호로 멈추면 후보 세 장과 원본 네 장을 남긴다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, gameId: null, name: '물약', request: '빛나는 물약',
      settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } }
    })
    const dir = await tempDir()
    vi.stubEnv('CODEX_HOME', dir)
    const png = await writeSamplePng(dir)
    const generatedOriginals = Array<string>(4).fill(png)
    process.env.FAKE_PLAN = JSON.stringify({
      generatedOriginals, savedOriginals: generatedOriginals.slice(0, 3), holdMs: 30_000,
      codexEvents: generatedOriginals.map((_, i) => ({ event: {
        type: 'item.completed', item: { type: 'tool_call', tool: 'image_generation', id: String(i) }
      } }))
    })
    const { runner } = await makeRunner({ bridge: stagesBridge(async () => ({}), () => {}) })
    const started = await runner.start({
      target: { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' },
      task: { kind: 'stage', design: { count: 3 } }, seenDraftHash: null,
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
    })
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run
    const run = await runner.settled(runId)
    expect(run).toMatchObject({ state: 'done', decision: 'accepted', progress: { done: 3, total: 3,
      designNotice: expect.stringMatching(/요청 3장 중 3장.*이미 4장을 생성.*비용.*원본 4장/) } })
    expect((await runner.result(runId))?.candidateIds).toHaveLength(3)
    expect(await readdir(join(asset.dir, 'runs', runId, 'work/out/originals'))).toHaveLength(4)
  })

  it.each([1, 3])('01 시안 %i장 요청에서 그리고도 저장하지 않은 그림을 메모와 함께 후보로 되살린다', async (count) => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, gameId: null, name: '물약', request: '빛나는 물약',
      settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } }
    })
    const dir = await tempDir()
    vi.stubEnv('CODEX_HOME', dir)
    const png = await writeSamplePng(dir)
    const filled = blankImage(4, 4)
    for (let i = 0; i < 16; i++) setPixel(filled, i % 4, Math.floor(i / 4), '#334455')
    const opaque = join(dir, 'opaque.png')
    await writeFile(opaque, encodePng(filled))
    const generatedOriginals = count === 1 ? [png] : [png, opaque, png]
    const answer = '방향이 맞지 않아 저장하지 않았습니다.'
    process.env.FAKE_PLAN = JSON.stringify({
      generatedOriginals,
      codexEvents: [
        ...generatedOriginals.map((_, i) => ({ event: { type: 'item.completed', item: { type: 'tool_call', tool: 'image_generation', id: String(i) } } })),
        { event: { type: 'item.completed', item: { type: 'agent_message', text: answer } } },
        { event: { type: 'turn.completed' } }
      ]
    })
    const { runner } = await makeRunner({ bridge: stagesBridge(async () => ({}), () => {}) })
    const started = await runner.start({
      target: { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' },
      task: { kind: 'stage', design: { count } }, seenDraftHash: null,
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
    })
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run
    // The one with a filled background breaks the candidate rule: it stays out, the other two come in.
    const restored = count === 1 ? 1 : 2
    expect(await runner.settled(runId)).toMatchObject({ state: 'done', decision: 'accepted', progress: {
      done: restored, total: count, designNotice: expect.stringContaining('AI가 저장하지 않은 그림을 되살렸습니다.')
    } })
    const candidates = await readCandidates(asset)
    expect(candidates).toHaveLength(restored)
    const original = await readFile(png)
    for (const { blob, note } of candidates) {
      expect(await asset.blobs.get({ hash: blob, ext: 'png' })).toEqual(original)
      expect(note).toBe(`AI가 저장하지 않은 그림을 되살렸습니다. 방향과 내용을 확인한 뒤 고르세요.\n${answer}`)
    }
    const log = await readFile(join(asset.dir, 'runs', runId, 'activity.log'), 'utf8')
    expect(log.includes('candidate-2.png을 후보에서 뺐습니다')).toBe(count === 3)
  })

  // As codex-cli 0.179 reports it: the refused call ends like a drawn one on stdout, only stderr says 429.
  const refusal = (message: string, code = 'rate_limit_exceeded') => ({ stderr: `ERROR codex_core::tools::router: error=image generation failed: http 429 Too Many Requests: Some("{ \\"message\\": \\"${message}\\", \\"code\\": \\"${code}\\" }")` })
  const perMinute = refusal('Rate limit reached for gpt-image-2-codex on tokens per min (TPM): Limit 300000000, Used 300000000. Please try again in 806ms.')
  const weekly = refusal('You have hit your weekly usage limit. Please try again in 3d4h.', 'usage_limit_reached')

  it.each([
    ['분당 한도로 거절된 그림은 한 번 더 불러도 멈추지 않는다', [1, perMinute, 1], false],
    ['한 번 더 부른 것도 거절되면 세 번째부터 멈춘다', [1, perMinute, 1, perMinute, 1], true],
    ['주간 한도로 거절된 뒤 다시 부르면 초과로 멈춘다', [1, weekly, 1], true],
    ['거절 없이 더 그리면 지금처럼 멈춘다', [1, 1], true]
  ] as const)('01 시안 1장 요청: %s', async (_name, steps, stopped) => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, gameId: null, name: '물약', request: '빛나는 물약',
      settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } }
    })
    const dir = await tempDir()
    vi.stubEnv('CODEX_HOME', dir)
    process.env.FAKE_PLAN = JSON.stringify({
      savedOriginal: await writeSamplePng(dir), holdMs: stopped ? 20_000 : 0,
      codexEvents: [
        ...steps.flatMap((step, i): object[] => step === 1 ? ['item.started', 'item.completed'].map((type) => (
          { delayMs: 150, event: { type, item: { type: 'tool_call', tool: 'image_generation', id: `g${i}` } } })) : [{ ...step }]),
        ...(stopped ? [] : [{ event: { type: 'turn.completed' } }])
      ]
    })
    const { runner } = await makeRunner({ bridge: stagesBridge(async () => ({}), () => {}) })
    const started = await runner.start({
      target: { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' },
      task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null,
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
    })
    if (!started.ok) throw new Error(started.error)
    const ended = await runner.settled(started.run.runId)
    expect(ended?.state).toBe('done')
    const progress = ended!.progress
    expect(progress.generationNotice?.includes('초과 생성 시도를 멈췄습니다') ?? false).toBe(stopped)
    if (!stopped) expect(progress.generation).toMatchObject({ count: 1, limit: 1 })
    const log = await readFile(join(asset.dir, 'runs', started.run.runId, 'activity.log'), 'utf8')
    expect(log.includes('이미지 서버가 바빠')).toBe(steps.some((step) => step === perMinute))
  })

  it('01 design: the pictures the run left become candidates, with where they came from', async () => {
    const s = await setup()
    const added: { file: string; runId: string; tool?: string; fromCandidate?: string }[] = []
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (request) => ({ ...(await defaultBridge.prepare({ ...request, task: { kind: 'check', question: '-' } })), task: request.task, aiDraft: null }),
      prepareDesignRun: async (_p, runDir) => ({ prompt: `시안 2장을 ${runDir}/out에`, count: 2 }),
      readDesignOutputs: async (_p, runDir) => [{ file: `${runDir}/out/candidate-1.png` }, { file: `${runDir}/out/candidate-2.png`, fromCandidate: 'c1' }],
      appendDesignCandidates: async (_t, candidates, guard) => {
        guard?.()
        added.push(...candidates)
        return candidates.map((_c, i) => ({ id: `n${i + 1}` }))
      }
    }
    const { runner } = await makeRunner({ bridge })
    process.env.FAKE_PLAN = JSON.stringify({ edits: [] })
    const started = await runner.start({ ...request(s, 'codex', null, { kind: 'redo', redo: { kind: 'reason', reason: '더 밝게' }, design: { count: 2, fromCandidate: 'c3' } }), target: { root: s.lib.root, assetId: s.assetId, stageId: '01-design' } })
    if (!started.ok) throw new Error(started.error)
    const ended = await runner.settled(started.run.runId)
    expect(ended).toMatchObject({ state: 'done', decision: 'accepted', progress: { done: 2, total: 2 } })
    expect(added.map((c) => [c.tool, c.fromCandidate])).toEqual([['codex', 'c3'], ['codex', 'c1']])
    expect((await runner.result(started.run.runId))?.candidateIds).toEqual(['n1', 'n2'])
  })

  it('01 design: 먼저 온 시안만 남고, 멈춘 실행이 나중에 낸 그림은 후보에 섞이지 않는다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, name: '물약', gameId: null, request: '빛나는 물약', settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } }
    })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const dirs: string[] = []
    let drawing: (() => void) | null = null
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (r) => ({ target: r.target, task: r.task, aiDraft: null } as never),
      prepareDesignRun: async (_p, runDir) => { dirs.push(runDir); drawing?.(); return { prompt: '시안', count: 1 } },
      readDesignOutputs: async (_p, runDir) => {
        const image = blankImage(32, 32)
        setPixel(image, dirs.indexOf(runDir), 5, RED)
        await writeFile(join(runDir, 'late.png'), encodePng(image))
        return [{ file: join(runDir, 'late.png') }]
      },
      appendDesignCandidates: appendDesignCandidates as never
    }
    delete (bridge as Partial<StageBridge>).verifyStageInputs
    const { runner } = await makeRunner({ bridge, termDelayMs: 1500 })
    const ask = { target, task: { kind: 'stage' as const, design: { count: 1, fromCandidate: null } }, seenDraftHash: null,
      worker: { type: 'cli' as const, choice: { tool: 'codex' as const, account: null, model: null, effort: null } } }
    process.env.FAKE_PLAN = JSON.stringify({ edits: [] })
    const first = await runner.start(ask as never)
    if (!first.ok) throw new Error(first.error)
    expect(await runner.settled(first.run.runId)).toMatchObject({ state: 'done' })
    const [kept] = await readCandidates(asset)
    await pickCandidate(target, kept.id)
    const ready = new Promise<void>((resolve) => { drawing = resolve })
    const second = await runner.start(ask as never)
    if (!second.ok) throw new Error(second.error)
    await ready
    await runner.cancel(second.run.runId)
    expect(await runner.settled(second.run.runId)).toMatchObject({ state: 'canceled' })
    expect(new Set(dirs).size).toBe(2)
    expect(await readCandidates(asset)).toEqual([kept])
    expect(kept.runId).toBe(first.run.runId)
  })

  it('01 design: Codex gets image generation and the run workspace; checks keep the MCP prompt and read-only sandbox', () => {
    const spec: LaunchSpec = {
      prompt: '단계 지침', cwd: '/run/work', mcpUrl: 'http://localhost', token: 'token', design: false, write: [], commands: [],
      choice: { tool: 'codex', model: null, effort: null, account: null }
    }
    const drawing = codexArgs({ ...spec, design: true, write: [spec.cwd] })
    expect(drawing.slice(drawing.indexOf('--enable'), drawing.indexOf('--enable') + 2)).toEqual(['--enable', 'image_generation'])
    expect(drawing.slice(drawing.indexOf('-s'), drawing.indexOf('-s') + 4)).toEqual(['-s', 'workspace-write', '-C', spec.cwd])
    expect(drawing).not.toContain('--add-dir')
    expect(drawing.at(-1)).toContain('내장 이미지 생성 도구 image_gen')

    const check = codexArgs(spec)
    expect(check).not.toContain('image_generation')
    expect(check).toContain('read-only')
    for (const args of [drawing, check]) {
      expect(args).toContain('developer_instructions="이 실행에는 개인 규칙과 개인 스킬을 적용하지 않습니다."')
    }
    expect(check.at(-1)).toContain('그림은 aixel MCP 도구로만 읽고 고칩니다.')
  })

  it.each([
    { tool: 'codex', completed: false, reason: 'Codex의 그림 생성이 확인되지 않았습니다.' },
    { tool: 'codex', completed: true, reason: 'Codex의 그림 생성 도구는 완료됐지만 등록할 시안이 없습니다.' },
    { tool: 'codex', completed: false, written: true, reason: 'Codex 실행에 그림 파일이 남았지만 등록할 시안이 없습니다.' },
    { tool: 'claude', completed: true, reason: 'Claude의 그림 생성 명령은 완료됐지만 등록할 시안이 없습니다.' },
    { tool: 'agy', completed: false, reason: 'agy의 그림 생성이 확인되지 않았습니다.' }
  ] as const)('01 design: $tool without candidates, completed=$completed, written=$written', async ({ tool, completed, reason, ...evidence }) => {
    const s = await setup()
    const folder = await tempDir()
    const gen = join(folder, 'gen.sh')
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (request) => ({ ...(await defaultBridge.prepare({ ...request, task: { kind: 'check', question: '-' } })), task: request.task, aiDraft: null }),
      prepareDesignRun: async () => ({ prompt: '시안을 그립니다', count: 2, ...(tool === 'claude' && { command: [gen, folder, '2'] }) }),
      readDesignOutputs: async () => [],
      appendDesignCandidates: async () => { throw new Error('시안이 없으면 부르지 않습니다') }
    }
    let agyPath: string | undefined
    if (tool === 'agy') {
      const dir = await tempDir()
      agyPath = join(dir, 'agy')
      await copyFile(resolve(__dirname, '../fixtures/fake-agy.mjs'), agyPath)
      await chmod(agyPath, 0o755)
      const plan = join(dir, 'plan.json')
      await writeFile(plan, '{}')
      vi.stubEnv('AIXEL_AGY_BRAIN', dir)
      vi.stubEnv('AIXEL_FAKE_AGY_PLAN', plan)
    }
    const { runner } = await makeRunner({ bridge, agyPath })
    const message = '그린 그림이 정면에 가까워 등록하지 않았습니다.'
    const image = { id: 'draw', type: 'tool_call', tool: 'image_generation' }
    process.env.FAKE_PLAN = JSON.stringify({
      message,
      savedOriginal: 'written' in evidence ? await writeSamplePng(folder) : undefined,
      codexEvents: [
        { event: { type: 'item.started', item: image } },
        { event: { type: 'item.completed', item: completed ? image : { ...image, error: '도구 실패' } } },
        { event: { type: 'item.completed', item: { type: 'agent_message', text: message } } },
        { event: { type: 'turn.completed' } }
      ],
      claudeEvents: [
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'draw', name: 'Bash', input: { command: `"${gen}" "${folder}" 2` } }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'draw', content: '도구 종료' }] } }
      ]
    })
    const started = await runner.start({ ...request(s, tool, null, { kind: 'stage' }), target: { root: s.lib.root, assetId: s.assetId, stageId: '01-design' } })
    if (!started.ok) throw new Error(started.error)
    expect(await runner.settled(started.run.runId)).toMatchObject({
      state: 'failed', failure: { code: 'result-missing', reason, detail: tool === 'agy' ? '가짜 agy가 0장을 그렸습니다.' : message }
    })
    expect(await runner.result(started.run.runId)).toBeNull()
  })

  it('a stage script runs in the same queue; its result is accepted through the stage after a restart', async () => {
    const s = await setup()
    const accepted: string[] = []
    const draft = (await s.stage.readDraft()).document
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (request) => ({ ...(await defaultBridge.prepare({ ...request, task: { kind: 'check', question: '-' } })), task: request.task, aiDraft: null }),
      serializePreparedRun: (p) => ({ from: 'json', assetId: p.target.assetId }),
      restorePreparedRun: async (raw) => {
        if (raw === null || typeof raw !== 'object' || !('from' in raw) || raw.from !== 'json') throw new Error('bad prepared.json')
        return { ...(await defaultBridge.prepare(request(s, 'claude', null, { kind: 'check', question: 'restored' }))) }
      },
      runPixelStage: async (_p, _dir, o) => {
        o.progress('칸에 맞추는 중', 1, 2)
        return { document: { ...draft, palette: [...draft.palette] } }
      },
      parseScriptResult: (raw) => {
        if (raw === null || typeof raw !== 'object' || !('document' in raw)) throw new Error('bad result')
        return { document: raw.document as PixelDocument }
      },
      acceptPixelStage: async (p, _r, runId) => {
        accepted.push(`${p.task.kind === 'check' ? p.task.question : p.task.kind}:${runId}`)
      }
    }
    const { runner } = await makeRunner({ bridge })
    const started = await runner.start({ ...request(s, 'claude', null, { kind: 'stage' }), worker: { type: 'app', job: 'script', name: '픽셀 변환' } })
    if (!started.ok) throw new Error(started.error)
    expect(await runner.settled(started.run.runId)).toMatchObject({ state: 'done', decision: 'waiting', progress: { done: 1, total: 2 } })
    // The app restarts: the prepared values come back from prepared.json, not from preparing anew.
    const later = (await makeRunner({ bridge })).runner
    await later.assetRuns(s.lib.root, s.assetId)
    const result = await later.result(started.run.runId)
    if (!result) throw new Error('no result')
    const done = await later.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })
    expect(done.ok).toBe(true)
    expect(accepted).toEqual([`restored:${started.run.runId}`])
  })
})

describe('runner: stage runs without the aixel server (motion drawing and review)', () => {
  it.each(['app', 'cli'] as const)('compares the joints from the start and end of a %s run after a concurrent edit', async (worker) => {
    const s = await setup()
    const base = (await s.stage.readDraft()).document
    const stage = new StageStore<PixelDocument>(s.stage.asset, '05-joints')
    const rigAt = (x: number): PixelDocument => ({
      ...base,
      layers: [...base.layers, {
        id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {},
        skeleton: {
          body: 'custom', groundY: 3, height: 3,
          bones: [
            { id: 'root', parent: null, pivot: { x, y: 1 }, radius: 1, partId: 'root' },
            { id: 'arm', parent: 'root', pivot: { x, y: 2 }, radius: 1, partId: 'arm' }
          ],
          ik: { hand: { bones: ['root', 'arm'], end: { x, y: 3 }, bend: 1 } }, tips: {}, rest: null
        }
      }]
    })
    await stage.createDraft(rigAt(worker === 'app' ? 0 : 1), 'human')
    const runRequest = request({ ...s, stage }, 'claude', await hashOf(stage), { kind: 'stage' })
    runRequest.target.stageId = stage.stageId
    const readOnly = { ...runRequest, task: { kind: 'check', question: '관절' } } satisfies RunStartRequest
    const finish = async () => {
      await stage.replaceDraft(rigAt(3), 'human', { inputs: [], startedFrom: null }, await stage.readDraft())
      return rigAt(2)
    }
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (r) => r.worker.type === 'app'
        ? { ...(await defaultBridge.prepare(readOnly)), task: r.task, baseDocument: rigAt(1) }
        : defaultBridge.prepare(r),
      runPixelStage: async () => ({ document: await finish() }),
      prepareStageCli: async () => ({ prompt: '관절을 옮겨 주세요', write: true }),
      completeStageCli: finish,
      serializePreparedRun: (p) => p.baseDocument ?? null,
      restorePreparedRun: async (raw) => ({ ...(await defaultBridge.prepare(readOnly)), baseDocument: parsePixelDocument(raw) }),
      parseScriptResult: (raw) => {
        if (raw === null || typeof raw !== 'object' || !('document' in raw)) throw new Error('bad result')
        return { document: parsePixelDocument(raw.document) }
      }
    }
    if (worker === 'app') runRequest.worker = { type: 'app', job: 'script', name: '관절' }
    const { runner } = await makeRunner({ bridge })
    process.env.FAKE_PLAN = JSON.stringify({ expectedEffort: 'medium' })
    const started = await runner.start(runRequest)
    if (!started.ok) throw new Error(started.error)
    expect(await runner.settled(started.run.runId)).toMatchObject({ state: 'done', decision: 'waiting' })
    const reopened = (await makeRunner({ bridge })).runner
    await reopened.assetRuns(s.lib.root, s.assetId)
    const snapshot = (x: number) => ({
      width: base.width, height: base.height,
      bones: [{ id: 'root', parent: null, pivot: { x, y: 1 } }, { id: 'arm', parent: 'root', pivot: { x, y: 2 } }],
      ikEnds: [{ id: 'hand', boneId: 'arm', point: { x, y: 3 } }], tips: {}, partCount: 0
    })
    const result = await reopened.result(started.run.runId)
    expect(result?.jointComparison).toEqual({ before: snapshot(1), after: snapshot(2) })
    expect(result?.draftHash).toBe(documentHash(rigAt(3)))
  })

  it('keeps a cancellation received during the final draft write after the last guard', async () => {
    const s = await setup()
    const document = (await s.stage.readDraft()).document
    let cancel: ReturnType<Runner['cancel']> | undefined
    const { runner } = await makeRunner({ bridge: {
      ...defaultBridge,
      prepareStageCli: async () => ({ prompt: '시트', write: true }),
      completeStageCli: async (_p, _dir, _message, _guard, _first, runId) => {
        const original = StageStore.prototype.replaceDraft
        vi.spyOn(StageStore.prototype, 'replaceDraft').mockImplementationOnce(async function (this: typeof StageStore.prototype, ...args) {
          const result = await original.call(this, ...args)
          cancel = runner.cancel(runId!)
          return result
        })
        return document
      }
    } })
    try {
      const started = await runner.start(request(s, 'claude', await hashOf(s.stage)))
      if (!started.ok) throw new Error(started.error)
      const ended = await runner.settled(started.run.runId)
      expect(await cancel).toMatchObject({ ok: true, run: { state: 'canceled' } })
      expect(ended).toMatchObject({ state: 'canceled' })
      const later = (await makeRunner()).runner
      expect((await later.assetRuns(s.lib.root, s.assetId))[0]).toMatchObject({ state: 'canceled' })
      expect(await later.result(started.run.runId)).toBeNull()
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('a drawn document goes into the AI draft and is taken into the stage draft', async () => {
    const s = await setup()
    const base = (await s.stage.readDraft()).document
    // The picture the stage builds from the run folder: the draft with one more red cell.
    await createAiDraft(s.stage.asset, '04-touch', 'drawn', base)
    const drawn = openAiDraft(s.stage.asset, '04-touch', 'drawn')
    await paint(drawn, 0, 0, null, RED, 'run:drawn')
    const document = (await drawn.readDraft()).document
    const bridge: StageBridge = {
      ...defaultBridge,
      prepareStageCli: async () => ({ prompt: '시트를 그려 주세요', write: true }),
      completeStageCli: async (_p, _dir, _message, guard, _first, _id, note) => {
        guard()
        note?.('3번 컷이 비었습니다.')
        return document
      }
    }
    const { runner } = await makeRunner({ bridge })
    const started = await runner.start(request(s, 'claude', await hashOf(s.stage)))
    if (!started.ok) throw new Error(started.error)
    const ended = await runner.settled(started.run.runId)
    expect(ended).toMatchObject({ failure: null, state: 'done', decision: 'waiting' })
    expect(ended?.message).toContain('3번 컷이 비었습니다.')
    const result = await runner.result(started.run.runId)
    if (!result) throw new Error('no result')
    const done = await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })
    expect(done.ok).toBe(true)
    expect(await cell(s.stage, 0, 0)).toBe(RED)
  })

  it.each(['codex', 'claude'] as const)('%s receives the selected wall design in a 01 review', async (tool) => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, gameId: null, name: '돌담', request: '돌로 쌓은 담',
      settings: { kind: 'wall', wall: { view: 'quarter', tileSize: 16, height: 2, layout: 6, actor: null } }
    })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const image = blankImage(128, 128)
    setPixel(image, 20, 20, RED)
    const selected = encodePng(image)
    setPixel(image, 20, 20, BLUE)
    const [candidate] = await appendDesignCandidates(target, [{ bytes: selected }, { bytes: encodePng(image) }])
    const picked = await pickCandidate(target, candidate.id)
    if (!picked.draft) throw new Error('시안 작업본이 없습니다')
    await confirmStage(target, picked.draft.documentHash)

    await chmod(FAKE, 0o755)
    const runner = createRunner({
      bridge: stagesBridge(async () => ({}), () => {}), keys: new KeyRing(),
      mcpUrl: async () => { throw new Error('그림 검토는 MCP를 사용하지 않습니다') }, toolPaths: { claude: FAKE, codex: FAKE }
    })
    const imageFile = 'selected-design.png'
    process.env.FAKE_PLAN = JSON.stringify({ expectedImage: imageFile, expectedEffort: 'medium', message: '벽 실루엣을 확인했습니다' })
    const started = await runner.start({
      target, task: { kind: 'check', question: '벽 조각이 자연스러운가' }, seenDraftHash: picked.draft.documentHash,
      worker: { type: 'cli', choice: { tool, account: null, model: null, effort: null } }
    })
    if (!started.ok) throw new Error(started.error)
    const ended = await runner.settled(started.run.runId)
    const runDir = join(asset.dir, 'runs', started.run.runId)
    const output = await readFile(join(runDir, 'output.log'), 'utf8')
    expect(ended, output).toMatchObject({ failure: null, state: 'done', decision: 'accepted' })
    expect(await readFile(join(runDir, 'work', imageFile))).toEqual(selected)
  })
})

describe('runner: picture-only reviews must see their pictures', () => {
  const lookRun = async (tool: 'claude' | 'codex', plan: Record<string, unknown>) => {
    const s = await setup()
    const picture = await writeSamplePng(await tempDir())
    const bridge: StageBridge = {
      ...defaultBridge,
      prepare: async (request) => ({ ...(await defaultBridge.prepare({ ...request, task: { kind: 'check', question: '-' } })), task: request.task, aiDraft: null }),
      prepareStageCli: async () => ({ prompt: '그림만 보고 답해 주세요', imagesOnly: true, images: [picture] }),
      completeStageCli: async () => null
    }
    process.env.FAKE_PLAN = JSON.stringify(plan)
    const { runner } = await makeRunner({ bridge })
    const started = await runner.start(request(s, tool, null, { kind: 'check', question: '자연스러운가' }))
    if (!started.ok) throw new Error(started.error)
    return runner.settled(started.run.runId)
  }

  it('claude that opened every picture ends as usual', async () => {
    expect(await lookRun('claude', {})).toMatchObject({ failure: null, state: 'done' })
  })

  it('claude that never opened a picture fails with the picture named, not as a finding', async () => {
    const ended = await lookRun('claude', { skipRead: true, message: '{"ok":false,"note":"첨부된 그림이 없습니다"}' })
    expect(ended).toMatchObject({ state: 'failed', failure: { reason: '검토 모델이 그림을 보지 못해 판단하지 않았습니다.' } })
    expect(ended?.failure?.detail).toMatch(/^열지 않은 그림 1장: .+\.png$/)
  })

  it('a review that says it could not see the pictures fails with its reason (codex too)', async () => {
    const ended = await lookRun('codex', { message: '그림을 볼 수 없음: 첨부가 비어 있습니다' })
    expect(ended).toMatchObject({ state: 'failed', failure: { reason: '검토 모델이 그림을 보지 못해 판단하지 않았습니다.', detail: '첨부가 비어 있습니다' } })
  })

  it('a Read error that was never undone stays in the detail when claude then stops for another reason', async () => {
    const ended = await lookRun('claude', { readError: 'File does not exist.' })
    expect(ended).toMatchObject({ state: 'failed', failure: { reason: 'AI가 일을 끝내지 못하고 멈췄습니다.' } })
    expect(ended?.failure?.detail).toMatch(/^최대 턴 수에 도달해 멈췄습니다\. · 열지 못한 그림 1장: .+\.png\(File does not exist\.\)$/)
  })

  it('a Read error stays in the detail when claude exits 0 without an end report', async () => {
    const ended = await lookRun('claude', { readError: 'File does not exist.', noEnd: true })
    expect(ended).toMatchObject({ state: 'failed', failure: { reason: '프로그램이 끝 보고 없이 끝났습니다.' } })
    expect(ended?.failure?.detail).toMatch(/열지 못한 그림 1장: .+\.png\(File does not exist\.\)$/)
  })
})

describe('runner: owners, overlapping starts, decisions cut short (review)', () => {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const oneEdit = (waitAfterFirstMs = 0): string => JSON.stringify({ edits: [[{ x: 0, y: 0, before: null, after: RED }]], waitAfterFirstMs })
  const recordFile = (s: Setup, runId: string): string => join(s.stage.asset.dir, 'runs', runId, 'run.json')
  const rewrite = async (s: Setup, runId: string, change: (record: { view: RunView; owner: unknown }) => void): Promise<void> => {
    const record = JSON.parse(await readFile(recordFile(s, runId), 'utf8'))
    change(record)
    await writeFile(recordFile(s, runId), JSON.stringify(record))
  }

  it('two starts of the same stage at once leave one run going', async () => {
    const s = await setup()
    const { runner } = await makeRunner()
    process.env.FAKE_PLAN = oneEdit(3000)
    const [a, b] = await Promise.all([runner.start(request(s, 'claude', null)), runner.start(request(s, 'codex', null))])
    if (!a.ok || !b.ok) throw new Error('start refused')
    const going = [a.run.runId, b.run.runId].filter((id) => runner.get(id)?.state !== 'canceled')
    expect(going).toHaveLength(1)
    expect(runner.active({ root: s.lib.root, assetId: s.assetId, stageId: '04-touch' })?.runId).toBe(going[0])
    await runner.stopAll('끝')
  })

  it('W133: a list read that began while a run was being registered never takes that run for a lost one', async () => {
    const s = await setup()
    const { runner } = await makeRunner()
    process.env.FAKE_PLAN = oneEdit(1000)
    const { readJson, writeFileAtomic } = fsx
    let opened = (): void => undefined
    const gate = new Promise<void>((done) => { opened = done })
    let listing: Promise<RunView[]> | undefined
    const isRecord = (file: string): boolean => file.endsWith('/run.json')
    // The list is read between the record's save and the run's own listing, and its read ends after the start.
    const write = vi.spyOn(fsx, 'writeFileAtomic').mockImplementation(async (file, data, hooks) => {
      await writeFileAtomic(file, data, hooks)
      if (listing || !isRecord(file)) return
      let reading = (): void => undefined
      const reached = new Promise<void>((done) => { reading = done })
      vi.spyOn(fsx, 'readJson').mockImplementation(async (path) => {
        const value = await readJson(path)
        if (!isRecord(path)) return value
        reading()
        await gate
        return value
      })
      listing = runner.assetRuns(s.lib.root, s.assetId)
      await reached
    })
    try {
      const started = await runner.start(request(s, 'claude', null))
      if (!started.ok) throw new Error(started.error)
      opened()
      await listing
      await runner.assetRuns(s.lib.root, s.assetId)
      expect(await openAiDraft(s.stage.asset, '04-touch', started.run.runId).hasDraft()).toBe(true)
      expect(await runner.settled(started.run.runId)).toMatchObject({ failure: null, state: 'done', decision: 'waiting' })
    } finally {
      opened()
      write.mockRestore()
      vi.restoreAllMocks()
    }
  })

  it('a run another runner holds is shown as it is, never closed or stopped from here', async () => {
    const s = await setup()
    const owner = (await makeRunner()).runner
    process.env.FAKE_PLAN = oneEdit(2500)
    const started = await owner.start(request(s, 'claude', null))
    if (!started.ok) throw new Error(started.error)
    const ai = openAiDraft(s.stage.asset, '04-touch', started.run.runId)
    while ((await ai.readDraft()).history.done.length === 0) await sleep(50)
    const other = (await makeRunner()).runner
    expect((await other.assetRuns(s.lib.root, s.assetId))[0]).toMatchObject({ runId: started.run.runId, state: 'running' })
    expect(await ai.hasDraft()).toBe(true)
    expect(await other.cancel(started.run.runId)).toMatchObject({ ok: false })
    await owner.settled(started.run.runId)
    expect((await other.assetRuns(s.lib.root, s.assetId))[0]).toMatchObject({ state: 'done', decision: 'waiting' })
  })

  // W190: 「걷기 검토 중」 stayed for 25 minutes in one window after the other window's review had ended.
  it("tells its screens when a run another runner holds ends, without being asked again", async () => {
    const s = await setup()
    const owner = (await makeRunner()).runner
    process.env.FAKE_PLAN = oneEdit(1500)
    const started = await owner.start(request(s, 'claude', null))
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run
    const ai = openAiDraft(s.stage.asset, '04-touch', runId)
    while ((await ai.readDraft()).history.done.length === 0) await sleep(50)
    const { runner: other, changes } = await makeRunner()
    expect((await other.queue(s.lib.root)).running).toMatchObject([{ runId }])
    await owner.settled(runId)
    await vi.waitFor(() => expect(changes.at(-1)).toMatchObject({ runId, state: 'done' }), { timeout: 8000, interval: 50 })
    expect((await other.queue(s.lib.root)).running).toEqual([])
    // Nothing is going any more, so nothing more is said.
    const said = changes.length
    await sleep(2500)
    expect(changes).toHaveLength(said)
  }, 15_000)

  it("another process's run is closed only after that process is gone", async () => {
    const s = await setup()
    const { runner } = await makeRunner()
    process.env.FAKE_PLAN = oneEdit()
    const started = await runner.start(request(s, 'claude', null))
    if (!started.ok) throw new Error(started.error)
    await runner.settled(started.run.runId)
    const child = spawn('sleep', ['30'], { stdio: 'ignore' })
    const spawnedAt = Date.now()
    await rewrite(s, started.run.runId, (record) => {
      record.view.state = 'running'
      record.view.progress.generation = { count: 2, limit: 1 }
      record.owner = { pid: child.pid, processStartedAt: spawnedAt, runner: 'elsewhere' }
    })
    const ai = openAiDraft(s.stage.asset, '04-touch', started.run.runId)
    const later = (await makeRunner()).runner
    expect((await later.assetRuns(s.lib.root, s.assetId))[0]).toMatchObject({ state: 'running' })
    expect(await ai.hasDraft()).toBe(true)
    const exited = new Promise((r) => child.once('exit', r))
    child.kill('SIGKILL')
    await exited
    expect((await later.assetRuns(s.lib.root, s.assetId))[0]).toMatchObject({
      state: 'failed', failure: { reason: '앱이 꺼져 실행이 끝난 것을 확인하지 못했습니다.' },
      progress: { generation: { count: 2, limit: 1 } }
    })
    expect(await ai.hasDraft()).toBe(false)
  })

  it('a take-in the app stopped before saving its decision is recorded as accepted on the next read', async () => {
    const s = await setup()
    const { runner } = await makeRunner()
    process.env.FAKE_PLAN = oneEdit()
    const started = await runner.start(request(s, 'claude', null))
    if (!started.ok) throw new Error(started.error)
    await runner.settled(started.run.runId)
    const result = await runner.result(started.run.runId)
    if (!result) throw new Error('no result')
    expect((await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })).ok).toBe(true)
    // As if the app stopped right after the edit reached the stage draft.
    await rewrite(s, started.run.runId, (record) => {
      record.view.decision = 'waiting'
    })
    const later = (await makeRunner()).runner
    expect((await later.assetRuns(s.lib.root, s.assetId))[0]).toMatchObject({ decision: 'accepted' })
    expect(JSON.parse(await readFile(recordFile(s, started.run.runId), 'utf8')).view.decision).toBe('accepted')
  })

  it('a refused take-in is written to the run log, and the result keeps waiting', async () => {
    const s = await setup()
    const { runner } = await makeRunner()
    process.env.FAKE_PLAN = oneEdit()
    const started = await runner.start(request(s, 'claude', null))
    if (!started.ok) throw new Error(started.error)
    await runner.settled(started.run.runId)
    const result = await runner.result(started.run.runId)
    if (!result) throw new Error('no result')
    await paint(s.stage, 3, 0, null, DARK)
    const refused = await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })
    expect(refused.ok).toBe(false)
    expect(runner.get(started.run.runId)?.decision).toBe('waiting')
    expect((await runner.log(started.run.runId))?.lines.at(-1)?.text).toContain('받아들이지 못했습니다')
  })

  it('cutting a key twice: both wait for the save under way', async () => {
    const keys = new KeyRing()
    const key = keys.issue({ runId: 'r', libraryRoot: '/lib', assets: ['a'], stageId: '04-touch', permission: 'edit' })
    let finish = (): void => undefined
    const save = keys.track(key.token, () => new Promise<void>((r) => (finish = r)))
    const first = keys.revoke(key.token)
    let secondDone = false
    const second = keys.revoke(key.token).then((cut) => {
      secondDone = true
      return cut
    })
    await sleep(30)
    expect(secondDone).toBe(false)
    finish()
    await save
    expect(await first).toBe(true)
    expect(await second).toBe(false)
  })
})

describe('launch: the one command a Claude 01 run may call', () => {
  it('allows the picture script exactly, plainly and quoted, and nothing else', async () => {
    const { claudeArgs, claudeRuleProblem } = await import('../../src/main/runner/launch')
    const spec = { prompt: 'p', cwd: '/w', mcpUrl: 'http://127.0.0.1:1/mcp', token: 't', design: true, write: ['/w'], commands: [['/r/gen.sh', '/w', '2']], choice: { tool: 'claude' as const, account: null, model: null, effort: null } }
    const args = claudeArgs(spec)
    expect(args).toEqual(expect.arrayContaining(['Bash(/r/gen.sh /w 2)', 'Bash("/r/gen.sh" "/w" 2)']))
    expect(args.filter((a) => a.startsWith('Bash('))).toHaveLength(2)
    expect(args[args.indexOf('--append-system-prompt') + 1]).toContain('지시에 적힌 명령 하나만')
    expect(claudeRuleProblem(spec)).toBeNull()
    expect(claudeRuleProblem({ ...spec, commands: [['/r/gen.sh', '/w"; rm', '2']] })).toContain('명령에')
    expect(claudeArgs({ ...spec, design: false, write: [], commands: [] }).some((a) => a.startsWith('Bash('))).toBe(false)
  })

  it('a picture-only review lists its pictures in the prompt and may read only them', async () => {
    const { claudeArgs } = await import('../../src/main/runner/launch')
    const spec = { prompt: '자세를 보세요', cwd: '/w', mcpUrl: '', token: '', design: false, write: [], commands: [], standalone: true, imagesOnly: true,
      images: ['/w/a.png', '/w/b.png'], choice: { tool: 'claude' as const, account: null, model: null, effort: null } }
    const args = claudeArgs(spec)
    const prompt = args[args.indexOf('-p') + 1]
    expect(prompt).toContain('자세를 보세요')
    expect(prompt).toContain('- /w/a.png\n- /w/b.png')
    expect(args[args.indexOf('--append-system-prompt') + 1]).toContain('Read 도구로 모두 열어')
    expect(args.filter((a) => a.startsWith('Read('))).toEqual(['Read(//w/a.png)', 'Read(//w/b.png)'])
  })
})
