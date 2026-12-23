import type { AssetHandle } from '../../src/core/asset'
import type { Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { RunStartRequest } from '../../src/shared/runs'
import type { StageCheck, StageTarget } from '../../src/shared/stages'
import { draftHash, tempDir } from '../unit/helpers'

const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
/** The cell size of the box walls and doors these tests make. */
const T = 16

export const checkRow = (checks: readonly StageCheck[] | undefined, id: string) => checks?.find((check) => check.id === id)

/** A stone tile in shades of `base`: courses with mortar lines, so the pattern survives the wall's light. */
export function stone(base: [number, number, number], seed: number): Rgba {
  const image = blankImage(T, T)
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const mortar = y % 8 === 0 || (x + (Math.floor(y / 8) % 2) * 4) % 8 === 0
    const step = mortar ? -48 : ((x * 7 + y * 13 + seed * 5) % 3) * 12 - 12
    setPixel(image, x, y, `#${base.map((value) => Math.max(0, Math.min(255, value + step)).toString(16).padStart(2, '0')).join('')}`)
  }
  return image
}

/** Publishes a 05 version of a material whose variants are `tiles` (one cut each), as its 마무리 leaves it. */
export async function publishMaterial(asset: AssetHandle, tiles: Rgba[]) {
  const stage = new StageStore<PixelDocument>(asset, '05-material')
  const palette = [...new Set(tiles.flatMap((tile) => Array.from({ length: T * T }, (_, i) => pixelAt(tile, i % T, Math.floor(i / T))!)))]
  const document = pixelDocument(T, T, palette, await asset.blobs.put(encodePng(tiles[0]), 'png'))
  const layer = document.layers[0]
  if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다')
  document.frames = []
  for (const [index, tile] of tiles.entries()) {
    const id = `f${index + 1}`
    document.frames.push({ id, durationMs: 100 })
    layer.cels[id] = { image: await asset.blobs.put(encodePng(tile), 'png'), x: 0, y: 0, z: 0 }
  }
  document.finish = { kind: 'material', route: 'drafts', swatch: null }
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  return stage.commitVersion('human')
}

export async function material(lib: Library, name: string, tiles: Rgba[]) {
  const { asset } = await createKindAsset({ root: lib.root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: T, view: 'top-down', repeat: 'both', variants: Math.min(4, tiles.length) as 1 | 2 | 3 | 4 } } })
  const version = await publishMaterial(asset, tiles)
  return { asset, ref: { assetId: asset.meta.assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

/** Runs and confirms the stages of a wall or door asset one at a time, or `through` the last one. */
export function stages(lib: Library, asset: AssetHandle) {
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const run = async (stageId: string) => {
    const prepared = await prepareStageRun({ target: target(stageId), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath: process.env.AIXEL_TEST_PYTHON })
    const result = await runPixelStage(prepared, await tempDir())
    if (result.methodScript) throw new Error('픽셀 결과가 아닙니다')
    await acceptPixelStage(prepared, result, stageId)
    return result
  }
  const confirm = async (stageId: string) => confirmStage(target(stageId), draftHash(await openStage(target(stageId))))
  const through = async (last: string) => {
    for (const stageId of ['01-design', '02-pixel', '03-clean', '04-touch']) {
      if (stageId === '02-pixel' || stageId === '03-clean') await run(stageId)
      else await openStage(target(stageId))
      await confirm(stageId)
    }
    const finish = await run(last)
    await confirm(last)
    return finish
  }
  return { target, run, confirm, through }
}
