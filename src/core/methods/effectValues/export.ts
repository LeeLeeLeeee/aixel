import { effectColors } from '../../../shared/effectTemplates'
import type { EffectFile } from '../../../shared/effects/types'
import { KIND_BUNDLE_FILES, type KindAssetJson } from '../../../shared/kinds'
import type { AssetHandle } from '../../asset'
import { listProfiles } from '../../library'
import type { DrawingMethod, MethodContext } from '../../method'
import { readAssetPalette, readPalette } from '../../palette'
import { effectPaletteProblems, parseEffect } from '../../../shared/effects/validate'
import { isHex, nearestPaletteColor } from '../../../shared/layered/color'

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

/**
 * M42: as a layered effect's value layers do (f08cc05), an old value effect's colours move to the nearest colour of
 * the game it is checked against, so one made with the default colours can be sent. Says which colours moved.
 */
function snapEffectColors(doc: EffectFile, colors: readonly string[]): { doc: EffectFile; recolored: string[] } {
  const palette = colors.map((color) => color.toLowerCase())
  if (palette.length < 2 || palette.length > 256) return { doc, recolored: [] }
  const moved = new Map<string, string>()
  const snap = (value: unknown): unknown => {
    if (isHex(value)) {
      const near = nearestPaletteColor(value.toLowerCase(), palette)
      if (near !== value.toLowerCase()) moved.set(value.toLowerCase(), near)
      return near === value.toLowerCase() ? value : near
    }
    if (Array.isArray(value)) return value.map(snap)
    if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snap(item)]))
    return value
  }
  const layers = doc.layers.map((layer) => layer.hidden ? layer : snap(layer) as typeof layer)
  if (!moved.size) return { doc, recolored: [] }
  return { doc: { ...doc, layers }, recolored: [...moved].map(([from, to]) => `${from} → ${to}`) }
}

export async function inspectEffectValues(made: EffectFile, asset?: AssetHandle, gameId?: string | null) {
  const [profile, palette] = asset
    ? await Promise.all([effectCheckProfile(asset, gameId), readAssetPalette(asset)])
    : [null, null]
  const { doc, recolored } = profile?.colors ? snapEffectColors(made, profile.colors) : { doc: made, recolored: [] }
  const parsed = parseEffect(doc)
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
  const issues: { level: 'block' | 'warn'; text: string }[] = problems.map((text) => ({ level: 'block', text }))
  if (recolored.length) issues.push({ level: 'warn', text: `보낼 때 색을 게임 팔레트의 가장 가까운 색으로 바꿈 (${recolored.join(', ')})` })
  return { issues, colors, doc }
}

interface EffectExportContext extends MethodContext {
  exportGameId?: string | null
}

export const exportEffectValues: DrawingMethod<EffectFile>['exportFiles'] = async (doc, ctx: EffectExportContext) => {
  const { issues, colors, doc: sent } = await inspectEffectValues(doc, ctx.stage?.asset, ctx.exportGameId)
  const blockers = issues.filter(({ level }) => level === 'block')
  if (blockers.length) throw new Error(blockers.map(({ text }) => text).join(' · '))
  const assetJson: KindAssetJson = { version: 1, kind: 'effect', ...(colors.length ? { palette: { file: null, colors } } : {}) }
  return {
    bundleVersion: 2,
    assetJson: { ...assetJson },
    files: [{ path: KIND_BUNDLE_FILES.effect.json, bytes: Buffer.from(JSON.stringify(sent, null, 2) + '\n') }],
    motions: [],
    rig: { body: null, weaponPart: false, hasPartRig: false }
  }
}
