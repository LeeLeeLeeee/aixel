/**
 * M54: a tileset whose upper and lower sides are both confirmed material assets starts from the two materials joined
 * on the island (`tilesetComposed`), not from an AI drawing. The same island and band feed 「경계 다듬기」 (01) and the
 * band check of 02, which puts the materials back outside the band.
 */
import type { TileEdgeRun } from '../../shared/tileEdgeAsk'
import { tilesetJoinsMaterials, tilesetJoinsShape, type TilesetSettings } from '../../shared/tileKinds'
import { blankImage, decodePng, type Rgba } from '../png'
import type { InputRef } from '../stage'
import { readAssetOutput } from '../stages/assetInputs'
import { tilesetComposed } from './tileReferences'
import { isAssetInputRef } from './tileRegistry'

export interface ComposedIsland {
  image: Rgba
  original: Rgba
  band: Uint8Array
  corrections: number[]
  /** 풀밭 v1, for the candidate note and the 경계 다듬기 reference. */
  names: Record<'upper' | 'lower', string>
  /** The materials' own palettes (02's required colours with the island's). */
  materialColors: string[]
}

/**
 * Joins pinned material pictures. `given`: tiles for the sides described in words, a previous confirmed one when rebuilding or
 * the ones the AI drew for this 시안 (W107).
 * W83 E2: `edge` paints a 16-piece island by its 경계 모양 and makes the band its 허용 띠.
 */
export async function composedIsland(root: string, tileset: TilesetSettings, inputs: readonly InputRef[],
  given?: Partial<Record<'upper' | 'lower', Rgba>>, edge?: TileEdgeRun | null, palette?: readonly string[] | null, nativeGrid = false): Promise<ComposedIsland | null> {
  // W83 E2: by a 경계 모양 the lower side may be 「빈 곳」: a clear picture.
  const empty = !!edge && tileset.lower.source === 'empty'
  if (!given && !tilesetJoinsMaterials(tileset) && !(edge && tilesetJoinsShape(tileset))) return null
  const pictures: Partial<Record<'upper' | 'lower', Rgba>> = {}
  const materialColors: string[] = []
  const names: Partial<Record<'upper' | 'lower', string>> = {}
  for (const side of ['upper', 'lower'] as const) {
    if (!given?.[side]) continue
    pictures[side] = given[side]
    names[side] = '이전 타일셋'
  }
  for (const pin of inputs) {
    if (!isAssetInputRef(pin) || (pin.slot !== 'upper' && pin.slot !== 'lower')) continue
    const { source, output } = await readAssetOutput(root, pin)
    if (output.shape !== 'picture') throw new Error('고른 재질 판에 첫 타일이 없습니다.')
    pictures[pin.slot] = decodePng(await source.blobs.get(output.picture))
    names[pin.slot] = `${source.meta.name} ${pin.version}판`
    materialColors.push(...output.palette)
  }
  if (empty) {
    pictures.lower = blankImage(tileset.tileSize, tileset.tileSize)
    names.lower = '빈 곳'
  }
  if (!pictures.upper || !pictures.lower) return null
  if (nativeGrid && [pictures.upper, pictures.lower].some(({ width, height }) => width !== tileset.tileSize || height !== tileset.tileSize)) {
    throw new Error(`재질의 한 칸을 ${tileset.tileSize}×${tileset.tileSize}px로 맞춰 주세요.`)
  }
  // W83 E2fix2: the 장식 colours fit in what the profile palette and the materials leave of 02's 64.
  const { image, original, band, corrections } = tilesetComposed(tileset, pictures.upper, pictures.lower, edge, [...(palette ?? []), ...materialColors])
  return { image, original, band, corrections, names: { upper: names.upper!, lower: names.lower! }, materialColors }
}
