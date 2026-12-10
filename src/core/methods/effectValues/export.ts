import { effectColors } from '../../../shared/effectTemplates'
import type { EffectFile } from '../../../shared/effects/types'
import { KIND_BUNDLE_FILES, type KindAssetJson } from '../../../shared/kinds'
import type { AssetHandle } from '../../asset'
import { listProfiles } from '../../library'
import type { DrawingMethod, MethodContext } from '../../method'
import { readAssetPalette, readPalette } from '../../palette'
import { effectPaletteProblems, parseEffect } from '../../../shared/effects/validate'

export async function effectCheckProfile(asset: AssetHandle, gameId: string | null | undefined) {
  const id = gameId === undefined ? asset.meta.profile?.gameId : gameId
  if (!id) return null
  const profile = (await listProfiles(asset.lib)).find((value) => value.gameId === id)
  if (!profile && gameId !== undefined) throw new Error('검사 기준 게임을 찾을 수 없습니다. 목록에서 다시 골라 주세요.')
  if (!profile) return null
  const { palette, paletteRef, referenceHeight } = profile
  const colors = palette ?? (paletteRef ? (await readPalette(asset.lib, paletteRef.paletteId, paletteRef.version)).colors : null)
  return { colors, referenceHeight }
}

export async function inspectEffectValues(doc: EffectFile, asset?: AssetHandle, gameId?: string | null) {
  const parsed = parseEffect(doc)
  const [profile, palette] = asset
    ? await Promise.all([effectCheckProfile(asset, gameId), readAssetPalette(asset)])
    : [null, null]
  const colors = palette?.colors ?? profile?.colors ?? []
  const problems = parsed.ok
    ? (profile?.colors || palette?.colors ? effectPaletteProblems(parsed.value, { game: profile?.colors ?? palette?.colors }) : [])
    : parsed.problems
  if (parsed.ok && profile?.colors) {
    const allowed = new Set(profile.colors.map((color) => color.toLowerCase()))
    const outside = effectColors({ ...parsed.value, layers: parsed.value.layers.filter((layer) => !layer.hidden) })
      .filter((color) => !allowed.has(color))
    if (outside.length) problems.push('팔레트 밖 색 ' + outside.length + '개가 있습니다. 이펙트 층의 색을 고쳐 주세요.')
  }
  return { issues: problems.map((text) => ({ level: 'block' as const, text })), colors }
}

interface EffectExportContext extends MethodContext {
  exportGameId?: string | null
}

export const exportEffectValues: DrawingMethod<EffectFile>['exportFiles'] = async (doc, ctx: EffectExportContext) => {
  const { issues, colors } = await inspectEffectValues(doc, ctx.stage?.asset, ctx.exportGameId)
  if (issues.length) throw new Error(issues.map(({ text }) => text).join(' · '))
  const assetJson: KindAssetJson = { version: 1, kind: 'effect', ...(colors.length ? { palette: { file: null, colors } } : {}) }
  return {
    bundleVersion: 2,
    assetJson: { ...assetJson },
    files: [{ path: KIND_BUNDLE_FILES.effect.json, bytes: Buffer.from(JSON.stringify(doc, null, 2) + '\n') }],
    motions: [],
    rig: { body: null, weaponPart: false, hasPartRig: false }
  }
}
