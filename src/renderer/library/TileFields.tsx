import { useState } from 'react'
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

/** W66g 리뷰 8: what each material pick does, under its cards after 「지금:」. */
const VIEW_NOW: Record<TileView, string> = {
  side: '옆에서 본 땅과 벽의 단면으로 그립니다.', 'top-down': '위에서 내려다본 바닥으로 그립니다.', quarter: '비스듬히 본 마름모 바닥으로 그립니다.'
}
const REPEAT_NOW: Record<TileForm['repeat'], string> = {
  horizontal: '한 장을 왼쪽, 오른쪽으로 이어도 이음새가 안 보이게 그립니다.',
  vertical: '한 장을 위, 아래로 이어도 이음새가 안 보이게 그립니다.',
  both: '한 장을 어느 쪽으로 이어도 이음새가 안 보이게 그립니다.'
}
const VARIANTS_NOW = ['', '한 장(A)을 그대로 되풀이해 깝니다.', '다른 두 장 A, B를 섞어 깔아 되풀이가 덜 보입니다.',
  'A, B, C를 섞어 깝니다. 넓은 바닥에 알맞습니다.', 'A부터 D까지 섞어 깝니다. 그릴 장 수가 그만큼 늘어납니다.']
const SIZE_STEPS = [16, 24, 32, 48, 64]

interface Card<T> { value: T; text: string; picture: React.ReactNode }

/**
 * W66g 리뷰 8: a material pick as cards, each with its own example picture, so the choices are seen side by side. The picked
 * card is white and the 「지금」 line under the cards says what it does.
 */
export function PickCards<T extends string | number>({ label, cards, value, onPick, now, extra }: {
  label: string; cards: readonly Card<T>[]; value: T; onPick: (value: T) => void; now: string; extra?: React.ReactNode
}): React.JSX.Element {
  return <div className="mat-pick" role="group" aria-label={label}>
    <div className="field-label">{label}</div>
    <div className="mat-pick-row">
      {cards.map((card) => <button key={String(card.value)} type="button" className="mat-card" aria-pressed={card.value === value} onClick={() => onPick(card.value)}>
        <span className="mat-card-picture" aria-hidden="true">{card.picture}</span>
        <span className="mat-card-name">{card.text}</span>
      </button>)}
      {extra}
    </div>
    <p className="hint mat-pick-now">{now}</p>
  </div>
}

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
  // W66g 리뷰 8: the material's 「직접」 card keeps what is being typed; only 8–64px is saved, as 「직접 적기」 did.
  const presetSizes = SIZE_STEPS.filter((n) => n !== defaultSize(profile))
  const custom = form.size !== '' && !presetSizes.includes(Number(form.size))
  const [typing, setTyping] = useState(custom ? form.size : '')
  const sizeField = <StepChips label="한 칸 크기" value={form.size} onPick={(v) => onChange({ ...form, size: v })}
    steps={[{ value: '', text: `게임 기본 ${defaultSize(profile)}px` }, ...[16, 24, 32, 48, 64].map((n) => ({ value: String(n), text: `${n}px` }))]}
    now={`한 칸 ${size}×${size}px`} typed={{ min: 8, max: 64, unit: 'px', onTyped: (n) => onChange({ ...form, size: String(n) }) }} />
  const viewField = <label>시점
    <select className="input" aria-label="시점" value={form.view} onChange={(e) => onChange({ ...form, view: e.target.value as TileForm['view'] })}>
      <option value="">게임 시점 따르기</option>
      {Object.entries(VIEWS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
  </label>
  // W66 (U6b), W66g 리뷰 8: a material's four picks as cards with their example pictures; 시점 and 반복 방향 share a row.
  if (kind === 'material') {
    const height = profile?.characterHeight ?? NO_PROFILE_DEFAULTS.characterHeight
    const typedSize = Number(typing)
    const typedWhy = typing !== '' && !(typedSize >= 8 && typedSize <= 64) ? '직접 적는 한 칸 크기는 8px부터 64px까지입니다.' : null
    const sizeCard = (value: string, text: string, n: number): Card<string> => ({ value, text, picture: <MaterialSizePreview size={n} characterHeight={height} /> })
    return <div className="material-grid">
      <div>
        <PickCards label="한 칸 크기" value={custom ? '직접' : form.size} onPick={(value) => { setTyping(''); onChange({ ...form, size: value }) }}
          cards={[sizeCard('', `게임 기본 ${defaultSize(profile)}px`, defaultSize(profile)), ...presetSizes.map((n) => sizeCard(String(n), `${n}px`, n))]}
          now={typedWhy ?? `지금: 한 칸 ${size}×${size}px${form.size === '' ? '(게임 기본)' : ''}. 그림은 기준 캐릭터 키 ${height}px와 견준 것입니다.`}
          extra={<label className={custom ? 'mat-card mat-card-on' : 'mat-card'}>
            <span className="mat-card-picture" aria-hidden="true"><MaterialSizePreview size={custom ? size : 64} characterHeight={height} /></span>
            <span className="mat-card-name">직접 <input className="input input-sm mat-card-input" inputMode="numeric" aria-label="한 칸 크기 직접 (px)"
              aria-invalid={typedWhy !== null} value={typing} onChange={(e) => {
                const text = e.target.value.replace(/[^0-9]/g, '').slice(0, 2)
                setTyping(text)
                const n = Number(text)
                if (n >= 8 && n <= 64) onChange({ ...form, size: String(n) })
              }} />px</span>
          </label>} />
      </div>
      <div className="material-pair">
      <PickCards label="시점" value={form.view} onPick={(value) => onChange({ ...form, view: value })}
        cards={[{ value: '' as TileForm['view'], text: `${VIEWS[gameView]} · 게임 시점`, picture: <MaterialViewPreview view={gameView} /> },
          ...(Object.keys(VIEWS) as TileView[]).filter((id) => id !== gameView).map((id) => ({ value: id as TileForm['view'], text: VIEWS[id], picture: <MaterialViewPreview view={id} /> }))]}
        now={`지금: ${VIEWS[view]}${form.view === '' ? '(게임 시점)' : ''}. ${VIEW_NOW[view]}${view !== gameView ? ' 게임 시점과 다릅니다.' : ''}`} />
      <PickCards label="반복 방향" value={form.repeat} onPick={(value) => onChange({ ...form, repeat: value })}
        cards={(Object.keys(REPEAT_LABELS) as TileForm['repeat'][]).map((id) => ({ value: id, text: REPEAT_LABELS[id], picture: <MaterialRepeatPreview repeat={id} /> }))}
        now={`지금: ${REPEAT_LABELS[form.repeat]}. ${REPEAT_NOW[form.repeat]}`} />
      </div>
      <div>
        <PickCards label="변형 수" value={form.variants} onPick={(value) => onChange({ ...form, variants: value })}
          cards={[1, 2, 3, 4].map((count) => ({ value: count, text: `${count}가지`, picture: <MaterialVariantsPreview count={count} /> }))}
          now={`지금: ${form.variants}가지. ${VARIANTS_NOW[form.variants]}`} />
      </div>
    </div>
  }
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
