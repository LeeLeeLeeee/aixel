import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PaintChange, PaintDocument, PaintRunDetail } from '../../src/shared/paint'
import type { RunStartRequest } from '../../src/shared/runs'
import { KeyRing } from '../../src/core/ai/keys'
import { callTool, toolsFor } from '../../src/core/ai/tools'
import { aiDraftStageId } from '../../src/core/aiDraft'
import { createKindAsset } from '../../src/core/stages/kinds'
import { getMethod } from '../../src/core/method'
import { compositePaint } from '../../src/core/methods/paint/composite'
import { paintDocumentFromPng, storePaintTile } from '../../src/core/methods/paint/tiles'
import { blankImage, decodePng, encodePng, type Rgba } from '../../src/core/png'
import { createStyleDraft, publishStyleDraft } from '../../src/core/styles'
import { documentHash, StageStore } from '../../src/core/stage'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import type { PreparedRun, ScriptResult, StageBridge } from '../../src/main/runner/stageBridge'
import { tempDir, tempLibrary } from './helpers'

const runners: Runner[] = []
afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.stopAll('test ended')))
  vi.restoreAllMocks()
})

const red = [230, 20, 10, 255]
const green = [20, 210, 30, 255]
const blue = [10, 20, 230, 255]
const at = (image: Rgba, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)]
const dot = (image: Rgba, x: number, y: number, rgba: readonly number[]) => image.data.set(rgba, (y * image.width + x) * 4)
function solid(width: number, height: number, rgba: readonly number[]) {
  const image = blankImage(width, height)
  for (let i = 0; i < image.data.length; i += 4) image.data.set(rgba, i)
  return image
}

async function setup(generated: Rgba = solid(32, 32, red), waitForCancel = false, styled = false) {
  const lib = await tempLibrary()
  const styleDraft = styled ? await createStyleDraft(lib) : null
  const styleRef = styleDraft ? await publishStyleDraft(lib, styleDraft.draftId, {
    name: '각진 색면', description: '굵고 짙은 외곽선과 세 단계 명암을 씁니다.', paletteRef: null,
    pixelization: { outline: { mode: 'none' }, dithering: 'off', edgeMidtones: false }, representativeImages: []
  }, styleDraft.revision) : null
  const { asset } = await createKindAsset({
    root: lib.root, name: '시험 물약', request: '빛나는 물약', gameId: null, method: 'paint', styleRef: styleRef && { styleId: styleRef.styleId, version: styleRef.version },
    settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } }
  })
  const dir = await tempDir()
  const program = join(dir, 'runner-fixture')
  const output = join(dir, 'drawn.png')
  await writeFile(output, encodePng(generated))
  await writeFile(program, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.writeFileSync('arguments.json', JSON.stringify(args))
const finish = () => {
  fs.copyFileSync(${JSON.stringify(output)}, 'out/candidate-1.png')
  console.log(JSON.stringify(args[0] === 'exec' ? { type: 'turn.completed' } : { type: 'result', subtype: 'success', result: 'drawn' }))
}
${waitForCancel ? "setTimeout(finish, 60000)" : 'finish()'}
`)
  await chmod(program, 0o755)
  const keys = new KeyRing()
  const issued = vi.spyOn(keys, 'issue')
  const bridge: StageBridge<PreparedRun, ScriptResult> = {
    prepare: async () => { throw new Error('픽셀 준비 경로를 탔습니다') },
    withStageAcceptance: async () => { throw new Error('픽셀 받아들이기 경로를 탔습니다') }
  }
  const runner = createRunner({ bridge, keys, mcpUrl: async () => 'http://127.0.0.1:9/mcp', toolPaths: { claude: program, codex: program }, stopGraceMs: 100 })
  runners.push(runner)
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '02-refine' }
  const stage = new StageStore<PaintDocument>(asset, target.stageId)
  const doc = await paintDocumentFromPng(encodePng(solid(12, 12, green)), asset.blobs)
  const layerId = doc.layers[0].id
  const mask = blankImage(12, 12)
  for (const x of [2, 3, 4]) dot(mask, x, 2, [0, 0, 0, 255])
  const png = await storePaintTile(asset.blobs, doc.canvas, { x: 0, y: 0 }, mask)
  if (!png) throw new Error('no mask')
  doc.redrawMask = { layerId, tiles: [{ x: 0, y: 0, png }] }
  const startHash = documentHash(doc)
  await stage.createDraft(doc, 'human')
  const start = (tool: 'claude' | 'codex', task: RunStartRequest['task'] = { kind: 'method', payload: { kind: 'paint-masked', reason: '물약을 다시 그리기' } }) =>
    runner.start({ target, task, worker: { type: 'cli', choice: { tool, account: null, model: null, effort: null } }, seenDraftHash: startHash })

  const humanEdit = async (pixels: [number, number][], operation: 'brush' | 'transform' = 'brush') => {
    const { document } = await stage.readDraft()
    const { tiles } = document.layers[0]
    const image = decodePng(await asset.blobs.get(tiles[0].png))
    for (const [x, y] of pixels) dot(image, x, y, blue)
    const after = await storePaintTile(asset.blobs, doc.canvas, { x: 0, y: 0 }, image)
    const tilesChange = { type: 'paint-tiles' as const, layerId, tiles: [{ x: 0, y: 0, before: tiles[0].png, after }] }
    const change: PaintChange = operation === 'transform' ? {
      ...tilesChange, operation, source: { x: 2, y: 2, width: 1, height: 1 }, destination: { x: 2, y: 3, width: 1, height: 1 }
    } : { ...tilesChange, operation }
    await stage.applyEdit({ author: 'human', baseHash: documentHash(document), changes: [change] })
  }

  const work = (runId: string) => join(asset.dir, 'runs', runId, 'work')
  return { asset, runner, stage, target, start, startHash, humanEdit, work, keys, issued, program, output }
}

describe('2D 그림 AI 실행', () => {
  it('마스크 한 장 뒤 두 번째 생성에서 중단해도 받은 그림을 비교하고 비용을 안내한다', async () => {
    const s = await setup()
    await writeFile(s.program, `#!/usr/bin/env node
require('node:fs').copyFileSync(${JSON.stringify(s.output)}, 'out/candidate-1.png')
for (const id of ['one', 'two']) console.log(JSON.stringify({type:'item.started',item:{type:'tool_call',tool:'image_generation',id}}))
setTimeout(() => process.exit(1), 30000)
`)
    const started = await s.start('codex')
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run
    expect(await s.runner.settled(runId)).toMatchObject({
      state: 'done', decision: 'waiting',
      progress: { generation: { limit: 1, attempted: 2 }, generationNotice: expect.stringContaining('비용') }
    })
    expect(await readFile(join(s.work(runId), 'prompt.txt'), 'utf8')).toContain('총 1장까지만')
  })

  it.each([
    { stop: true, truncated: 'none', transparent: false },
    { stop: true, truncated: 'last', transparent: false },
    { stop: true, truncated: 'all', transparent: false },
    { stop: false, truncated: 'last', transparent: false },
    { stop: true, truncated: 'none', transparent: true },
    { stop: false, truncated: 'none', transparent: true }
  ])('Claude 3장 명령은 상한에만 세 장으로 반영한다 (중단 $stop, 잘린 PNG $truncated, 투명 $transparent)', async ({ stop, truncated, transparent }) => {
    const s = await setup(transparent ? blankImage(32, 32) : undefined)
    await writeFile(s.program, `#!/usr/bin/env node
const fs = require('node:fs')
const command = process.argv[3].split('\\n').at(-1)
const start = id => console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', id, input: { command } }] } }))
start('first')
const png = fs.readFileSync(${JSON.stringify(s.output)})
fs.writeFileSync('out/candidate-1.png', ${truncated === 'all'} ? png.subarray(0, 12) : png)
fs.writeFileSync('out/candidate-3.png', ${truncated !== 'none'} ? png.subarray(0, 12) : png)
console.log(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'first' }] } }))
if (${stop}) {
  start('second')
  setTimeout(() => process.exit(1), 30000)
} else console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'drawn' }))
`)
    const start = await s.runner.start({
      target: { ...s.target, stageId: '01-design' }, worker: { type: 'cli', choice: { tool: 'claude', account: null, model: null, effort: null } }, seenDraftHash: null,
      task: { kind: 'method', payload: { kind: 'paint-design', count: 3 } }
    })
    if (!start.ok) throw new Error(start.error)
    const run = await s.runner.settled(start.run.runId)
    if (!run) throw new Error('시안 실행 기록이 없습니다.')
    const saved = await readFile(join(s.work(start.run.runId), 'out', 'candidate-3.png'))
    if (truncated !== 'none') {
      expect(saved).toHaveLength(12)
      if (stop) expect(await readFile(join(s.asset.dir, 'runs', start.run.runId, 'activity.log'), 'utf8')).toContain('out/candidate-3.png')
    }
    if (!stop) {
      expect(run.state).toBe('failed')
      expect(await s.runner.result(start.run.runId)).toBeNull()
      return
    }
    expect(run.progress.generationNotice).toContain('생성 완료 장수는 미확인입니다.')
    expect(run.progress.generationNotice).toContain('gen.sh 명령 횟수만 제한합니다.')
    expect(run.progress.generation?.command).toBe('gen.sh')
    if (truncated === 'all' || transparent) {
      if (transparent) expect(saved).toEqual(await readFile(s.output))
      expect(run).toMatchObject({ state: 'failed', failure: { code: 'result-missing', reason: 'Claude 실행에 그림 파일이 남았지만 등록할 시안이 없습니다.' },
        progress: { done: 0, total: 3, generation: { count: null, started: 2, attempted: 6 } } })
      expect(run.failure?.detail).toContain('추가 비용이 들었을 수 있습니다.')
      expect(run.failure?.detail).toContain('생성 완료 장수는 미확인입니다.')
      expect(await s.runner.result(start.run.runId)).toBeNull()
      return
    }
    const done = truncated === 'last' ? 1 : 2
    expect(run).toMatchObject({ state: 'done', decision: 'accepted', failure: null,
      progress: { done, total: 3, generation: { count: null, limit: 3, started: 2, attempted: 6 } } })
    expect(run.progress.designNotice).toContain(`요청 3장 중 ${done}장 · 초과 생성 시도를 멈췄습니다.`)
    expect(run.progress.designNotice).toContain('추가 비용이 들었을 수 있습니다.')
    expect(run.progress.designNotice).toContain('미확인')
    expect((await s.runner.result(start.run.runId))?.candidateIds).toHaveLength(done)
  })

  it.each(['claude', 'codex'] as const)('%s 시안 PNG를 등록하고 그림을 고른다', async (tool) => {
    const s = await setup(undefined, false, tool === 'codex')
    const start = await s.runner.start({
      target: { ...s.target, stageId: '01-design' }, worker: { type: 'cli', choice: { tool, account: null, model: null, effort: null } }, seenDraftHash: null,
      task: { kind: 'method', payload: { kind: 'paint-design', count: 1 } }
    })
    expect(start).toMatchObject({ ok: true })
    const runId = start.run!.runId
    expect(await s.runner.settled(runId)).toMatchObject({ state: 'done', decision: 'accepted', failure: null })
    const args = JSON.parse(await readFile(join(s.work(runId), 'arguments.json'), 'utf8')) as string[]
    if (tool === 'claude') {
      expect(args[args.indexOf('--effort') + 1]).toBe('medium')
      const permission = args.find((arg) => arg.startsWith('Bash('))
      expect(permission).toContain('resources/stages/gen.sh')
      expect(args[1]).toContain('Bash로 다음 명령을')
    } else {
      expect(args).toContain('model_reasoning_effort="medium"')
      expect(args).toContain('image_generation')
      expect(args.at(-1)).toContain('out/candidate-1.png')
      expect(args.at(-1)).toContain('화풍 「각진 색면」')
      expect(args.at(-1)).toContain('굵고 짙은 외곽선과 세 단계 명암을 씁니다.')
      expect(args.at(-1)).not.toContain('부드러운 경계를 사용할 수 있습니다.')
    }
    const result = await s.runner.result(runId)
    expect(result?.candidateIds).toHaveLength(1)
    const { design } = getMethod('paint')
    const candidates = await design!.candidates(s.asset)
    expect(candidates).toMatchObject([{ id: result?.candidateIds[0], tool, width: 32, height: 32 }])
    await design!.pick(s.asset, candidates[0].id)
    const designStage = new StageStore<PaintDocument>(s.asset, '01-design')
    expect(at(await compositePaint((await designStage.readDraft()).document, s.asset.blobs), 0, 0)).toEqual(red)
  })

  it.each(['mine', 'ai'] as const)('같은 타일에서 %s 선택을 겹친 픽셀에만 적용한다', async (keep) => {
    const s = await setup()
    const started = await s.start('codex')
    expect(started).toMatchObject({ ok: true })
    const runId = started.run!.runId
    await s.humanEdit([[3, 2], [5, 2]])
    expect(await s.runner.settled(runId)).toMatchObject({ state: 'done', decision: 'waiting', failure: null })
    const args = JSON.parse(await readFile(join(s.work(runId), 'arguments.json'), 'utf8')) as string[]
    expect(args.filter((arg) => arg === '-i')).toHaveLength(3)
    const result = (await s.runner.result(runId))!
    const detail = result.detail as PaintRunDetail
    expect(detail).toMatchObject({ aiPixels: 3, minePixels: 2, overlaps: [{ x: 0, y: 0, pixels: 1 }], blockedWhy: null, alignmentWarning: '생성 그림이 원본과 어긋납니다' })
    expect(detail.overlapPreview).toMatch(/^data:image\/png/)
    expect(result).toMatchObject({ aiCells: [], overlaps: [], mineCount: 0 })
    const take = { runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] }
    expect(await s.runner.accept({ ...take, detail: { picks: [] } })).toMatchObject({ ok: false, error: expect.stringContaining('겹친 타일') })
    expect(await s.runner.accept({ ...take, detail: { picks: [{ x: 0, y: 0, keep }] } })).toMatchObject({ ok: true })
    const { document, history } = await s.stage.readDraft()
    expect(history.done).toHaveLength(2)
    const image = await compositePaint(document, s.asset.blobs)
    expect([2, 3, 4, 5, 6].map((x) => at(image, x, 2))).toEqual([red, keep === 'mine' ? blue : red, red, blue, green])
  })

  it('마스크에 닿는 변형을 되돌려 해시가 같아도 받아들이기를 막는다', async () => {
    const s = await setup()
    const started = await s.start('claude')
    const runId = started.run!.runId
    await s.humanEdit([[2, 2]], 'transform')
    await s.stage.undo()
    expect(documentHash((await s.stage.readDraft()).document)).toBe(s.startHash)
    expect(await s.runner.settled(runId)).toMatchObject({ state: 'done' })
    const result = (await s.runner.result(runId))!
    expect(result.detail).toMatchObject({ blockedWhy: expect.stringContaining('고칠 곳의 그림을 옮겼습니다') })
    expect(await s.runner.accept({ runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], detail: { picks: [] } })).toMatchObject({ ok: false })
  })

  it('정사각형이 아닌 PNG는 이유를 남기고 거절한다', async () => {
    const s = await setup(solid(32, 16, red))
    const started = await s.start('codex')
    expect(await s.runner.settled(started.run!.runId)).toMatchObject({
      state: 'failed', failure: { detail: expect.stringContaining('정사각형') }
    })
    expect(documentHash((await s.stage.readDraft()).document)).toBe(s.startHash)
  })

  it('다시 요청하면 먼저 열린 결과의 받아들이기를 막는다', async () => {
    const s = await setup()
    const first = await s.start('claude')
    const runId = first.run!.runId
    expect(await s.runner.settled(runId)).toMatchObject({ state: 'done', decision: 'waiting' })
    const result = (await s.runner.result(runId))!
    const next = await s.start('codex')
    expect(next).toMatchObject({ ok: true })
    expect(await s.runner.accept({ runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], detail: { picks: [] } }))
      .toMatchObject({ ok: false, error: expect.stringContaining('앞 실행 결과는 받지 않습니다') })
    expect(await s.runner.settled(next.run!.runId)).toMatchObject({ state: 'done', decision: 'waiting' })
    expect(documentHash((await s.stage.readDraft()).document)).toBe(s.startHash)
  })

  it('취소가 열쇠를 끊고 늦은 PNG를 막는다', async () => {
    const s = await setup(undefined, true)
    const started = await s.start('claude')
    const runId = started.run!.runId
    await vi.waitFor(() => expect(s.issued).toHaveBeenCalledOnce())
    const key = s.issued.mock.results[0].value as ReturnType<KeyRing['issue']>
    expect((await toolsFor(key)).map(({ name }) => name)).toEqual(['paint_read', 'paint_apply_masked'])
    const ctx = { key, isLive: () => s.keys.isLive(key.token) }
    const read = JSON.parse((await callTool(ctx, 'paint_read', { rect: { x: 0, y: 0, width: 1, height: 1 } })).text).before
    const ai = new StageStore<PaintDocument>(s.asset, aiDraftStageId(s.target.stageId, runId))
    const baseHash = documentHash((await ai.readDraft()).document)
    expect(await s.runner.cancel(runId)).toMatchObject({ ok: true })
    await writeFile(join(s.work(runId), 'out', 'candidate-1.png'), encodePng(solid(32, 32, red)))
    await expect(callTool(ctx, 'paint_apply_masked', { baseHash, before: read, reason: '늦은 결과' })).rejects.toThrow()
    expect(await s.runner.settled(runId)).toMatchObject({ state: 'canceled' })
    expect(await ai.hasDraft()).toBe(false)
    expect(documentHash((await s.stage.readDraft()).document)).toBe(s.startHash)
  })
})
