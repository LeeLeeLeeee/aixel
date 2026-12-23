// W83 W2: 「막힌 조각 모두 모양대로 채우기」 뒤 되돌리기 한 번 = 고치기 전 결과로(그 뒤 결과도 따라감).
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { StageTarget } from '../../src/shared/stages'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import type { AssetHandle } from '../../src/core/asset'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, openStage } from '../../src/core/stages'
import { askEdge, readEdgeAsk, restoreEdgeResult, takeAppShape } from '../../src/core/stages/edgePieces'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { tempDir, tempLibrary } from './helpers'

const target = (asset: AssetHandle): StageTarget => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId: '01-design' })

async function material(root: string, name: string, colors: string[]): Promise<AssetHandle> {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
  const image = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, colors[(x + y) % 2])
  const stage = new StageStore(asset, '05-material')
  const document = pixelDocument(16, 16, colors, await asset.blobs.put(encodePng(image), 'png'))
  document.finish = { kind: 'material', route: 'drafts', swatch: null }
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, null)
  await stage.commitVersion('human')
  return asset
}

async function pin(asset: AssetHandle, slot: string): Promise<AssetInputChoice> {
  const version = (await new StageStore(asset, '05-material').latestVersion())!
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

/** A 시안 drawn from `from` (as an AI run or a fix adds one). */
async function drawnFrom(asset: AssetHandle, from: string, tool: string): Promise<string> {
  const candidate = (await openStage(target(asset))).design!.candidates.find(({ id }) => id === from)!
  const file = join(await tempDir(), 'drawn.png')
  await writeFile(file, Buffer.from(candidate.preview!.split(',')[1], 'base64'))
  const [added] = await appendDesignCandidates(target(asset), [{ file, runId: `run-${tool}`, tool, fromCandidate: from, band: true }])
  return added.id
}

async function tileset(): Promise<AssetHandle> {
  const lib = await tempLibrary()
  const upper = await material(lib.root, '모래', ['#e8c878', '#d0a858'])
  const lower = await material(lib.root, '풀밭', ['#2c5a50', '#3c7060'])
  const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16,
    upper: { source: 'asset', assetId: upper.meta.assetId }, lower: { source: 'asset', assetId: lower.meta.assetId } }
  const { asset } = await createKindAsset({ root: lib.root, name: '모래길', request: '모래길', gameId: null,
    settings: { kind: 'tileset', tileset: settings }, nativeTiles: true, assetInputs: [await pin(upper, 'upper'), await pin(lower, 'lower')] })
  await openStage(target(asset))
  return asset
}

describe('W83 W2 고치기 되돌리기', () => {
  it('AI 결과로 되돌리면 그 그림의 새 시안이 결과, 고친 시안은 버림, 그 뒤 결과는 따라감', async () => {
    const asset = await tileset()
    const { base } = await askEdge(target(asset), 2, '경계에 풀')
    const ai = await drawnFrom(asset, base, 'codex')
    const first = await drawnFrom(asset, ai, 'human')
    const second = await drawnFrom(asset, first, 'human')
    expect((await readEdgeAsk(target(asset)))!.result?.candidateId).toBe(second)

    const view = await restoreEdgeResult(target(asset), ai, [first, second])
    const back = view.result!.candidateId
    expect(view.result!.from).toBe('ai')
    expect([ai, first, second]).not.toContain(back)
    const candidates = (await openStage(target(asset))).design!.candidates
    const picture = (id: string) => decodePng(Buffer.from(candidates.find((c) => c.id === id)!.preview!.split(',')[1], 'base64')).data
    expect(Buffer.from(picture(back)).equals(Buffer.from(picture(ai)))).toBe(true)
    expect(view.file.asked!.dropped).toEqual(expect.arrayContaining([first, second]))

    // 한 번만: 결과가 이미 바뀌었으면 거절.
    await expect(restoreEdgeResult(target(asset), ai, [first, second])).rejects.toThrow('결과가 그사이 바뀌어')
    // 되돌린 뒤 온 결과(막힌 조각만 다시 요청 …)가 결과가 됨.
    const later = await drawnFrom(asset, back, 'codex')
    expect((await readEdgeAsk(target(asset)))!.result?.candidateId).toBe(later)
  })

  it('앱이 만든 모양으로 되돌리면 그대로 「앱」 결과', async () => {
    const asset = await tileset()
    const { base } = await askEdge(target(asset), 2, '경계에 풀')
    await takeAppShape(target(asset))
    const fixed = await drawnFrom(asset, base, 'human')
    // A fix lets go of the chosen result (fixEdgeResult); here as 결과 지정 풀기 by asking the newest.
    const { changeEdgeAsk, edgeAskTileset } = await import('../../src/core/kinds/tileEdgeAsk')
    const settings = (await edgeAskTileset(asset))!
    await changeEdgeAsk(asset, settings, (file) => ({ ...file, asked: { ...file.asked!, result: null } }))
    expect((await readEdgeAsk(target(asset)))!.result?.candidateId).toBe(fixed)
    const view = await restoreEdgeResult(target(asset), base, [fixed])
    expect(view.result).toEqual({ candidateId: base, from: 'app' })
  })
})
