import type { AssetHandle } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { SNAKE_COLORS } from './snake'

const [EDGE, SKIN, STRIPE] = SNAKE_COLORS

/** A body 28 × 20 with see-through corners, looking right. */
export function walkerBody(): Rgba {
  const image = blankImage(28, 20)
  for (let y = 0; y < 20; y++) for (let x = 0; x < 28; x++) {
    const far = ((x - 13.5) / 14) ** 2 + ((y - 9.5) / 10) ** 2
    if (far <= 1) setPixel(image, x, y, far > 0.75 ? EDGE : SKIN)
  }
  return image
}

/** A bar 3 px thick from `from` to `to`. */
export function limb(width: number, height: number, from: [number, number], to: [number, number], color = STRIPE): Rgba {
  const image = blankImage(width, height)
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]]
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const t = Math.min(1, Math.max(0, ((x - from[0]) * dx + (y - from[1]) * dy) / (dx * dx + dy * dy)))
    if (Math.hypot(x - from[0] - dx * t, y - from[1] - dy * t) < 1.6) setPixel(image, x, y, color)
  }
  return image
}

/**
 * Confirms a 06 of a four-legged body going down: `body` carries `thigh_l`, which carries `shin_l` (its foot is not a
 * joint), and `thigh_r`. Turned three times it looks right.
 */
export async function confirmWalkerParts(asset: AssetHandle, { knee = [48, 26] as [number, number], thigh = '3', grow = 0 } = {}): Promise<void> {
  const box = (x: number, y: number, width: number, height: number, symbol: string) => ({ at: [x, y] as [number, number], rows: Array.from({ length: height }, () => symbol.repeat(width)) })
  const bone = (name: string, parent: string | null, pivot: [number, number]) => ({ name, parent, pivot, radius: 4, part: name })
  const names = ['shin_l', 'thigh_l', 'thigh_r', 'body']
  const rig: RigFolderJson = {
    version: 1, char: 'walker', body: 'custom', canvas: [64, 64], ground_y: 63, height: 60,
    bones: [bone('body', null, [32, 32]), bone('thigh_l', 'body', [38, 26]), bone('shin_l', 'thigh_l', knee), bone('thigh_r', 'body', [25, 26])], ik: {},
    slots: names.map((name) => ({ name, bone: name, part: name, bones: [name] })),
    tips: {}, rest: null, edits: [], symbols: { '.': null, 1: '#ff8800', 2: SKIN, 3: STRIPE }, base: 'base.png'
  }
  const { layer } = await readRigFolder({
    rig, parts: {
      body: box(23, 18 - grow, 18, 28 + grow, '2'), thigh_l: box(36, 24, 14, 5, thigh), shin_l: box(46, 24, 16, 4, '3'), thigh_r: box(12, 24, 15, 5, '3')
    }
  }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const document: PixelDocument = { ...pixelDocument(64, 64, [...SNAKE_COLORS, '#ff8800']), layers: [layer] }
  const stage = new StageStore<PixelDocument>(asset, '06-parts')
  const origin = { inputs: [], startedFrom: null }
  if (await stage.hasDraft()) await stage.replaceDraft(document, 'human', origin, await stage.readDraft())
  else await stage.createDraft(document, 'human', origin)
  await stage.commitVersion('human')
}
