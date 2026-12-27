import type { PaletteListItem, PaletteRef } from '../../shared/palettes'
import type { AssetOutputChoice } from '../../shared/assetInputs'
import type { InputVersionRef, StageDefaults } from '../../shared/stages'

export function paletteUseLabel(item: PaletteListItem): string {
  if (!item.variantCount) return `쓰는 에셋 ${item.assetCount}`
  return `연결 에셋 ${item.assetCount} · 색을 복사한 변형 ${item.variantCount}`
}

/** One choice of the new-asset form's 팔레트 box (M26 D1). */
export interface PaletteOption {
  value: string
  label: string
  /** What the request sends: a library palette version, null for none, undefined for the profile's own colours. */
  ref: PaletteRef | null | undefined
  propRef?: InputVersionRef
  /** The colours shown under the box, or null when the design suggests them. */
  colors: string[] | null
  /** A line under the box, e.g. the older version the game still uses. */
  note: string | null
  /** The few words the 「더 정하기」 summary line shows. */
  short: string
  /** W66 (U16): how many assets made for the chosen game use a library palette, to pick when nothing else is picked. */
  uses?: number
}

const PROFILE = 'profile'

export const propPaletteKey = ({ assetId, version }: InputVersionRef): string => `prop:${assetId}@${version}`

/**
 * D1: the profile's linked palette at the library's current version, else the profile's own colours, else none; then the
 * library's other palettes; 「고르지 않음」 last. `pickedPalette` gives the default.
 */
export function paletteOptions(profile: StageDefaults | null, palettes: PaletteListItem[], effectLayers = false, props: Pick<AssetOutputChoice, 'name' | 'version' | 'propPalette'>[] = []): PaletteOption[] {
  const options: PaletteOption[] = []
  const linkedId = profile?.paletteRef?.paletteId ?? null
  const linked = palettes.find((p) => p.paletteId === linkedId) ?? null
  const used = profile?.paletteRef?.version ?? null
  if (linked) {
    options.push({
      value: PROFILE, label: `${linked.name} ${linked.version}판 (프로필)`, ref: { paletteId: linked.paletteId, version: linked.version },
      colors: linked.colors, note: used !== null && used < linked.version ? `게임은 ${used}판을 쓰는 중` : null, short: `팔레트 ${linked.name} ${linked.version}판`
    })
  } else if (!linkedId && profile?.palette) {
    options.push({ value: PROFILE, label: `프로필 색 (${profile.palette.length}색)`, ref: undefined, colors: profile.palette, note: null, short: '프로필 색' })
  }
  // W66 (At1-3): two palettes may share a name and version (an import keeps the file's name); those say their colors, use
  // and their place among the same name in the 팔레트 tab, where each shows its colors.
  const named = (p: PaletteListItem): string => `${p.name} ${p.version}판`
  const same = (p: PaletteListItem): PaletteListItem[] => palettes.filter((q) => named(q) === named(p))
  const game = profile?.gameId ?? null
  for (const p of palettes) {
    if (p === linked) continue
    const twins = same(p)
    const label = twins.length > 1 ? `${named(p)} · ${p.colors.length}색 · ${paletteUseLabel(p)}개 · 같은 이름 중 ${twins.indexOf(p) + 1}번째` : named(p)
    options.push({ value: `lib:${p.paletteId}`, label, ref: { paletteId: p.paletteId, version: p.version },
      colors: p.colors, note: null, short: `팔레트 ${label}`, uses: game === null ? 0 : p.gamesUsing?.[game] ?? 0 })
  }
  for (const { name, version, propPalette } of props) {
    if (!version || !propPalette?.length) continue
    const label = `${name} ${version.version}판`
    options.push({ value: propPaletteKey(version), label: `${label} (소품)`, ref: undefined, propRef: version,
      colors: propPalette, note: null, short: `팔레트 ${label}` })
  }
  // 4-8: a value or layered effect has no 시안; without a palette its layers keep the colours set on them.
  options.push(effectLayers
    ? { value: 'none', label: '고르지 않음 (레이어 색 그대로)', ref: null, colors: null, note: null, short: '레이어 색' }
    : { value: 'none', label: '고르지 않음 (시안에서 제안)', ref: null, colors: null, note: null, short: '팔레트 제안' })
  return options
}

/**
 * W99 B01·B02: why the game's palette cannot start a new asset here: it cannot be read, this library has no palette of
 * that ID, or only versions older than the game's (its colours are not the game's). The same words Workbench shows; the
 * game picks the palette again (or lets it go) there. null when it fits.
 */
export function profilePaletteProblem(profile: StageDefaults | null, palettes: PaletteListItem[], unreadable: readonly string[]): string | null {
  const ref = profile?.paletteRef
  if (!ref) return null
  if (unreadable.includes(ref.paletteId)) return '게임 팔레트 읽기 실패'
  const found = palettes.find((p) => p.paletteId === ref.paletteId)
  if (!found) return `게임 팔레트 「${ref.paletteId}」 ${ref.version}판 · 이 라이브러리에 없음 · Workbench에서 팔레트 다시 고르기`
  return found.version < ref.version ? `게임 ${ref.version}판 · 여기엔 ${found.version}판까지 · Workbench에서 팔레트 다시 고르기` : null
}

/**
 * The picked option, or the default when the pick is gone (another profile, a removed palette): the profile's, else the
 * one last picked for this game (W66 U16, `remembered`), else (`library`) the library palette the game's assets use most,
 * else none. A remembered palette that is gone goes back to none, as does a game none of whose assets use a palette.
 */
export function pickedPalette(options: PaletteOption[], value: string | null, remembered: string | null = null, library = false): PaletteOption {
  const find = (wanted: string | null) => wanted === null ? undefined : options.find((o) => o.value === wanted)
  const none = options[options.length - 1]
  const mostUsed = library && remembered === null ? options.filter((o) => (o.uses ?? 0) > 0).sort((a, b) => b.uses! - a.uses!)[0] : undefined
  return find(value) ?? find(PROFILE) ?? (remembered === null ? undefined : find(remembered) ?? none) ?? mostUsed ?? none
}

/** W66 (U16): where the palette last picked for a game is kept, so the next new asset for it starts on that palette. */
export const lastPaletteKey = (gameId: string): string => `aixel.newAsset.palette.${gameId}`
