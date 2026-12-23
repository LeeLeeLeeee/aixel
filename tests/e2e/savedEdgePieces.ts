import type { AssetHandle } from '../../src/core/asset'
import { composedIsland } from '../../src/core/kinds/tileCompose'
import { changeEdgeAsk, liveEdge } from '../../src/core/kinds/tileEdgeAsk'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng, encodePng, pixelAt } from '../../src/core/png'
import { StageStore, type InputRef } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, pickCandidate } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import type { TileEdgeRun } from '../../src/shared/tileEdgeAsk'
import type { TilesetSettings } from '../../src/shared/tileKinds'

const designOf = (asset: AssetHandle) => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId: '01-design' })

/**
 * The 16조각 result an old tileset (no `nativeTiles`) kept from when it could still ask: the app's island and the AI's
 * drawing of it, the same picture. Such a tileset cannot ask or receive any more, only show what it has.
 */
export async function saveEdgeResult(asset: AssetHandle, tileset: TilesetSettings, inputs: InputRef[], text: string): Promise<{ png: Buffer; edge: TileEdgeRun; candidateId: string }> {
  const edge = await liveEdge(asset, tileset, 2)
  const png = encodePng((await composedIsland(asset.lib.root, tileset, inputs, undefined, edge))!.image)
  const [base] = await appendDesignCandidates(designOf(asset), [{ bytes: png, inputs, tool: 'compose' }])
  const [drawn] = await appendDesignCandidates(designOf(asset), [{ bytes: png, inputs, tool: 'codex', fromCandidate: base.id, band: true }])
  await changeEdgeAsk(asset, tileset, (file) => ({ ...file, band: 2, text, asked: { edge, base: base.id, text, result: null, dropped: [] } }))
  return { png, edge, candidateId: drawn.id }
}

/** 받기 of that result as it was kept: 디자인, then every stage of `stages` confirmed with the same picture. */
export async function saveEdgeReceived(asset: AssetHandle, tileset: TilesetSettings, { png, edge, candidateId }: Awaited<ReturnType<typeof saveEdgeResult>>,
  stages: string[]): Promise<void> {
  const image = decodePng(png)
  const colors = new Set<string>()
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const color = pixelAt(image, x, y)
    if (color) colors.add(color)
  }
  await confirmStage(designOf(asset), (await pickCandidate(designOf(asset), candidateId)).draft!.documentHash)
  let before = new StageStore<PixelDocument>(asset, '01-design')
  for (const stageId of stages) {
    const input = versionRef(asset, (await before.latestVersion())!)
    const stage = new StageStore<PixelDocument>(asset, stageId)
    await stage.createDraft(pixelDocument(image.width, image.height, [...colors], await asset.blobs.put(png, 'png')), 'human', { inputs: [input], startedFrom: input })
    await stage.commitVersion('human')
    before = stage
  }
  await changeEdgeAsk(asset, tileset, (file) => ({ ...file, asked: null, accepted: { edge, candidateId, stopped: null } }))
}
