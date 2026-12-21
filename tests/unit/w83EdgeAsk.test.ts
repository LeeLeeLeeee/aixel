import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { RunStartRequest } from '../../src/shared/runs'
import type { StageTarget } from '../../src/shared/stages'
import { edgeBlockedPieces, EDGE_ASK_FILE } from '../../src/shared/tileEdgeAsk'
import { edgeBand, edgeShape, proposedEdge } from '../../src/shared/tileEdgeShape'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import type { AssetHandle } from '../../src/core/asset'
import { tileStageSpec } from '../../src/core/kinds/tileRun'
import { tilesetComposed, tilesetIslandPieces, tilesetScale } from '../../src/core/kinds/tileReferences'
import { readEdgeShape, saveEdgeShape } from '../../src/core/kinds/tileEdgeShape'
import { blankImage, decodePng, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, openStage, prepareDesignRun, prepareStageRun } from '../../src/core/stages'
import { acceptEdgeResult, askEdge, checkEdgeResult, dropEdgeResult, fixEdgeResult, readEdgeAsk, takeAppShape } from '../../src/core/stages/edgePieces'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
const target = (asset: AssetHandle, stageId = '01-design'): StageTarget => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })
const SAND = ['#e8c878', '#d0a858']
const TURF = ['#2c5a50', '#3c7060']

async function material(root: string, name: string, colors: string[], tileSize: number) {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize, view: 'top-down', repeat: 'both', variants: 1 } } })
  const stage = new StageStore(asset, '05-material')
  const image = blankImage(tileSize, tileSize)
  for (let y = 0; y < tileSize; y++) for (let x = 0; x < tileSize; x++) setPixel(image, x, y, colors[(x * 3 + y * 5) % 7 === 0 ? 1 : 0])
  await stage.replaceDraft(pixelDocument(tileSize, tileSize, colors, await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null }, null)
  await stage.commitVersion('human')
  return asset
}

async function pin(asset: AssetHandle, slot: string): Promise<AssetInputChoice> {
  const result = (await new StageStore(asset, '05-material').latestVersion())!
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId: '05-material', version: result.version, hash: result.documentHash } }
}

async function tileset(tileSize = 16) {
  const lib = await tempLibrary()
  const upper = await material(lib.root, '모래', SAND, tileSize)
  const lower = await material(lib.root, '풀밭', TURF, tileSize)
  const settings: TilesetSettings = { tileSize, view: 'top-down', layout: 16, upper: { source: 'asset', assetId: upper.meta.assetId }, lower: { source: 'asset', assetId: lower.meta.assetId } }
  const { asset } = await createKindAsset({ root: lib.root, name: '모래길', request: '모래길', gameId: null,
    settings: { kind: 'tileset', tileset: settings }, assetInputs: [await pin(upper, 'upper'), await pin(lower, 'lower')] })
  await openStage(target(asset))
  return { asset, settings }
}

/** An AI result made from the app's island: magnified like a drawing, with what the test needs changed (1:1 pixels). */
async function aiResult(asset: AssetHandle, base: string, change: (image: Rgba) => void): Promise<string> {
  const candidate = (await openStage(target(asset))).design!.candidates.find(({ id }) => id === base)!
  const image = decodePng(Buffer.from(candidate.preview!.split(',')[1], 'base64'))
  change(image)
  const scale = 4
  const big = blankImage(image.width * scale, image.height * scale)
  for (let y = 0; y < big.height; y++) for (let x = 0; x < big.width; x++) {
    const from = (Math.floor(y / scale) * image.width + Math.floor(x / scale)) * 4
    big.data.set(image.data.subarray(from, from + 4), (y * big.width + x) * 4)
  }
  const dir = await tempDir()
  const file = join(dir, 'ai.png')
  await (await import('node:fs/promises')).writeFile(file, encodePng(big))
  const [added] = await appendDesignCandidates(target(asset), [{ file, runId: 'run-ai', tool: 'codex', fromCandidate: base, band: true }])
  return added.id
}

describe('W83 E2 16조각 요청 · 검사 · 받기', () => {
  it('경계 모양 섬: 조각은 경계 모양대로, 띠는 허용 띠에서 바깥 줄을 뺀 곳', () => {
    const settings: TilesetSettings = { tileSize: 32, view: 'top-down', layout: 16, upper: { source: 'asset', assetId: 'a' }, lower: { source: 'asset', assetId: 'b' } }
    const plain = (color: [number, number, number]) => ({ width: 32, height: 32, data: Uint8Array.from({ length: 32 * 32 * 4 }, (_, i) => (i % 4 === 3 ? 255 : color[i % 4])) })
    const edge = { values: { ...proposedEdge(32), anchor: 11, line: 0 as const }, brush: {}, band: 3 }
    const { image, band } = tilesetComposed(settings, plain([255, 0, 0]), plain([0, 0, 255]), edge)
    const grid = { width: 32, height: 32, quarter: false }
    for (const { x: tx, y: ty, mask } of tilesetIslandPieces(settings)) {
      const shape = edgeShape(mask!, grid, edge.values)
      const reach = mask === 0 || mask === 15 ? new Uint8Array(32 * 32) : edgeBand(shape, 32, 32, 3)
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
        const at = (ty + y) * image.width + tx + x
        expect(image.data[at * 4] === 255).toBe(shape[y * 32 + x] === 1)
        const ring = x === 0 || y === 0 || x === 31 || y === 31
        expect(band[at]).toBe(reach[y * 32 + x] && !ring ? 1 : 0)
      }
    }
  })

  it('python에는 받은 모양만 간다: 받기 전 · 옛 타일셋은 edge 없음', async () => {
    const { asset, settings } = await tileset()
    expect(tileStageSpec({ kind: 'tileset', tileset: settings })).not.toHaveProperty('tileset.edge')
    const edge = { values: proposedEdge(16), brush: {}, band: 2 }
    expect(tileStageSpec({ kind: 'tileset', tileset: settings }, edge)).toMatchObject({ tileset: { edge: { ...edge.values, brush: {}, band: 2 } } })
    const { base } = await askEdge(target(asset), 2, '경계에 풀')
    // A request alone does not change 02: only 받기 does.
    const prepared = await prepareStageRun({ target: target(asset), worker: codex, seenDraftHash: null,
      task: { kind: 'redo', redo: { kind: 'reason', reason: '경계에 풀' }, design: { count: 1, fromCandidate: base, band: true, edge: true } } })
    expect(prepared.design).toMatchObject({ count: 1, band: true, edge: true })
    const dir = await tempDir()
    const { prompt } = await prepareDesignRun(prepared, dir)
    expect(prompt).toContain('경계 모양:')
    expect(prompt).toContain('경계에 풀')
    const mask = decodePng(await readFile(join(dir, 'painted-mask.png')))
    const view = (await readEdgeAsk(target(asset)))!
    const plainUpper = decodePng(await readFile(join(dir, 'reference-auto-001-material-upper.png')))
    void plainUpper
    let white = 0
    for (let i = 0; i < mask.width * mask.height; i++) if (mask.data[i * 4] === 255) white++
    const scale = tilesetScale(settings)
    const island = tilesetComposed(settings, blankImage(16, 16), blankImage(16, 16), view.file.asked!.edge)
    expect(white).toBe(island.band.reduce((sum, on) => sum + on, 0) * scale * scale)
    expect((await readEdgeShape(asset.lib.root, asset.meta.assetId))!.file).not.toBeNull()
  })

  it.skipIf(!pythonPath)('검사 → 막힘 → 모양대로 채우기 → 받기(디자인 · 픽셀 · 정리) → 경계 모양 바뀜', async () => {
    const { asset, settings } = await tileset()
    const { base } = await askEdge(target(asset), 2, '경계에 풀')
    const pieces = tilesetIslandPieces(settings)
    const six = pieces.find(({ mask }) => mask === 6)!
    const width = 13 * 16
    const ai = await aiResult(asset, base, (image) => {
      // Outside the band, in the middle of a plain upper piece: put back (알림).
      const full = pieces.find(({ mask }) => mask === 15)!
      setPixel(image, full.x + 8, full.y + 8, TURF[0])
      // On the boundary of piece 6: an empty pixel (막힘), in every place it has.
      for (const { x, y, mask } of pieces) if (mask === 6) image.data[((y + 8) * width + x + 8) * 4 + 3] = 0
    })
    void six
    let view = (await readEdgeAsk(target(asset)))!
    expect(view.result).toEqual({ candidateId: ai, from: 'ai' })
    const report = await checkEdgeResult(target(asset), ai, { pythonPath })
    expect(report.restored).toBeGreaterThan(0)
    expect(report.pairs).toBe(128)
    expect(report.seamPixels).toBe(0)
    const blocked = edgeBlockedPieces(report)
    expect(blocked.map(({ piece }) => piece)).toEqual([6])
    expect(blocked[0].empty).toBeGreaterThan(0)
    await expect(acceptEdgeResult(target(asset), base, { pythonPath })).rejects.toThrow('지금 결과와 다릅니다')

    view = await fixEdgeResult(target(asset), ai, { kind: 'fill', piece: 6 }, { pythonPath })
    const fixed = view.result!.candidateId
    expect(fixed).not.toBe(ai)
    const again = await checkEdgeResult(target(asset), fixed, { pythonPath })
    expect(edgeBlockedPieces(again)).toEqual([])

    // 받기 stops at 픽셀 (the guard), then 이어서 하기 goes on from there.
    let calls = 0
    await expect(acceptEdgeResult(target(asset), fixed, { pythonPath }, () => { if (++calls === 3) throw new Error('다른 실행 중') })).rejects.toThrow('다른 실행 중')
    view = (await readEdgeAsk(target(asset)))!
    expect(view.file.accepted).toMatchObject({ candidateId: fixed, stopped: { step: 'pixel', reason: '다른 실행 중' } })
    expect((await new StageStore(asset, '01-design').latestVersion())?.candidateId).toBe(fixed)
    expect(await new StageStore(asset, '02-pixel').latestVersion()).toBeNull()
    view = await acceptEdgeResult(target(asset), fixed, { pythonPath })
    expect(view.file.accepted).toMatchObject({ candidateId: fixed, stopped: null })
    expect(view.file.asked).toBeNull()
    expect((await new StageStore(asset, '01-design').listVersions()).length).toBe(1)
    expect(await new StageStore(asset, '03-clean').latestVersion()).not.toBeNull()
    expect(view.edgeChanged).toBe(false)

    const file = (await readEdgeShape(asset.lib.root, asset.meta.assetId))!.file!
    await saveEdgeShape(asset.lib.root, asset.meta.assetId, { ...file, values: { ...file.values, seed: file.values.seed + 1 } }, file)
    view = (await readEdgeAsk(target(asset)))!
    expect(view.edgeChanged).toBe(true)
    // The received pieces keep the shape they were made with.
    expect(view.file.accepted!.edge.values.seed).toBe(file.values.seed)
    const saved = JSON.parse(await readFile(join(asset.dir, EDGE_ASK_FILE), 'utf8'))
    expect(saved.accepted.edge.values.seed).toBe(file.values.seed)
  }, 60000)

  it('결과 버리기와 앱이 만든 모양으로 계속', async () => {
    const { asset } = await tileset()
    const { base } = await askEdge(target(asset), 2, '경계에 풀')
    const ai = await aiResult(asset, base, () => undefined)
    expect((await readEdgeAsk(target(asset)))!.result).toEqual({ candidateId: ai, from: 'ai' })
    expect((await dropEdgeResult(target(asset), ai)).result).toBeNull()
    expect((await takeAppShape(target(asset))).result).toEqual({ candidateId: base, from: 'app' })
  })

  it.skipIf(!pythonPath)('고친 결과를 버리면 그 바탕 결과도 되살아나지 않고, 그 뒤에 온 결과만 결과가 됨', async () => {
    const { asset, settings } = await tileset()
    const { base } = await askEdge(target(asset), 2, '경계에 풀')
    const width = 13 * 16
    const a = await aiResult(asset, base, (image) => {
      for (const { x, y, mask } of tilesetIslandPieces(settings)) if (mask === 6) image.data[((y + 8) * width + x + 8) * 4 + 3] = 0
    })
    const b = (await fixEdgeResult(target(asset), a, { kind: 'fill', piece: 6 }, { pythonPath })).result!.candidateId
    expect(b).not.toBe(a)
    expect((await dropEdgeResult(target(asset), b)).result).toBeNull()
    expect((await readEdgeAsk(target(asset)))!.result).toBeNull()
    const c = await aiResult(asset, base, () => undefined)
    expect((await readEdgeAsk(target(asset)))!.result).toEqual({ candidateId: c, from: 'ai' })
  }, 60000)
})
