import { ChildProcess, spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rigPlanFailureWords } from '../../src/renderer/stage/todoRows'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { KeyRing } from '../../src/core/ai/keys'
import { importPicture } from '../../src/core/importPicture'
import * as executable from '../../src/main/runner/executable'
import { createRunner, runPictureReview } from '../../src/main/runner/runner'
import { type StageBridge, defaultBridge } from '../../src/main/runner/stageBridge'
import { DIRECTIONS_STAGE } from '../../src/shared/rig'
import { PoseRefusedError, type RunStartRequest, type RunTool, type RunView } from '../../src/shared/runs'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const FAKE = resolve(__dirname, '../fixtures/fake-cli.mjs')
const MCP_URL = 'http://127.0.0.1:9876/mcp'
const TOKEN = '42'.repeat(32)
const STOP_GRACE_MS = 257

vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  spawn: vi.fn()
}))

vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>()
  return { ...real, randomBytes: (size: number) => size === 32 ? Buffer.alloc(size, 0x42) : real.randomBytes(size) }
})

vi.mock('../../src/main/runner/executable', async (original) => ({
  ...await original<typeof import('../../src/main/runner/executable')>(),
  toolEnv: async () => ({
    PATH: '/fake/bin',
    CLAUDE_CONFIG_DIR: '/fake/inherited-claude',
    CODEX_HOME: '/fake/inherited-codex',
    AIXEL_AGY_BRAIN: '/fake/agy-brain'
  })
}))

vi.mock('../../src/main/runner/launch', async (original) => ({
  ...await original<typeof import('../../src/main/runner/launch')>(),
  codexReviewServers: async () => ['user_tools']
}))

class FakeChild extends ChildProcess {
  override readonly stdout = new PassThrough()
  override readonly stderr = new PassThrough()
  override exitCode: number | null = null

  constructor(override readonly pid: number) {
    super()
  }

  line(event: unknown): void {
    this.stdout.write(`${JSON.stringify(event)}\n`)
  }

  end(code = 0): void {
    this.exitCode = code
    this.stdout.end()
    this.stderr.end()
    this.emit('exit', code, null)
    this.emit('close', code, null)
  }
}

const spawned = vi.mocked(spawn)
const children: FakeChild[] = []

beforeEach(() => {
  children.length = 0
  spawned.mockReset().mockImplementation(() => {
    const child = new FakeChild(1200 + children.length)
    children.push(child)
    return child
  })
  vi.spyOn(process, 'kill').mockReturnValue(true)
})
afterEach(() => vi.restoreAllMocks())

async function processAt(index: number): Promise<FakeChild> {
  await vi.waitFor(() => expect(children).toHaveLength(index + 1))
  return children[index]
}

async function start(tool: RunTool, task: RunStartRequest['task'], stageId: string, overrides: Partial<StageBridge>, effort: string | null = null) {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  // review-runrace 2, 8: a motion run starts only while its motion is still listed in the asset.
  if (stageId.startsWith('motion-')) {
    asset.meta.motions['걷기'] = stageId.slice('motion-'.length)
    await saveAssetMeta(asset)
  }
  const keys = new KeyRing()
  const runner = createRunner({
    bridge: {
      ...defaultBridge,
      prepare: async (request) => ({
        ...await defaultBridge.prepare({ ...request, task: { kind: 'check', question: '시험' } }),
        task: request.task
      }),
      ...overrides
    },
    keys,
    mcpUrl: async () => MCP_URL,
    toolPaths: { [tool]: FAKE },
    stopGraceMs: STOP_GRACE_MS
  })
  const target = { root: lib.root, assetId, stageId }
  const result = await runner.start({
    target,
    worker: { type: 'cli', choice: { tool, account: tool === 'agy' ? null : `/fake/selected-${tool}`, model: tool === 'agy' ? null : 'fixture-model', effort } },
    seenDraftHash: null,
    task
  })
  if (!result.ok) throw new Error(result.error)
  const { runId } = result.run
  return { runner, runId, target, keys, cwd: join(asset.dir, 'runs', runId, 'work') }
}

describe('runner CLI launch contract', () => {
  it.each(['claude', 'codex', 'agy'] as const)('passes the %s command, arguments, environment and time limits to spawn', async (tool) => {
    const { runner, runId, keys, cwd } = await start(tool, { kind: 'stage' }, '01-design', {
      prepareDesignRun: async () => ({ prompt: '시안 요청', count: 2, command: ['/fake/gen.sh', 'draw', '2'] })
    }, 'low')
    const child = await processAt(0)
    const [command, args, options] = spawned.mock.calls[0]
    expect(command).toBe(FAKE)
    expect(options?.cwd).toBe(cwd)
    expect(keys.isLive(TOKEN)).toBe(true)
    expect({ args: args.map((arg) => arg.replaceAll(cwd, '/work')), ...options, cwd: '/work' }).toMatchSnapshot()
    if (tool === 'agy') {
      child.stderr.write(' Authentication required to continue \n')
      expect(process.kill).toHaveBeenCalledWith(-child.pid, 'SIGTERM')
      child.line({ event: 'result', result: { status: 'SUCCESS', response: '늦은 답' } })
    }
    if (tool === 'claude') child.line({ type: 'result', subtype: 'success', result: '작업 끝' })
    if (tool === 'codex') child.line({ type: 'turn.completed' })
    child.end()
    const ended = await runner.settled(runId)
    expect(keys.isLive(TOKEN)).toBe(false)
    if (tool === 'agy') {
      expect(ended).toMatchObject({ state: 'failed', worker: { choice: { effort: null } }, failure: { detail: 'agy 로그인이 필요합니다 (Authentication required).' } })
    } else {
      expect(ended).toMatchObject({ state: 'done', failure: null, accountOverride: `/fake/selected-${tool}` })
    }
  })

  it.each(['claude', 'agy'] as const)('refuses an unsupported %s launch before spawning', async (tool) => {
    const { runner, runId, keys } = await start(tool, { kind: 'stage' }, '01-design', {
      prepareDesignRun: tool === 'claude' ? async () => ({ prompt: '시안 요청', count: 1, command: ['/fake/gen.sh', '*'] }) : undefined
    })
    const expected = tool === 'claude'
      ? '명령에 Claude Code 권한 규칙으로 정확히 지정할 수 없는 글자가 있습니다: *'
      : 'agy는 그림을 새로 그리는 요청에만 쓸 수 있습니다.'
    expect(await runner.settled(runId)).toMatchObject({ state: 'failed', failure: { reason: expect.stringContaining(expected) } })
    expect(spawned).not.toHaveBeenCalled()
    expect(keys.isLive(TOKEN)).toBe(false)
  })

  it.each(['claude', 'codex'] as const)('launches direction and motion requests at medium with %s', async (tool) => {
    for (const stageId of [DIRECTIONS_STAGE, 'motion-00000000-0000-4000-8000-000000000000']) {
      const { runner, runId } = await start(tool, { kind: 'stage' }, stageId, {
        prepareStageCli: async () => ({ prompt: '새 그림 요청', command: ['/fake/gen.sh', 'draw', '1'] })
      })
      const index = stageId === DIRECTIONS_STAGE ? 0 : 1
      const child = await processAt(index)
      const [, args, options] = spawned.mock.calls[index]
      if (tool === 'claude') {
        expect(args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2)).toEqual(['--effort', 'medium'])
        expect(options?.env?.AIXEL_DRAW_EFFORT).toBe('medium')
        child.line({ type: 'result', subtype: 'success', result: '작업 끝' })
      } else {
        expect(args).toContain('model_reasoning_effort="medium"')
        child.line({ type: 'turn.completed' })
      }
      child.end()
      expect(await runner.settled(runId)).toMatchObject({ state: 'done', worker: { choice: { effort: 'medium' } } })
    }
  })
  it('keeps motion effort on redo and accepts an explicit override', async () => {
    const { runner, runId, target } = await start('codex', { kind: 'stage' }, 'motion-00000000-0000-4000-8000-000000000000', {
      prepareStageCli: async () => ({ prompt: '동작 그림 요청', command: ['/fake/gen.sh', 'draw', '1'] })
    }, 'high')
    const first = await processAt(0)
    first.line({ type: 'turn.completed' })
    first.end()
    expect(await runner.settled(runId)).toMatchObject({ state: 'done' })

    for (const [index, effort] of [null, 'low'].entries()) {
      const again = await runner.start({
        target, seenDraftHash: null,
        task: { kind: 'redo', redo: { kind: 'restart', reason: '컷 손질' } },
        worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort } }
      })
      if (!again.ok) throw new Error(again.error)
      const child = await processAt(index + 1)
      expect(spawned.mock.calls[index + 1][1]).toContain(`model_reasoning_effort="${effort ?? 'high'}"`)
      child.line({ type: 'turn.completed' })
      child.end()
      expect(await runner.settled(again.run.runId)).toMatchObject({ state: 'done', worker: { choice: { effort: effort ?? 'high' } } })
    }
  })
})

describe('runner picture review groups', () => {
  const groups = [
    { prompt: '첫째 부위 검토', images: ['one.png'] },
    { prompt: '둘째 부위 검토', images: ['two.png'] }
  ]
  const answers = ['첫째 1', '첫째 2', '둘째 1', '둘째 2']
  const reply = (child: FakeChild, answer: string): void => {
    child.line({ type: 'item.completed', item: { type: 'agent_message', text: answer } })
    child.line({ type: 'turn.completed' })
  }

  it.each(['finish', 'fail', 'cancel'])('runs groups twice in order and handles %s in the second group', async (outcome) => {
    const completeStageCli = vi.fn<NonNullable<StageBridge['completeStageCli']>>(async () => null)
    const { runner, runId, cwd } = await start('codex', { kind: 'check', question: '부위 검토' }, '06-parts', {
      prepareStageCli: async () => ({ prompt: groups[0].prompt, imagesOnly: true, reviewGroups: groups }),
      completeStageCli
    })
    const steps = outcome === 'finish' ? 4 : 3
    for (let index = 0; index < steps; index++) {
      const child = await processAt(index)
      const [, args, options] = spawned.mock.calls[index]
      const group = groups[Math.floor(index / 2)]
      expect(options?.cwd).toBe(cwd)
      expect(args).not.toContain('--ignore-user-config')
      expect(args).toContain('mcp_servers.user_tools.enabled=false')
      expect(args).toContain('model_reasoning_effort="medium"')
      expect(args).toContain('shell_tool')
      expect(args.slice(-4)).toEqual(['-i', group.images[0], '--', expect.stringContaining(`\n\n${group.prompt}`)])
      expect(runner.get(runId)?.progress).toMatchObject({ done: index, total: 4 })
      expect(completeStageCli).not.toHaveBeenCalled()
      if (index === 2 && outcome === 'fail') {
        child.line({ type: 'turn.failed', error: { message: '둘째 그룹 실패' } })
        child.end(7)
        break
      }
      if (index === 2 && outcome === 'cancel') {
        const timer = vi.spyOn(globalThis, 'setTimeout')
        const canceling = runner.cancel(runId)
        await vi.waitFor(() => expect(process.kill).toHaveBeenCalledWith(-child.pid, 'SIGTERM'))
        expect(timer).toHaveBeenCalledWith(expect.any(Function), STOP_GRACE_MS)
        reply(child, answers[index])
        child.end()
        expect(await canceling).toMatchObject({ ok: true })
        break
      }
      reply(child, answers[index])
      expect(children).toHaveLength(index + 1)
      child.end()
    }
    const ended = await runner.settled(runId)
    expect(spawned).toHaveBeenCalledTimes(steps)
    if (outcome === 'finish') {
      expect(ended).toMatchObject({ state: 'done', decision: 'accepted', message: '부위마다 그림을 따로 두 번 검토했습니다.', progress: { done: 4, total: 4 } })
      expect(completeStageCli).toHaveBeenCalledExactlyOnceWith(
        expect.anything(), cwd, answers[3], expect.any(Function), JSON.stringify(answers.slice(0, 3)), runId, expect.any(Function),
        { signal: expect.any(AbortSignal), progress: expect.any(Function) }
      )
    } else {
      expect(completeStageCli).not.toHaveBeenCalled()
      if (outcome === 'fail') expect(ended).toMatchObject({ state: 'failed', failure: { detail: '둘째 그룹 실패' } })
      if (outcome === 'cancel') expect(ended).toMatchObject({ state: 'canceled', lateResultRefused: true })
    }
  })
})

describe('W55a a refused pose review', () => {
  it('ends the run with 「자세 검토가 짓기를 거절했습니다.」 and the review\'s note, never read as a plan check', async () => {
    const note = '2번이 1번과 같음. 검이 움직이지 않습니다.'
    const { runner, runId } = await start('codex', { kind: 'stage' }, '06-parts', {
      prepareStageCli: async () => ({ prompt: '자세 검토', imagesOnly: true }),
      completeStageCli: async () => { throw new PoseRefusedError(note) }
    })
    const child = await processAt(0)
    child.line({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ ok: false, note }) } })
    child.line({ type: 'turn.completed' })
    child.end()
    const run = await runner.settled(runId)
    expect(run).toMatchObject({
      state: 'failed', failure: { reason: '자세 검토가 짓기를 거절했습니다.', detail: note, kind: 'pose-refused' }
    })
    // The motion screen keeps 「그래도 짓기」 for it: the note's own words do not make it a plan check's stop.
    const motion = { ...run, target: { ...run!.target, stageId: 'motion-00000000-0000-4000-8000-000000000000' } } as RunView
    expect(rigPlanFailureWords(motion)).toBeNull()
  })
})

it('uses the picture review deadline for both the runner and agy, and reports a timeout', async () => {
  vi.spyOn(executable, 'findTool').mockResolvedValue({ path: FAKE })
  const cwd = await tempDir()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const review = runPictureReview({ tool: 'agy', account: null, model: null, effort: null }, cwd, new AbortController().signal, 90)
    const result = review({ prompt: '부위 찾기', images: ['base.png', 'sheet.png'] })
    const child = await processAt(0)
    const args = spawned.mock.calls[0][1] as string[]
    expect(args[args.indexOf('--print-timeout') + 1]).toBe('90s')
    vi.advanceTimersByTime(61_000)
    expect(process.kill).not.toHaveBeenCalled()
    vi.advanceTimersByTime(29_000)
    expect(process.kill).toHaveBeenCalledWith(-child.pid, 'SIGTERM')
    child.end(1)
    await expect(result).rejects.toThrow('판단 시간이 초과')
  } finally {
    vi.useRealTimers()
  }
})

it('issue 59: a canceled standalone picture run gets the same stop grace as a stage run before SIGKILL', async () => {
  vi.spyOn(executable, 'findTool').mockResolvedValue({ path: FAKE })
  const abort = new AbortController()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const review = runPictureReview({ tool: 'codex', account: null, model: null, effort: null }, await tempDir(), abort.signal, 90)
    const result = review({ prompt: '부위 찾기', images: ['base.png', 'sheet.png'] })
    const child = await processAt(0)
    abort.abort(new Error('취소'))
    expect(process.kill).toHaveBeenCalledWith(-child.pid, 'SIGTERM')
    vi.advanceTimersByTime(4_900)
    expect(process.kill).not.toHaveBeenCalledWith(-child.pid, 'SIGKILL')
    vi.advanceTimersByTime(200)
    expect(process.kill).toHaveBeenCalledWith(-child.pid, 'SIGKILL')
    child.end(1)
    await expect(result).rejects.toThrow('취소')
  } finally {
    vi.useRealTimers()
  }
})

it('reports a failed region review separately from a timeout', async () => {
  vi.spyOn(executable, 'findTool').mockResolvedValue({ path: FAKE })
  const review = runPictureReview({ tool: 'codex', account: null, model: null, effort: null }, await tempDir(), new AbortController().signal, 90)
  const result = review({ prompt: '부위 찾기', images: ['base.png', 'sheet.png'] })
  const child = await processAt(0)
  child.end(1)
  await expect(result).rejects.toThrow('Codex 응답을 받지 못했습니다 (종료 1)')
})

it.each([false, true])('distinguishes the Codex review deadline from the reconnect watchdog (reconnecting %s)', async (reconnecting) => {
  vi.spyOn(executable, 'findTool').mockResolvedValue({ path: FAKE })
  const cwd = await tempDir()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const review = runPictureReview({ tool: 'codex', account: null, model: null, effort: null }, cwd, new AbortController().signal, reconnecting ? 90 : 60)
    const result = review({ prompt: '부위 찾기', images: ['base.png', 'sheet.png'] })
    const child = await processAt(0)
    if (reconnecting) child.line({ type: 'error', message: 'Reconnecting... waiting for network' })
    vi.advanceTimersByTime(60_000)
    expect(process.kill).toHaveBeenCalledWith(-child.pid, 'SIGTERM')
    child.end(1)
    await expect(result).rejects.toThrow(reconnecting ? '재연결 시간 초과' : 'Codex 판단 시간이 초과됐습니다.')
  } finally {
    vi.useRealTimers()
  }
})
