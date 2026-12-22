import { chmod, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { readValueDraft } from '../../src/core/effectAssets'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import { defaultBridge } from '../../src/main/runner/stageBridge'
import { valueCandidatesService } from '../../src/main/runner/valueCandidates'
import { isValueRequestTarget, type AnyRunView } from '../../src/shared/runs'
import { tempLibrary } from './helpers'

const FAKE = resolve(__dirname, '../fixtures/fake-cli.mjs')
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

const ring = (endRadius: number, note: string) => ({
  description: note,
  layers: [{ id: 'layer-1', style: 'ring', params: { color: '#5ab0ff', lifeMs: 240, startRadius: 2, endRadius, thickness: 1, squash: 80 },
    trigger: 'inherit', delayMs: 0, follow: 'world', order: 0, offsetX: 0, offsetY: 0, scale: 1 }]
})

describe('M33c 값 후보 실행', () => {
  it('Codex가 남긴 값 파일 셋을 후보로 읽고, 범위 밖 후보에는 까닭을 단다', async () => {
    const lib = await tempLibrary()
    const asset = await createEffectValues(lib, { name: '맞은 자리 불꽃', startShape: 'ring' })
    const base = await readValueDraft(asset)
    const { runner, changes } = await makeRunner()
    const values = valueCandidatesService(runner)
    process.env.FAKE_PLAN = JSON.stringify({ expectedEffort: 'high', values: [ring(20, '고리를 크게'), ring(999, '너무 큼'), '{ 깨짐'] })

    const started = await values.start({ root: lib.root, assetId: asset.meta.assetId, request: '푸른 불꽃이 튀는 맞은 자리', base, choice: { account: null, model: null, effort: 'high' } })
    if (!started.ok) throw new Error(started.error)
    expect(started.run.task).toEqual({ kind: 'valueCandidates', count: 3, request: '푸른 불꽃이 튀는 맞은 자리' })
    expect(await runner.settled(started.run.runId)).toMatchObject({ state: 'done', decision: 'accepted', progress: { done: 3, total: 3 } })
    expect(changes.every((run) => isValueRequestTarget(run.target))).toBe(true)

    const work = join(lib.root, 'value-requests', started.requestId, 'runs', started.run.runId, 'work')
    const prompt = await readFile(join(work, 'prompt.txt'), 'utf8')
    expect(prompt).toContain('푸른 불꽃이 튀는 맞은 자리')
    expect(prompt).toContain('endRadius 2–64px')
    expect(prompt).toContain(join(work, 'out', 'candidate-3.json'))
    expect(prompt).toContain('## 값 이펙트 파일 꼴')
    expect(prompt).toMatch(/curves.size.*, .*curves.opacity.*점 3개/)
    expect(prompt).toMatch(/colorRamp.*점 2–6개/)
    expect(JSON.parse(await readFile(join(work, 'start.json'), 'utf8'))).toEqual(base)

    const view = await values.latest(lib.root, asset.meta.assetId)
    expect(view?.candidates.map(({ index, problem, note }) => [index, problem === null, note])).toEqual([[1, true, '고리를 크게'], [2, false, '너무 큼'], [3, false, '']])
    // The candidate keeps the working copy's id and name: Codex does not choose them.
    expect(view?.candidates[0].file).toMatchObject({ id: base.id, name: '맞은 자리 불꽃', layers: [{ params: { endRadius: 20 } }] })
    expect(view?.candidates[1].problem).toContain('endRadius')
    expect(await runner.assetRuns(lib.root, asset.meta.assetId)).toEqual([])

    // 「말로 다시 요청」 from candidate 1: a new run that starts from it; the earlier candidates stay.
    process.env.FAKE_PLAN = JSON.stringify({ expectedEffort: 'high', values: [ring(30, '더 크게'), ring(24, '조금 크게'), ring(18, '그대로')] })
    expect(await values.rerun({ root: lib.root, requestId: started.requestId, reason: ' ' })).toEqual({ ok: false, error: '다시 요청할 말을 적어 주세요' })
    const again = await values.rerun({ root: lib.root, requestId: started.requestId, reason: '파편을 더 멀리 튀게', from: view!.candidates[0].id })
    if (!again.ok) throw new Error(again.error)
    expect(await runner.settled(again.run.runId)).toMatchObject({ state: 'done', worker: { choice: { effort: 'high' } } })
    const againWork = join(lib.root, 'value-requests', started.requestId, 'runs', again.run.runId, 'work')
    expect(await readFile(join(againWork, 'prompt.txt'), 'utf8')).toContain('다시 요청한 이유: 파편을 더 멀리 튀게')
    expect(JSON.parse(await readFile(join(againWork, 'start.json'), 'utf8'))).toMatchObject({ layers: [{ params: { endRadius: 20 } }] })
    const after = await values.latest(lib.root, asset.meta.assetId)
    expect(after?.candidates.map(({ runId, index, reason }) => [runId, index, reason])).toEqual([
      [again.run.runId, 1, '파편을 더 멀리 튀게'], [again.run.runId, 2, '파편을 더 멀리 튀게'], [again.run.runId, 3, '파편을 더 멀리 튀게'],
      [started.run.runId, 1, null], [started.run.runId, 2, null], [started.run.runId, 3, null]
    ])

    // After an app restart the request's runs are read back from the library.
    const reopened = await makeRunner()
    expect((await valueCandidatesService(reopened.runner).latest(lib.root, asset.meta.assetId))?.candidates).toHaveLength(6)
  })

  it('후보를 남기지 않으면 실패로 끝내고, 다시 보낼 수 있다', async () => {
    const lib = await tempLibrary()
    const asset = await createEffectValues(lib, { name: '불꽃', startShape: 'sparks' })
    const { runner } = await makeRunner()
    const values = valueCandidatesService(runner)
    process.env.FAKE_PLAN = JSON.stringify({ values: [], message: '값 범위를 몰라 쓰지 못했습니다' })
    const started = await values.start({ root: lib.root, assetId: asset.meta.assetId, request: '더 화려하게', base: await readValueDraft(asset) })
    if (!started.ok) throw new Error(started.error)
    expect(await runner.settled(started.run.runId)).toMatchObject({
      state: 'failed', failure: { reason: 'Codex의 값 후보 파일이 없습니다.', detail: '값 범위를 몰라 쓰지 못했습니다' }
    })
    process.env.FAKE_PLAN = JSON.stringify({ values: [ring(20, 'a')] })
    const retried = await runner.retry(started.run.runId)
    if (!retried.ok) throw new Error(retried.error)
    expect(await runner.settled(retried.run.runId)).toMatchObject({ state: 'done', target: { valueRequest: { requestId: started.requestId } } })
  })

  it('빈 요청 글은 대기열에 넣지 않는다', async () => {
    const lib = await tempLibrary()
    const asset = await createEffectValues(lib, { name: '불꽃', startShape: 'sparks' })
    const { runner } = await makeRunner()
    const result = await valueCandidatesService(runner).start({ root: lib.root, assetId: asset.meta.assetId, request: '  ', base: await readValueDraft(asset) })
    expect(result).toEqual({ ok: false, error: '요청 글을 적어 주세요' })
    expect((await runner.queue(lib.root)).recent).toEqual([])
  })
})
