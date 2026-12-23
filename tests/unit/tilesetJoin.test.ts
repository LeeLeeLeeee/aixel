import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { RunStartRequest, RunTask } from '../../src/shared/runs'
import type { StageTarget } from '../../src/shared/stages'
import { joinedTilesetWords, tilesetCanvas, tileKindSettingsProblem, type TilesetSettings } from '../../src/shared/tileKinds'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { tileClasses, tilesetBandWidth, tilesetComposed } from '../../src/core/kinds/tileReferences'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { summarizeAssets } from '../../src/core/summary'
import {
  acceptPixelStage, appendDesignCandidates, chooseUpstream, confirmStage, openStage, pickCandidate, prepareDesignRun, prepareStageRun, readDesignOutputs, runPixelStage
} from '../../src/core/stages'
import { saveTilePack } from '../../src/core/stages/runs'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { composedIsland } from '../../src/core/kinds/tileCompose'
import { quarterMask, quarterParts, quarterTiles } from '../../src/core/kinds/quarterTiles'
import { completeQuarterPack, prepareQuarterPack } from '../../src/core/stages/quarterTileRun'
import { askEdge } from '../../src/core/stages/edgePieces'
import { tempDir, tempLibrary } from './helpers'
import { installLegacyTileset } from '../fixtures/legacyTileset'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const target = (asset: AssetHandle, stageId = '01-design'): StageTarget => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })
const GRASS = ['#3c8c3c', '#5aa050']
const STONE = ['#4a4a52', '#6a6a72']
const LAKE = ['#2850a0', '#3c64b4']
const exec = promisify(execFile)

/** A confirmed 16px material whose first tile is a small two-colour pattern. */
async function material(root: string, name: string, colors: string[], tileSize = 16) {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize, view: 'top-down', repeat: 'both', variants: 1 } } })
  await publish(asset, colors, tileSize)
  return asset
}

async function publish(asset: AssetHandle, colors: string[], tileSize = 16) {
  const stage = new StageStore(asset, '05-material')
  const image = blankImage(tileSize, tileSize)
  for (let y = 0; y < tileSize; y++) for (let x = 0; x < tileSize; x++) setPixel(image, x, y, colors[(x * 3 + y * 5) % 7 === 0 ? 1 : 0])
  const document = pixelDocument(tileSize, tileSize, colors, await asset.blobs.put(encodePng(image), 'png'))
  document.finish = { kind: 'material', route: 'drafts', swatch: null }
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  return stage.commitVersion('human')
}

async function pin(asset: AssetHandle, slot: string): Promise<AssetInputChoice> {
  const result = (await new StageStore(asset, '05-material').latestVersion())!
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId: '05-material', version: result.version, hash: result.documentHash } }
}

async function tileset(shape: Partial<TilesetSettings> = {}, lowerColors = STONE, nativeTiles = false) {
  const lib = await tempLibrary()
  const upper = await material(lib.root, '풀밭', GRASS)
  const lower = await material(lib.root, '돌바닥', lowerColors)
  const settings: TilesetSettings = {
    tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'asset', assetId: upper.meta.assetId },
    lower: { source: 'asset', assetId: lower.meta.assetId }, ...shape
  }
  const pins = [await pin(upper, 'upper'), ...(settings.lower.source === 'asset' ? [await pin(lower, 'lower')] : [])]
  const { asset } = await createKindAsset({ root: lib.root, name: '풀밭 돌바닥', request: '풀밭과 돌바닥', gameId: null,
    settings: { kind: 'tileset', tileset: settings }, assetInputs: pins, ...(nativeTiles ? { nativeTiles: true } : {}) })
  return { asset, upper, lower, settings }
}

async function confirmDesign(asset: AssetHandle) {
  const { draft } = await openStage(target(asset))
  return confirmStage(target(asset), draft!.documentHash)
}

const bandTask = (fromCandidate: string): RunTask => ({
  kind: 'redo', redo: { kind: 'reason', reason: '두 재질이 만나는 경계 띠만 자연스럽게 다시 그립니다' }, design: { count: 2, fromCandidate, band: true }
})

describe('M54 두 재질로 타일셋', () => {
  it('두 쪽이 모두 재질이면 디자인 단계에 합친 시안 1장이 골라져 있고 AI 실행은 없다', async () => {
    const { asset, settings } = await tileset()
    const rows = await summarizeAssets(asset.lib)
    expect(rows.filter(({ kind }) => kind === 'material').map(({ exportText }) => exportText))
      .toEqual(Array(2).fill('타일셋 풀밭 돌바닥에 들어감 · 따로 보낼 필요 없음'))
    const view = await openStage(target(asset))
    expect(view.design!.candidates).toHaveLength(1)
    const [joined] = view.design!.candidates
    expect(joined).toMatchObject({ tool: 'compose', runId: null, width: 208, height: 208 })
    expect(joined.tileJoinCorrections?.length).toBeGreaterThan(0)
    expect(joined.tileJoinCorrections?.every((i) => i >= 0 && i < joined.width * joined.height)).toBe(true)
    expect(joined.note).toBe('풀밭 1판과 돌바닥 1판을 섬 모양대로 합쳤습니다')
    expect(view.design!.pickedId).toBe(joined.id)
    expect(view.draft).not.toBeNull()
    // The joined island repeats each material from the canvas origin: a plain cell equals the material's first tile.
    const island = decodePng(await asset.blobs.get({ hash: joined.blob, ext: 'png' }))
    expect(island.width).toBe(tilesetCanvas(settings).width)
    const colours = new Set<string>()
    for (let y = 0; y < island.height; y++) for (let x = 0; x < island.width; x++) colours.add(pixelAt(island, x, y)!)
    expect([...colours].sort()).toEqual([...GRASS, ...STONE].sort())
    // Opening again does not add another.
    const reopened = (await openStage(target(asset))).design!.candidates
    expect(reopened).toHaveLength(1)
    expect(reopened[0].tileJoinCorrections).toEqual(joined.tileJoinCorrections)
  })

  it('한쪽이 말로 설명이면 합친 시안이 없다', async () => {
    const { asset } = await tileset({ lower: { source: 'words', description: '진흙' } })
    expect((await openStage(target(asset))).design!.candidates).toEqual([])
  })

  it('시안이 이미 있는 옛 타일셋은 열어도 합친 시안을 더하지 않는다', async () => {
    const { asset, settings } = await tileset()
    const image = blankImage(tilesetCanvas(settings).width, tilesetCanvas(settings).height)
    setPixel(image, 0, 0, GRASS[0])
    await appendDesignCandidates(target(asset), [{ bytes: encodePng(image), tool: 'codex' }])
    expect((await openStage(target(asset))).design!.candidates.map(({ tool }) => tool)).toEqual(['codex'])
  })

  it('재질 새 판으로 다시 시작하면 새 판으로 합친 시안을 더해 고른다', async () => {
    const { asset, lower } = await tileset()
    await openStage(target(asset))
    await confirmDesign(asset)
    await publish(lower, LAKE)
    const view = await openStage(target(asset))
    expect(view.upstream).toMatchObject([{ asset: { slot: 'lower' }, latest: { version: 2 } }])
    const restarted = await chooseUpstream(target(asset), view.upstream[0].key!, 'restart')
    const list = restarted.design!.candidates
    expect(list.map(({ tool }) => tool)).toEqual(['compose', 'compose'])
    expect(list[1].note).toBe('풀밭 1판과 돌바닥 2판을 섬 모양대로 합쳤습니다')
    expect(restarted.design!.pickedId).toBe(list[1].id)
  })

  it('같은 재질을 위와 아래에 고르면 만들지 않는다', () => {
    const side = { source: 'asset' as const, assetId: 'a' }
    expect(tileKindSettingsProblem({ kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 16, upper: side, lower: side } }))
      .toBe('위와 아래에 서로 다른 재질을 고르거나 설명해 주세요.')
  })

  it('띠는 재질이 만나는 선을 따라가고 민 타일과 타일 가장자리는 비운다', () => {
    const grass = blankImage(16, 16)
    const stone = blankImage(16, 16)
    for (let i = 0; i < 256; i++) { grass.data.set([60, 140, 60, 255], i * 4); stone.data.set([74, 74, 82, 255], i * 4) }
    for (const layout of [16, 47] as const) {
      const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout, upper: { source: 'asset', assetId: 'a' }, lower: { source: 'asset', assetId: 'b' } }
      const { image, band } = tilesetComposed(settings, grass, stone)
      expect(band.some(Boolean)).toBe(true)
      for (let cy = 0; cy < image.height / 16; cy++) {
        for (let cx = 0; cx < image.width / 16; cx++) {
          const colours = new Set<string>()
          let marked = false
          for (let y = cy * 16; y < cy * 16 + 16; y++) {
            for (let x = cx * 16; x < cx * 16 + 16; x++) {
              colours.add(pixelAt(image, x, y) ?? 'clear')
              if (!band[y * image.width + x]) continue
              marked = true
              // Off the tile's outer pixels, which 05 matches with the neighbour tiles.
              expect([x % 16, y % 16].some((n) => n === 0 || n === 15)).toBe(false)
            }
          }
          // Only tiles that hold both materials: plain tiles stay the materials'.
          if (marked) expect(colours.size).toBe(2)
        }
      }
    }
    expect(tilesetBandWidth({ tileSize: 16 } as TilesetSettings)).toBe(3)
    expect(tilesetBandWidth({ tileSize: 8 } as TilesetSettings)).toBe(2)
  })

  it('경계 다듬기는 한 칸 크기의 섬과 띠 마스크를 보내고 칠한 칸만 받는다', async () => {
    const { asset, settings } = await tileset({}, STONE, true)
    const joined = (await openStage(target(asset))).design!.candidates[0]
    const prepare = (task: RunTask) => prepareStageRun({ target: target(asset), worker: codex, task, seenDraftHash: null }, { pythonPath })
    const prepared = await prepare(bandTask(joined.id))
    expect(prepared.design).toEqual({ count: 2, fromCandidate: joined.id, band: true })
    const dir = await tempDir()
    const { prompt, direct, draws } = await prepareDesignRun(prepared, dir)
    expect({ direct, draws }).toEqual({ direct: true, draws: 2 })
    expect(prompt).toContain('Do not resize')
    expect(prompt).not.toContain('섬 본보기')
    const source = decodePng(await readFile(join(dir, 'source-candidate.png')))
    const mask = decodePng(await readFile(join(dir, 'painted-mask.png')))
    const { band, image } = (await composedIsland(asset.lib.root, settings, prepared.inputs, undefined, null, prepared.spec.defaults.palette, true))!
    expect([source.width, source.height]).toEqual([208, 208])
    expect(source).toEqual(image)
    expect([mask.width, mask.height]).toEqual([208, 208])
    expect(Array.from(band, Boolean)).toEqual(Array.from(band, (_, i) => mask.data[i * 4] === 255))

    const { base } = await askEdge(target(asset), 3, '풀을 더 어둡게')
    const edgeDir = await tempDir()
    const edge = await prepare({ kind: 'redo', redo: { kind: 'reason', reason: '풀' },
      design: { count: 1, fromCandidate: base, band: true, edge: true } })
    await prepareDesignRun(edge, edgeDir)
    const edgeMask = decodePng(await readFile(join(edgeDir, 'painted-mask.png')))
    const marked = edgeMask.data.findIndex((value, i) => i % 4 === 0 && value === 255) / 4
    expect(marked).toBeGreaterThanOrEqual(0)
    const x = marked % edgeMask.width, y = Math.floor(marked / edgeMask.width)
    const painted = await prepare({ kind: 'redo', redo: { kind: 'painted', cells: [{ x, y }], reason: '풀을 더 어둡게' },
      design: { count: 1, fromCandidate: base, band: true, edge: true } })
    const paintedDir = await tempDir()
    await prepareDesignRun(painted, paintedDir)
    const before = decodePng(await readFile(join(paintedDir, 'source-candidate.png')))
    const changed = [...GRASS, ...STONE].find(color => color !== pixelAt(before, x, y))!
    const paintedImage = blankImage(before.width, before.height)
    for (let row = 0; row < before.height; row++) for (let col = 0; col < before.width; col++) setPixel(paintedImage, col, row, changed)
    await writeFile(join(paintedDir, 'out', 'candidate-1.png'), encodePng(paintedImage))
    const [kept] = await readDesignOutputs(painted, paintedDir)
    setPixel(before, x, y, changed)
    expect(kept.fromCandidate).toBe(base)
    expect(decodePng(await readFile(kept.file))).toEqual(before)
  }, 30_000)

  it('같은 두 재질로 만든 16장과 47장은 기본 이름이 다르다', () => {
    expect(joinedTilesetWords('풀밭', '호수', 16)).toEqual({ request: '풀밭과 호수 경계', name: '풀밭과 호수 16장' })
    expect(joinedTilesetWords('돌바닥', '풀밭', 47)).toEqual({ request: '돌바닥과 풀밭 경계', name: '돌바닥과 풀밭 47장' })
    expect(joinedTilesetWords('호수', '흙', 16).name).toBe('호수와 흙 16장')
  })

  it('디자인 새 판의 크기가 다르면 픽셀 단계는 칸을 비교하지 않고 두 크기를 알린다', async () => {
    const { asset } = await tileset()
    await openStage(target(asset))
    await confirmDesign(asset)
    const design = (await new StageStore(asset, '01-design').latestVersion())!
    // A confirmed 02 made from the joined design v1.
    const pixel = new StageStore(asset, '02-pixel')
    const flat = blankImage(208, 208)
    for (let y = 0; y < 208; y++) for (let x = 0; x < 208; x++) setPixel(flat, x, y, GRASS[0])
    await pixel.replaceDraft(pixelDocument(208, 208, GRASS, await asset.blobs.put(encodePng(flat), 'png')), 'human',
      { inputs: [{ assetId: asset.meta.assetId, stageId: '01-design', version: design.version, hash: design.documentHash }], startedFrom: null }, null)
    await pixel.commitVersion('human')
    // 경계 다듬기 brings back the AI's own size: v2 is 1248×1248, not the 208×208 canvas.
    const big = blankImage(1248, 1248)
    for (let y = 0; y < 1248; y++) for (let x = 0; x < 1248; x++) setPixel(big, x, y, LAKE[(x + y) % 2])
    const [candidate] = await appendDesignCandidates(target(asset), [{ bytes: encodePng(big), tool: 'codex' }])
    await pickCandidate(target(asset), candidate.id)
    await confirmDesign(asset)
    const [change] = (await openStage(target(asset, '02-pixel'))).upstream
    expect(change).toMatchObject({ stageId: '01-design', changedCells: [], resized: { from: { width: 208, height: 208 }, to: { width: 1248, height: 1248 } } })
  })

  it('말로 설명한 재질은 확정 재질을 고른 뒤에만 경계를 만들 수 있다', async () => {
    const words = { lower: { source: 'words' as const, description: '진흙' } }
    await expect(tileset(words, STONE, true)).rejects.toThrow('한 칸 크기의 확정 재질을 골라 주세요.')
    const { asset, settings } = await tileset(words)
    const image = blankImage(tilesetCanvas(settings).width, tilesetCanvas(settings).height)
    setPixel(image, 0, 0, GRASS[0])
    const [candidate] = await appendDesignCandidates(target(asset), [{ bytes: encodePng(image), tool: 'codex' }])
    await expect(prepareStageRun({ target: target(asset), worker: codex, task: bandTask(candidate.id), seenDraftHash: null }))
      .rejects.toThrow('옛 타일셋의 큰 시안은 줄여서 다시 만들 수 없습니다')
  })

  it.skipIf(!pythonPath).each([[16, 'top-down'], [47, 'top-down'], [16, 'side'], [47, 'side']] as const)(
    '두 재질을 1:1로 합쳐 마무리까지 정지 검사를 통과한다 (%s장 %s)', async (layout, view) => {
    const { asset } = await tileset({ layout, view }, STONE, true)
    await openStage(target(asset))
    await confirmDesign(asset)
    for (const stageId of ['02-pixel', '03-clean', '04-touch', '05-tileset']) {
      const seenDraftHash = (await openStage(target(asset, stageId))).draft?.documentHash ?? null
      if (stageId !== '04-touch') {
        const prepared = await prepareStageRun({ target: target(asset, stageId), worker: script, task: { kind: 'stage' }, seenDraftHash }, { pythonPath })
        const dir = await tempDir()
        const result = await runPixelStage(prepared, dir)
        expect(result.checks.filter(({ ok, level }) => !ok && level === 'block').map(({ id, text }) => `${stageId} ${id}: ${text}`)).toEqual([])
        if (stageId === '02-pixel') {
          expect(result.document.tileContactsPrepared).toBe(true)
          for (const id of ['tileJoinAdjusted', 'tileBaseDrift']) {
            expect(result.checks.find(row => row.id === id)).toMatchObject({ level: 'notice', areas: expect.arrayContaining([expect.objectContaining({ width: expect.any(Number) })]) })
          }
          expect(result.checks.map(({ id }) => id)).not.toContain('restore')
          expect(result.checks.map(({ id }) => id)).not.toContain('snap')
          expect(await readFile(join(dir, 'result.png')).then(decodePng)).toEqual(await readFile(join(dir, 'island-base.png')).then(decodePng))
        }
        if (stageId === '05-tileset') expect(result.document.finish).toMatchObject({ kind: 'tileset', tiles: expect.any(Array) })
        await acceptPixelStage(prepared, result, `${stageId}-test`)
      }
      const { draft } = await openStage(target(asset, stageId))
      await confirmStage(target(asset, stageId), draft!.documentHash)
    }
  }, 60_000)

  it.skipIf(!pythonPath).each([16, 47] as const)('마름모 격자에서 그린 두 재질의 마스크와 접합을 검사하고 확정한다 (%s장)', async layout => {
    const { asset, settings } = await tileset({ layout, view: 'quarter' }, STONE, true)
    const finish = target(asset, '05-material')
    const seenDraftHash = (await openStage(finish)).draft?.documentHash ?? null
    const prepared = await prepareStageRun({ target: finish, worker: codex, task: { kind: 'stage', tilePack: { part: null } }, seenDraftHash }, { pythonPath })
    const dir = await tempDir()
    const run = await prepareQuarterPack(prepared, dir, settings)
    const ids = quarterParts(settings)
    expect(run.prompt).toContain('16×8 grid')
    await mkdir(join(dir, 'out'), { recursive: true })
    const edge = ids.find(id => id.startsWith('mask-'))!
    for (const id of ids) {
      const image = blankImage(16, 8)
      tileClasses(settings, quarterMask(settings, id)).forEach((kind, i) => {
        if (kind) setPixel(image, i % 16, Math.floor(i / 16), kind === 1 ? GRASS[0] : STONE[0])
      })
      await writeFile(join(dir, 'out', `${id}.png`), encodePng(image))
    }
    const file = join(dir, 'out', `${edge}.png`)
    const valid = await readFile(file)
    const bad = decodePng(valid)
    bad.data[bad.data.findIndex((alpha, i) => i % 4 === 3 && alpha === 255)] = 0
    await writeFile(file, encodePng(bad))
    await expect(completeQuarterPack(prepared, dir, settings)).rejects.toThrow('지정된 마스크와 1칸 다릅니다')
    expect(((await openStage(finish)).draft?.documentHash ?? null)).toBe(seenDraftHash)
    await writeFile(file, valid)
    const result = await completeQuarterPack(prepared, dir, settings)
    expect(result.checks.filter(({ ok }) => !ok)).toEqual([])
    expect(result.document.frames.map(({ id }) => id)).toEqual(ids)
    expect(result.document.finish).toMatchObject({ kind: 'tileset', tiles: quarterTiles(settings) })
    await saveTilePack(prepared, result, 'quarter-test', () => {})
    await confirmStage(finish, documentHash(result.document))
  }, 30_000)

  it.skipIf(!pythonPath)('손질에서 반복 조각의 편집 누락을 막고, 기존 손질 판은 이전 방식으로 마무리한다', async () => {
    const { asset } = await tileset({}, STONE, true)
    await openStage(target(asset))
    await confirmDesign(asset)
    const run = async (stageId: string, task: RunTask = { kind: 'stage' }, source = asset) => {
      const seenDraftHash = (await openStage(target(source, stageId))).draft?.documentHash ?? null
      const prepared = await prepareStageRun({ target: target(source, stageId), worker: script, task, seenDraftHash }, { pythonPath })
      const result = await runPixelStage(prepared, await tempDir())
      if (task.kind !== 'check') await acceptPixelStage(prepared, result, `${stageId}-test`)
      return result
    }
    for (const stageId of ['02-pixel', '03-clean']) {
      const result = await run(stageId)
      expect(result.document.tileContactsPrepared).toBe(true)
      await confirmStage(target(asset, stageId), documentHash(result.document))
    }
    const touchTarget = target(asset, '04-touch')
    await openStage(touchTarget)
    const touch = new StageStore<PixelDocument>(asset, touchTarget.stageId)
    const draft = await touch.readDraft()
    const layer = draft.document.layers[0]
    if (layer.kind !== 'pixel') throw new Error('기준 그림이 없습니다.')
    const original = decodePng(await asset.blobs.get(layer.cels.f1.image))
    const colorChange = (x: number, y: number) => {
      const before = pixelAt(original, x, y)!
      const after = draft.document.palette.find((color) => color !== before)!
      return { x, y, before, after }
    }
    const edit: CellsChange = { type: 'cells', frameId: 'f1', layerId: layer.id, cells: [colorChange(77, 5)] }
    await touch.applyEdit({ author: 'human', baseHash: documentHash(draft.document), changes: [edit] })
    const edited = await openStage(touchTarget)
    expect(edited.checks?.checks.find(({ id }) => id === 'tileRepeatDiff')).toMatchObject({
      ok: false, level: 'block', cells: expect.arrayContaining([{ x: 29, y: 5 }, { x: 77, y: 5 }])
    })
    await expect(confirmStage(touchTarget, edited.draft!.documentHash)).rejects.toThrow('확정을 막는 검사')

    const legacyAsset = await openAsset(asset.lib, await installLegacyTileset(asset.lib.root, 'motion'))
    const legacyTouch = new StageStore<PixelDocument>(legacyAsset, '04-touch')
    const saved = (await legacyTouch.latestVersion())!
    const { tileContactsPrepared: _prepared, ...legacy } = saved.document
    const legacyLayer = legacy.layers[0]
    if (legacyLayer.kind !== 'pixel') throw new Error('옛 기준 그림이 없습니다.')
    const legacyImage = decodePng(await legacyAsset.blobs.get(legacyLayer.cels.f1.image))
    const edgeBefore = pixelAt(legacyImage, 31, 1)
    setPixel(legacyImage, 31, 1, legacy.palette.find(color => color !== edgeBefore)!)
    legacyLayer.cels = { f1: { ...legacyLayer.cels.f1, image: await legacyAsset.blobs.put(encodePng(legacyImage), 'png') } }
    const legacyHash = documentHash(legacy)
    const legacyDraft = await legacyTouch.readDraft()
    await legacyTouch.replaceDraft(legacy, 'human', legacyDraft.origin!, legacyDraft)
    expect((await run('04-touch', { kind: 'check', question: '다시 검사' }, legacyAsset)).checks.map(({ id }) => id)).not.toContain('tileContacts')
    await legacyTouch.commitVersion('human')
    const finish = await run('05-tileset', { kind: 'redo', redo: { kind: 'restart', reason: null } }, legacyAsset)
    expect(finish.document.finish).toMatchObject({ kind: 'tileset', harmonized: { changedPixels: expect.any(Number) } })
    if (finish.document.finish?.kind !== 'tileset') throw new Error('타일셋 마무리가 없습니다.')
    expect(finish.document.finish.contactsPrepared).toBeUndefined()
    expect(finish.document.finish.harmonized?.changedPixels).toBeGreaterThan(0)
    await confirmStage(target(legacyAsset, '05-tileset'), documentHash(finish.document))
    expect((await legacyTouch.latestVersion())?.documentHash).toBe(legacyHash)
    expect((await legacyTouch.readVersion(1)).documentHash).toBe(saved.documentHash)
  }, 30000)

  it.skipIf(!pythonPath).each([16, 47] as const)('두 단색의 합성 직후와 마무리 접합이 같다 (%s장)', async (layout) => {
    for (const [view, size] of [['top-down', 16], ['side', 16], ['quarter', 16], ['quarter', 18]] as const) {
      const plain = (color: string) => {
        const picture = blankImage(size, size)
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) setPixel(picture, x, y, color)
        return picture
      }
      const settings: TilesetSettings = { view, tileSize: size, layout, upper: { source: 'asset', assetId: 'a' }, lower: { source: 'asset', assetId: 'b' } }
      const lower = plain('#3d8d3d')
      const upper = plain(GRASS[0])
      const { image, band } = tilesetComposed(settings, upper, lower)
      expect(band.some(Boolean)).toBe(true)
      const work = await tempDir()
      await writeFile(join(work, 'picture.png'), encodePng(image))
      await writeFile(join(work, 'settings.json'), JSON.stringify(settings))
      await exec(pythonPath!, ['-c', `
import json, sys
from pathlib import Path
import numpy as np
from kinds_tileset import align_sample, contact_problems, edge_pairs, extract, pure_cells, start
from pixel import load_rgba
from tileset_geometry import canvas, entries, position, tile_mask, tile_size
folder = Path(sys.argv[1])
settings = json.loads((folder / "settings.json").read_text())
settings["variantPatch"] = settings["layout"] == 47
spec = {"tileset": settings, "criteria": {"palette": {"colors": ["#3c8c3c", "#3d8d3d"]}}}
sample = load_rgba(folder / "picture.png")
def assert_plain(picture):
    tw, th = tile_size(settings)
    for side, cells in pure_cells(settings).items():
        expected = (60, 140, 60, 255) if side == "upper" else (61, 141, 61, 255)
        for gx, gy in cells:
            px, py = position(settings, gx, gy)
            assert np.all(picture[py:py + th, px:px + tw][tile_mask(settings)] == expected), (settings, side, gx, gy)
assert_plain(sample)
sides, corners = contact_problems(sample, settings)
assert sides[0] == corners[0] == 0, (settings, sides[:2], corners[:2])
_, changed = align_sample(sample, settings)
w, h = canvas(settings)
assert not changed.any(), (settings, int(changed[:h, :w].sum()), int(changed[:, w:].sum()))
assert (corners[1] > 0) == (settings["view"] == "quarter"), corners[:2]
def review(name, label, image):
    image.save(folder / name)
checks, fields = start(folder, spec, {"keepContacts": True}, review)
assert all(row["ok"] for row in checks), checks
tiles, _ = extract(sample, settings)
assert fields["sheet"]["harmonized"]["changedPixels"] == 0
for tile, file in zip(tiles, fields["sheet"]["tiles"], strict=True):
    np.testing.assert_array_equal(tile, load_rgba(folder / "out" / file))
w, h = canvas(settings)
np.testing.assert_array_equal(sample[:h, :w], load_rgba(folder / "island.png"))
assert_plain(load_rgba(folder / "island.png"))
damaged = sample.copy()
row = entries(settings)[-1]
x, y = position(settings, *row["source"])
ey, ex, _, _ = edge_pairs(settings, "right")
px, py = x + ex[0], y + ey[0]
damaged[py, px, :3] = (61, 141, 61) if damaged[py, px, 0] == 60 else (60, 140, 60)
from PIL import Image
Image.fromarray(damaged).save(folder / "picture.png")
checks, fields = start(folder, spec, {"keepContacts": True}, review)
assert not fields and any(row["id"] == "tileJoinDrift" and row["areas"] for row in checks), checks
assert (folder / "join-drift.png").exists()
      `, work], { env: { ...process.env, PYTHONPATH: join(process.cwd(), 'python') } })
    }
  }, 30000)
})
