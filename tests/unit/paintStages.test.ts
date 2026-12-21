import { cp, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { writeExportBundle } from '../../src/core/exportBundle'
import { compositePaint } from '../../src/core/methods/paint/composite'
import { paintDocumentFromPng, readPaintTile, storePaintTile } from '../../src/core/methods/paint/tiles'
import { blankImage, decodePng, encodePng, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { readAssetOutput } from '../../src/core/stages/assetInputs'
import { createKindAsset } from '../../src/core/stages/kinds'
import { prepareDesignRun, prepareStageRun } from '../../src/core/stages/runs'
import { chooseUpstream, confirmStage, openStage } from '../../src/core/stages/state'
import { createRunner, type Runner } from '../../src/main/runner/runner'
import { stagesBridge } from '../../src/main/runner/service'
import type { PaintDocument, PaintSettings, PaintStageId } from '../../src/shared/paint'
import type { StageTarget } from '../../src/shared/stages'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const item = { kind: 'item', item: { size: 16, held: false, madeFor: null } } as const
const prop = { kind: 'prop', prop: {
  footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side',
  light: { color: 'warm', range: 'small' }, exitFrame: false
} } as const
const effect = { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 1, durationMs: 140, loop: true } } as const
const rgba = (image: Rgba, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x + 1) * 4)]

function newRunner() {
  return createRunner({
    keys: new KeyRing(),
    bridge: stagesBridge(async () => ({ resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON }), () => {}),
    mcpUrl: async () => { throw new Error('A script does not need the AI server') }
  })
}

async function prepare(settings: PaintSettings, opaqueBackdrop = false) {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: settings.kind, request: '반투명 그림', gameId: null, method: 'paint', settings })
  const target = (stageId: PaintStageId) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const store = (stageId: PaintStageId) => new StageStore<PaintDocument>(asset, stageId)
  const image = blankImage(8, 8)
  if (opaqueBackdrop) {
    image.data.fill(255)
    image.data.set([244, 244, 244, 255], 0)
    image.data.set([215, 215, 215, 255], (3 * 8 + 1) * 4)
    image.data.set([244, 244, 244, 255], (6 * 8 + 1) * 4)
  }
  for (let y = 2; y < 6; y++) {
    for (let x = 2; x < 6; x++) image.data.set([180, 40, 60, 128], (y * 8 + x) * 4)
  }
  if (opaqueBackdrop) image.data.set([244, 244, 244, 255], (4 * 8 + 4) * 4)
  const doc = await paintDocumentFromPng(encodePng(image), asset.blobs)
  const light = blankImage(8, 8)
  light.data.set([250, 208, 87, 64], (3 * 8 + 3) * 4)
  doc.layers.push((await paintDocumentFromPng(encodePng(light), asset.blobs, '빛')).layers[0])
  await store('01-design').createDraft(doc, 'human')
  await store('01-design').commitVersion('human')
  const refine = await openStage(target('02-refine'))
  expect(refine.draft?.startedFrom).toMatchObject({ stageId: '01-design', version: 1 })
  await confirmStage(target('02-refine'), refine.draft!.documentHash)
  return { lib, asset, target, store, doc }
}

async function run(runner: Runner, target: StageTarget, payload: unknown, inputVersion?: number) {
  const current = await openStage(target)
  const started = await runner.start({
    target, worker: { type: 'app', job: 'script', name: '2D 그림' }, task: { kind: 'method', payload }, inputVersion,
    seenDraftHash: current.draft?.documentHash ?? null
  })
  if (!started.ok) throw new Error(started.error)
  const ended = await runner.settled(started.run.runId)
  expect(ended).toMatchObject({ state: 'done', decision: 'waiting', failure: null })
  const result = await runner.result(started.run.runId)
  expect(result).toMatchObject({ beforePreview: expect.stringMatching(/^data:image\/png/), afterPreview: expect.stringMatching(/^data:image\/png/) })
  if (!result) throw new Error('Missing run result')
  return { runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] }
}

async function take(runner: Runner, result: Awaited<ReturnType<typeof run>>) {
  const accepted = await runner.accept(result)
  if (!accepted.ok) throw new Error(accepted.error)
  expect(accepted.run.decision).toBe('accepted')
}

describe.skipIf(!process.env.AIXEL_TEST_PYTHON)('2D 그림 단계와 묶음', () => {
  it('keeps a backdrop on request and takes the automatic and marked cleanup from a restored run', async () => {
    const { asset, target, store, doc } = await prepare(item, true)
    const background = target('03-remove-background')
    const runner = newRunner()
    const unmodified = await run(runner, background, { mode: 'keep' })
    await take(runner, unmodified)
    const draft = await store('03-remove-background').readDraft()
    expect(draft.document.layers).toEqual(doc.layers)
    expect((await openStage(background)).checks?.checks).toMatchObject([{ id: 'paint-edge', level: 'notice', areas: expect.any(Array) }])

    // One erase mark grows over the whole like-coloured square and one keep mark over the same square wins;
    // the erase mark on the lit pixel (a different colour) removes only that pixel.
    const task = { mode: 'auto', erase: [{ x: 3, y: 3 }, { x: 4, y: 2 }], keep: [{ x: 4, y: 2 }] }
    const result = await run(runner, background, task)
    const restored = newRunner()
    await restored.assetRuns(background.root, background.assetId)
    await take(restored, result)
    const cleaned = (await store('03-remove-background').readDraft()).document
    const picture = await compositePaint(cleaned, asset.blobs)
    expect(rgba(picture, 0, 0)).toEqual([0, 0, 0, 0])
    expect(rgba(picture, 0, 1)).toEqual([0, 0, 0, 0])
    expect(rgba(picture, 1, 6)).toEqual([0, 0, 0, 0])
    const edgeAlpha = rgba(picture, 1, 3)[3]
    expect(edgeAlpha).toBeGreaterThan(0)
    expect(edgeAlpha).toBeLessThan(255)
    expect(rgba(picture, 3, 3)).toEqual([0, 0, 0, 0])
    expect(rgba(picture, 4, 4)).toEqual([244, 244, 244, 255])
    expect(rgba(picture, 4, 2)).toEqual([180, 40, 60, 128])
    expect(rgba(picture, 5, 5)).toEqual([180, 40, 60, 128])
    expect(cleaned.layers.map(({ id }) => id)).toEqual(doc.layers.map(({ id }) => id))
    const checked = await openStage(background)
    expect(checked.checks?.checks.map(({ id }) => id)).not.toContain('paint-edge')
    await confirmStage(background, checked.draft!.documentHash)

    const older = await run(restored, background, task)
    const refine = store('02-refine')
    const original = await refine.readDraft()
    const next = structuredClone(original.document)
    const tile = next.layers[0].tiles[0]
    const layer = await readPaintTile(asset.blobs, next.canvas, tile)
    layer.data.fill(0, 8 * 4, 9 * 4) // A white pixel the script already erased.
    tile.png = (await storePaintTile(asset.blobs, next.canvas, tile, layer))!
    await refine.replaceDraft(next, 'human', original.origin!, original)
    await confirmStage(target('02-refine'), (await openStage(target('02-refine'))).draft!.documentHash)
    expect(await restored.accept(older)).toMatchObject({ ok: false, error: expect.stringContaining('앞 판이 바뀌었습니다') })
    expect((await openStage(background)).upstream[0]).toMatchObject({ used: { version: 1 }, latest: { version: 2 } })
    await take(restored, await run(restored, background, task, 2))
    await confirmStage(background, (await openStage(background)).draft!.documentHash)
    expect(await store('03-remove-background').readVersion(2)).toMatchObject({
      documentHash: (await store('03-remove-background').readVersion(1)).documentHash,
      inputs: [{ stageId: '02-refine', version: 2 }]
    })
  }, 20000)

  it('shows clipped pixels, rejects wrong-sized and clipped drafts, then records the reason for an edge warning', async () => {
    const { target, store, doc } = await prepare(item)
    const runner = newRunner()
    const background = target('03-remove-background')
    await take(runner, await run(runner, background, { mode: 'auto' }))
    await confirmStage(background, (await openStage(background)).draft!.documentHash)
    const fit = target('04-fit')
    await store('04-fit').createDraft(doc, 'human')
    const wrongSize = await openStage(fit)
    expect(wrongSize.checks?.checks).toMatchObject([{ id: 'paint-size', level: 'block' }])
    await expect(confirmStage(fit, wrongSize.draft!.documentHash)).rejects.toThrow('16×16px')

    await take(runner, await run(runner, fit, { destination: { x: -2, y: 2, width: 12, height: 12 } }))
    const clipped = await openStage(fit)
    expect(clipped.checks?.checks).toEqual(expect.arrayContaining([expect.objectContaining({
      id: 'paint-clipped', level: 'block', areas: [{ x: 0, y: 2, width: 1, height: 12 }]
    })]))
    await expect(confirmStage(fit, clipped.draft!.documentHash, { reason: '확인함', checks: ['paint-edge'] })).rejects.toThrow('잘립니다')

    await take(runner, await run(runner, fit, { destination: { x: 0, y: 2, width: 12, height: 12 } }))
    const edge = await openStage(fit)
    expect(edge.checks?.checks).toMatchObject([{ id: 'paint-edge', level: 'notice' }])
    expect(edge.draft?.startedFrom).toMatchObject({ stageId: '03-remove-background', version: 1 })
    await expect(confirmStage(fit, edge.draft!.documentHash)).rejects.toThrow('까닭')
    const note = { reason: '가장자리에 닿는 배치를 확인했습니다.', checks: ['paint-edge'] }
    await confirmStage(fit, edge.draft!.documentHash, note)
    expect(await store('04-fit').readVersion(1)).toMatchObject({ confirmNote: note })
  }, 20000)

  it.each([prop, item, effect])('exports $kind as a free-color v2 bundle and a design input', async (settings) => {
    const { lib, asset, target, store } = await prepare(settings)
    const runner = newRunner()
    const background = target('03-remove-background')
    await take(runner, await run(runner, background, { mode: 'auto' }))
    await confirmStage(background, (await openStage(background)).draft!.documentHash)
    const fit = target('04-fit')
    const outputName = settings.kind === 'effect' ? 'sheet.png' : `${settings.kind}.png`
    const pictures: Uint8Array[] = []
    for (const version of [1, 2]) {
      await take(runner, await run(runner, fit, { destination: { x: version + 1, y: 2, width: 12, height: 12 } }))
      const view = await openStage(fit)
      expect(view.blocked).toBe(0)
      await confirmStage(fit, view.draft!.documentHash)
      const { dir, exportJson } = await writeExportBundle(lib, asset.meta.assetId, undefined, version)
      expect(exportJson).toMatchObject({ version: 2, exportVersion: version, kind: settings.kind })
      const metadata = JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8'))
      expect(metadata).toMatchObject({ version: 1, kind: settings.kind })
      expect(metadata).not.toHaveProperty('palette')
      const png = await readFile(join(dir, outputName))
      pictures.push(png)
      const image = decodePng(png)
      expect(image).toMatchObject({ width: 16, height: 16 })
      expect(rgba(image, 0, 0)).toEqual([0, 0, 0, 0])
      expect(rgba(image, 9, 9)).toEqual([180, 40, 60, 128])
      const info = JSON.parse(await readFile(join(dir, `${settings.kind}.json`), 'utf8'))
      if (settings.kind === 'effect') expect(info).toEqual({ sheet: {
        file: 'sheet.png', frameWidth: 16, frameHeight: 16, frameCount: 1, durations: [140],
        anchor: { x: 8, y: 8 }, loop: true, display: 'smooth'
      } })
      if (settings.kind === 'item') expect(info).toEqual({ size: 16, grip: null })
      if (settings.kind === 'prop') expect(info).toMatchObject({
        footprint: [1, 1], anchor: [8, 16], light: { color: '#ffc773', radius: 64, at: [8, 8] }
      })
      const fixtures = process.env.AIXEL_PAINT_BUNDLE_FIXTURES
      if (fixtures) {
        const copy = join(fixtures, settings.kind, String(version), asset.meta.assetId)
        await mkdir(dirname(copy), { recursive: true })
        await cp(dir, copy, { recursive: true })
      }
    }
    expect(pictures[1]).not.toEqual(pictures[0])

    const first = await store('04-fit').readVersion(1)
    const ref = { assetId: asset.meta.assetId, stageId: first.stageId, version: first.version, hash: first.documentHash }
    const { output } = await readAssetOutput(lib.root, { ...ref, slot: 'design' })
    const isEffect = settings.kind === 'effect'
    expect(output).toMatchObject({ shape: 'picture-set', set: {
      canvas: { width: 16, height: 16 }, baseDirection: 'single',
      view: settings.kind === 'prop' ? 'side' : null, loop: isEffect,
      anchor: settings.kind === 'prop' ? { x: 8, y: 16 } : isEffect ? { x: 8, y: 8 } : null,
      directions: [{ id: 'single', frames: [{ durationMs: isEffect ? 140 : 100 }] }]
    } })
    if (!isEffect) return
    const { asset: pixel } = await createKindAsset({
      root: lib.root, name: '픽셀 아이템', request: '시안', gameId: null, settings: item,
      assetInputs: [{ slot: 'design', assetId: asset.meta.assetId, version: ref, pick: {
        design: { direction: 'single', frame: 0 }, directions: [{ id: 'single', frames: [{ frame: 0, durationMs: 140 }] }], loop: true
      } }]
    })
    const designTarget = { root: lib.root, assetId: pixel.meta.assetId, stageId: '01-design' }
    await chooseUpstream(designTarget, 'slot:design', 'keep')
    const design = await prepareStageRun({
      target: designTarget,
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
      task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null
    })
    const dir = await tempDir()
    const request = await prepareDesignRun(design, dir)
    expect(request.prompt).toContain('디자인 입력 시작 그림')
    expect(await readFile(join(dir, 'reference-auto-001-design-input.png'))).toEqual(pictures[0])
  }, 20000)
})
