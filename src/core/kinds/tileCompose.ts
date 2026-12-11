/**
 * M54: a tileset whose upper and lower sides are both confirmed material assets starts from the two materials joined
 * on the island (`tilesetComposed`), not from an AI drawing. The same island and band feed 「경계 다듬기」 (01) and the
 * band check of 02, which puts the materials back outside the band.
 */
import { tilesetJoinsMaterials, type TilesetSettings } from '../../shared/tileKinds'
import { decodePng, type Rgba } from '../png'
import type { InputRef } from '../stage'
import { readAssetOutput } from '../stages/assetInputs'
import { tilesetComposed } from './tileReferences'
import { isAssetInputRef } from './tileRegistry'

export interface ComposedIsland {
  image: Rgba
  band: Uint8Array
  /** 풀밭 v1, for the candidate note and the 경계 다듬기 reference. */
  names: Record<'upper' | 'lower', string>
}

/** The joined island from the pinned material versions in `inputs`, or null when a side is described in words. */
export async function composedIsland(root: string, tileset: TilesetSettings, inputs: readonly InputRef[]): Promise<ComposedIsland | null> {
  if (!tilesetJoinsMaterials(tileset)) return null
  const pictures: Partial<Record<'upper' | 'lower', Rgba>> = {}
  const names: Partial<Record<'upper' | 'lower', string>> = {}
  for (const pin of inputs) {
    if (!isAssetInputRef(pin) || (pin.slot !== 'upper' && pin.slot !== 'lower')) continue
    const { source, output } = await readAssetOutput(root, pin)
    if (output.shape !== 'picture') throw new Error('고른 재질 판에 첫 타일이 없습니다.')
    pictures[pin.slot] = decodePng(await source.blobs.get(output.picture))
    names[pin.slot] = `${source.meta.name} v${pin.version}`
  }
  if (!pictures.upper || !pictures.lower) return null
  const { image, band } = tilesetComposed(tileset, pictures.upper, pictures.lower)
  return { image, band, names: { upper: names.upper!, lower: names.lower! } }
}
