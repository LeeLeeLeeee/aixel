import type { AssetHandle } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { directionPartsStage, type Direction } from '../../src/shared/rig'
import { SNAKE_COLORS } from './snake'

const SIZE = 64
const [, SKIN, STRIPE] = SNAKE_COLORS
type Cell = [number, number]

export interface SnakePartsOptions {
  /** Which way the head looks: 's' is the character's own 06, any other its 08. */
  facing?: 's' | 'w' | 'n' | 'e'
  /** Cells two neighbours share on each side of their joint; 0: they only touch. */
  overlap?: number
  /** Cells the joint of the second body piece is off to the side. */
  aside?: number
  /** The head carries the body, not the body the head. */
  headFirst?: boolean
  /** The head's colour. */
  head?: string
}

/**
 * Confirms the snake as parts (tail_fin · body_2 · body_1 · head) with the joints of a fish body: `body_1` carries the
 * head and `body_2`, which carries the tail. Drawn going down, then turned to `facing`.
 */
export async function confirmSnakeParts(asset: AssetHandle, { facing = 's', overlap = 2, aside = 0, headFirst = false, head = SKIN }: SnakePartsOptions = {}): Promise<void> {
  const turns = { s: 0, w: 1, n: 2, e: 3 }[facing]
  const turn = ([x, y]: Cell): Cell => {
    for (let i = 0; i < turns; i++) [x, y] = [SIZE - 1 - y, x]
    return [x, y]
  }
  const part = (x: number, y: number, width: number, height: number, symbol: string) => {
    const [a, b] = [turn([x, y]), turn([x + width - 1, y + height - 1])]
    const at: Cell = [Math.min(a[0], b[0]), Math.min(a[1], b[1])]
    const [across, down] = turns % 2 ? [height, width] : [width, height]
    return { at, rows: Array.from({ length: down }, () => symbol.repeat(across)) }
  }
  const bone = (name: string, parent: string | null, pivot: Cell) => ({ name, parent, pivot: turn(pivot), radius: 4, part: name })
  const neck: Cell = [32, 44]
  const bones = [
    ...(headFirst ? [bone('head', null, [32, 52]), bone('body_1', 'head', neck)] : [bone('body_1', null, neck), bone('head', 'body_1', neck)]),
    bone('body_2', 'body_1', [32 + aside, 30]), bone('tail_fin', 'body_2', [32, 16])
  ]
  const rig: RigFolderJson = {
    version: 1, char: 'snake', body: 'custom', canvas: [SIZE, SIZE], ground_y: 63, height: 60, bones, ik: {},
    slots: ['tail_fin', 'body_2', 'body_1', 'head'].map((name) => ({ name, bone: name, part: name, bones: [name] })),
    tips: {}, rest: null, edits: [], symbols: { '.': null, 1: head, 2: SKIN, 3: STRIPE }, base: 'base.png'
  }
  const { layer } = await readRigFolder({
    rig, parts: {
      head: part(26, 44 - overlap, 12, 14 + overlap, '1'), body_1: part(27, 30 - overlap, 10, 14 + overlap * 2, '2'),
      body_2: part(28, 16 - overlap, 8, 14 + overlap * 2, '3'), tail_fin: part(29, 2, 6, 14 + overlap, '2')
    }
  }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const document: PixelDocument = { ...pixelDocument(SIZE, SIZE, [...new Set([...SNAKE_COLORS, head])]), layers: [layer] }
  const stage = new StageStore<PixelDocument>(asset, facing === 's' ? '06-parts' : directionPartsStage(facing as Direction))
  const origin = { inputs: [], startedFrom: null }
  if (await stage.hasDraft()) await stage.replaceDraft(document, 'human', origin, await stage.readDraft())
  else await stage.createDraft(document, 'human', origin)
  await stage.commitVersion('human')
}
