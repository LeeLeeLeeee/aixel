import { join } from 'node:path'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, openLibrary, type Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { facing, type Camera } from './facing'

export const SNAKE_COLORS = ['#173d2a', '#2f8f4e', '#8bd450', '#f4e04d', '#14121a']
const [EDGE, SKIN, STRIPE, EYE, PUPIL] = SNAKE_COLORS

/** 64 × 64, seen from above, going down: the tail at the top, the head at the bottom. In the other views it goes as that view shows it. */
export function snakePicture(skin = SKIN, camera: Camera = 'top-down'): Rgba {
  const image = blankImage(64, 64)
  // Half width along its length (0: tail tip, 59: snout).
  const half = (at: number): number => at < 20 ? 1 + at * 0.3 : at < 38 ? 7 : at < 42 ? 6 : 10 - Math.max(0, Math.abs(at - 50) - 4) * 1.1
  for (let at = 0; at < 60; at++) {
    const wide = Math.max(1, Math.round(half(at)))
    for (let side = -wide; side < wide; side++) {
      const edge = side === -wide || side === wide - 1 || at === 0 || at === 59
      setPixel(image, 32 + side, 2 + at, edge ? EDGE : at < 40 && at % 6 < 2 ? STRIPE : skin)
    }
  }
  for (const side of [-6, 4]) for (let x = 0; x < 2; x++) {
    setPixel(image, 32 + side + x, 53, EYE)
    setPixel(image, 32 + side + x, 54, PUPIL)
  }
  if (camera === 'top-down') return image
  const [above, own] = [facing('top-down', 64), facing(camera, 64)]
  const turned = blankImage(64, 64)
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const [fromX, fromY] = above.to(own.from([x, y])).map(Math.round)
    if (fromX < 0 || fromY < 0 || fromX > 63 || fromY > 63) continue
    const from = (fromY * 64 + fromX) * 4
    turned.data.set(image.data.subarray(from, from + 4), (y * 64 + x) * 4)
  }
  return turned
}

export async function snakeCharacter(lib: Library, camera: Camera = 'top-down'): Promise<AssetHandle> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'garden.json'), {
    schemaVersion: 1, gameId: 'garden', name: '정원', version: 1, view: camera === 'side' ? 'side' : 'top', camera, referenceHeight: 32,
    tileSize: { width: 16, height: 16 }, palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name: '초록뱀', request: '초록뱀', gameId: 'garden' })
  const document = pixelDocument(64, 64, [...SNAKE_COLORS], await asset.blobs.put(encodePng(snakePicture(SKIN, camera)), 'png'))
  for (const stageId of ['02-pixel', '04-touch']) {
    const stage = new StageStore<PixelDocument>(asset, stageId)
    await stage.createDraft(document, 'human', { inputs: [], startedFrom: null })
    await stage.commitVersion('human')
  }
  return openAsset(await openLibrary(lib.root), asset.meta.assetId)
}
