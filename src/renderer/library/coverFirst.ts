import type { PaletteRef } from '../../shared/palettes'
import { joinedTilesetWords, type TileKindSettings, type TilesetSettings, type TileView } from '../../shared/tileKinds'
import { openTilesetStart } from '../workspace/tileTabs'
import { nameFromRequest } from '../stage/words'

/**
 * W84 덮개 흐름 (가): a 빈 곳 덮개 whose upper material is only described in words is not drawn by an AI design run (its
 * 시안 painted the 빈 곳 and the pixel step stopped). The 새 에셋 form makes that material first; this plan, kept by the
 * material, is the cover made once the material's 마무리 is confirmed (「덮개 타일셋 만들기」), and it opens on 맵 칠하기.
 */
export interface CoverPlan {
  tileSize: number
  view: TileView
  layout: 16 | 47
  motion?: 'scroll'
  /** The cover's name and request as typed on the form; empty = the joined tileset's words (「풀밭과 빈 곳 16장」). */
  name: string
  request: string
  gameId: string | null
  profileVersion?: number
  palette?: PaletteRef | null
}

/** The made material's first line: where the flow goes after it. */
export const COVER_MATERIAL_NOTE = '위 재질부터 만듭니다 · 마무리를 확정하면 「덮개 타일셋 만들기」'

const KEY = 'aixel.coverPlans'
const keyOf = (root: string, assetId: string): string => `${root}\n${assetId}`

function plans(): Record<string, CoverPlan> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, CoverPlan> : {}
  } catch {
    return {}
  }
}

export function saveCoverPlan(root: string, materialId: string, plan: CoverPlan): void {
  localStorage.setItem(KEY, JSON.stringify({ ...plans(), [keyOf(root, materialId)]: plan }))
}

export function coverPlanOf(root: string, materialId: string): CoverPlan | null {
  return plans()[keyOf(root, materialId)] ?? null
}

export function forgetCoverPlan(root: string, materialId: string): void {
  const { [keyOf(root, materialId)]: _gone, ...rest } = plans()
  localStorage.setItem(KEY, JSON.stringify(rest))
}

/** The upper material described in words over 「빈 곳」: made as a material first. */
export function coverFirst(tileset: TilesetSettings | null): (TilesetSettings & { upper: { source: 'words'; description: string } }) | null {
  if (!tileset || tileset.upper.source !== 'words' || tileset.lower.source !== 'empty') return null
  return tileset as TilesetSettings & { upper: { source: 'words'; description: string } }
}

/**
 * W85: the material's name from its description, short like a terrain name: 「눈: 흰색과 옅은 하늘색」 → 「눈」. The name
 * goes to game-workbench as the terrain's name.
 */
export function coverMaterialName(description: string): string {
  const head = description.trim().split(/[:：·(（]/)[0]?.trim() ?? ''
  return nameFromRequest(head) || nameFromRequest(description) || description.trim().slice(0, 40)
}

/** The material the cover's upper side is made as: the cover's tile size and view, one variant repeating both ways. */
export function coverMaterialSettings(tileset: Pick<TilesetSettings, 'tileSize' | 'view'>): TileKindSettings {
  return { kind: 'material', material: { tileSize: tileset.tileSize, view: tileset.view, repeat: 'both', variants: 1 } }
}

/** The cover from the material's confirmed 마무리; it opens on 맵 칠하기 (or 경계 모양) like a cover made on the form. */
export async function makeCover(root: string, materialId: string, plan: CoverPlan): Promise<{ ok: true; assetId: string } | { ok: false; error: string }> {
  const listed = await window.aixelStageSetup.listAssetOutputs(root)
  if (!listed.ok) return { ok: false, error: listed.error }
  const material = listed.outputs.find(({ assetId }) => assetId === materialId)
  if (!material?.version || material.output?.shape !== 'picture') return { ok: false, error: '재질 마무리를 먼저 확정해 주세요.' }
  if (material.output.width !== plan.tileSize || material.output.height !== plan.tileSize) {
    return { ok: false, error: `재질 한 칸이 ${material.output.width}×${material.output.height}px · 덮개는 ${plan.tileSize}px` }
  }
  const tileset: TilesetSettings = {
    tileSize: plan.tileSize, view: plan.view, layout: plan.layout,
    upper: { source: 'asset', assetId: materialId }, lower: { source: 'empty' }, ...(plan.motion && { motion: plan.motion })
  }
  const words = joinedTilesetWords(material.name, '빈 곳', plan.layout)
  const made = await window.aixelStageSetup.createAsset({
    root, name: plan.name || words.name, request: plan.request || words.request, gameId: plan.gameId,
    ...(plan.profileVersion === undefined ? {} : { profileVersion: plan.profileVersion }),
    ...(plan.palette === undefined ? {} : { palette: plan.palette }),
    settings: { kind: 'tileset', tileset },
    assetInputs: [{ slot: 'upper', assetId: materialId, version: material.version, name: material.name }]
  })
  if (!made.ok) return made
  forgetCoverPlan(root, materialId)
  openTilesetStart(root, made.assetId, tileset)
  return { ok: true, assetId: made.assetId }
}
