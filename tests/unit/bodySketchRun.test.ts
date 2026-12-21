import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import {
  createBodySketch, readBodySketchCandidate, readSketchCandidates, sketchOutDir
} from '../../src/core/bodySketchStore'
import { openBodyPlan, readBodyPlanSketchSource, startBodyPlanFromSketch } from '../../src/core/bodyPlanLibrary'
import { openLibrary } from '../../src/core/library'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { bodySketchService } from '../../src/main/runner/bodySketch'
import { codexArgs } from '../../src/main/runner/launch'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import { defaultBridge } from '../../src/main/runner/stageBridge'
import { SKETCH_COLOURS } from '../../src/shared/bodySketchColours'
import type { BodySketchRunView } from '../../src/shared/bodySketchRuns'
import { isBodySketchTarget, type AnyRunView } from '../../src/shared/runs'
import { tempDir, tempLibrary } from './helpers'

const FAKE = resolve(__dirname, '../fixtures/fake-cli.mjs')

const STRUCTURE = {
  label: '거미 로봇', width: 8, height: 6,
  parts: [
    { id: 'body', label: '몸통', parent: null, color: '#e6194b', joint: [2, 2], tip: [5, 2] },
    { id: 'leg_near_1_up', label: '다리1 위', parent: 'body', color: '#3cb44b', joint: [3, 3], tip: [3, 5] }
  ]
}

async function sketchFiles(dir: string): Promise<{ png: string; json: string; broken: string }> {
  const image = blankImage(8, 6)
  for (let x = 2; x <= 5; x++) setPixel(image, x, 2, '#e6194b')
  for (let y = 3; y <= 5; y++) setPixel(image, 3, y, '#3cb44b')
  const png = join(dir, 'sketch.png')
  const json = join(dir, 'sketch.json')
  const broken = join(dir, 'broken.json')
  await writeFile(png, encodePng(image))
  await writeFile(json, JSON.stringify(STRUCTURE))
  await writeFile(broken, JSON.stringify({ parts: [{ id: 'body' }] }))
  return { png, json, broken }
}

const runningView = (root: string, sketchId: string, runId: string, count: number, number = 1): BodySketchRunView => ({
  runId, number, target: { root, bodySketch: { sketchId } }, task: { kind: 'bodySketch', count, request: '거미' },
  worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, state: 'done', stopping: false,
  ahead: null, queuedAt: '', startedAt: null, endedAt: null, progress: { done: count, total: count, lastLine: '', lastLineAt: null },
  message: null, failure: null, cancelReason: null, decision: 'accepted', baseHash: null, refused: [], lateResultRefused: false
})

describe('M28 몸 그림 실행 결과 읽기', () => {
  it('실행 폴더의 그림과 구조 글을 후보로 읽고, 깨진 구조 글은 그 후보에만 까닭을 단다', async () => {
    const lib = await tempLibrary()
    const files = await sketchFiles(await tempDir())
    const meta = await createBodySketch(lib.root, ' 거미 로봇 ', '다리 여섯 개 거미 로봇')
    expect(meta.label).toBe('거미 로봇')
    const runId = '20261210010203-0a1b2c3d'
    const out = sketchOutDir(lib.root, meta.sketchId, runId)
    await mkdir(out, { recursive: true })
    await writeFile(join(out, 'candidate-1.png'), await readFile(files.png))
    await writeFile(join(out, 'candidate-1.json'), await readFile(files.json))
    await writeFile(join(out, 'candidate-1-volume.png'), await readFile(files.png))
    await writeFile(join(out, 'candidate-2.png'), await readFile(files.png))
    await writeFile(join(out, 'candidate-2-volume.png'), 'not a png')
    await writeFile(join(out, 'candidate-2.json'), await readFile(files.broken))
    await writeFile(join(out, 'candidate-3.png'), await readFile(files.png))

    const candidates = await readSketchCandidates(lib.root, meta.sketchId, [runningView(lib.root, meta.sketchId, runId, 3)])
    expect(candidates.map(({ id, width, height, problem }) => [id, width, height, problem !== null])).toEqual([
      [`${runId}-1`, 8, 6, false], [`${runId}-2`, 8, 6, true], [`${runId}-3`, 8, 6, true]
    ])
    expect(candidates[0].structure?.parts.map(({ id }) => id)).toEqual(['body', 'leg_near_1_up'])
    expect(candidates[0].png.startsWith('data:image/png;base64,')).toBe(true)
    expect(candidates[2].problem).toBe('구조 글이 없습니다')
    expect(candidates.map(({ volume }) => volume?.startsWith('data:image/png;base64,') ?? null)).toEqual([true, null, null])
    expect(candidates[0].read?.notes).toEqual([])

    const picked = await readBodySketchCandidate(lib.root, meta.sketchId, `${runId}-1`)
    expect(picked.structure).toEqual(STRUCTURE)
    expect(Buffer.from(picked.png).equals(await readFile(files.png))).toBe(true)
    expect(Buffer.from(picked.volume!).equals(await readFile(files.png))).toBe(true)
    await expect(readBodySketchCandidate(lib.root, meta.sketchId, `${runId}-3`)).rejects.toThrow('읽지 못함')
    await expect(readBodySketchCandidate(lib.root, meta.sketchId, '../x-1')).rejects.toThrow('후보 id')
    await expect(readBodySketchCandidate(lib.root, '../escape', `${runId}-1`)).rejects.toThrow('몸 그림 id')
  })
})

// ---------- with the runner and a fake Codex ----------

const keep: { runner?: Runner } = {}
afterEach(async () => {
  await keep.runner?.stopAll('시험 끝')
  delete process.env.FAKE_PLAN
})

async function makeRunner(): Promise<{ runner: Runner; changes: AnyRunView[] }> {
  await chmod(FAKE, 0o755)
  const changes: AnyRunView[] = []
  const runner = createRunner({
    bridge: defaultBridge, keys: new KeyRing(), mcpUrl: async () => 'http://127.0.0.1:1/mcp', stopGraceMs: 2000,
    toolPaths: { codex: FAKE }, onChanged: (run) => changes.push(run)
  })
  keep.runner = runner
  return { runner, changes }
}

const noPlan = async (): Promise<string> => { throw new Error('S1 없음') }

describe('M28 몸 그림 실행', () => {
  it('후보 한 개는 단색과 등고선 두 장까지 허용하고, 완료만 보고한 세 번째 그림도 비용 경고에 센다', async () => {
    const lib = await tempLibrary()
    const files = await sketchFiles(await tempDir())
    const { runner } = await makeRunner()
    const sketches = bodySketchService(runner, noPlan)
    process.env.FAKE_PLAN = JSON.stringify({
      savedOriginal: files.png, holdMs: 30_000,
      codexEvents: ['a', 'b', 'c'].map(id => ({
        event: { type: 'item.completed', item: { type: 'tool_call', tool: 'image_generation', status: 'completed', id } }
      }))
    })
    const started = await sketches.start({ root: lib.root, label: '거미', request: '거미 로봇', count: 1, choice: { account: null, model: null, effort: null } })
    if (!started.ok) throw new Error(started.error)
    expect(await runner.settled(started.run.runId)).toMatchObject({
      state: 'done', progress: {
        done: 1, total: 1, generation: { count: 3, started: 0, attempted: 3, limit: 2 },
        generationNotice: expect.stringContaining('이미 3장을 생성해 요청한 장수보다 비용이 더 들 수 있습니다.')
      }
    })
  })

  it('Codex만 독립 실행으로 띄워 후보를 남기고, 다시 요청은 앞 후보를 남긴 채 새 실행을 붙인다', async () => {
    const lib = await tempLibrary()
    const files = await sketchFiles(await tempDir())
    const { runner, changes } = await makeRunner()
    const sketches = bodySketchService(runner, noPlan)
    process.env.FAKE_PLAN = JSON.stringify({ expectedEffort: 'high', sketch: [{ png: files.png, json: files.json }, { png: files.png }] })

    const started = await sketches.start({ root: lib.root, label: '거미 로봇', request: '다리 여섯 개 거미 로봇', choice: { account: null, model: null, effort: 'high' } })
    if (!started.ok) throw new Error(started.error)
    expect(started.run.worker).toEqual({ type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: 'high' } })
    expect(started.run.task).toEqual({ kind: 'bodySketch', count: 2, request: '다리 여섯 개 거미 로봇' })
    const done = await runner.settled(started.run.runId)
    expect(done).toMatchObject({ state: 'done', decision: 'accepted', progress: { done: 2, total: 2 } })
    expect(changes.every((run) => isBodySketchTarget(run.target))).toBe(true)

    const folder = join(lib.root, 'mannequin', 'sketches', started.sketchId, 'runs', started.run.runId)
    const prompt = await readFile(join(folder, 'work', 'prompt.txt'), 'utf8')
    expect(prompt).toContain('다리 여섯 개 거미 로봇')
    expect(prompt).toContain('총 4장까지만')
    expect(prompt).toContain(SKETCH_COLOURS.slice(0, 3).join(' '))
    expect(prompt).not.toContain('#808080 #')
    expect(prompt).toContain(join(folder, 'work', 'out', 'candidate-2.json'))
    expect(prompt).toContain(join(folder, 'work', 'out', 'candidate-2-volume.png'))
    expect(prompt).toContain('## 등고선 그림')

    let view = await sketches.candidates(lib.root, started.sketchId)
    expect(view?.candidates.map(({ index, problem }) => [index, problem])).toEqual([[1, null], [2, '구조 글이 없습니다']])
    expect(await runner.result(started.run.runId)).toBeNull()
    expect(await runner.assetRuns(lib.root, 'none')).toEqual([])
    expect((await runner.queue(lib.root)).recent.map(({ runId }) => runId)).toEqual([started.run.runId])

    process.env.FAKE_PLAN = JSON.stringify({ expectedEffort: 'high', sketch: [{ png: files.png, json: files.json }] })
    expect(await sketches.rerun({ root: lib.root, sketchId: started.sketchId, reason: '  ' })).toEqual({ ok: false, error: '다시 요청할 이유를 적어 주세요' })
    const again = await sketches.rerun({ root: lib.root, sketchId: started.sketchId, reason: '다리를 더 길게', count: 1 })
    if (!again.ok) throw new Error(again.error)
    expect(await runner.settled(again.run.runId)).toMatchObject({ state: 'done', worker: { choice: { effort: 'high' } } })
    expect(await readFile(join(lib.root, 'mannequin', 'sketches', started.sketchId, 'runs', again.run.runId, 'work', 'prompt.txt'), 'utf8')).toContain('다시 요청한 이유: 다리를 더 길게')
    view = await sketches.candidates(lib.root, started.sketchId)
    expect(view?.runs.map(({ runId }) => runId)).toEqual([again.run.runId, started.run.runId])
    expect(view?.candidates.map(({ runId, index, reason }) => [runId, index, reason])).toEqual([
      [again.run.runId, 1, '다리를 더 길게'], [started.run.runId, 1, null], [started.run.runId, 2, null]
    ])
    expect(await sketches.list(lib.root)).toMatchObject([{ sketchId: started.sketchId, label: '거미 로봇', candidateCount: 3, going: false }])

    // After an app restart the sketch's runs are read back from the library.
    const reopened = await makeRunner()
    expect((await bodySketchService(reopened.runner, noPlan).candidates(lib.root, started.sketchId))?.candidates).toHaveLength(3)
  })

  it('그림을 남기지 않으면 실패로 끝내고, 실패한 실행은 다시 보낼 수 있다', async () => {
    const lib = await tempLibrary()
    const files = await sketchFiles(await tempDir())
    const { runner } = await makeRunner()
    const sketches = bodySketchService(runner, noPlan)
    process.env.FAKE_PLAN = JSON.stringify({ sketch: [], message: '그림 도구가 꺼져 있습니다' })
    const started = await sketches.start({ root: lib.root, label: '뱀', request: '날개 달린 뱀', count: 1 })
    if (!started.ok) throw new Error(started.error)
    expect(await runner.settled(started.run.runId)).toMatchObject({
      state: 'failed', failure: { reason: 'Codex의 그림 생성이 확인되지 않았습니다.', detail: '그림 도구가 꺼져 있습니다' }
    })
    process.env.FAKE_PLAN = JSON.stringify({ sketch: [{ png: files.png, json: files.json }] })
    const retried = await runner.retry(started.run.runId)
    if (!retried.ok) throw new Error(retried.error)
    expect(await runner.settled(retried.run.runId)).toMatchObject({ state: 'done', target: { bodySketch: { sketchId: started.sketchId } } })
  })

  it('잘못된 요청은 대기열에 넣지 않고, 기다리는 실행은 취소된다', async () => {
    const lib = await tempLibrary()
    const { runner } = await makeRunner()
    const sketches = bodySketchService(runner, noPlan)
    expect(await sketches.start({ root: lib.root, label: '', request: '거미' })).toEqual({ ok: false, error: '몸 틀 이름을 적어 주세요' })
    expect(await sketches.start({ root: lib.root, label: '거미', request: '거미', count: 4 })).toEqual({ ok: false, error: '후보 수는 1–3장입니다' })
    expect(await sketches.rerun({ root: lib.root, sketchId: '20261210000000-00000000', reason: '다시' })).toEqual({ ok: false, error: '몸 그림 요청을 찾지 못했습니다' })
    expect(await sketches.draft(lib.root, '20261210000000-00000000', 'x')).toEqual({ ok: false, error: '몸 그림 요청을 찾지 못했습니다' })

    // A slow fake keeps the first run going so the second waits in the queue (limit 2 → three starts).
    process.env.FAKE_PLAN = JSON.stringify({ sketch: [] })
    const runs = []
    for (let i = 0; i < 3; i++) {
      const r = await sketches.start({ root: lib.root, label: `거미 ${i}`, request: '거미', count: 1 })
      if (!r.ok) throw new Error(r.error)
      runs.push(r.run)
    }
    const waiting = runs.find((run) => runner.get(run.runId)?.state === 'queued')
    if (waiting) {
      const canceled = await runner.cancel(waiting.runId)
      expect(canceled).toMatchObject({ ok: true, run: { state: 'canceled' } })
    }
    for (const run of runs) await runner.settled(run.runId)
  })

  it('고른 후보로 S1 몸 틀 초안을 짓고, 같은 후보를 다시 고르면 같은 몸 틀을 쓴다', async () => {
    const lib = await tempLibrary()
    const fixture = resolve(__dirname, '../fixtures/body-sketch')
    const { runner } = await makeRunner()
    const sketches = bodySketchService(runner, startBodyPlanFromSketch)
    process.env.FAKE_PLAN = JSON.stringify({ sketch: [{ png: join(fixture, 'run1.png'), json: join(fixture, 'run1.json'), volume: join(fixture, 'run1.png') }] })
    const started = await sketches.start({ root: lib.root, label: '거미 로봇', request: '다리 여섯 개 거미 로봇', count: 1 })
    if (!started.ok) throw new Error(started.error)
    await runner.settled(started.run.runId)
    const [candidate] = (await sketches.candidates(lib.root, started.sketchId))?.candidates ?? []
    expect(candidate?.problem).toBeNull()
    const first = await sketches.draft(lib.root, started.sketchId, candidate.id)
    if (!first.ok) throw new Error(first.error)
    const plan = await openBodyPlan(await openLibrary(lib.root), first.planId)
    expect(plan.fromSketch).toMatchObject({ sketchId: started.sketchId, candidateId: candidate.id })
    expect((await readBodyPlanSketchSource(await openLibrary(lib.root), first.planId)).volume).toBe(candidate.volume)
    expect(await sketches.draft(lib.root, started.sketchId, candidate.id)).toEqual({ ok: true, planId: first.planId })
  })

  it('Codex 인자는 사용자 설정을 빼고 그림 생성을 켜며, 실행 폴더에만 쓴다', () => {
    const args = codexArgs({
      prompt: 'P', cwd: '/w', mcpUrl: '', token: '', write: ['/w'], commands: [], design: true, draws: 2, standalone: true, sketch: true,
      choice: { tool: 'codex', account: null, model: null, effort: null }
    })
    expect(args).toEqual(expect.arrayContaining(['--ignore-user-config', '--enable', 'image_generation', '-s', 'workspace-write', '-C', '/w']))
    expect(args.some((a) => a.startsWith('mcp_servers'))).toBe(false)
    expect(args.at(-1)).toContain('몸 틀 그림 실행입니다')
  })
})
