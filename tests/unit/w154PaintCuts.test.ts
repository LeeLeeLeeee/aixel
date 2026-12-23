import { cp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { writeExportBundle } from '../../src/core/exportBundle'
import { designInputs } from '../../src/core/methods/paint/runDesign'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import { blankImage, decodePng, encodePng, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { readAssetOutput } from '../../src/core/stages/assetInputs'
import { createKindAsset } from '../../src/core/stages/kinds'
import { confirmStage, openStage } from '../../src/core/stages/state'
import { createRunner } from '../../src/main/runner/runner'
import { stagesBridge } from '../../src/main/runner/service'
import { effectSettingsProblem, type EffectSettings } from '../../src/shared/kinds'
import { paintCutRect, paintCuts, paintSettingsProblem, type PaintDocument, type PaintScriptPanel, type PaintStageId } from '../../src/shared/paint'
import { requirePrereqs } from '../testPrereqs'
import { tempDir, tempLibrary } from './helpers'

requirePrereqs('python')

const effectOf = (patch: Partial<EffectSettings> = {}): EffectSettings => ({ frameWidth: 512, frameHeight: 512, frameCount: 5, durationMs: 90, loop: false, ...patch })
const settingsOf = (patch: Partial<EffectSettings> = {}) => ({ kind: 'effect' as const, effect: effectOf(patch) })
const problem = (patch: Partial<EffectSettings>) => paintSettingsProblem('effect', settingsOf(patch))
const COLORS = [[230, 40, 40], [40, 200, 60], [50, 80, 240], [240, 210, 40], [200, 60, 220]]
const rgba = (image: Rgba, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x + 1) * 4)]

function fill(image: Rgba, x: number, y: number, width: number, height: number, color: number[]): void {
  for (let row = y; row < y + height; row++) for (let col = x; col < x + width; col++) image.data.set(color, (row * image.width + col) * 4)
}

describe('2D 그림 이펙트의 컷 수와 크기', () => {
  it('여러 컷과 한 변 512까지 받고 그보다 크거나 게임 한도를 넘는 시트는 막는다', () => {
    expect(problem({})).toBeNull()
    expect(problem({ frameCount: 1 })).toBeNull()
    expect(problem({ frameCount: 32 })).toBeNull()
    expect(problem({ frameWidth: 256, frameHeight: 256, frameCount: 64 })).toBeNull()
    expect(problem({ frameWidth: 513 })).toContain('512')
    expect(problem({ frameHeight: 7 })).toContain('512')
    expect(problem({ frameCount: 65 })).toContain('64')
    expect(problem({ frameCount: 33 })).toContain('32컷')
  })

  it('픽셀 이펙트는 지금처럼 256까지만 받는다', () => {
    expect(effectSettingsProblem(effectOf({ frameWidth: 256, frameHeight: 256 }))).toBeNull()
    expect(effectSettingsProblem(effectOf())).toContain('256')
  })

  it('한 컷에는 격자가 없고, 여러 컷은 4096 안의 격자에 왼쪽 위부터 놓인다', () => {
    expect(paintCuts(settingsOf({ frameCount: 1 }))).toBeNull()
    for (const patch of [{}, { frameCount: 32 }, { frameWidth: 256, frameHeight: 256, frameCount: 64 }, { frameWidth: 8, frameCount: 64 }, { frameHeight: 8, frameCount: 32 }]) {
      const { frameWidth, frameHeight, frameCount } = effectOf(patch)
      const cuts = paintCuts(settingsOf(patch))!
      expect(cuts.count).toBe(frameCount)
      expect(cuts.columns * cuts.rows).toBeGreaterThanOrEqual(frameCount)
      expect(cuts.columns * frameWidth).toBeLessThanOrEqual(4096)
      expect(cuts.rows * frameHeight).toBeLessThanOrEqual(4096)
    }
    // 격자로 나누어떨어지지 않는 시안도 모든 컷의 크기가 같습니다.
    const cuts = { count: 5, columns: 3, rows: 2 }
    expect(paintCutRect({ width: 1000, height: 601 }, cuts, 0)).toEqual({ x: 0, y: 0, width: 333, height: 300 })
    expect(paintCutRect({ width: 1000, height: 601 }, cuts, 4)).toEqual({ x: 333, y: 301, width: 333, height: 300 })
  })
})

describe('여러 컷 2D 이펙트', () => {
  it('시트 시안을 컷마다 같은 배율과 자리로 맞추고 순서·시간·기준점을 묶음에 담는다', async () => {
    const lib = await tempLibrary()
    const settings = settingsOf()
    const { asset } = await createKindAsset({ root: lib.root, name: '번개', request: '내려치는 번개', gameId: null, method: 'paint', settings })
    const target = (stageId: PaintStageId) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const store = (stageId: PaintStageId) => new StageStore<PaintDocument>(asset, stageId)
    const cuts = paintCuts(settings)!
    const cell = 200

    // 컷마다 색이 다르고, 뒤 컷일수록 위로 솟습니다.
    const sheet = blankImage(cuts.columns * cell, cuts.rows * cell)
    COLORS.forEach((color, i) => {
      const { x, y } = paintCutRect(sheet, cuts, i)
      fill(sheet, x + 80, y + 140 - i * 20, 40, 40 + i * 20, [...color, 160])
    })
    await store('01-design').createDraft(await paintDocumentFromPng(encodePng(sheet), asset.blobs), 'human')
    await store('01-design').commitVersion('human')
    const refine = await openStage(target('02-refine'))
    await confirmStage(target('02-refine'), refine.draft!.documentHash)

    const { prompt } = await designInputs({
      blobs: asset.blobs, stage: { asset, id: '01-design' }, directory: await tempDir(), resourceRoot: process.cwd(), inputs: [],
      run: { runId: 'r', target: target('01-design'), worker: { type: 'app', job: 'script', name: '' }, baseHash: null }
    }, { kind: 'paint-design', count: 1, fromCandidate: null, reason: null })
    expect(prompt).toContain(`가로 ${cuts.columns}칸, 세로 ${cuts.rows}칸`)
    expect(prompt).toContain('5컷')

    const runner = createRunner({
      keys: new KeyRing(), bridge: stagesBridge(async () => ({ resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON }), () => {}),
      mcpUrl: async () => { throw new Error('A script does not need the AI server') }
    })
    const run = async (stageId: PaintStageId, payload: unknown): Promise<void> => {
      const before = await openStage(target(stageId))
      const started = await runner.start({
        target: target(stageId), worker: { type: 'app', job: 'script', name: '2D 그림' }, task: { kind: 'method', payload },
        seenDraftHash: before.draft?.documentHash ?? null
      })
      if (!started.ok) throw new Error(started.error)
      expect(await runner.settled(started.run.runId)).toMatchObject({ state: 'done', failure: null })
      const result = (await runner.result(started.run.runId))!
      expect(await runner.accept({ runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })).toMatchObject({ ok: true })
    }
    await run('03-remove-background', { mode: 'auto' })
    const cleaned = await openStage(target('03-remove-background'))
    expect(cleaned.checks?.checks ?? []).toEqual([])
    await confirmStage(target('03-remove-background'), cleaned.draft!.documentHash)

    const panel = (await openStage(target('04-fit'))).methodScript!.inputs.at(-1)!.panel as Extract<PaintScriptPanel, { kind: 'paint-fit' }>
    expect(panel).toMatchObject({ canvas: { width: 512, height: 512 }, source: { x: 80, y: 60, width: 40, height: 120 }, cuts: { ...cuts, durationMs: 90, loop: false } })
    await run('04-fit', { destination: { x: 206, y: 100, width: 100, height: 300 }, layout: { kind: 'effect', anchor: { x: 256, y: 400 } } })
    const fitted = await openStage(target('04-fit'))
    expect(fitted.checks?.checks ?? []).toEqual([])
    await confirmStage(target('04-fit'), fitted.draft!.documentHash)

    const { dir } = await writeExportBundle(lib, asset.meta.assetId)
    expect(JSON.parse(await readFile(join(dir, 'effect.json'), 'utf8'))).toEqual({ sheet: {
      file: 'sheet.png', frameWidth: 512, frameHeight: 512, frameCount: 5, durations: [90, 90, 90, 90, 90],
      loop: false, anchor: { x: 256, y: 400 }, display: 'smooth'
    } })
    const strip = decodePng(await readFile(join(dir, 'sheet.png')))
    expect(strip).toMatchObject({ width: 512 * 5, height: 512 })
    COLORS.forEach((color, i) => {
      // 발치는 모든 컷이 같은 줄이고, 꼭대기만 컷마다 다릅니다.
      expect(rgba(strip, i * 512 + 256, 398)).toEqual([...color, 160])
      expect(rgba(strip, i * 512 + 256, 402)).toEqual([0, 0, 0, 0])
      expect(rgba(strip, i * 512 + 256, 304 - i * 50)).toEqual([...color, 160])
      expect(rgba(strip, i * 512 + 256, 296 - i * 50)).toEqual([0, 0, 0, 0])
    })
    if (process.env.W154_BUNDLES) await cp(dir, join(process.env.W154_BUNDLES, asset.meta.assetId), { recursive: true })

    const version = await store('04-fit').readVersion(1)
    const { output } = await readAssetOutput(lib.root, { assetId: asset.meta.assetId, stageId: '04-fit', version: 1, hash: version.documentHash, slot: 'design' })
    if (output.shape !== 'picture-set') throw new Error('그림 세트가 아닙니다')
    expect(output.set).toMatchObject({ canvas: { width: 512, height: 512 }, loop: false, anchor: { x: 256, y: 400 } })
    expect(output.set.directions[0].frames.map(({ durationMs }) => durationMs)).toEqual([90, 90, 90, 90, 90])
    const third = decodePng(await asset.blobs.get(output.set.directions[0].frames[2].blob))
    expect(rgba(third, 256, 398)).toEqual([...COLORS[2], 160])
  }, 60000)

  it('옆 컷에 닿은 그림을 배경 단계에서, 한 컷 밖으로 나간 그림을 크기 맞춤에서 알린다', async () => {
    const lib = await tempLibrary()
    const settings = settingsOf({ frameWidth: 16, frameHeight: 16, frameCount: 4 })
    const { asset } = await createKindAsset({ root: lib.root, name: '불꽃', request: '불꽃', gameId: null, method: 'paint', settings })
    const cuts = paintCuts(settings)!
    const sheet = blankImage(16 * cuts.columns, 16 * cuts.rows)
    fill(sheet, 12, 4, 8, 4, [200, 80, 20, 255])
    const doc: PaintDocument = { ...await paintDocumentFromPng(encodePng(sheet), asset.blobs), layout: null }
    for (const id of ['03-remove-background', '04-fit'] as const) {
      const stage = new StageStore<PaintDocument>(asset, id)
      await stage.createDraft(id === '04-fit' ? { ...doc, layout: { kind: 'effect', anchor: { x: 17, y: 8 } } } : doc, 'human')
      const checks = (await openStage({ root: lib.root, assetId: asset.meta.assetId, stageId: id })).checks!.checks
      expect(checks.find((check) => check.id === 'paint-edge')).toMatchObject({ text: expect.stringContaining('컷'), areas: [{ x: 15, y: 4, width: 1, height: 4 }, { x: 16, y: 4, width: 1, height: 4 }] })
      // 기준점은 시트가 아니라 한 컷 안에 있어야 합니다.
      expect(checks.some((check) => check.id === 'paint-anchor')).toBe(id === '04-fit')
    }
  })
})
