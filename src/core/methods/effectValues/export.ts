import { effectColors } from '../../../shared/effectTemplates'
import type { LayeredEffectSendInfo } from '../../../shared/api'
import { STYLE_LABEL } from '../../../shared/effects/params'
import type { ValueEffectCheck } from '../../../shared/effects/editor'
import type { EffectFile } from '../../../shared/effects/types'
import { KIND_BUNDLE_FILES, type KindAssetJson } from '../../../shared/kinds'
import type { AssetHandle } from '../../asset'
import { listProfiles } from '../../library'
import type { DrawingMethod, MethodContext } from '../../method'
import { readAssetPalette, readPalette } from '../../palette'
import { effectPaletteProblems, parseEffect, resolveEffectColor } from '../../../shared/effects/validate'
import { isHex, nearestPaletteColor } from '../../../shared/layered/color'
import { prepareValueTouchSheets } from './touchBake'
import { outsideValueTouch } from './touches'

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
  if (!palette.length || palette.length > 256) return { doc, recolored: [] }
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

/**
 * M45: a game without a palette cannot resolve a "game palette" colour slot, so game-workbench would drop the layer
 * when it bakes. Such slots go out as the colour this asset's palette gives them. Says which slots moved.
 */
function resolveGameSlots(doc: EffectFile, colors: readonly string[] | undefined): { doc: EffectFile; resolved: string[] } {
  const resolved = new Map<number, string>()
  const layers = doc.layers.map((layer) => {
    if (layer.hidden || !layer.colorRamp) return layer
    const colorRamp = layer.colorRamp.map((stop) => {
      if (typeof stop.color === 'string' || stop.color.palette !== 'game') return stop
      const hex = resolveEffectColor(stop.color, { game: colors })
      if (!hex) return stop
      resolved.set(stop.color.index, hex.toLowerCase())
      return { ...stop, color: hex.toLowerCase() }
    })
    return { ...layer, colorRamp }
  })
  if (!resolved.size) return { doc, resolved: [] }
  return { doc: { ...doc, layers }, resolved: [...resolved].sort(([a], [b]) => a - b).map(([index, hex]) => `${index + 1}번 → ${hex}`) }
}

export async function inspectEffectValues(made: EffectFile, asset?: AssetHandle, gameId?: string | null, buildFiles = false) {
  const [profile, palette] = asset
    ? await Promise.all([effectCheckProfile(asset, gameId), readAssetPalette(asset)])
    : [null, null]
  const noGamePalette = profile !== null && !profile.colors
  const checkPalette = profile?.colors ?? palette?.colors
  const { doc: own, resolved } = noGamePalette ? resolveGameSlots(made, palette?.colors) : { doc: made, resolved: [] }
  const { doc, recolored } = profile?.colors ? snapEffectColors(own, profile.colors) : { doc: own, recolored: [] }
  const samples = profile?.colors ? { document: doc, palettes: { game: profile.colors } } : undefined
  const { sheets, sheetColors, problems: touchProblems, touchedIds } =
    prepareValueTouchSheets(made, { game: palette?.colors }, buildFiles, samples, !checkPalette?.length)
  const parsed = parseEffect(doc, { allowEmpty: touchedIds.size > 0 })
  const sentValues = parsed.ok ? parsed.value : doc
  let colors = palette?.colors ?? profile?.colors ?? []
  const problems = parsed.ok
    ? (profile || palette?.colors ? effectPaletteProblems(sentValues, { game: checkPalette }) : [])
    : parsed.problems
  if (profile?.colors) {
    const allowed = new Set(profile.colors.map((color) => color.toLowerCase()))
    const outside = effectColors({ ...sentValues, layers: sentValues.layers.filter((layer) => !layer.hidden) })
      .filter((color) => !allowed.has(color))
    if (outside.length) problems.push('팔레트 밖 색 ' + outside.length + '개가 있습니다. 이펙트 층의 색을 고쳐 주세요.')
  }
  const issues: ValueEffectCheck[] = [...touchProblems, ...problems.map((text) => ({ level: 'block' as const, text }))]
  let layered: LayeredEffectSendInfo | null = null
  if (touchedIds.size) {
    const labels = new Map(made.layers.map(({ id, style }) => [id, STYLE_LABEL[style]]))
    const touches = (made.touches ?? []).filter(({ layerId }) => sheets.has(layerId))
    for (const { layerId, cutId, timeMs, pixels } of touches) {
      const outside = outsideValueTouch(pixels, checkPalette ?? [])
      if (outside.length) {
        const count = outside.reduce((sum, color) => sum + color.count, 0)
        issues.push({ level: 'block',
          text: `${labels.get(layerId) ?? '손질 레이어'} · ${timeMs}ms · 팔레트 밖 색 ${outside.length}개, ${count}칸이 있습니다.`,
          touch: { layerId, cutId, kind: 'palette' } })
      }
    }
    const valueLayers = sentValues.layers.filter(({ id, hidden }) => !hidden && !touchedIds.has(id))
    colors = [...new Set(checkPalette?.length ? checkPalette : [
      ...effectColors({ ...sentValues, layers: valueLayers }), ...sheetColors
    ])]
    for (const color of ['#000000', '#ffffff']) if (colors.length < 2 && !colors.includes(color)) colors.push(color)
    if (colors.length > 256) issues.push({ level: 'block', text: '그림을 포함한 이펙트는 제작 팔레트에 256색까지 담을 수 있습니다.' })
    layered = {
      sheets: [...sheets].map(([id, { layer: { sheet } }]) => ({ name: labels.get(id) ?? '손질 레이어', frameCount: sheet.frameCount })),
      values: valueLayers.map(({ style }) => STYLE_LABEL[style]),
      checks: issues.length || !sheets.size ? [] : [{ level: 'pass', text: '손질한 컷의 기준 그림·크기·팔레트 확인' }]
    }
  }
  if (resolved.length) issues.push({ level: 'warn', text: `검사 기준 게임에 팔레트가 없어 게임 팔레트 색을 실제 색으로 바꿔 보냄 (${resolved.join(', ')})` })
  if (recolored.length) issues.push({ level: 'warn', text: `보낼 때 색을 게임 팔레트의 가장 가까운 색으로 바꿈 (${recolored.join(', ')})` })
  const { touches: _touches, sampling: _sampling, ...base } = sentValues
  const layers = base.layers.flatMap((layer) => {
    const output = sheets.get(layer.id)?.layer ?? (touchedIds.has(layer.id) ? undefined : layer)
    return output ? [output] : []
  })
  return { issues, colors, doc: { ...base, layers }, layered, sheets }
}

interface EffectExportContext extends MethodContext {
  exportGameId?: string | null
}

export const exportEffectValues: DrawingMethod<EffectFile>['exportFiles'] = async (doc, ctx: EffectExportContext) => {
  const { issues, colors, doc: sent, sheets } = await inspectEffectValues(doc, ctx.stage?.asset, ctx.exportGameId, true)
  const blockers = issues.filter(({ level }) => level === 'block')
  if (blockers.length) throw new Error(blockers.map(({ text }) => text).join(' · '))
  const assetJson: KindAssetJson = { version: 1, kind: 'effect', ...(colors.length ? { palette: { file: null, colors } } : {}) }
  return {
    bundleVersion: 2,
    assetJson: { ...assetJson },
    files: [{ path: KIND_BUNDLE_FILES.effect.json, bytes: Buffer.from(JSON.stringify(sent, null, 2) + '\n') },
      ...[...sheets.values()].flatMap(({ layer, bytes }) => bytes ? [{ path: layer.sheet.file, bytes }] : [])],
    motions: [],
    rig: { body: null, weaponPart: false, hasPartRig: false }
  }
}
