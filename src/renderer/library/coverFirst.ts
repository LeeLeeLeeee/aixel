import { joinedTilesetWords, tilesetDrawsPack, MATERIAL_FINISH_STAGE, type CoverPlan, type TileKindSettings, type TilesetSettings } from '../../shared/tileKinds'
import { openTilesetStart } from '../workspace/tileTabs'
import { nameFromRequest } from '../stage/words'

/** The made material's first line: where the flow goes after it. */
export const JOIN_MATERIAL_NOTE = '재질을 확정하면 두 재질을 이어 타일셋을 만듭니다.'

export const AI_TILE_MATERIAL_NOTE = '재질 마무리를 확정하면 AI 타일을 만들 수 있습니다.'

export const COVER_MATERIAL_NOTE = '위 재질부터 만듭니다 · 마무리를 확정하면 「덮개 타일셋 만들기」'

// Older materials kept the plan only in this window's storage, under the original library path.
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

export function coverPlanOf(root: string, materialId: string): CoverPlan | null {
  return plans()[keyOf(root, materialId)] ?? null
}

function forgetCoverPlan(root: string, materialId: string): void {
  const { [keyOf(root, materialId)]: _gone, ...rest } = plans()
  localStorage.setItem(KEY, JSON.stringify(rest))
}

/** The upper material described in words over 「빈 곳」: made as a material first. */
export function coverFirst(tileset: TilesetSettings | null): (TilesetSettings & { upper: { source: 'words'; description: string } }) | null {
  if (!tileset || tileset.upper.source !== 'words' || tileset.lower.source !== 'empty') return null
  return tileset as TilesetSettings & { upper: { source: 'words'; description: string } }
}

export function missingJoinMaterial(tileset: TilesetSettings | null): 'upper' | 'lower' | null {
  if (!tileset || tileset.lower.source === 'empty') return null
  if (tileset.upper.source === 'words') return 'upper'
  return tileset.lower.source === 'words' ? 'lower' : null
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

/** The cover from the material's confirmed 마무리; it opens on AI 타일 like a cover made on the form, also from a plan saved before AI 타일. */
export async function makeCover(root: string, materialId: string, plan: CoverPlan, legacy: boolean, update: import('./useProfileStep').ProfileUpdate = {}): Promise<{ ok: true; assetId: string; stageId: string; note?: string } | { ok: false; error: string }> {
  const listed = await window.aixelStageSetup.listAssetOutputs(root)
  if (!listed.ok) return { ok: false, error: listed.error }
  const material = listed.outputs.find(({ assetId }) => assetId === materialId)
  if (!material?.version || material.output?.shape !== 'picture') return { ok: false, error: '재질 마무리를 먼저 확정해 주세요.' }
  if (material.output.width !== plan.tileSize || material.output.height !== plan.tileSize) {
    return { ok: false, error: `재질 한 칸이 ${material.output.width}×${material.output.height}px · 덮개는 ${plan.tileSize}px` }
  }
  const join = plan.journey === 'join-materials' ? plan.join : undefined
  const side = join?.side ?? 'upper'
  const otherSide = side === 'upper' ? 'lower' : 'upper'
  const pin = { slot: side, assetId: materialId, version: material.version, name: material.name }
  // The lock checks the original plan. Only the next asset takes the refreshed defaults.
  const { viewpoint, styleRef, ...values } = update
  const next = { ...plan, ...values, view: viewpoint ?? plan.view }
  const profile = { scene: plan.scene, gameId: plan.gameId, profileVersion: next.profileVersion, palette: next.palette, styleRef }
  if (typeof join?.other === 'string') {
    const description = join.other
    const made = await window.aixelStageSetup.createAsset({
      root, name: coverMaterialName(description), request: description, ...profile,
      settings: coverMaterialSettings(next),
      coverPlan: { ...next, join: { side: otherSide, other: pin } },
      coverFrom: { materialId, plan }
    })
    return made.ok ? { ...made, stageId: '01-design', note: '다음 재질의 시안을 받고 마무리를 확정하면 타일셋을 만들 수 있습니다.' } : made
  }
  const other = join?.other
  const current = { source: 'asset' as const, assetId: materialId }
  const picked = other && { source: 'asset' as const, assetId: other.assetId }
  const tileset: TilesetSettings = {
    tileSize: plan.tileSize, view: next.view, layout: plan.layout,
    upper: side === 'lower' && picked ? picked : current,
    lower: side === 'lower' ? current : picked ?? { source: 'empty' }, ...(plan.motion && { motion: plan.motion })
  }
  const otherName = other?.name ?? (other ? listed.outputs.find(({ assetId }) => assetId === other.assetId)?.name ?? '재질' : '빈 곳')
  const words = joinedTilesetWords(side === 'upper' ? material.name : otherName, side === 'lower' ? material.name : otherName, plan.layout)
  const made = await window.aixelStageSetup.createAsset({
    root, name: plan.name || words.name, request: plan.request || words.request, ...profile,
    settings: { kind: 'tileset', tileset }, nativeTiles: true, coverPlan: plan, ...(legacy && { legacyCoverPlan: true }),
    assetInputs: other ? [pin, other] : [pin]
  })
  if (!made.ok) return made
  if (legacy) forgetCoverPlan(root, materialId)
  const pack = tilesetDrawsPack(tileset)
  if (!pack) openTilesetStart(root, made.assetId, tileset)
  return { ...made, stageId: pack ? MATERIAL_FINISH_STAGE : '01-design' }
}
