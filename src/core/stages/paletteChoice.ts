import type { AssetPaletteSnapshot, PaletteRef } from '../../shared/palettes'
import { NO_PROFILE_DEFAULTS, type StageDefaults } from '../../shared/stages'
import type { Library } from '../library'
import { readPalette } from '../palette'

/**
 * The palette picked in the new-asset form (M26 D1). A reference: that library palette version, read now so the request
 * keeps a copy. Null: 「고르지 않음」, the design suggests one. Left out: the profile's own colours, kept as `{ colors }`.
 */
export async function chosenPalette(lib: Library, choice: PaletteRef | null | undefined, defaults: StageDefaults): Promise<AssetPaletteSnapshot | null> {
  if (choice === null) return null
  if (choice === undefined) return defaults.palette ? { colors: [...defaults.palette] } : null
  const { paletteId, version, colors } = await readPalette(lib, choice.paletteId, choice.version)
  return { paletteId, version, colors: [...colors] }
}

/** The stage defaults with the picked palette's colours; 02, Python and the checks read only `palette` and `maxColors`. */
export function withPalette(defaults: StageDefaults, palette: AssetPaletteSnapshot | null): StageDefaults {
  if (palette === null) return defaults.palette === null ? defaults : { ...defaults, palette: null, maxColors: NO_PROFILE_DEFAULTS.maxColors }
  if (palette.paletteId === undefined) return defaults
  return { ...defaults, palette: [...palette.colors], maxColors: palette.colors.length }
}
