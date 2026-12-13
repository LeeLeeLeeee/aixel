import type { AssetInputChoice, AssetOutputChoice } from '../../shared/assetInputs'
import { NO_PROFILE_DEFAULTS, type StageDefaults } from '../../shared/stages'
import { REPEAT_LABELS, tileKindSettingsProblem, tileMotionSettingsProblem, type TileKind, type TileKindSettings, type TileView } from '../../shared/tileKinds'
import { StepChips } from '../common/StepChips'
import { MaterialRepeatPreview, MaterialSizePreview, MaterialVariantsPreview, MaterialViewPreview } from './MaterialPreview'

const VIEWS: Record<TileView, string> = { side: '옆모습', 'top-down': '탑다운', quarter: '쿼터뷰' }

export const tileKind = (value: string): value is TileKind => value === 'material' || value === 'tileset' || value === 'wall'

interface TileForm {
  size: string
  view: TileView | ''
  repeat: 'horizontal' | 'vertical' | 'both'
  variants: number
  layout: 16 | 47
  upper: string
  lower: string
  upperAsset: AssetOutputChoice | null
  lowerAsset: AssetOutputChoice | null
  height: number
  walls: 6 | 10
  actor: string
  /** M41: 「움직임: 흐르는 물」 adds 06 움직임 after 05 (tilesets only). */
  motion: boolean
}

export const EMPTY_TILE: TileForm = { size: '', view: '', repeat: 'both', variants: 1, layout: 47, upper: '', lower: '', upperAsset: null, lowerAsset: null, height: 2, walls: 6, actor: '', motion: false }

const defaultSize = (profile: StageDefaults | null) => profile?.tileSize?.width === profile?.tileSize?.height ? profile?.tileSize?.width ?? 16 : 16
const profileView = (profile: StageDefaults | null): TileView => profile?.camera ?? (profile?.view === 'top' ? 'top-down' : 'side')

/** `paletteColors`: the new-asset form's picked palette (M26 D3), which the run adds the materials' colours to. */
export function buildTile(kind: TileKind, form: TileForm, profile: StageDefaults | null, paletteColors: string[] | null) {
  const tileSize = form.size ? Number(form.size) : defaultSize(profile)
  const view = form.view || profileView(profile)
  const inputs: AssetInputChoice[] = []
  const palette = new Set(paletteColors ?? [])
  let inputWhy: string | null = null
  const choice = (side: 'upper' | 'lower') => {
    const found = form[`${side}Asset`]
    if (!found) return { source: 'words' as const, description: form[side].trim() }
    const id = found.assetId
    if (found?.output?.shape !== 'picture' || !found.version || (found.output.width !== tileSize || found.output.height !== tileSize)) {
      inputWhy = '이 크기에 맞는 확정 재질을 다시 골라 주세요.'
    } else {
      inputs.push({ slot: side, assetId: id, version: found.version })
      for (const color of found.output.palette) palette.add(color)
    }
    return { source: 'asset' as const, assetId: id }
  }
  const settings: TileKindSettings = kind === 'material'
    ? { kind, material: { tileSize, view, repeat: form.repeat, variants: form.variants } }
    : kind === 'tileset'
      ? { kind, tileset: { tileSize, view, layout: form.layout, upper: choice('upper'), lower: choice('lower'), ...(form.motion && { motion: 'scroll' as const }) } }
      : { kind, wall: { tileSize, view: 'quarter', height: form.height, layout: form.walls, actor: form.actor || null } }
  const why = tileKindSettingsProblem(settings) ?? inputWhy ?? (palette.size > 64 ? `재질 색을 더하면 ${palette.size}색입니다. 재질이나 고른 팔레트의 색을 줄여 주세요.` : null)
  return { settings, why, inputs }
}

export function TileFields({ kind, form, profile, outputs, onChange }: {
  kind: TileKind; form: TileForm; profile: StageDefaults | null; outputs: AssetOutputChoice[]; onChange: (next: TileForm) => void
}) {
  const size = form.size ? Number(form.size) : defaultSize(profile)
  const materials = outputs.filter(({ kind }) => kind === 'material')
  const usable = materials.filter(({ output, version }) => version && output?.shape === 'picture' && output.width === size && output.height === size)
  const unavailable = materials.filter((row) => !usable.includes(row))
  const gameView = profileView(profile)
  const view = form.view || gameView
  const motionWhy = tileMotionSettingsProblem({ tileSize: size, view })
  const sizeField = <StepChips label="한 칸 크기" value={form.size} onPick={(v) => onChange({ ...form, size: v })}
    steps={[{ value: '', text: `게임 기본 ${defaultSize(profile)}px` }, ...[16, 24, 32, 48, 64].map((n) => ({ value: String(n), text: `${n}px` }))]}
    now={`한 칸 ${size}×${size}px`} typed={{ min: 8, max: 64, unit: 'px', onTyped: (n) => onChange({ ...form, size: String(n) }) }} />
  const viewField = <label>시점
    <select className="input" aria-label="시점" value={form.view} onChange={(e) => onChange({ ...form, view: e.target.value as TileForm['view'] })}>
      <option value="">게임 시점 따르기</option>
      {Object.entries(VIEWS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
  </label>
  // W66 (U6b): a material's four picks with their example pictures sit in two columns (the size spans both).
  if (kind === 'material') return <div className="kind-fields material-grid">
    <div className="material-preview-row material-wide">
      {sizeField}<MaterialSizePreview size={size} characterHeight={profile?.characterHeight ?? NO_PROFILE_DEFAULTS.characterHeight} />
    </div>
    <div className="material-preview-row">{viewField}<MaterialViewPreview view={view} /></div>
    <div className="material-preview-row">
      <label>반복 방향<select className="input" value={form.repeat} onChange={(e) => onChange({ ...form, repeat: e.target.value as TileForm['repeat'] })}>
        {Object.entries(REPEAT_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <MaterialRepeatPreview repeat={form.repeat} />
    </div>
    <div className="material-preview-row">
      <label>변형 수<select className="input" value={form.variants} onChange={(e) => onChange({ ...form, variants: Number(e.target.value) })}>
        {[1, 2, 3, 4].map((count) => <option key={count}>{count}</option>)}
      </select></label>
      <MaterialVariantsPreview count={form.variants} />
    </div>
  </div>
  return <div className="kind-fields">
    {sizeField}
    {kind === 'wall' ? <p className="hint">{!profile || gameView === 'quarter'
      ? '벽 세트는 쿼터뷰로 만듭니다.'
      : `벽 세트는 쿼터뷰 방에 쓰는 것입니다. 이 게임(${VIEWS[gameView]})의 벽과 바닥은 타일셋으로 만듭니다.`}</p> :
      viewField}
    {kind === 'tileset' ? <>
      <label>타일 구성<select className="input" aria-label="타일 구성" value={form.layout} onChange={(e) => onChange({ ...form, layout: e.target.value === '16' ? 16 : 47 })}>
        <option value={16}>16장 · 꼭짓점</option><option value={47}>47장 · 여덟 이웃</option>
      </select></label>
      {/* 4-2: what each layout means, under the pick. */}
      <p className="hint">{form.layout === 16
        ? '16장 · 꼭짓점: 칸의 네 꼭짓점이 땅인지 빈 곳인지만 보고 이어 붙입니다. 그릴 장 수가 적습니다.'
        : '47장 · 여덟 이웃: 둘레 여덟 칸을 보고 이어 붙입니다. 한 칸 폭 길과 안쪽 모서리까지 따로 그려 경계가 더 자연스럽습니다.'}</p>
      {(['upper', 'lower'] as const).map((side) => {
        const chosen = form[`${side}Asset`]
        const choices = chosen && !usable.some((item) => item.version?.hash === chosen.version?.hash && item.assetId === chosen.assetId)
          ? [chosen, ...usable] : usable
        return <div key={side}>
        <label>{side === 'upper' ? '위 재질 (땅)' : '아래 재질 (빈 곳)'}
          <select className="input" aria-label={side === 'upper' ? '위 재질 (땅)' : '아래 재질 (빈 곳)'} value={chosen ? `${chosen.assetId}/${chosen.version?.version}` : ''} onChange={(e) => {
            const row = choices.find(({ assetId, version }) => `${assetId}/${version?.version}` === e.target.value)
            onChange({ ...form, [`${side}Asset`]: row ?? null })
          }}>
            <option value="">말로 설명</option>
            {choices.map(({ assetId, name, version }) => <option key={`${assetId}/${version?.version}`} value={`${assetId}/${version?.version}`}>{name} · {version?.version}판</option>)}
          </select>
        </label>
        {!form[`${side}Asset`] ? <input className="input" aria-label={side === 'upper' ? '위 재질 설명' : '아래 재질 설명'} value={form[side]} maxLength={200}
          onChange={(e) => onChange({ ...form, [side]: e.target.value })} /> : null}
      </div>
      })}
      <p className="hint">위 재질은 캐릭터가 서는 땅, 아래 재질은 땅이 없는 곳에 보이는 바닥(물, 구덩이 등)입니다. 확정한 재질 에셋을 고르거나 말로 설명합니다.</p>
      {/* M54: two material assets join at once; with fewer confirmed, say what gets there. */}
      {usable.length < 2 ? <p className="hint">확정 재질이 둘이면 앱이 두 재질을 바로 합칩니다. 하나뿐이면 다른 쪽은 말로 설명하거나 재질을 하나 더 확정해 주세요.</p> : null}
      <fieldset className="tile-motion-pick">
        <legend>움직임</legend>
        <div className="seg" role="group" aria-label="움직임">
          <button type="button" aria-pressed={!form.motion} onClick={() => onChange({ ...form, motion: false })}>없음</button>
          <button type="button" aria-pressed={form.motion} onClick={() => onChange({ ...form, motion: true })}>흐르는 물</button>
        </div>
        <p className="hint">{form.motion
          ? (motionWhy ?? '마무리 뒤에 「움직임」 단계가 붙습니다. 움직일 쪽, 무늬, 방향은 그 단계에서 정합니다.')
          : '물이나 용암처럼 한쪽 재질이 흐르게 하려면 「흐르는 물」을 고릅니다.'}</p>
      </fieldset>
      {unavailable.map(({ assetId, name, output }) => <p className="hint" key={assetId}>
        {name} · {output?.shape === 'picture' ? `한 칸 크기 ${output.width}px라 고를 수 없습니다.` : '마무리를 확정해야 고를 수 있습니다.'}
      </p>)}
    </> : null}
    {kind === 'wall' ? <>
      <label>높이 (칸)<select className="input" value={form.height} onChange={(e) => onChange({ ...form, height: Number(e.target.value) })}>
        {[1, 2, 3, 4].map((count) => <option key={count}>{count}</option>)}
      </select></label>
      <label>조각 수<select className="input" value={form.walls} onChange={(e) => onChange({ ...form, walls: e.target.value === '6' ? 6 : 10 })}>
        <option value={6}>6조각</option><option value={10}>10조각</option>
      </select></label>
      <label>견본 방의 캐릭터<select className="input" value={form.actor} onChange={(e) => onChange({ ...form, actor: e.target.value })}>
        <option value="">실루엣</option>
        {outputs.filter(({ kind, output }) => kind === 'character' && output?.shape === 'picture').map(({ assetId, name }) => <option key={assetId} value={assetId}>{name}</option>)}
      </select></label>
    </> : null}
  </div>
}
