import { ChildProcess, spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rigPlanFailureWords } from '../../src/renderer/stage/todoRows'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { KeyRing } from '../../src/core/ai/keys'
import { importPicture } from '../../src/core/importPicture'
import * as executable from '../../src/main/runner/executable'
import { pictureRun, runDirect } from '../../src/main/runner/pictureRun'
import { createRunner } from '../../src/main/runner/runner'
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
  // W166: a run that paints with its own code. What the app finds off goes back once, into the same conversation.
  describe('drawing with code', () => {
    const answer = (tool: 'claude' | 'codex', child: FakeChild, text: string): void => {
      child.line(tool === 'claude' ? { type: 'system', subtype: 'init', session_id: 'talk-1' } : { type: 'thread.started', thread_id: 'talk-1' })
      child.line(tool === 'claude' ? { type: 'result', subtype: 'success', result: text } : { type: 'item.completed', item: { type: 'agent_message', text } })
      if (tool === 'codex') child.line({ type: 'turn.completed' })
    }
    const begin = async (tool: 'claude' | 'codex', prompts: (string | null)[], look = '/app/look.sh') => {
      const followUp = vi.fn(async () => prompts.shift() ?? null)
      const seen: string[] = []
      const run = await start(tool, { kind: 'stage' }, 'motion-00000000-0000-4000-8000-000000000000', {
        prepareStageCli: async (_, folder) => {
          await mkdir(join(folder, 'out'), { recursive: true })
          await writeFile(join(folder, 'out', 'cut-1.png'), 'first')
          return { prompt: '격자에 그리기', direct: true, write: true, command: [look, '/python', folder], followUp }
        },
        completeStageCli: async (_, folder, message) => {
          seen.push(message ?? '', await readFile(join(folder, 'out', 'cut-1.png'), 'utf8'))
          return null
        }
      })
      return { ...run, followUp, seen }
    }

    it.each(['claude', 'codex'] as const)('lets %s use only its look command and mends once in the same conversation', async (tool) => {
      const { runner, runId, cwd, followUp, seen } = await begin(tool, ['2컷을 고치세요', '또 고치세요'])
      const first = await processAt(0)
      const args = spawned.mock.calls[0][1]
      if (tool === 'claude') {
        expect(args[args.indexOf('--tools') + 1]).toBe('Read,Write,Edit,Bash')
        expect(args.slice(args.indexOf('--allowedTools') + 1).filter((rule) => /^(Bash|Write|Edit)/.test(rule))).toEqual([
          `Write(/${cwd}/**)`, `Edit(/${cwd}/**)`, `Bash(/app/look.sh /python ${cwd})`, `Bash("/app/look.sh" "/python" "${cwd}")`
        ])
      } else {
        expect(args).toEqual(expect.arrayContaining(['workspace-write', 'sandbox_workspace_write.network_access=false', 'sandbox_workspace_write.exclude_slash_tmp=true']))
        expect(spawned.mock.calls[0][2]?.env?.TMPDIR).toBe(cwd)
      }
      answer(tool, first, '다 그렸습니다')
      first.end()
      const second = await processAt(1)
      const again = spawned.mock.calls[1][1]
      expect(again).toContain('talk-1')
      expect(again.join('\n')).toContain('2컷을 고치세요')
      expect(again).toContain(tool === 'claude' ? '--resume' : 'resume')
      await writeFile(join(cwd, 'out', 'cut-1.png'), 'mended')
      answer(tool, second, '고쳤습니다')
      second.end()
      expect(await runner.settled(runId)).toMatchObject({ state: 'done' })
      expect(followUp).toHaveBeenCalledTimes(1)
      expect(seen).toEqual(['고쳤습니다', 'mended'])
    })

    it('ends after the first drawing when nothing is off', async () => {
      const { runner, runId, seen } = await begin('codex', [])
      const child = await processAt(0)
      answer('codex', child, '다 그렸습니다')
      child.end()
      expect(await runner.settled(runId)).toMatchObject({ state: 'done' })
      expect(children).toHaveLength(1)
      expect(seen).toEqual(['다 그렸습니다', 'first'])
    })

    it('keeps the first drawing when the correction stops on an error', async () => {
      const { runner, runId, cwd, seen } = await begin('codex', ['1컷을 고치세요'])
      const first = await processAt(0)
      answer('codex', first, '다 그렸습니다')
      first.end()
      const second = await processAt(1)
      await writeFile(join(cwd, 'out', 'cut-1.png'), 'half')
      second.end(1)
      expect(await runner.settled(runId)).toMatchObject({ state: 'done', failure: null })
      expect(seen).toEqual(['다 그렸습니다', 'first'])
    })

    it('does not start the correction of a run canceled while its cuts were measured', async () => {
      let release = (): void => {}
      const { runner, runId, followUp } = await begin('codex', [])
      followUp.mockImplementation(() => new Promise((done) => { release = () => done('고치세요') }))
      const child = await processAt(0)
      answer('codex', child, '다 그렸습니다')
      child.end()
      await vi.waitFor(() => expect(followUp).toHaveBeenCalled())
      await runner.cancel(runId)
      release()
      expect(await runner.settled(runId)).toMatchObject({ state: 'canceled' })
      expect(children).toHaveLength(1)
    })
  })

  // W174: the same way of drawing for a first picture, which is not made in the run queue.
  describe('drawing with code outside the queue', () => {
    const say = (child: FakeChild, text: string): void => {
      child.line({ type: 'thread.started', thread_id: 'talk-1' })
      child.line({ type: 'item.completed', item: { type: 'agent_message', text } })
      child.line({ type: 'turn.completed' })
    }
    const begin = async (wrong: string | null) => {
      const cwd = await tempDir()
      await mkdir(join(cwd, 'out'))
      await writeFile(join(cwd, 'out', 'cut-1.png'), 'first')
      const followUp = vi.fn(async () => wrong)
      const abort = new AbortController()
      const answer = runDirect({ tool: 'codex', account: null, model: null, effort: null }, cwd, abort.signal,
        { prompt: '격자에 그리기', command: ['/app/look.sh', '/python', cwd], followUp })
      return { cwd, followUp, abort, answer, drawn: () => readFile(join(cwd, 'out', 'cut-1.png'), 'utf8') }
    }

    it('mends once in the same conversation, in the run folder and without a network', async () => {
      const { cwd, followUp, answer } = await begin('위로 2칸 넘음')
      const first = await processAt(0)
      expect(spawned.mock.calls[0][1]).toEqual(expect.arrayContaining(['gpt-6.2-sol', 'model_reasoning_effort="high"', '--ignore-user-config',
        'workspace-write', 'sandbox_workspace_write.network_access=false', 'image_generation']))
      expect(spawned.mock.calls[0][2]).toMatchObject({ cwd, env: { TMPDIR: cwd } })
      say(first, '다 그렸습니다')
      first.end()
      const second = await processAt(1)
      expect(spawned.mock.calls[1][1].slice(-2)).toEqual(['talk-1', expect.stringContaining('위로 2칸 넘음')])
      say(second, '고쳤습니다')
      second.end()
      expect(await answer).toBe('고쳤습니다')
      expect(followUp).toHaveBeenCalledTimes(1)
    })

    it('keeps the first drawing when the correction stops, and gives nothing when it is canceled', async () => {
      const kept = await begin('위로 2칸 넘음')
      const first = await processAt(0)
      say(first, '다 그렸습니다')
      first.end()
      const second = await processAt(1)
      await writeFile(join(kept.cwd, 'out', 'cut-1.png'), 'half')
      second.end(1)
      expect(await kept.answer).toBe('다 그렸습니다')
      expect(await kept.drawn()).toBe('first')

      const canceled = await begin(null)
      const child = await processAt(2)
      canceled.abort.abort()
      child.end(1)
      await expect(canceled.answer).rejects.toThrow()
      expect(canceled.followUp).not.toHaveBeenCalled()
    })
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
        { signal: expect.any(AbortSignal), progress: expect.any(Function), look: expect.any(Function) }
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
    const review = pictureRun({ tool: 'agy', account: null, model: null, effort: null }, cwd, { reviewTimeoutSeconds: 90 }, false)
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
    const review = pictureRun({ tool: 'codex', account: null, model: null, effort: null }, await tempDir(), { signal: abort.signal, reviewTimeoutSeconds: 90 }, false)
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
  const review = pictureRun({ tool: 'codex', account: null, model: null, effort: null }, await tempDir(), { reviewTimeoutSeconds: 90 }, false)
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
    const review = pictureRun({ tool: 'codex', account: null, model: null, effort: null }, cwd, { reviewTimeoutSeconds: reconnecting ? 90 : 60 }, false)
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
