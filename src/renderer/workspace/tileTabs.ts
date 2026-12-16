import type { TilesetSettings } from '../../shared/tileKinds'
import { hasTestMap } from '../../shared/tileTestMap'

const key = (root: string, assetId: string): string => `${root}\n${assetId}`

// W82 T1: whether an asset's 맵 칠하기 tab is the open one, kept while the app is open (stage tabs close it).
export const mapOpenOf = new Map<string, boolean>()
// W83 E1: the same for 경계 모양 (between 맵 칠하기 and the stages).
export const edgeOpenOf = new Map<string, boolean>()

/**
 * W83 W2: a new 16-piece tileset by a 경계 모양 opens on 맵 칠하기, not on its 16조각 request (W83 qmap: quarter view
 * too).
 */
export function openTilesetStart(root: string, assetId: string, tileset: Pick<TilesetSettings, 'layout' | 'view' | 'upper' | 'lower'>): void {
  const map = hasTestMap(tileset)
  mapOpenOf.set(key(root, assetId), map)
  edgeOpenOf.set(key(root, assetId), !map)
}
