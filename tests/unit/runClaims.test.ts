import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import * as fsx from '../../src/core/fsx'
import { exists, writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { libraryPaths } from '../../src/core/library'
import { claimRun, releaseRun, renewClaim } from '../../src/core/runClaims'
import { StageStore } from '../../src/core/stage'
import { discardMotionDraft, motionStageId } from '../../src/core/stages/motions'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import { defaultBridge } from '../../src/main/runner/stageBridge'
import type { RunStartRequest } from '../../src/shared/runs'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

// issues-final 34: a run start and 「초안 버리기」 decide under one lock. A start stopped just before its run is
// listed still holds the motion: the discard is refused and the stage folder stays.
const FAKE = resolve(__dirname, '../fixtures/fake-cli.mjs')

async function motionAsset() {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const id = randomUUID()
  const stageId = motionStageId(id)
  const stage = new StageStore<PixelDocument>(asset, stageId)
  await mkdir(stage.dir, { recursive: true })
  await writeJsonAtomic(join(stage.dir, 'motion.json'), { request: { name: '걷기' } })
  await stage.createDraft((await new StageStore<PixelDocument>(asset, '04-touch').readDraft()).document, 'human')
  asset.meta.motions['걷기'] = id
  await saveAssetMeta(asset)
  return { lib, assetId, stageId, stage }
}

async function makeRunner(prepareGate?: { reached: () => void; open: Promise<void>; after?: boolean }): Promise<Runner> {
  await chmod(FAKE, 0o755)
  return createRunner({
    // Nothing is launched: every run stays queued.
    limit: 0,
    bridge: {
      ...defaultBridge,
      prepare: async (request) => {
        if (prepareGate?.after) {
          const prepared = await defaultBridge.prepare(request)
          prepareGate.reached()
          await prepareGate.open
          return prepared
        }
        prepareGate?.reached()
        await prepareGate?.open
        return defaultBridge.prepare(request)
      }
    },
    keys: new KeyRing(),
    mcpUrl: async () => '',
    toolPaths: { claude: FAKE, codex: FAKE }
  })
}

const redo = (root: string, assetId: string, stageId: string): RunStartRequest => ({
  target: { root, assetId, stageId }, task: { kind: 'redo', redo: { kind: 'reason', reason: '다시' } },
  worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, seenDraftHash: null
})

/** What the app's 「초안 버리기」 checks (main/motions.ts), without its dialog. */
const checkRuns = (runner: Runner, root: string, assetId: string) => async (_name: string, stageIds: string[], starting: Parameters<Runner['startsGoing']>[0]) => {
  const related = (await runner.assetRuns(root, assetId)).filter(({ target }) => stageIds.includes(target.stageId))
  if (await runner.startsGoing(starting) || related.some(({ state }) => state === 'queued' || state === 'running')) {
    throw new Error('동작을 만드는 중입니다. 실행을 마치거나 그만둔 뒤 버려 주세요')
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

const claimFiles = async (root: string, assetId: string): Promise<string[]> => {
  const dir = join(libraryPaths.asset(root, assetId), '.run-claims')
  return await exists(dir) ? readdir(dir) : []
}

describe('실행 시작과 동작 초안 버리기', () => {
  it('등록 직전에 멈춘 실행이 있으면 초안을 버리지 않고 단계 폴더를 남긴다', async () => {
    const { lib, assetId, stageId, stage } = await motionAsset()
    let reached: () => void = () => undefined
    const atPrepare = new Promise<void>((done) => { reached = done })
    let open: () => void = () => undefined
    const gate = new Promise<void>((done) => { open = done })
    const runner = await makeRunner({ reached, open: gate })
    try {
      const starting = runner.start(redo(lib.root, assetId, stageId))
      await atPrepare
      await expect(discardMotionDraft({ root: lib.root, assetId, stageId }, checkRuns(runner, lib.root, assetId))).rejects.toThrow('동작을 만드는 중')
      expect(await exists(stage.dir)).toBe(true)
      expect((await openAsset(lib, assetId)).meta.motions['걷기']).toBeDefined()
      open()
      const started = await starting
      expect(started).toMatchObject({ ok: true })
      expect(await claimFiles(lib.root, assetId)).toEqual([])
    } finally {
      open()
      await runner.stopAll('시험 끝')
    }
  })

  it('시작이 등록 전에 실패하면 잡아 둔 것을 풀어 초안을 버릴 수 있다', async () => {
    const { lib, assetId, stageId, stage } = await motionAsset()
    const runner = await makeRunner()
    try {
      // The person's draft moved on: the start is refused after its claim.
      const refused = await runner.start({ ...redo(lib.root, assetId, stageId), seenDraftHash: 'not-the-hash' })
      expect(refused).toMatchObject({ ok: false })
      expect(await claimFiles(lib.root, assetId)).toEqual([])
      await discardMotionDraft({ root: lib.root, assetId, stageId }, checkRuns(runner, lib.root, assetId))
      expect(await exists(stage.dir)).toBe(false)
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  it('이 프로세스에서 더는 시작 중이 아닌 실행이 남긴 것은 막지 않는다', async () => {
    const { lib, assetId, stageId, stage } = await motionAsset()
    const runner = await makeRunner()
    const asset = await openAsset(lib, assetId)
    // A claim left behind by a start of this process that is gone (its file could not be removed).
    const left = { runId: 'gone-run', stageId, owner: { pid: process.pid, processStartedAt: 0, runner: randomUUID() }, at: new Date().toISOString() }
    await mkdir(join(asset.dir, '.run-claims'), { recursive: true })
    await writeJsonAtomic(join(asset.dir, '.run-claims', 'gone-run.json'), left)
    try {
      await discardMotionDraft({ root: lib.root, assetId, stageId }, checkRuns(runner, lib.root, assetId))
      expect(await exists(stage.dir)).toBe(false)
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  it('다른 프로세스의 것은 그 프로세스가 살아 있고 갱신이 끊기지 않았을 때만 시작 중으로 본다', async () => {
    const runner = await makeRunner()
    const other = spawn('sleep', ['30'])
    try {
      const owner = { pid: other.pid!, processStartedAt: Date.now(), runner: randomUUID() }
      const claim = (minutesAgo: number) => ({ runId: 'other-run', stageId: 'motion-x', owner, at: new Date(Date.now() - minutesAgo * 60_000).toISOString() })
      expect(await runner.startsGoing([claim(0)])).toBe(true)
      // A claim its holder stopped renewing (a lease) was left behind, even with the holder alive.
      expect(await runner.startsGoing([claim(2)])).toBe(false)
      other.kill()
      await new Promise((done) => other.once('exit', done))
      expect(await runner.startsGoing([claim(0)])).toBe(false)
    } finally {
      other.kill()
      await runner.stopAll('시험 끝')
    }
  })

  // review-runrace 2: a start whose claim was taken as left behind (its lease ran out) and that goes on after the
  // motion was discarded does not write into the removed stage or list a run.
  it('준비를 마치고 멈춘 사이 초안이 지워지면 AI 작업본도 실행도 만들지 않는다', async () => {
    const { lib, assetId, stageId, stage } = await motionAsset()
    let reached: () => void = () => undefined
    const atPrepared = new Promise<void>((done) => { reached = done })
    let open: () => void = () => undefined
    const runner = await makeRunner({ reached, open: new Promise<void>((done) => { open = done }), after: true })
    try {
      const starting = runner.start(redo(lib.root, assetId, stageId))
      await atPrepared
      // Another process that took the claim as left behind.
      await discardMotionDraft({ root: lib.root, assetId, stageId }, async () => undefined)
      open()
      expect(await starting).toMatchObject({ ok: false })
      expect(await exists(stage.dir)).toBe(false)
      expect(await runner.assetRuns(lib.root, assetId)).toEqual([])
    } finally {
      open()
      await runner.stopAll('시험 끝')
    }
  })

  // review-runrace 1: work that is not a run (a rig build) holds a claim the same way.
  it('실행이 아닌 짓기도 잡아 두는 동안 초안을 버리지 않는다', async () => {
    const { lib, assetId, stageId, stage } = await motionAsset()
    const runner = await makeRunner()
    try {
      let finish: () => void = () => undefined
      let begun: () => void = () => undefined
      const started = new Promise<void>((done) => { begun = done })
      const building = runner.withStageClaim({ root: lib.root, assetId, stageId }, async () => {
        begun()
        await new Promise<void>((done) => { finish = done })
        return 'built'
      })
      await started
      await expect(discardMotionDraft({ root: lib.root, assetId, stageId }, checkRuns(runner, lib.root, assetId))).rejects.toThrow('동작을 만드는 중')
      expect(await exists(stage.dir)).toBe(true)
      finish()
      expect(await building).toBe('built')
      await discardMotionDraft({ root: lib.root, assetId, stageId }, checkRuns(runner, lib.root, assetId))
      expect(await exists(stage.dir)).toBe(false)
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  // review-runrace 8: closing the app waits for a start still preparing, and that start lists no run.
  it('앱을 닫으면 준비 중인 시작을 기다리고 실행을 등록하지 않는다', async () => {
    const { lib, assetId, stageId } = await motionAsset()
    let reached: () => void = () => undefined
    const atPrepare = new Promise<void>((done) => { reached = done })
    let open: () => void = () => undefined
    const runner = await makeRunner({ reached, open: new Promise<void>((done) => { open = done }) })
    const starting = runner.start(redo(lib.root, assetId, stageId))
    await atPrepare
    let stopped = false
    const stopping = Promise.resolve(runner.stopAll('앱 닫기')).then(() => { stopped = true })
    await new Promise((done) => setTimeout(done, 50))
    expect(stopped).toBe(false)
    open()
    await stopping
    expect(await starting).toMatchObject({ ok: false, error: '앱을 닫는 중입니다.' })
    expect(await runner.assetRuns(lib.root, assetId)).toEqual([])
    expect(await claimFiles(lib.root, assetId)).toEqual([])
  })

  // review-runrace 9: a run record that cannot be saved leaves no run in memory and no AI draft.
  it('실행 기록을 저장하지 못하면 실행과 AI 작업본을 남기지 않는다', async () => {
    const { lib, assetId, stageId, stage } = await motionAsset()
    const runner = await makeRunner()
    const write = fsx.writeFileAtomic
    const spy = vi.spyOn(fsx, 'writeFileAtomic').mockImplementation(async (file, data) => {
      if (String(file).endsWith('/run.json')) throw new Error('시험용 저장 오류')
      return write(file, data)
    })
    try {
      expect(await runner.start(redo(lib.root, assetId, stageId))).toMatchObject({ ok: false })
      spy.mockRestore()
      expect(await runner.assetRuns(lib.root, assetId)).toEqual([])
      expect(await exists(join(stage.dir, 'ai'))).toBe(false)
      await discardMotionDraft({ root: lib.root, assetId, stageId }, checkRuns(runner, lib.root, assetId))
      expect(await exists(stage.dir)).toBe(false)
    } finally {
      spy.mockRestore()
      await runner.stopAll('시험 끝')
    }
  })

  // review-runrace 10: a claim file that could not be removed is cleared by the next discard that finds it left behind.
  it('지우지 못하고 남은 claim은 다음 버리기에서 정리한다', async () => {
    const { lib, assetId, stageId } = await motionAsset()
    const runner = await makeRunner()
    const asset = await openAsset(lib, assetId)
    const left = { runId: 'gone-run', stageId, owner: { pid: process.pid, processStartedAt: 0, runner: randomUUID() }, at: new Date().toISOString() }
    await mkdir(join(asset.dir, '.run-claims'), { recursive: true })
    await writeJsonAtomic(join(asset.dir, '.run-claims', 'gone-run.json'), left)
    try {
      await discardMotionDraft({ root: lib.root, assetId, stageId }, checkRuns(runner, lib.root, assetId))
      expect(await claimFiles(lib.root, assetId)).toEqual([])
    } finally {
      await runner.stopAll('시험 끝')
    }
  })
  // review-runrace2 2: work whose claim was taken as left behind, going on after the motion was discarded, does not make
  // the stage folder again with its writes (check records, pose-overrides): they fail.
  it('claim을 쥔 짓기가 지워진 단계 폴더를 다시 만들지 않는다', async () => {
    const { lib, assetId, stageId, stage } = await motionAsset()
    const runner = await makeRunner()
    try {
      // Folders below the stage, while it is there, are made as needed.
      await runner.withStageClaim({ root: lib.root, assetId, stageId }, () => writeJsonAtomic(join(stage.dir, 'checks', 'a', 'rig.json'), {}))
      expect(await exists(join(stage.dir, 'checks', 'a', 'rig.json'))).toBe(true)
      await expect(runner.withStageClaim({ root: lib.root, assetId, stageId }, async () => {
        await rm(stage.dir, { recursive: true, force: true })
        await writeJsonAtomic(join(stage.dir, 'checks', 'rig.json'), { failures: [] })
      })).rejects.toThrow()
      expect(await exists(stage.dir)).toBe(false)
    } finally {
      await runner.stopAll('시험 끝')
    }
  })

  // review-runrace2 4: a run is listed (and so may be started by the queue) only once its records are saved.
  it('실행 기록을 저장하기 전에는 실행을 대기열에 올리지 않는다', async () => {
    const { lib, assetId, stageId } = await motionAsset()
    const runner = await makeRunner()
    const write = fsx.writeFileAtomic
    let reached: () => void = () => undefined
    const atSave = new Promise<void>((done) => { reached = done })
    let open: () => void = () => undefined
    const gate = new Promise<void>((done) => { open = done })
    vi.spyOn(fsx, 'writeFileAtomic').mockImplementation(async (file, data, hooks) => {
      if (String(file).endsWith('/run.json')) {
        reached()
        await gate
      }
      return write(file, data, hooks)
    })
    try {
      const starting = runner.start(redo(lib.root, assetId, stageId))
      await atSave
      expect(await runner.assetRuns(lib.root, assetId)).toEqual([])
      open()
      expect(await starting).toMatchObject({ ok: true })
      expect(await runner.assetRuns(lib.root, assetId)).toHaveLength(1)
    } finally {
      open()
      await runner.stopAll('시험 끝')
    }
  })

  // review-runrace2 11: a start still reading the library when the app begins closing is waited for and lists nothing.
  it('라이브러리를 읽는 중인 시작도 앱 닫기가 기다리고 실행을 남기지 않는다', async () => {
    const { lib, assetId } = await motionAsset()
    const runner = await makeRunner()
    const blocks: RunStartRequest = {
      target: { root: lib.root, assetId, stageId: 'mannequin' }, task: { kind: 'blocks', job: 'a'.repeat(64) } as RunStartRequest['task'],
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, seenDraftHash: null
    }
    const starting = runner.start(blocks)
    const stopping = runner.stopAll('앱 닫기')
    expect(stopping).toBeDefined()
    await stopping
    expect(await starting).toMatchObject({ ok: false, error: '앱을 닫는 중입니다.' })
    expect(await runner.assetRuns(lib.root, assetId)).toEqual([])
  })

  it('앱을 닫기 시작한 뒤에는 짓기를 시작하지 않는다', async () => {
    const { lib, assetId, stageId } = await motionAsset()
    const runner = await makeRunner()
    await runner.stopAll('앱 닫기')
    let ran = false
    await expect(runner.withStageClaim({ root: lib.root, assetId, stageId }, async () => { ran = true })).rejects.toThrow('앱을 닫는 중입니다.')
    expect(ran).toBe(false)
    expect(await claimFiles(lib.root, assetId)).toEqual([])
  })

  // review-runrace2 12: a renewal on its way when the claim is let go does not bring the claim back.
  it('갱신 중에 claim을 풀어도 늦은 갱신이 다시 만들지 않는다', async () => {
    const { lib, assetId } = await motionAsset()
    const dir = libraryPaths.asset(lib.root, assetId)
    const claim = { runId: 'r1', stageId: 'motion-x', owner: null, at: new Date().toISOString() }
    await claimRun(dir, claim)
    const write = fsx.writeJsonAtomic
    let reached: () => void = () => undefined
    const atWrite = new Promise<void>((done) => { reached = done })
    let open: () => void = () => undefined
    const gate = new Promise<void>((done) => { open = done })
    vi.spyOn(fsx, 'writeJsonAtomic').mockImplementation(async (file, data, hooks) => {
      if (String(file).endsWith('r1.json')) {
        reached()
        await gate
      }
      return write(file, data, hooks)
    })
    const renewing = renewClaim(dir, claim)
    await atWrite
    const releasing = releaseRun(dir, 'r1')
    await new Promise((done) => setTimeout(done, 20))
    open()
    await Promise.all([renewing, releasing])
    expect(await claimFiles(lib.root, assetId)).toEqual([])
  })

  // review-runrace2 13: a start that gets no run number (or folder) after making its AI draft leaves no AI draft.
  it('실행 번호를 받지 못하면 AI 작업본을 남기지 않는다', async () => {
    const { lib, assetId, stageId, stage } = await motionAsset()
    const runner = await makeRunner()
    const write = fsx.writeJsonAtomic
    vi.spyOn(fsx, 'writeJsonAtomic').mockImplementation(async (file, data, hooks) => {
      if (String(file).endsWith('/runs.json')) throw new Error('시험용 번호 오류')
      return write(file, data, hooks)
    })
    try {
      expect(await runner.start(redo(lib.root, assetId, stageId))).toMatchObject({ ok: false, error: '시험용 번호 오류' })
      expect(await exists(join(stage.dir, 'ai'))).toBe(false)
      expect(await claimFiles(lib.root, assetId)).toEqual([])
    } finally {
      await runner.stopAll('시험 끝')
    }
  })
})
