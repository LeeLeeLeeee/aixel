/** W83 E2fix: 옛 경계의 확인과 새 1배 경계 받기, 맞닿는 128쌍의 픽셀 검사. */
import { readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { RunStartRequest } from '../../src/shared/runs'
import type { StageTarget } from '../../src/shared/stages'
import { EDGE_ASK_FILE, edgeBlockedPieces, edgeShownRun, emptyEdgeAsk } from '../../src/shared/tileEdgeAsk'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import type { AssetHandle } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { edgeCheckCounts } from '../../src/core/kinds/tileEdgeCheck'
import { tileFacePixel, tilesetComposed, tilesetIslandPieces, tilesetNeighbourOffset } from '../../src/core/kinds/tileReferences'
import { readEdgeShape, saveEdgeShape } from '../../src/core/kinds/tileEdgeShape'
import { readTestMap } from '../../src/core/kinds/tileTestMap'
import { EDGE_SIDE_DEFAULTS, proposedEdge } from '../../src/shared/tileEdgeShape'
import { blankImage, decodePng, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, openStage, pickCandidate, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { acceptEdgeResult, askEdge, checkEdgeResult, readEdgeAsk, readEdgeReceived, takeAppShape } from '../../src/core/stages/edgePieces'
import { createKindAsset } from '../../src/core/stages/kinds'
import { body, pixelDocument } from '../../src/core/stages/pictures'
import { createPalette } from '../../src/core/palette'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const target = (asset: AssetHandle, stageId = '01-design'): StageTarget => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })
const SAND = ['#e8c878', '#d0a858']
const TURF = ['#2c5a50', '#3c7060']

async function material(root: string, name: string, colors: string[], view: TilesetSettings['view']) {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view, repeat: 'both', variants: 1 } } })
  const stage = new StageStore(asset, '05-material')
  const image = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, colors[(x * 3 + y * 5) % 7 === 0 ? 1 : 0])
  const document = pixelDocument(16, 16, colors, await asset.blobs.put(encodePng(image), 'png'))
  document.finish = { kind: 'material', route: 'drafts', swatch: null }
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, null)
  await stage.commitVersion('human')
  return asset
}

async function pin(asset: AssetHandle, slot: string): Promise<AssetInputChoice> {
  const result = (await new StageStore(asset, '05-material').latestVersion())!
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId: '05-material', version: result.version, hash: result.documentHash } }
}

async function tileset(view: TilesetSettings['view'], lower: 'turf' | 'empty', fixedPalette?: string[]) {
  const lib = await tempLibrary()
  const palette = fixedPalette ? await createPalette(lib, '고정', fixedPalette) : undefined
  const upper = await material(lib.root, '모래', SAND, view)
  const down = lower === 'turf' ? await material(lib.root, '풀밭', TURF, view) : null
  const settings: TilesetSettings = { tileSize: 16, view, layout: 16, upper: { source: 'asset', assetId: upper.meta.assetId },
    lower: down ? { source: 'asset', assetId: down.meta.assetId } : { source: 'empty' } }
  const { asset } = await createKindAsset({ root: lib.root, name: '모래섬', request: '모래섬', gameId: null,
    settings: { kind: 'tileset', tileset: settings }, ...(lower === 'turf' && { nativeTiles: true as const }), assetInputs: [await pin(upper, 'upper'), ...(down ? [await pin(down, 'lower')] : [])], palette })
  await openStage(target(asset))
  return { lib, asset, settings }
}

it.each(['top-down', 'side', 'quarter'] as const)('%s 경계 모양과 시험 맵을 봐도 위·아래 재질에 합성 PNG를 쓰지 않는다', async (view) => {
  const lib = await tempLibrary()
  const upper = await material(lib.root, '모래', SAND, view)
  const lower = await material(lib.root, '풀밭', TURF, view)
  const sources = [upper, lower]
  // 판에 든 원본과 캔버스에 합성한 PNG가 서로 다르도록 한 칸 옮긴다.
  for (const source of sources) {
    const stage = new StageStore<PixelDocument>(source, '05-material')
    const doc = (await stage.latestVersion())!.document
    const layer = doc.layers[0]
    if (!('cels' in layer)) throw new Error('픽셀 레이어가 필요합니다.')
    layer.cels.f1.x = 1
    await stage.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, await stage.readDraft())
    await stage.commitVersion('human')
  }
  const files = () => Promise.all(sources.map(async (source) => (await readdir(source.blobs.dir)).sort()))
  const before = await files()
  const { asset } = await createKindAsset({ root: lib.root, name: '모래섬', request: '모래섬', gameId: null,
    settings: { kind: 'tileset', tileset: { tileSize: 16, view, layout: 16, upper: { source: 'asset', assetId: upper.meta.assetId },
      lower: { source: 'asset', assetId: lower.meta.assetId } } }, assetInputs: [await pin(upper, 'upper'), await pin(lower, 'lower')] })
  // 입력 검사 때 만든 미참조 출력만 정리한 사본.
  for (const [i, names] of (await files()).entries()) {
    for (const name of names) if (!before[i].includes(name)) await unlink(join(sources[i].blobs.dir, name))
  }
  for (const read of [readEdgeShape, readTestMap]) {
    const result = await read(lib.root, asset.meta.assetId)
    expect(result?.upper.color).toBe(SAND[0])
    expect(result?.lower.color).toBe(TURF[0])
    expect(await files()).toEqual(before)
  }
})


describe('W83 E2fix', () => {
  it.each(['top-down', 'side', 'quarter'] as const)('옛 빈 곳 경계는 그대로 읽고 새 요청은 막는다 (%s)', async (view) => {
    const { lib, asset } = await tileset(view, 'empty')
    const before = (await readEdgeAsk(target(asset)))!
    expect((await readEdgeShape(lib.root, asset.meta.assetId))!.file).toBeNull()
    await expect(askEdge(target(asset), 2, '가장자리에 풀')).rejects.toThrow('새 타일셋')
    expect(await readEdgeAsk(target(asset))).toEqual(before)
    expect((await readEdgeShape(lib.root, asset.meta.assetId))!.file).toBeNull()
  })

  it('옛 옆뷰 경계 모양은 읽을 때 빠진 장식에 기본값을 쓰고, 명시한 값은 유지한다', async () => {
    const green = '#88bb80'
    const { lib, asset } = await tileset('side', 'empty', [...SAND, green])
    const values = { ...proposedEdge(16), seed: 7 }
    const shape = await saveEdgeShape(lib.root, asset.meta.assetId, { schemaVersion: 1, revision: 0, values, brush: {} }, null)
    const side = { ...EDGE_SIDE_DEFAULTS, capColor: green }
    const path = join(asset.dir, EDGE_ASK_FILE)
    const legacy = { edge: { values, brush: {}, band: 2 }, candidateId: 'legacy', stopped: null }
    const file = { ...emptyEdgeAsk(16), accepted: legacy }
    await writeFile(path, JSON.stringify(file))
    expect(await readEdgeAsk(target(asset))).toMatchObject({ edgeChanged: false, file })
    expect(await readFile(path, 'utf8')).toBe(JSON.stringify(file))
    expect((await readTestMap(lib.root, asset.meta.assetId))?.edge?.values).toEqual({ ...values, side })
    await expect(askEdge(target(asset), 2, '가장자리에 풀')).rejects.toThrow('새 타일셋')
    expect((await readEdgeShape(lib.root, asset.meta.assetId))!.file).toEqual(shape)
    await writeFile(path, JSON.stringify({ ...file, accepted: { ...legacy, edge: { ...legacy.edge, values: { ...values, side } } } }))
    expect((await readEdgeAsk(target(asset)))!.edgeChanged).toBe(false)

    const custom = { cap: 0, capColor: null, drape: 0, brightness: 100 }
    await saveEdgeShape(lib.root, asset.meta.assetId, { ...shape, values: { ...values, side: custom } }, shape)
    expect((await readEdgeAsk(target(asset)))!.edgeChanged).toBe(true)
    await writeFile(path, JSON.stringify(file))
    expect((await readEdgeAsk(target(asset)))!.edgeChanged).toBe(true)
    expect((await readTestMap(lib.root, asset.meta.assetId))?.edge?.values).toEqual({ ...values, side: custom })
  })

  const plainTile = (colors: string[]): Rgba => {
    const image = blankImage(16, 16)
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, colors[(x * 3 + y * 5) % 7 === 0 ? 1 : 0])
    return image
  }
  const checkOf = (settings: TilesetSettings, change: (placed: Rgba, restored: Uint8Array) => void, original = false) => {
    const { image: shape, band } = tilesetComposed(settings, plainTile(SAND), settings.lower.source === 'empty' ? blankImage(16, 16) : plainTile(TURF),
      { values: proposedEdge(16), brush: {}, band: 2 })
    const placed = { ...shape, data: shape.data.slice() }
    const restored = new Uint8Array(shape.width * shape.height)
    change(placed, restored)
    // `original`: the same change in the app's island too (a contact the shape itself got wrong, left as it was).
    if (original) change(shape, new Uint8Array(restored.length))
    const allowed = new Set<string>()
    for (let i = 0; i < shape.width * shape.height; i++) if (shape.data[i * 4 + 3] === 255) allowed.add(`#${[0, 1, 2].map((c) => shape.data[i * 4 + c].toString(16).padStart(2, '0')).join('')}`)
    return edgeCheckCounts({ tileset: settings, shape, band, placed, restored, allowed, uses: null })
  }
  const settingsOf = (view: TilesetSettings['view'], empty = false): TilesetSettings =>
    ({ tileSize: 16, view, layout: 16, upper: { source: 'asset', assetId: 'a' }, lower: empty ? { source: 'empty' } : { source: 'asset', assetId: 'b' } })
  /** A touching pixel pair of piece p and the piece right of it, q: p's pixel at the edge, by island pixel. */
  const touching = (settings: TilesetSettings, p: number, q: number) => {
    const places = tilesetIslandPieces(settings)
    const fp = places.find(({ mask }) => mask === p)!, fq = places.find(({ mask }) => mask === q)!
    const [ox] = tilesetNeighbourOffset(settings, 1, 0)
    const w = 16, h = settings.view === 'quarter' ? 8 : 16
    const width = tilesetComposed(settings, blankImage(16, 16), blankImage(16, 16)).image.width
    for (let y = 0; y < h; y++) for (let x = w - 1; x >= 0; x--) {
      if (!tileFacePixel(settings, x, y) || (x + 1 < w && tileFacePixel(settings, x + 1, y))) continue
      const bx = x + 1 - ox, by = y - tilesetNeighbourOffset(settings, 1, 0)[1]
      if (bx < 0 || by < 0 || bx >= w || by >= h || !tileFacePixel(settings, bx, by)) continue
      return { a: (fp.y + y) * width + fp.x + x, b: (fq.y + by) * width + fq.x + bx }
    }
    throw new Error('맞닿는 픽셀이 없습니다')
  }

  it('128쌍: 쿼터뷰도 세고, 한쪽만 바뀐 픽셀과 양쪽이 다른 색으로 바뀐 픽셀을 어긋남으로 잡음', () => {
    for (const view of ['top-down', 'quarter'] as const) {
      const settings = settingsOf(view)
      expect(checkOf(settings, () => undefined)).toMatchObject({ pairs: 128, seamPixels: 0 })
      // 15 (all upper) can sit left of 15: its right edge against 15's left edge.
      const { a, b } = touching(settings, 15, 15)
      const oneSide = checkOf(settings, (placed) => placed.data.set([0x2c, 0x5a, 0x50, 255], a * 4))
      expect(oneSide.seamPixels).toBeGreaterThan(0)
      expect(oneSide.pieces[15].seams).toBeGreaterThan(0)
      const bothApart = checkOf(settings, (placed) => { placed.data.set([0x2c, 0x5a, 0x50, 255], a * 4); placed.data.set([0x3c, 0x70, 0x60, 255], b * 4) })
      expect(bothApart.seamPixels).toBeGreaterThan(0)
      const bothSame = checkOf(settings, (placed) => { placed.data.set([0x2c, 0x5a, 0x50, 255], a * 4); placed.data.set([0x2c, 0x5a, 0x50, 255], b * 4) })
      expect(bothSame.pieces[15].seams).toBeLessThan(bothApart.pieces[15].seams)
      // 2차 리뷰 (덜 풀림 4): the two touching colours differ already in the app's island and neither changes.
      const already = checkOf(settings, (picture) => picture.data.set([0x2c, 0x5a, 0x50, 255], a * 4), true)
      expect(already.seamPixels).toBeGreaterThan(0)
      expect(already.pieces[15].seams).toBeGreaterThan(0)
    }
  })

  it('면 밖(마름모 밖) 되돌림도 알림 수에 들고, 빈 곳의 투명은 빈 픽셀이 아님', () => {
    const quarter = settingsOf('quarter')
    const full = tilesetIslandPieces(quarter).find(({ mask }) => mask === 15)!
    const width = tilesetComposed(quarter, blankImage(16, 16), blankImage(16, 16)).image.width
    expect(tileFacePixel(quarter, 0, 0)).toBe(false)
    const counts = checkOf(quarter, (_placed, restored) => { restored[full.y * width + full.x] = 1 })
    expect(counts.pieces[15].restored).toBe(1)
    expect(counts.pieces[15].putBack).toEqual([{ x: 0, y: 0 }])
    for (const view of ['top-down', 'side', 'quarter'] as const) {
      const empty = checkOf(settingsOf(view, true), () => undefined)
      expect(empty.pieces.every(({ empty: gaps }) => gaps === 0)).toBe(true)
      expect(empty.seamPixels).toBe(0)
    }
  })

  it.skipIf(!pythonPath)('미리 검사와 실제 픽셀 단계가 같은 팔레트: 고정 팔레트에 테두리 색이 없어도 앱 모양은 검사도 받기도 통과', async () => {
    const { asset } = await tileset('top-down', 'turf', [...SAND, ...TURF])
    const { base } = await askEdge(target(asset), 2, '가장자리에 풀')
    await takeAppShape(target(asset))
    const report = await checkEdgeResult(target(asset), base, { pythonPath })
    expect(edgeBlockedPieces(report)).toEqual([])
    expect(report.fitProblems).toEqual([])
    // The palette the check judged by is 02's: the profile's four and the 테두리 colours the shape added.
    expect(report.palette.length).toBeGreaterThan(4)
    const view = await acceptEdgeResult(target(asset), base, { pythonPath })
    expect(view.file.accepted).toMatchObject({ candidateId: base, stopped: null })
    const pixel = (await new StageStore<PixelDocument>(asset, '02-pixel').latestVersion())!
    expect(pixel).not.toBeNull()
    const { document } = await new StageStore<PixelDocument>(asset, '02-pixel').readVersion(pixel.version)
    expect(new Set(document.palette.map((c) => c.toLowerCase()))).toEqual(new Set(report.palette))
  }, 120000)

  it.skipIf(!pythonPath)('받기 중에는 화면이 받는 중으로 알고, 두 번째 받기는 거절', async () => {
    const { asset } = await tileset('top-down', 'turf')
    const { base } = await askEdge(target(asset), 2, '가장자리에 풀')
    await takeAppShape(target(asset))
    const first = acceptEdgeResult(target(asset), base, { pythonPath })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await readEdgeAsk(target(asset)))!.accepting).toBe(true)
    await expect(acceptEdgeResult(target(asset), base, { pythonPath })).rejects.toThrow('이미 받는 중')
    expect((await first).accepting).toBe(false)
    expect((await readEdgeAsk(target(asset)))!.file.accepted).toMatchObject({ candidateId: base, stopped: null })
  }, 120000)

  it.skipIf(!pythonPath)('받기를 실행기로: 정리 단계 실패는 정리에서 멈추고, 이어서 하기는 픽셀을 다시 하지 않음', async () => {
    const { asset } = await tileset('top-down', 'turf')
    const { base } = await askEdge(target(asset), 2, '가장자리에 풀')
    await takeAppShape(target(asset))
    let failing = true
    const started: string[] = []
    // The app's runner, as main gives it: run the stage and take its result (a failing 정리 throws its reason).
    const runStage = async (request: RunStartRequest) => {
      started.push(request.target.stageId)
      if (request.target.stageId === '03-clean' && failing) throw new Error('정리 실패 시험')
      const prepared = await prepareStageRun(request, { pythonPath })
      const result = await runPixelStage(prepared, await tempDir())
      await acceptPixelStage(prepared, result, `${request.target.stageId}-run`)
    }
    await expect(acceptEdgeResult(target(asset), base, { pythonPath }, () => undefined, runStage)).rejects.toThrow('정리 실패 시험')
    let view = (await readEdgeAsk(target(asset)))!
    expect(view.file.accepted).toMatchObject({ candidateId: base, stopped: { step: 'clean', reason: '정리 실패 시험' } })
    expect(view.accepting).toBe(false)
    expect((await new StageStore(asset, '02-pixel').listVersions()).length).toBe(1)
    expect(await new StageStore(asset, '03-clean').latestVersion()).toBeNull()
    failing = false
    view = await acceptEdgeResult(target(asset), base, { pythonPath }, () => undefined, runStage)
    expect(view.file.accepted).toMatchObject({ candidateId: base, stopped: null })
    expect(started).toEqual(['02-pixel', '03-clean', '03-clean'])
    expect((await new StageStore(asset, '02-pixel').listVersions()).length).toBe(1)
    expect(await new StageStore(asset, '03-clean').latestVersion()).not.toBeNull()
  }, 120000)

  it.skipIf(!pythonPath)('받은 화면 그림은 정리 확정 판에서 자른 16조각, 받기 중 앱이 꺼진 기록은 그 단계부터 이어서', async () => {
    const { asset, settings } = await tileset('top-down', 'turf')
    const { base } = await askEdge(target(asset), 2, '가장자리에 풀')
    await takeAppShape(target(asset))
    expect(await readEdgeReceived(target(asset))).toBeNull()
    // What a 받기 the app was closed in leaves: the step it was on, no reason (화면: 앱이 닫혀 끝나지 않았습니다).
    const file = JSON.parse(await readFile(join(asset.dir, EDGE_ASK_FILE), 'utf8'))
    const asked = (await readEdgeAsk(target(asset)))!.file.asked!
    await writeFile(join(asset.dir, EDGE_ASK_FILE), JSON.stringify({ ...file, accepted: { edge: asked.edge, candidateId: base, stopped: { step: 'design', reason: '' } } }))
    expect((await readEdgeAsk(target(asset)))!).toMatchObject({ accepting: false, file: { accepted: { stopped: { step: 'design', reason: '' } } } })
    expect(await readEdgeReceived(target(asset))).toBeNull()
    await acceptEdgeResult(target(asset), base, { pythonPath })
    const pieces = (await readEdgeReceived(target(asset)))!
    expect(pieces).toHaveLength(16)
    const clean = new StageStore<PixelDocument>(asset, '03-clean')
    const { document } = await clean.readVersion((await clean.latestVersion())!.version)
    const island = await body(asset, document)
    for (const { x: tx, y: ty, mask } of tilesetIslandPieces(settings).filter(({ mask }, i, all) => all.findIndex((o) => o.mask === mask) === i)) {
      const piece = decodePng(Buffer.from(pieces[mask!].split(',')[1], 'base64'))
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const from = ((ty + y) * island.width + tx + x) * 4
        expect([...piece.data.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)]).toEqual([...island.data.subarray(from, from + 4)])
      }
    }
  }, 120000)

  it.skipIf(!pythonPath)('요청 뒤 경계 모양을 바꿔도 받기 전 결과의 비교 · 부분 재요청은 요청한 경계, 요청 전은 지금 경계', async () => {
    const { lib, asset } = await tileset('top-down', 'turf')
    await askEdge(target(asset), 3, '가장자리에 풀')
    const values = proposedEdge(16)
    await saveEdgeShape(lib.root, asset.meta.assetId, { schemaVersion: 1, revision: 1, values: { ...values, seed: values.seed + 1 }, brush: {} }, { schemaVersion: 1, revision: 1, values, brush: {} })
    const view = (await readEdgeAsk(target(asset)))!
    expect(view.edge.values.seed).toBe(values.seed + 1)
    expect(edgeShownRun(view.file, view.edge, 2, true)).toEqual(view.file.asked!.edge)
    expect(edgeShownRun(view.file, view.edge, 2, true).band).toBe(3)
    expect(edgeShownRun(view.file, view.edge, 2, false)).toEqual({ ...view.edge, band: 2 })
  }, 60000)

  it.skipIf(!pythonPath)('A → B → A: 앞 디자인을 다시 확정해 픽셀을 돌리면 그 디자인을 받을 때의 경계 모양과 허용 띠', async () => {
    // 2차 리뷰: a pixel run after 받기 read the last 받기's shape, so design A confirmed again got B's island and band.
    const { lib, asset } = await tileset('top-down', 'turf')
    const preview = async (id: string) => decodePng(Buffer.from((await openStage(target(asset))).design!.candidates.find((c) => c.id === id)!.preview!.split(',')[1], 'base64'))
    const receive = async (band: number) => {
      const { base } = await askEdge(target(asset), band, '가장자리에 풀')
      await takeAppShape(target(asset))
      await acceptEdgeResult(target(asset), base, { pythonPath })
      return base
    }
    const a = await receive(2)
    const file = (await readEdgeAsk(target(asset)))!.file.accepted!.edge
    const shape = (await readEdgeShape(lib.root, asset.meta.assetId))!.file!
    await saveEdgeShape(lib.root, asset.meta.assetId, { ...shape, values: { ...shape.values, seed: shape.values.seed + 1, wobble: 80 } }, shape)
    const b = await receive(3)
    const received = (await readEdgeAsk(target(asset)))!.file
    expect(received.received?.[a]?.band).toBe(2)
    expect(received.received?.[b]?.band).toBe(3)
    await pickCandidate(target(asset), a)
    await confirmStage(target(asset), documentHash((await new StageStore<PixelDocument>(asset, '01-design').readDraft()).document))
    expect((await new StageStore(asset, '01-design').latestVersion())!.candidateId).toBe(a)
    const view = await openStage(target(asset, '02-pixel'))
    const prepared = await prepareStageRun({ target: target(asset, '02-pixel'), worker: { type: 'app', job: 'script', name: '픽셀' },
      task: { kind: 'stage' }, seenDraftHash: view.draft?.documentHash ?? null }, { pythonPath })
    const dir = await tempDir()
    await runPixelStage(prepared, dir)
    const island = decodePng(await readFile(join(dir, 'island-base.png')))
    expect(Buffer.from(island.data).equals(Buffer.from((await preview(a)).data))).toBe(true)
    expect(Buffer.from(island.data).equals(Buffer.from((await preview(b)).data))).toBe(false)
    const input = JSON.parse(await readFile(join(dir, 'input.json'), 'utf8')) as { kindSpec: { tileset: { edge: { band: number; wobble: number } } } }
    expect(input.kindSpec.tileset.edge).toMatchObject({ band: 2, wobble: file.values.wobble })
  }, 240000)

})
