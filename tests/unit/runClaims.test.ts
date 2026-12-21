import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { exists, writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { libraryPaths } from '../../src/core/library'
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

async function makeRunner(prepareGate?: { reached: () => void; open: Promise<void> }): Promise<Runner> {
  await chmod(FAKE, 0o755)
  return createRunner({
    // Nothing is launched: every run stays queued.
    limit: 0,
    bridge: {
      ...defaultBridge,
      prepare: async (request) => {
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

  it('다른 프로세스의 것은 그 프로세스가 살아 있고 오래되지 않았을 때만 시작 중으로 본다', async () => {
    const runner = await makeRunner()
    const other = spawn('sleep', ['30'])
    try {
      const owner = { pid: other.pid!, processStartedAt: Date.now(), runner: randomUUID() }
      const claim = (minutesAgo: number) => ({ runId: 'other-run', stageId: 'motion-x', owner, at: new Date(Date.now() - minutesAgo * 60_000).toISOString() })
      expect(await runner.startsGoing([claim(0)])).toBe(true)
      expect(await runner.startsGoing([claim(11)])).toBe(false)
      other.kill()
      await new Promise((done) => other.once('exit', done))
      expect(await runner.startsGoing([claim(0)])).toBe(false)
    } finally {
      other.kill()
      await runner.stopAll('시험 끝')
    }
  })
})
