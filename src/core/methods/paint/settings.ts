import { join } from 'node:path'
import { propCanvas, withoutPropShadow, type KindSettings } from '../../../shared/kinds'
import { paintCuts, paintSettingsProblem, type PaintSettings, type PaintSize } from '../../../shared/paint'
import type { AssetHandle } from '../../asset'
import { readJson } from '../../fsx'
import { asRecord } from '../../json'
import { parseGameProfile } from '../../profile'

export async function readPaintRequest(asset: AssetHandle) {
  const raw = asRecord(await readJson(join(asset.dir, 'kind-request.json')), '2D 그림 요청')
  if (raw.schemaVersion !== 1) throw new Error('2D 그림 요청의 형식 판을 읽을 수 없습니다.')
  const settings = asRecord(raw.settings, '2D 종류 설정') as unknown as KindSettings
  const problem = paintSettingsProblem(asset.meta.kind, settings)
  if (problem) throw new Error(problem)
  if (settings.kind === 'prop') settings.prop = withoutPropShadow(settings.prop)
  return { settings: settings as PaintSettings, profile: raw.profile ? parseGameProfile(raw.profile) : null }
}

export async function readPaintSettings(asset: AssetHandle): Promise<PaintSettings> {
  return (await readPaintRequest(asset)).settings
}

/** The finished picture, or one cut of an effect. */
export function paintFitSize(settings: PaintSettings): PaintSize {
  if (settings.kind === 'background') return settings.background.size
  if (settings.kind === 'prop') return propCanvas(settings.prop)
  if (settings.kind === 'effect') return { width: settings.effect.frameWidth, height: settings.effect.frameHeight }
  return { width: settings.item.size, height: settings.item.size }
}

/** The whole fitted canvas: every cut of an effect in its grid. */
export function paintSheetSize(settings: PaintSettings): PaintSize {
  const { width, height } = paintFitSize(settings)
  const cuts = paintCuts(settings)
  return cuts ? { width: width * cuts.columns, height: height * cuts.rows } : { width, height }
}
