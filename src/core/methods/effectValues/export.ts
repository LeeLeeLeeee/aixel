import type { EffectFile } from '../../../shared/effects/types'
import { KIND_BUNDLE_FILES, type EffectJson, type KindAssetJson } from '../../../shared/kinds'
import type { AssetHandle } from '../../asset'
import { bakeEffectSheet } from '../../effectBakeSheet'
import { listProfiles } from '../../library'
import type { DrawingMethod, MethodContext } from '../../method'
import { readAssetPalette, readPalette } from '../../palette'
import { encodePng } from '../../png'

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

export async function inspectEffectValues(doc: EffectFile, asset: AssetHandle, gameId?: string | null, makeImage = false) {
  const [profile, palette] = await Promise.all([effectCheckProfile(asset, gameId), readAssetPalette(asset)])
  return bakeEffectSheet(doc, {
    sourcePalette: palette?.colors ?? profile?.colors,
    gamePalette: profile?.colors,
    libraryPalette: palette?.colors,
    referenceHeight: profile?.referenceHeight
  }, makeImage)
}

interface EffectExportContext extends MethodContext {
  exportGameId?: string | null
}

export const exportEffectValues: DrawingMethod<EffectFile>['exportFiles'] = async (doc, ctx: EffectExportContext) => {
  const baked = ctx.stage
    ? await inspectEffectValues(doc, ctx.stage.asset, ctx.exportGameId, true)
    : bakeEffectSheet(doc, {}, true)
  const blockers = baked.issues.filter(({ level }) => level === 'block')
  if (blockers.length || !baked.spec || !baked.image) throw new Error(blockers.map(({ text }) => text).join(' · ') || '이펙트 시트를 구울 수 없습니다.')
  const effect: EffectJson = { sheet: baked.spec }
  const assetJson: KindAssetJson = { version: 1, kind: 'effect', palette: { file: null, colors: baked.palette } }
  return {
    bundleVersion: 2,
    assetJson: { ...assetJson },
    files: [
      { path: KIND_BUNDLE_FILES.effect.sheet, bytes: encodePng(baked.image) },
      { path: KIND_BUNDLE_FILES.effect.json, bytes: Buffer.from(JSON.stringify(effect, null, 2) + '\n') }
    ],
    motions: [],
    rig: { body: null, weaponPart: false, hasPartRig: false }
  }
}
