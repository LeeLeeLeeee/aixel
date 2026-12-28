import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BACK_FORM_KEY, batchEntries, createWithDesign, FRESH_BATCH, keepBatch, keepForm, keepPick, keptForm, pickKey, plannedDrafts, resentChange, routeTableChange, runBatch, styleKey, styleRef, withoutPlan, type BatchDrafts, type BatchOutcome, type BatchRow, type DesignStart, type EffectMode, type MadeNotice, type PickDrafts, type TableChange } from './libraryModel'
import { BatchRows } from './BatchRows'
import type { OpenTarget } from './Library'
import { ASSET_BODY_EXAMPLES, bodyPlan, type BodyExample, type StartBody } from '../../shared/bodyPlan'
import { gameSizeProblem, type BodyGameSize } from '../../shared/bodySize'
import type { BodyPlanList } from '../../shared/mannequinLibrary'
import { PICTURE_SET_LABEL, type AssetOutputChoice } from '../../shared/assetInputs'
import type { AssetRow } from '../../shared/api'
import type { NewAssetRequest, PlannedAs } from '../../shared/openRequest'
import { BACKGROUND_FULL_HD, BACKGROUND_PAINT_STAGE, paintKindProblem, pixelScreen, paintSettingsProblem, type PaintSize } from '../../shared/paint'
import { gameLabel, NO_PROFILE_DEFAULTS, type InputVersionRef, type StageDefaults } from '../../shared/stages'
import { UI_METHOD, DEFAULT_UI_PARTS, UI_STAGE, type UiPart } from '../../shared/ui'
import { KIND_CARDS, kindSettingsProblem, PROP_FINISH_STAGE, PROP_LAYERS_STAGE, type KindId, type M6aKind } from '../../shared/kinds'
import { roomCompatibilityWarning } from '../../shared/profileCompatibility'
import type { EffectTemplate } from '../../shared/effectLayerTemplates'
import { EFFECT_LAYERED_START, effectLayeredRequestFor, EffectTemplatePanel, EffectTemplateStrip, useEffectTemplates, type EffectLayeredChoice } from './EffectLayeredFields'
import { boardForHeight, type CharacterSize, type LibraryDesign, type RigBody } from '../../shared/stageSetup'
import { wordRo } from '../../shared/korean'
import { exitSetClash, type ExitSetRow } from '../../shared/exitSets'
import { boxWallWords, isBoxWall, isTileKind, joinedTilesetWords, MATERIAL_FINISH_STAGE, TILESET_WORDS_LIMIT, tilesetJoinsMaterials, tilesetJoinsShape, tilesetDrawsPack, tileUsesLight, type CoverPlan, type TileKindSettings } from '../../shared/tileKinds'
import { offForNewAsset, offSummary } from '../../shared/checkSettings'
import { RunChoiceFields, RunPopover, saveTool, useRunChoice } from '../common/RunChoice'
import { RUN_TOOL_LABELS } from '../../shared/runs'
import { EMPTY_KIND_FORM, kindSettings, type KindForm } from './KindFields'
import { layeredRequestFor, ONE_PICTURE, PropTemplatePanel, PropTemplateStrip, usePropTemplates, type PropLayeredChoice } from './PropLayeredFields'
import type { PropTemplate } from '../../shared/propTemplates'
import { EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE } from '../../shared/effects/editor'
import type { StartShape } from '../../shared/startShapes'
import { EffectThumb } from '../effects/EffectThumb'
import { valueStageEffect } from '../effects/valueStageEffect'
import { EffectPicture } from '../effects/EffectPicture'
import { openPathEditor } from '../effects/pathNav'
import { useEffectSetNav } from '../effects/effectSetNav'
import { SET_TEMPLATE_LABELS, type SetTemplateId } from '../../shared/effectSets'
import { startRequestedValueCandidates } from '../effects/startRequestedValueCandidates'
import { DesignInput, DesignPicture, NewStyleField, pictureFromBlob, PicturePickFields, uniquePrefix, useDesignPicture, type DesignSelection, type StartingPicture } from './InputFields'
import { assetViewpoint } from '../../shared/mannequin'
import type { CharacterComposition } from '../../shared/initialPose'
import type { CharacterGoal } from '../../shared/characterTasks'
import { buildTile, doorWallChoices, doorWallFits, EMPTY_TILE, tilesetMaterials, wallGameView, wallView, type TilesetRemake } from './TileFields'
import { designCountText, goalWords, nameFromRequest } from '../stage/words'
import { useFocusCount, useProfileRefresh } from '../useFocus'
import { HELD_SIZE_HINT, itemScene } from '../../shared/gameScene'
import type { SceneView } from '../../shared/scene'
import type { PaletteListReply } from '../../shared/palettes'
import { lastPaletteKey, paletteOptions, pickedPalette, profilePaletteProblem, propPaletteKey, type PaletteOption } from './paletteField'
import type { LibraryStyle, StyleImageRef, StyleListItem, StyleRef } from '../../shared/styles'
import { sameEdit } from './styleLibraryModel'
import { pixelSizeProblem, type CharacterSizeFields } from '../../shared/pixelSize'
import { openTilesetStart } from '../workspace/tileTabs'
import { hasTestMap } from '../../shared/tileTestMap'
import { AI_TILE_MATERIAL_NOTE, COVER_MATERIAL_NOTE, coverFirst, coverMaterialName as coverMaterialNameOf, coverMaterialSettings, JOIN_MATERIAL_NOTE, missingJoinMaterial } from './coverFirst'
import { characterFacts, EMPTY_CHARACTER, NO_POSE, type CharacterForm } from './direct/characterForm'
import { CharacterStage } from './direct/CharacterStage'
import { KindIcon } from './direct/icons'
import { EffectSetStage, EffectStage, ValueEffectStage } from './direct/EffectStage'
import { ItemStage } from './direct/ItemStage'
import { SceneLight, SceneMenu, useGameScene } from './GameScene'
import { PropStage } from './direct/PropStage'
import { MaterialStage } from './direct/MaterialStage'
import { TilesetStage } from './direct/TilesetStage'
import { UiStage } from './direct/UiStage'
import { WallStage } from './direct/WallStage'
import { DoorStage } from './direct/DoorStage'
import { EMPTY_SCENE, sceneImport, SceneStage, type SceneForm } from './direct/SceneStage'
import { useHistory } from './direct/history'
import './w79NewAsset.css'

export interface PortraitFields {
  name: string
  preview: string | null
  gameId?: string
  ref: InputVersionRef
}

export interface SketchCharacterFields {
  bodyPlan: { id: string; version: number }
  name: string
  request: string
}

// ── 새 에셋 만들기 ─────────────────────────────────────────

const DESIGN_COUNT_KEY = 'aixel.newAsset.designCount'
export const LAST_PROFILE_KEY = 'aixel.newAsset.gameId'
const METHODS = ['픽셀', PICTURE_SET_LABEL, '2D 그림', '3D'] as const
/** 4-2: what each method makes, shown under the picks for the picked one. */
const METHOD_HINTS: Record<(typeof METHODS)[number], string> = {
  픽셀: 'AI 시안 · 팔레트',
  [PICTURE_SET_LABEL]: '가진 PNG를 AI 없이 들여옵니다. 다른 에셋의 시작할 그림으로 씁니다.',
  '2D 그림': '자유 색',
  '3D': '3D 렌더 → 픽셀 에셋 → 게임에 보내기'
}
/** 4-2: the effect ways, each with what it makes. */
const EFFECT_MODES: readonly (readonly [EffectMode, string, string])[] = [
  ['values', '값으로 만들기', '값 편집'],
  ['frames', '그림으로 만들기', 'AI 시안 · 컷 그림'],
  ['layers', '레이어로 만들기', '레이어별 움직임'],
  ['set', '스킬 그림 묶음', '시전 · 날아감 · 맞음 · 사라짐']
]
/**
 * M11b 몸 구조 (design v4 6-4): no part rig, a body plan (사람형 and 네발 as the 두발 and 네발 rigs, the other plans and
 * the library's confirmed ones as a `custom` rig with `meta.bodyPlan`), or 직접 구성 without a 모형.
 */
interface BodyChoice {
  value: string
  label: string
  name?: string
  hint: string
  partRig?: RigBody
  example?: BodyExample
  bodyPlan?: { id: string; version: number }
}

function confirmedBodyHint(id: string, version: number): string {
  const plan = bodyPlan(id, version)
  if (!plan) return '모형 있음'
  const labels = [...new Set(plan.parts.map(({ label }) => label.replace(/^(왼|오른)\s*/, '').replace(/\s+\d+$/, '')))]
  const features = labels.filter((label) => /날개|지느러미|바퀴|꼬리|위팔|아래팔/.test(label))
  const parts = (features.length ? features : labels).slice(0, 3)
  return parts.length ? `${parts.join(' · ')}` : '모형 있음'
}

/**
 * `startPlan` (W91 ④): the plan version a picked 시안's character uses, offered as it is when the list has only a newer
 * version of it, as a sketched body (`initialBody`) is.
 */
export function bodyChoices(bodies: BodyPlanList | null, initialBody?: SketchCharacterFields, startPlan?: { id: string; version: number } | null): BodyChoice[] {
  // 리뷰 2, 7: the newest confirmed version that reads, by its own name (not the draft's).
  const plans = (bodies?.items ?? []).flatMap((item) => (item.version !== null && item.confirmed && item.id !== 'humanoid' && item.id !== 'quadruped'
    ? [{ ...item, version: item.version, label: item.confirmed.label }] : []))
  const listed = new Set(plans.map(({ id, version }) => `plan:${id}@${version}`))
  const pins = [
    ...(initialBody ? [{ plan: initialBody.bodyPlan, owner: initialBody.name }] : []),
    ...(startPlan ? [{ plan: startPlan, owner: null }] : [])
  ]
  const pinned = pins.flatMap(({ plan, owner }): BodyChoice[] => {
    const value = `plan:${plan.id}@${plan.version}`
    if (listed.has(value)) return []
    listed.add(value)
    const name = bodyPlan(plan.id, plan.version)?.label ?? plans.find(({ id }) => id === plan.id)?.label
    return [{
      value, name, label: `${owner ?? name ?? plan.id} ${plan.version}판 (라이브러리)`,
      hint: confirmedBodyHint(plan.id, plan.version), partRig: 'custom', bodyPlan: plan
    }]
  })
  return [
    { value: '', label: '몸 틀 없음 (나중에 더할 수 있음)', hint: '나중에 몸 틀 추가 가능' },
    { value: 'biped', name: '사람형', label: '사람형 (두발)', hint: '두 다리', partRig: 'biped' },
    { value: 'quadruped', name: '네발짐승', label: '네발짐승 (네발)', hint: '네 다리', partRig: 'quadruped' },
    ...plans.map((item): BodyChoice => ({
      value: `plan:${item.id}@${item.version}`, name: item.label, label: item.builtIn ? item.label : `${item.label} ${item.version}판 (라이브러리)`,
      hint: confirmedBodyHint(item.id, item.version),
      partRig: 'custom', bodyPlan: { id: item.id, version: item.version }
    })),
    ...ASSET_BODY_EXAMPLES.map((example): BodyChoice => ({
      value: `example:${example.id}`, name: example.label, label: `${example.label} (예시)`, hint: example.features,
      partRig: 'custom', example
    })),
    ...pinned,
    { value: 'custom', label: '직접 구성 (모형 없음)', hint: '모형 없음', partRig: 'custom' }
  ]
}

/** W75 size: the game size of a chosen plan (an example's as written, a library plan's as read), or null (사람형, 네발). */
export function choiceGameSize(choice: Pick<BodyChoice, 'example' | 'bodyPlan'>): { label: string; size: BodyGameSize } | null {
  if (choice.example) {
    const size = (choice.example.plan as { gameSize?: BodyGameSize }).gameSize
    return size ? { label: choice.example.label, size } : null
  }
  const plan = choice.bodyPlan ? bodyPlan(choice.bodyPlan.id, choice.bodyPlan.version) : null
  return plan?.gameSize ? { label: plan.label, size: plan.gameSize } : null
}

/** W75 size: the typed person-height multiple: null when left empty (the plan's own), a number, or why it cannot be. */
export function typedTimes(text: string, measure: BodyGameSize['measure']): number | null | { why: string } {
  if (!text.trim()) return null
  const times = Number(text)
  const why = gameSizeProblem({ measure, times })
  return why ? { why: `${why}.` } : times
}

function numberedName(baseName: string, used: ReadonlySet<string>, first = 1): string {
  for (let i = first; ; i++) {
    const suffix = ` ${i}`
    const name = [...baseName].slice(0, 40 - suffix.length).join('').trimEnd() + suffix
    if (!used.has(name)) return name
  }
}

/** W91 ④: the 몸 틀 choice for the body a picked 시안's character has (a plan not offered here falls back to 몸 틀 없음). */
export function startBodyValue(start: StartBody): string {
  if (start.bodyPlan) return `plan:${start.bodyPlan.id}@${start.bodyPlan.version}`
  return start.partRig ?? ''
}

/** M47: the plan a choice draws as its small picture (none for 몸 틀 없음 and 직접 구성). */
function choicePlan(choice: BodyChoice): { id: string; version: number | null } | null {
  if (choice.bodyPlan) return choice.bodyPlan
  if (choice.example) return { id: `example:${choice.example.id}`, version: null }
  if (choice.value === 'biped') return { id: 'humanoid', version: null }
  if (choice.value === 'quadruped') return { id: 'quadruped', version: null }
  return null
}

/** 몸 틀 띠에 먼저 보이는 틀. */
const PRIMARY_BODIES = ['biped', 'quadruped', 'fish', 'vehicle', 'crawler'] as const
const VIEW_WORDS: Record<SceneView, string> = { 'top-down': '탑다운', quarter: '쿼터뷰', side: '옆모습' }

/** W65: a character's profile line names its height; every other kind the cell size and the view it is drawn for. */
function profileText(p: StageDefaults, kind: KindId, profiles: StageDefaults[]): string {
  const palette = p.palette ? `팔레트 ${p.palette.length}색` : '팔레트 제안'
  const camera = p.camera ?? (p.view === 'side' ? 'side' : 'top-down')
  const tile = p.tileSize ? `한 칸 ${p.tileSize.width === p.tileSize.height ? p.tileSize.width : `${p.tileSize.width}×${p.tileSize.height}`}px · ` : ''
  const fit = kind === 'character' ? `캐릭터 키 ${p.characterHeight}px` : `${tile}${VIEW_WORDS[camera]}`
  const label = gameLabel(p)
  const same = profiles.filter((other) => gameLabel(other) === label)
  const version = (profile: StageDefaults) => profile.profileVersion ? `${profile.profileVersion}판` : ''
  const detail = (profile: StageDefaults) => [label, profile.folderName !== label && profile.folderName, version(profile)].filter(Boolean).join(' · ')
  let game = same.length > 1 ? detail(p) : [label, version(p)].filter(Boolean).join(' ')
  const twins = same.filter((other) => detail(other) === game)
  if (twins.length > 1 && p.gameId) game += ` · ${uniquePrefix(p.gameId, twins.map((other) => other.gameId ?? ''))}`
  return `${game} · ${palette} · ${fit}`
}

/** W65: the form the path editor's 「돌아가기」 comes back to (the editor replaces the library, so the form would reset). */
interface BackForm {
  kind: KindId; effectMode: EffectMode; effectStart: 'direct' | 'template'; request: string; name: string
  /** W66 (At1-2): the palette the person picked before 「선으로 모양 그리기」, given back on 「돌아가기」 (a default is worked out again). */
  palette?: { gameId: string; value: string }
  /** W66 리뷰 8: the start shape picked before 「시작 모양 관리」, given back unless it was removed there. */
  shape?: { id: string; name: string }
  composition?: CharacterComposition
  effectView?: KindForm['effectView']
  planned?: NewAssetRequest
}
function takeBackForm(): BackForm | null {
  const raw = sessionStorage.getItem(BACK_FORM_KEY)
  sessionStorage.removeItem(BACK_FORM_KEY)
  if (!raw) return null
  try {
    const form = JSON.parse(raw) as BackForm
    return KIND_CARDS.some((card) => card.id === form.kind) && EFFECT_MODES.some(([id]) => id === form.effectMode) ? form : null
  } catch {
    return null
  }
}

type SizeForm = CharacterSizeFields

/**
 * W66 (U4): the size typed for this character, null when 「이 캐릭터만 키 따로 정하기」 is off, 'missing' when it is on with no
 * height. The board (캔버스) goes along only when typed; the form checks that both sides were entered together.
 */
function sizeFrom(size: SizeForm, own: boolean): CharacterSize | null | 'missing' {
  if (!own) return null
  if (size.characterHeight === '') return 'missing'
  return {
    characterHeight: Number(size.characterHeight),
    ...(size.width === '' ? {} : { width: Number(size.width) }),
    ...(size.height === '' ? {} : { height: Number(size.height) })
  }
}

/**
 * W66g: what the list asks the screen to show when it opens it: the 스킬 그림 묶음 tab's 「새 묶음 만들기」, or 「남은 줄 고치기」
 * (리뷰 2) with the kind, effect way and 그림 방식 the lines were made as and their table. `n` counts up per ask.
 */
/** W96: the set names the library's door sets and door frame props have (from `listAssetOutputs`). */
const outputExitSets = (outputs: readonly AssetOutputChoice[]): ExitSetRow[] => outputs.flatMap(({ assetId, name, kind, exitSet }) =>
  exitSet && (kind === 'door' || kind === 'prop') ? [{ assetId, name, kind, exitSet }] : [])

export interface AskPick { n: number; kind: KindId; effectMode: EffectMode; method?: string; batch?: boolean; doorWall?: string; tileset?: TilesetRemake; /** W208: a game plan's request to fill in. */ planned?: NewAssetRequest }

/** W66g 리뷰 1: what stays off while assets are being made, and why. */

/** A saved form to come back to (「시작 모양 관리」, 「선으로 모양 그리기」): the library opens on this screen to take it. */
export const hasBackForm = (): boolean => sessionStorage.getItem(BACK_FORM_KEY) !== null

/**
 * W66 (U6b): 「새 에셋 만들기」 as a screen of its own, apart from the list: the old side form's fields, laid out in sections
 * (종류 → 그림 방식 → 공통 설정 → 만들 것 → 종류별 설정) with 「그만두기」 and the make button in a bar that stays put.
 * The library keeps it mounted while the list shows (`hidden`), so what was picked stays as the side form's did.
 */
export function NewAssetScreen({ hidden, libraryName, onCancel, onBusy, root, bodies, characters, names, onMade, onMadeMany, onRedoMaterial, initialDesign, initialBody, initialPortrait, onNewBodySketch, ask, paletteRev, styleRev, savedStyle, onNewStyle }: {
  hidden: boolean
  /** The library's name, for 「… 라이브러리에 만듭니다」. */
  libraryName: string
  /** 「그만두기」: back to the list; what was typed stays for the next time. */
  onCancel: () => void
  /** W66g 리뷰 1: true while assets are being made, so the list's way back (위 「라이브러리」) stays off too. */
  onBusy: (busy: boolean) => void
  root: string; bodies: BodyPlanList | null; characters: AssetRow[]; onMade: (t: OpenTarget) => void
  /**
   * W66 (U6a, U6b): 「여러 개 한꺼번에」 ran: every line's outcome, and a way to ask again for the design of a line whose asset
   * was made but whose design request did not go (the list's 「시안 다시 보내기」).
   */
  onMadeMany: (notice: MadeNotice, resend: (assetId: string) => Promise<DesignStart>) => void
  onRedoMaterial: (assetId: string, reason: string) => void
  /** W65: the library's asset names, to say when the new name is already taken. */
  names: string[]
  initialPortrait?: PortraitFields
  initialDesign?: DesignSelection; initialBody?: SketchCharacterFields; onNewBodySketch: () => void
  /** W65, W66g: the kind (and table) the list asks for: 「새 묶음 만들기」 or 「남은 줄 고치기」. */
  ask: AskPick | null
  /** W66 리뷰 1: changes when a palette was imported or removed in the 팔레트 tab. */
  paletteRev: number
  styleRev?: number
  savedStyle?: LibraryStyle | null
  onNewStyle?: () => void
}): React.JSX.Element {
  const [back] = useState(() => initialPortrait || initialBody || initialDesign ? null : takeBackForm())
  const [kind, setKind] = useState<KindId>(back?.kind ?? 'character')
  const [effectMode, setEffectMode] = useState<EffectMode>(back?.effectMode ?? 'frames')
  const [effectStart, setEffectStart] = useState<'direct' | 'template'>(back?.effectStart ?? 'direct')
  const [shapeId, setShapeId] = useState<string | null>(back?.shape?.id ?? null)
  const backShape = useRef(back?.shape ?? null)
  const [shapeGone, setShapeGone] = useState<string | null>(null)
  const [shapes, setShapes] = useState<StartShape[]>([])
  const [shapeError, setShapeError] = useState<string | null>(null)
  const valueEffect = kind === 'effect' && effectMode === 'values'
  const effectSet = kind === 'effect' && effectMode === 'set'
  // M38: 「레이어로 만들기」 starts at 레이어 편집 with a template; no design run, no method pick.
  const layersEffect = kind === 'effect' && effectMode === 'layers'
  /** W209: a UI set starts from the basic pictures, with no design run and no method pick. */
  const uiSet = kind === 'ui'
  const [uiParts, setUiParts] = useState<UiPart[]>([...DEFAULT_UI_PARTS])
  const specialEffect = valueEffect || effectSet || layersEffect || uiSet
  const [effectChoice, setEffectChoice] = useState<EffectLayeredChoice>(EFFECT_LAYERED_START)
  const [effectTemplate, setEffectTemplate] = useState<EffectTemplate | null>(null)
  const background = kind === 'background'
  const [pickedMethod, setMethod] = useState<(typeof METHODS)[number]>('픽셀')
  const method = background ? '2D 그림' : pickedMethod
  const [useReferenceSize, setUseReferenceSize] = useState(false)
  /** W175: a background in pixels (null: as the game's screen says), and one that goes on beside the screen. */
  const [pickedDots, setPickedDots] = useState<boolean | null>(null)
  const [wideBackground, setWideBackground] = useState(false)
  const [reference, setReference] = useState<{ preview: string; size: PaintSize } | null>(null)
  const [glb, setGlb] = useState<string | null>(null)
  const [sceneForm, setSceneForm] = useState<SceneForm>(EMPTY_SCENE)
  const [file, setFile] = useState<string | null>(null)
  const [tileForm, setTileForm] = useState(EMPTY_TILE)
  const [outputs, setOutputs] = useState<AssetOutputChoice[]>([])
  const [libraryDesigns, setLibraryDesigns] = useState<LibraryDesign[]>([])
  const [selectedDesign, setDesign] = useState<DesignSelection | null>(initialDesign ?? null)
  const [pastedPicture, setPastedPicture] = useState<StartingPicture | null>(null)
  const [kindForm, setKindForm] = useState<KindForm>(() => ({ ...EMPTY_KIND_FORM, effectView: back?.effectView ?? '' }))
  // M37b: 소품의 「한 장 그림 / 레이어로 만들기」와 고른 템플릿.
  const [propChoice, setPropChoice] = useState<PropLayeredChoice>(ONE_PICTURE)
  const [propTemplate, setPropTemplate] = useState<PropTemplate | null>(null)
  /** W66 (At1-1): the request the picked template filled in, and the template left with that request changed. */
  const [templateText, setTemplateText] = useState<{ name: string; request: string } | null>(null)
  const [templateLeft, setTemplateLeft] = useState<string | null>(null)
  // W66 리뷰 7: what was typed for each kind outlives the form (opening a made asset replaces it); see `keepForm`.
  const [kept] = useState(() => keptForm(root))
  const keptHere = kept.drafts[pickKey({ kind: back?.kind ?? 'character', effectMode: back?.effectMode ?? 'frames' })]
  const faceName = initialPortrait && `${[...initialPortrait.name].slice(0, 35).join('')}의 얼굴`
  const start = initialPortrait && faceName ? {
    request: `참고 그림 속 ${initialPortrait.name}의 얼굴을 그려 주세요. 머리 모양과 색을 살리고 표정은 자연스럽게 해 주세요.`,
    name: names.includes(faceName) ? numberedName(faceName, new Set(names), 2) : faceName
  } : back ?? initialBody
  const [request, setRequest] = useState(start?.request ?? keptHere?.request ?? '')
  const [name, setName] = useState(start?.name ?? keptHere?.name ?? '')
  const [planned, setPlanned] = useState(start ? back?.planned : keptHere?.planned)
  const plannedAs = planned?.plan
  const [profiles, setProfiles] = useState<StageDefaults[]>([])
  const [gameId, setGameId] = useState<string>(initialPortrait?.gameId ?? '')
  const [bodyValue, setBodyValue] = useState(initialBody ? `plan:${initialBody.bodyPlan.id}@${initialBody.bodyPlan.version}` : 'biped')
  const [character, setCharacter] = useState<CharacterForm>(() => ({
    ...EMPTY_CHARACTER, composition: initialPortrait ? { range: 'face', face: 'visible', view: 'front' } : back?.composition ?? EMPTY_CHARACTER.composition
  }))
  const { composition, mannequinReference, ownHeight, size, timesTyped } = character
  const [goal, setGoal] = useState<CharacterGoal>('move')
  const [designCount, setDesignCount] = useState(() => {
    const count = Number(localStorage.getItem(DESIGN_COUNT_KEY))
    return Number.isInteger(count) && count >= 1 && count <= 9 ? count : 3
  })
  // W91 ④: the plan version a picked 시안's character uses, offered in 몸 틀 (see `bodyChoices`).
  const [startPlan, setStartPlan] = useState<{ id: string; version: number } | null>(null)
  /** W91 리뷰 2-4: when the person last changed 몸 틀, 모형 or 방향 세트 by hand, and the picked 시안 already applied. */
  const bodyEditAt = useRef(0)
  const appliedStart = useRef<StartingPicture['from'] | null>(null)
  const editBody = (): void => { bodyEditAt.current = Date.now() }
  const pixel = !specialEffect && method === '픽셀'
  const painting = !specialEffect && method === '2D 그림'
  const styleEnabled = !background && (pixel || painting)
  const pasted = pixel || background ? pastedPicture : null
  const referenceSize = pasted && reference?.preview === pasted.preview ? reference.size : null
  const canUseReferenceSize = !!referenceSize && referenceSize.width <= 4096 && referenceSize.height <= 4096
  const acceptsPropPicture = kind === 'prop' && method === '픽셀'
  const design = background ? null : selectedDesign?.propPicture && !acceptsPropPicture ? null : selectedDesign
  const hasStartingPicture = !!(design || pasted)
  const designOutputs = acceptsPropPicture ? outputs : outputs.filter((row) => row.kind !== 'prop' || row.version?.stageId !== PROP_FINISH_STAGE)
  const pick = useRunChoice(painting || isTileKind(kind) ? 'none' : 'pair')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [setupRetry, setSetupRetry] = useState(0)
  const [profileError, setProfileError] = useState<string | null>(null)
  const retrySetup = (): void => {
    setPaletteRead(null)
    setSetupRetry((n) => n + 1)
  }
  const [paletteRead, setPaletteRead] = useState<{ focus: number; reply: PaletteListReply } | null>(null)
  // The palette picked for this profile; another profile starts again from its own default.
  const [paletteChoice, setPaletteChoice] = useState<{ gameId: string; value: string; prop?: PaletteOption } | null>(back?.palette ?? null)
  const [styleChoice, setStyleChoice] = useState<{ gameId: string; style: LibraryStyle | null } | null>(null)
  const [styleList, setStyleList] = useState<{ styles: StyleListItem[]; warning: string } | null>(null)
  const [gameStyle, setGameStyle] = useState<{ gameId: string; ref: StyleRef | null; style: LibraryStyle | null; error: string | null } | null>(null)
  const [styleRetry, setStyleRetry] = useState(0)
  // W66 (At1-6): what was typed for the other kinds, given back on returning to one.
  const [drafts, setDrafts] = useState<PickDrafts>(kept.drafts)
  // W66 (U6a): 「여러 개 한꺼번에」 lines and what each did, kept per kind like the text (리뷰 6).
  const [batch, setBatch] = useState(false)
  const [batches, setBatches] = useState<BatchDrafts>(kept.batches)
  const keptBatch = kept.batches[pickKey({ kind: back?.kind ?? 'character', effectMode: back?.effectMode ?? 'frames' })]
  const [batchRows, setBatchRows] = useState<readonly BatchRow[]>(keptBatch?.rows ?? FRESH_BATCH)
  const [outcomes, setOutcomes] = useState<readonly BatchOutcome[]>(keptBatch?.outcomes ?? [])
  const effectNav = useEffectSetNav()
  // W66g 리뷰 7: the 스킬 그림 묶음 template; 「묶음 만들기」 is the bar's button.
  const [setTemplate, setSetTemplate] = useState<SetTemplateId>('fireball')
  // W66g 리뷰 5: a run that ends after this screen went (another library opened) writes nothing and opens nothing.
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  const pictureRead = useRef(0)
  const cancelPictureRead = (): void => { pictureRead.current += 1 }
  const beginPictureRead = (): (() => boolean) => {
    const read = ++pictureRead.current
    return () => live.current && pictureRead.current === read
  }
  useEffect(() => cancelPictureRead, [root, kind, method, effectMode, hidden])

  useEffect(() => {
    if (!valueEffect) return
    let active = true
    void window.aixelStartShapes.list(root).then((reply) => {
      if (!active) return
      if (reply.ok) {
        setShapes(reply.value)
        // W66 리뷰 8: a shape picked before 「시작 모양 관리」 and removed there is not swapped for another; the form says so.
        const wanted = backShape.current
        backShape.current = null
        if (wanted && !reply.value.some((shape) => shape.id === wanted.id)) {
          setShapeId(null)
          setShapeGone(wanted.name)
        } else setShapeId((id) => reply.value.some((shape) => shape.id === id) ? id : reply.value[0]?.id ?? null)
        setShapeError(null)
      } else setShapeError(reply.error)
    })
    return () => { active = false }
  }, [root, valueEffect])

  // Read again after a refused request: the game may have written a newer profile meanwhile.
  const loadProfiles = useCallback(async (active: () => boolean = () => true): Promise<void> => {
    const r = await window.aixelStageSetup.listProfiles(root)
    if (!active()) return
    setProfileError(r.ok ? null : r.error)
    if (!r.ok) return
    setProfiles(r.profiles)
    // 1-2: the profile picked last time, so an asset made without opening 「더 정하기」 goes to the same game.
    const last = localStorage.getItem(LAST_PROFILE_KEY)
    setGameId((id) => ask?.tileset && !ask.tileset.gameId ? '' : r.profiles.some((p) => p.gameId === id) ? id
      : last !== null && (last === '' || r.profiles.some((p) => p.gameId === last)) ? last : r.profiles[0]?.gameId ?? '')
  }, [root, ask?.n])
  // M52-7, W65, W66 (At1-6): switching kind or effect way keeps what was typed for the kind left and gives back what was
  // typed for the kind come back to; text never moves to another kind (`keepPick`).
  const switchTo = (to: { kind?: KindId; effectMode?: EffectMode }): void => {
    cancelPictureRead()
    const kept = keepPick({ kind, effectMode, name, request, planned }, to, drafts)
    const next = kept.pick
    setDrafts(kept.drafts)
    const table = keepBatch(batches, pickKey({ kind, effectMode }), pickKey(next), { rows: batchRows, outcomes })
    setBatches(table.batches)
    setBatchRows(table.now.rows)
    setOutcomes(table.now.outcomes)
    setKind(next.kind)
    setEffectMode(next.effectMode)
    setName(next.name)
    setRequest(next.request)
    setPlanned(next.planned)
    setError(null)
  }
  // W66 리뷰 7: the form as it is now, for when it is made again; an asset made from it clears only its own kind's text.
  const hereKey = pickKey({ kind, effectMode })
  useEffect(() => {
    if (initialPortrait && kind === 'character') return
    keepForm(root, { drafts: { ...drafts, [hereKey]: { name, request, planned } }, batches: { ...batches, [hereKey]: { rows: batchRows, outcomes } } })
  }, [root, drafts, batches, hereKey, name, request, planned, batchRows, outcomes])
  // W66g 리뷰 3, 6: a table change for the kind `key`; a kind not shown now gets it in its kept table.
  const shownKey = useRef(hereKey)
  shownKey.current = hereKey
  const writeTable = (key: string, change: TableChange): void => {
    const route = routeTableChange(shownKey.current, key, change)
    if (route.kept) setBatches(route.kept)
    if (route.shown?.rows) setBatchRows(route.shown.rows)
    if (route.shown?.outcomes) setOutcomes(route.shown.outcomes)
  }
  const madeOne = (target: OpenTarget): void => {
    if (!live.current) return
    history.forget()
    const left = plannedAs ? withoutPlan(drafts, plannedAs) : drafts
    setDrafts(left)
    setPlanned(undefined)
    if (initialPortrait && kind === 'character') return onMade(target)
    keepForm(root, { drafts: { ...left, [hereKey]: { name: '', request: '' } }, batches: { ...batches, [hereKey]: { rows: batchRows, outcomes } } })
    onMade(target)
  }
  const [sel, setSel] = useState<string | null>(initialBody ? 'body' : null)
  const history = useHistory({
    enabled: !hidden && !busy,
    now: {
      kind, effectMode, effectStart, shapeId, method, sceneForm, effectChoice, effectTemplate, tileForm, kindForm, propChoice, propTemplate,
      character, bodyValue, goal, designCount, gameId, paletteChoice, styleChoice, setTemplate, batch, selectedDesign, pastedPicture, useReferenceSize, uiParts
    },
    // 요청 글과 이름은 되돌리지 않습니다. 그 칸의 되돌리기가 따로 있습니다.
    restore: (then) => {
      cancelPictureRead()
      if (then.kind !== kind || then.effectMode !== effectMode) switchTo({ kind: then.kind, effectMode: then.effectMode })
      setEffectStart(then.effectStart)
      setShapeId(then.shapeId)
      setMethod(then.method)
      setSceneForm(then.sceneForm)
      setEffectChoice(then.effectChoice)
      setEffectTemplate(then.effectTemplate)
      setTileForm(then.tileForm)
      setKindForm(then.kindForm)
      setPropChoice(then.propChoice)
      setPropTemplate(then.propTemplate)
      // 템플릿이 채운 요청 글은 템플릿과 함께 돌아갑니다. 사람이 고친 글은 그대로 둡니다.
      if (then.propTemplate?.id !== propTemplate?.id && (request === '' || request === templateText?.request)) {
        const text = then.propTemplate && { name: then.propTemplate.name, request: then.propTemplate.baseRequest }
        setRequest(text?.request ?? '')
        setTemplateText(text)
      }
      if (then.effectTemplate?.id !== effectTemplate?.id && request === (effectTemplate?.request ?? '')) setRequest(then.effectTemplate?.request ?? '')
      setCharacter(then.character)
      setBodyValue(then.bodyValue)
      setGoal(then.goal)
      setDesignCount(then.designCount)
      setGameId(then.gameId)
      localStorage.setItem(LAST_PROFILE_KEY, then.gameId)
      setPaletteChoice(then.paletteChoice)
      setStyleChoice(then.styleChoice)
      setSetTemplate(then.setTemplate)
      setBatch(then.batch)
      setDesign(then.selectedDesign)
      setPastedPicture(then.pastedPicture)
      setUseReferenceSize(then.useReferenceSize)
      setUiParts(then.uiParts)
    }
  })
  /** 사람이 바꾸는 값은 모두 이것을 거쳐 되돌릴 수 있습니다. */
  const edit = <A extends unknown[]>(change: (...args: A) => void) => (...args: A): void => {
    history.remember()
    change(...args)
  }
  const pickKind = (id: KindId): void => {
    setSel(null)
    switchTo({ kind: id })
  }
  const saveBackForm = (): void => {
    const shape = shapes.find((s) => s.id === shapeId)
    sessionStorage.setItem(BACK_FORM_KEY, JSON.stringify({
      kind, effectMode, effectStart, request, name, planned, composition, effectView: kindForm.effectView,
      ...(paletteChoice?.gameId === gameId ? { palette: { gameId, value: paletteChoice.value } } : {}),
      ...(effectStart === 'template' && shape ? { shape: { id: shape.id, name: shape.name } } : {})
    } satisfies BackForm))
  }
  const pickEffectMode = (id: EffectMode): void => {
    setSel(null)
    switchTo({ effectMode: id })
  }
  const fillPlanned = (request: NewAssetRequest): void => {
    history.remember()
    switchTo({ kind: request.kind, effectMode: 'frames' })
    setDrafts((kept) => plannedDrafts(kept, request))
    setName(request.name)
    setRequest(request.request)
    setPlanned(request)
    setBatch(false)
    setSel(null)
    // What was picked for another asset does not go into this one.
    setDesign(null)
    setPastedPicture(null)
    if (method === PICTURE_SET_LABEL || method === '3D') setMethod('픽셀')
    if (request.gameId) chooseGame(request.gameId)
    if (!request.room) return
    const { cols, rows, heightAllowance, view, tileSize } = request.room.form
    setPropChoice(ONE_PICTURE)
    setKindForm({ ...EMPTY_KIND_FORM, cols: String(cols), rows: String(rows), heightAllowance: String(heightAllowance), view, tileSize: String(tileSize) })
  }
  useEffect(() => {
    if (!ask) return
    if (ask.planned) {
      // The ask stays with the library screen: another library's form does not take it.
      if (ask.planned.library === root) fillPlanned(ask.planned)
      return
    }
    switchTo({ kind: ask.kind, effectMode: ask.effectMode })
    const askedMethod = METHODS.find((m) => m === (ask.method === '가져온 그림 세트' ? PICTURE_SET_LABEL : ask.method))
    if (askedMethod) setMethod(askedMethod)
    if (ask.batch !== undefined) setBatch(ask.batch)
    askedWall.current = ask.doorWall ?? null
    if (ask.tileset) {
      setName(Array.from(ask.tileset.name).slice(0, 36).join('') + ' 새 판')
      setGameId(ask.tileset.gameId ?? '')
      askedTileset.current = ask.tileset
    }
  }, [ask?.n])
  // W96: the wall set a 문틀 벌 was asked for, picked once the outputs list has it.
  const askedTileset = useRef<TilesetRemake | null>(null)
  useEffect(() => {
    const remake = askedTileset.current
    if (!remake) return
    const { tileSize, view, layout, motion, quarterSides, upper, lower } = remake.settings
    const usable = tilesetMaterials(outputs, tileSize).usable
    const material = (side: 'upper' | 'lower', choice: typeof lower) => {
      if (choice.source !== 'asset') return { asset: null, words: choice.source === 'words' ? choice.description : '' }
      const input = remake.inputs.find(({ slot }) => slot === side)
      const row = usable.find(({ assetId }) => assetId === choice.assetId)
      const words = input?.source?.name ?? outputs.find(({ assetId }) => assetId === choice.assetId)?.name ?? ''
      return { asset: row ? { ...row, version: input?.used ?? row.version } : null, words }
    }
    const above = material('upper', upper), below = material('lower', lower)
    setTileForm((form) => ({
      ...form, size: String(tileSize), view, layout, motion: !!motion, quarterSides, lowerMode: lower.source === 'empty' ? 'empty' : 'material',
      upperAsset: above.asset, lowerAsset: below.asset, upper: above.words, lower: below.words
    }))
    if (outputs.length || (upper.source === 'words' && lower.source !== 'asset')) askedTileset.current = null
  }, [outputs, ask?.n])
  const askedWall = useRef<string | null>(null)
  /** 문틀 벌은 벽 세트의 시점으로 만듭니다. 게임 시점과 같으면 게임을 따릅니다. */
  const wallPick = ({ boxWall }: AssetOutputChoice): typeof tileForm.view => (!boxWall || boxWall.view === wallGameView(chosen) ? '' : boxWall.view)
  useEffect(() => {
    const wall = askedWall.current && outputs.find((row) => row.assetId === askedWall.current && row.boxWall && row.version)
    if (!wall) return
    askedWall.current = null
    setTileForm((form) => ({ ...form, doorWall: wall, view: wallPick(wall) }))
  }, [outputs, ask?.n])
  const chooseGame = (id: string): void => {
    localStorage.setItem(LAST_PROFILE_KEY, id)
    if (id !== gameId) {
      // W96: a 문틀 벌's wall set seen another way than the new game is let go (its list hides it there too).
      const next = profiles.find((profile) => profile.gameId === id) ?? null
      setTileForm((form) => ({ ...form, size: '', view: '', capHeight: '', ...(!doorWallFits(form.doorWall, next) && { doorWall: null }) }))
      setKindForm((form) => ({ ...form, tileSize: '', view: '', itemView: '', effectView: '' }))
      setCharacter((form) => ({ ...form, viewpoint: '' }))
    }
    setGameId(id)
  }

  const focus = useFocusCount()
  const profileRefresh = useProfileRefresh(root)
  // M19: the library's default check settings a new asset starts from (none: every check on, and no line).
  const [checkDefaults, setCheckDefaults] = useState<string[] | null>(null)
  useEffect(() => {
    let live = true
    void window.aixelStages.libraryCheckDefaults(root).then((r) => live && r.ok && setCheckDefaults(r.off))
    return () => {
      live = false
    }
  }, [root, focus])
  useEffect(() => {
    let active = true
    // The default depends on both lists. Wait for the current profile before enabling the request.
    void Promise.allSettled([window.aixelPalettes.list(root), loadProfiles(() => active)]).then(([palettes, profiles]) => {
      if (!active) return
      if (profiles.status === 'rejected') setProfileError(String(profiles.reason))
      setPaletteRead({
        focus,
        reply: palettes.status === 'fulfilled' ? palettes.value : { ok: false, error: '팔레트 목록을 읽지 못했습니다.' }
      })
    })
    void window.aixelStageSetup.listLibraryDesigns(root).then((result) => {
      if (active && result.ok) setLibraryDesigns(result.designs)
    })
    return () => { active = false }
  }, [loadProfiles, focus, profileRefresh, paletteRev, root, setupRetry])

  useEffect(() => {
    let active = true
    void window.aixelStageSetup.listAssetOutputs(root).then((result) => {
      if (active && result.ok) setOutputs(result.outputs)
    })
    return () => { active = false }
  }, [root, hidden, focus, profileRefresh, paletteRev, setupRetry])

  const chosen = profiles.find((p) => p.gameId === gameId) ?? null
  const sceneState = useGameScene(root, hidden ? null : chosen?.gameId ?? null, `${profileRefresh}:${setupRetry}:${chosen?.profileVersion}`)
  const previewScene = kind === 'item' ? itemScene(sceneState.scene, kindForm.held) : sceneState.scene
  const scene = sceneState.snapshot && previewScene.snapshot
  const gameScreen = pixelScreen(chosen?.screenHeight)
  const dots = background && (pickedDots ?? !!gameScreen)
  const screen = gameScreen ?? { width: 640, height: 360 }
  const wideScreen = { width: screen.width * 2, height: screen.height }
  const ownReference = useReferenceSize && canUseReferenceSize
  const backgroundSize = ownReference ? referenceSize : !dots ? BACKGROUND_FULL_HD : wideBackground ? wideScreen : screen
  const profileVersion = chosen?.profileVersion
  useEffect(() => {
    if (hidden || !styleEnabled) return
    let active = true
    void window.aixelStyles.list(root).then((reply) => {
      if (!active) return
      setStyleList(reply.ok
        ? { styles: reply.value.styles, warning: reply.value.unreadable.length ? '일부 화풍 읽기 실패' : '' }
        : { styles: [], warning: '화풍 목록 읽기 실패' })
    }, () => { if (active) setStyleList({ styles: [], warning: '화풍 목록 읽기 실패' }) })
    return () => { active = false }
  }, [root, hidden, styleEnabled, focus, styleRev, styleRetry])
  useEffect(() => {
    if (hidden || !styleEnabled || !gameId) return
    let active = true
    setGameStyle(null)
    void (async () => {
      let ref: StyleRef | null = null
      try {
        const answer = await window.aixelStyles.gameStyle(root, gameId)
        if (!answer.ok) throw new Error(answer.error)
        ref = answer.value
        const exact = ref ? await window.aixelStyles.read(root, ref.styleId, ref.version) : null
        if (active) setGameStyle({ gameId, ref, style: exact?.ok ? exact.value : null,
          error: exact && !exact.ok ? `게임 기본 ${ref?.version}판 · 찾을 수 없음` : null })
      } catch {
        if (active) setGameStyle({ gameId, ref, style: null, error: '게임 기본 화풍 읽기 실패' })
      }
    })()
    return () => { active = false }
  }, [root, hidden, styleEnabled, gameId, profileVersion, focus, profileRefresh, styleRev, styleRetry])
  useEffect(() => {
    if (savedStyle) setStyleChoice({ gameId, style: savedStyle })
  }, [savedStyle])
  const gameDefault = gameStyle?.gameId === gameId ? gameStyle : null
  const explicitStyle = styleChoice?.gameId === gameId ? styleChoice : null
  const commonStyle = explicitStyle ? explicitStyle.style : gameDefault?.style ?? null
  const commonStyleRef = explicitStyle ? explicitStyle.style : gameDefault?.ref ?? null
  const gameStyleVersion = gameDefault?.style
  const explicitStyleVersion = explicitStyle?.style
  const [pastStyleTests, setPastStyleTests] = useState<{ list: typeof styleList; images: Map<string, StyleImageRef> }>()
  useEffect(() => {
    if (hidden || !styleEnabled || !styleList) return
    const otherVersions = [gameStyleVersion, explicitStyleVersion]
    const styles = styleList.styles.filter((style) => style.latestTest && (
      style.latestTest.version !== style.version || otherVersions.some((other) =>
        other?.styleId === style.styleId && other.version !== style.latestTest?.version)
    ))
    if (!styles.length) return
    let active = true
    void Promise.all(styles.map(async (style) => {
      const { styleId } = style
      const first = style.version === 1 ? style : otherVersions.find((other) => other?.styleId === styleId && other.version === 1)
      const reply = await window.aixelStyles.tests(root, { styleId }).catch(() => null)
      if (!reply?.ok) return []
      return reply.value.flatMap(({ version, image, edit, createdAt }) => {
        const savedVersion = version ?? (first && createdAt <= first.updatedAt && sameEdit(edit, first) ? 1 : null)
        return savedVersion === null ? [] : [[styleKey({ styleId, version: savedVersion }), image] as const]
      })
    })).then((tests) => {
      if (active) setPastStyleTests({ list: styleList, images: new Map(tests.flat()) })
    })
    return () => { active = false }
  }, [root, hidden, styleEnabled, styleList, gameStyleVersion, explicitStyleVersion])
  const testImages = new Map(pastStyleTests?.list === styleList ? pastStyleTests?.images : undefined)
  for (const { styleId, latestTest } of styleList?.styles ?? []) {
    if (latestTest && latestTest.version !== null) testImages.set(styleKey({ styleId, version: latestTest.version }), latestTest.image)
  }
  const availableStyles: LibraryStyle[] = [...(styleList?.styles ?? [])]
  for (const style of [gameDefault?.style, explicitStyle?.style]) {
    if (style && !availableStyles.some((option) => styleKey(option) === styleKey(style))) availableStyles.unshift(style)
  }
  const selectedStyle = commonStyle && availableStyles.find((style) => styleKey(style) === styleKey(commonStyle)) || null
  const styleProblem = !explicitStyle && gameId ? gameDefault ? gameDefault.error : '게임 기본 화풍 읽는 중' : null
  const styleLabelFor = (row: BatchRow): string => {
    const ref = row.style === undefined ? commonStyleRef : row.style
    if (!ref) return (row.style === undefined && styleProblem) || '고르지 않음'
    const style = availableStyles.find((option) => styleKey(option) === styleKey(ref))
    return style ? `${style.name} ${style.version}판` : row.styleLabel ?? `${ref.version}판 · 찾을 수 없음`
  }
  const paletteList = paletteRead?.focus === focus ? paletteRead.reply : null
  const palettes = paletteList?.ok ? paletteList.value : []
  const inheritedPalette = design?.propPicture ? propPaletteKey(design.choice.version) : null
  const pickedValue = (paletteChoice?.gameId === gameId ? paletteChoice.value : null) ?? inheritedPalette
  const pickedId = pickedValue?.startsWith('lib:') ? pickedValue.slice('lib:'.length) : null
  // W66 리뷰 1: a palette removed in the 팔레트 tab after it was picked here is let go (「고르지 않음」), and the form says so.
  const pickedGone = paletteList?.ok && pickedId && !palettes.some((p) => p.paletteId === pickedId) && !paletteList.unreadable?.includes(pickedId) ? pickedId : null
  // W99 B01·B02: a game palette this library lacks, or has only at an older version, stops the form with its name and version.
  const gamePaletteProblem = paletteList?.ok ? profilePaletteProblem(chosen, palettes, paletteList.unreadable ?? []) : null
  let paletteWhy: string | null = null
  if (!paletteList) paletteWhy = '팔레트 읽는 중'
  else if (!paletteList.ok) paletteWhy = '팔레트 목록 읽기 실패'
  else if (gamePaletteProblem) {
    paletteWhy = gamePaletteProblem
  } else if (pickedId && paletteList.unreadable?.includes(pickedId)) {
    paletteWhy = '고른 팔레트 읽기 실패'
  }
  const propPalettes = acceptsPropPicture ? outputs.map(({ name, version, propPalette }) => ({ name, version, propPalette })) : []
  if (acceptsPropPicture && design?.propPalette && !outputs.some(({ version }) => version && propPaletteKey(version) === inheritedPalette)) {
    const { name, assetId, version } = design.choice
    propPalettes.push({ name: name ?? assetId, version, propPalette: design.propPalette })
  }
  const paletteChoices = paletteOptions(chosen, palettes, valueEffect || layersEffect, propPalettes)
  const savedPropPalette = acceptsPropPicture && paletteChoice?.gameId === gameId ? paletteChoice.prop : undefined
  if (savedPropPalette && !paletteChoices.some(({ value }) => value === savedPropPalette.value)) {
    paletteChoices.splice(paletteChoices.length - 1, 0, savedPropPalette)
  }
  // W66 (U16): with no palette linked to the game, the one last picked for it is picked again, else the library palette
  // most assets use. A value or layered effect keeps its layers' own colors unless a palette is picked.
  const palette = pickedPalette(paletteChoices, pickedGone ? 'none' : pickedValue, localStorage.getItem(lastPaletteKey(gameId)), !(valueEffect || layersEffect))
  const choosePalette = (value: string) => {
    const option = paletteChoices.find((row) => row.value === value)
    setPaletteChoice({ gameId, value, prop: option?.propRef ? option : undefined })
    if (!option?.propRef) localStorage.setItem(lastPaletteKey(gameId), value)
  }
  const choices = bodyChoices(bodies, initialBody, startPlan)
  const pickBody = (value: string): void => {
    editBody()
    const next = choices.find((c) => c.value === value) ?? choices[0]
    if (next.value === bodyValue) return
    setBodyValue(next.value)
    setCharacter((form) => ({ ...form, ...NO_POSE }))
  }
  // W91 ④: a 시안 picked from a character starts the form on that character's body kind, 모형 stage and direction set when
  // the form makes a character (리뷰 4: also once it is switched to one). 리뷰 2, 3: a 시안 whose character has no body or
  // direction set leaves those as they are, and a hand change made after the pick (while its preview was read) stays.
  const startFrom = pastedPicture?.from
  useEffect(() => {
    if (!startFrom?.body || kind !== 'character' || appliedStart.current === startFrom) return
    appliedStart.current = startFrom
    if (bodyEditAt.current > startFrom.pickedAt) return
    const start = startFrom.body
    if (start.partRig || start.bodyPlan) {
      setStartPlan(start.bodyPlan ?? null)
      setBodyValue(startBodyValue(start))
      setGoal(start.mannequin ? 'move' : 'stand')
      setCharacter((form) => ({ ...form, ...NO_POSE }))
    }
    const { directionSet } = start
    if (directionSet) setCharacter((form) => ({ ...form, directionSet }))
  }, [startFrom, kind])
  const body = choices.find((c) => c.value === bodyValue) ?? choices[0]
  const partRig = body.partRig ?? ''
  const pickGoal = (next: CharacterGoal): void => { editBody(); setGoal(next) }
  const changeCharacter = (next: CharacterForm): void => {
    if (next.directionSet !== character.directionSet) editBody()
    setCharacter(next)
  }
  const pixelCharacter = kind === 'character' && method === '픽셀'
  const characterContext = { body: { ...body, plan: choicePlan(body) }, goal, game: chosen, hasStartingPicture, framed: pixelCharacter }
  const { portrait, effectivePose, modelable, withModel, directions, camera } = characterFacts(character, characterContext)
  const portraitSource = pixelCharacter && portrait && !hasStartingPicture ? initialPortrait : undefined
  const characterStart = kind === 'character' && method === '픽셀' && design?.choice.pick?.design ? design.choice : null
  const chosenShape = effectStart === 'template' ? shapes.find((shape) => shape.id === shapeId) : null
  const count = designCount
  const bodyName = body.name ?? '캐릭터'
  const libraryDesignName = pasted?.from?.name.trim()
  const sourceName = characterStart && !request.trim() ? `${characterStart.name ?? '그림'} 픽셀` : null
  const defaultName = layersEffect ? (effectChoice.start === 'template' ? effectTemplate?.name : null) ?? '새 레이어 이펙트'
    : valueEffect ? nameFromRequest(request).slice(0, 40) || chosenShape?.name || '새 값 이펙트'
    : uiSet ? nameFromRequest(request).slice(0, 40) || numberedName('게임 UI', new Set(names))
    : libraryDesignName ? numberedName(libraryDesignName, new Set(names.map((name) => name.trim())), 2)
    : background ? numberedName('배경', new Set(names))
    : pixelCharacter ? sourceName ?? numberedName(bodyName, new Set(names)) : nameFromRequest(request) || (pasted ? '붙여넣은 그림' : '')
  const typed = sizeFrom(size, ownHeight && (!pixelCharacter || !portrait))
  const sizeBase = chosen ?? NO_PROFILE_DEFAULTS
  const tileWords = kind === 'tileset' && !tileForm.upperAsset && !tileForm.upper.trim() && request.trim()
    ? { ...tileForm, upper: [...request.trim()].slice(0, TILESET_WORDS_LIMIT).join('') } : tileForm
  const tile = isTileKind(kind) ? buildTile(kind, tileWords, chosen, palette.colors) : null
  const tileset = tile?.settings.kind === 'tileset' ? tile.settings.tileset : null
  const nativeTileset = !!tileset
  const aiTileset = !!tileset && tilesetDrawsPack(tileset)
  const shapeStart = !aiTileset && !!tileset && tileset.layout === 16 && tilesetJoinsShape(tileset) && !!tileForm.upperAsset
    && (tileset.lower.source === 'empty' ? tile!.inputs.length === 1 : tile!.inputs.length === 2 && !!tileForm.lowerAsset)
  const joined = tileset && tileForm.upperAsset && ((aiTileset && tilesetJoinsShape(tileset)) || shapeStart || (tilesetJoinsMaterials(tileset) && tile!.inputs.length === 2 && tileForm.lowerAsset))
    ? { upper: tileForm.upperAsset.name, lower: tileForm.lowerAsset && tileset.lower.source !== 'empty' ? tileForm.lowerAsset.name : '빈 곳' } : null
  const joinedWords = joined && tile?.settings.kind === 'tileset' ? joinedTilesetWords(joined.upper, joined.lower, tile.settings.tileset.layout) : null
  // W84 덮개 (가): an upper material described in words over 「빈 곳」 is made as a material first (its design run), and the
  // cover is made from it once its 마무리 is confirmed (`coverFirst.ts`). The request may stay empty: the words say it.
  const cover = coverFirst(tileset)
  const missingSide = missingJoinMaterial(tileset)
  const missing = missingSide && tileset ? tileset[missingSide] : null
  const coverDescription = cover?.upper.description ?? (missing?.source === 'words' ? missing.description : '')
  const join = ((): CoverPlan["join"] | null => {
    if (!missingSide || !tileset || !tile) return null
    const otherSide = missingSide === 'upper' ? 'lower' : 'upper'
    const other = tileset[otherSide]
    if (other.source === 'words') return { side: missingSide, other: other.description }
    const pin = tile.inputs.find((input) => input.slot === otherSide)
    return pin ? { side: missingSide, other: pin } : null
  })()
  const materialFirst = cover ?? (join && tileset)
  const coverMaterialName = coverMaterialNameOf(coverDescription)
  // W95: a box wall says its material in its own field, so the request may stay empty; a material asset becomes the
  // first 시안 in the app (no AI run), as two joined materials do.
  const boxWall = tile?.settings.kind === 'wall' && isBoxWall(tile.settings.wall) ? tile.settings.wall : null
  const wallWords = boxWall ? boxWallWords(boxWall.material.source === 'words' ? boxWall.material.description.trim() : tileForm.wallAsset?.name ?? '') : null
  const door = tile?.settings.kind === 'door' ? tile.settings.door : null
  const doorWords = door && tileForm.doorWall ? {
    request: door.leafWords || `${tileForm.doorWall.name} 문틀`, name: `${tileForm.doorWall.name} 문틀`
  } : null
  const backgroundReference = background && dots && !!referenceSize &&
    (referenceSize.width > backgroundSize.width || referenceSize.height > backgroundSize.height)
  const backgroundDesign = background && (backgroundReference || (!!request.trim() && !(dots && hasStartingPicture)))
  const appStart = (background && !backgroundDesign) || !!joined || (!!boxWall && !!tileForm.wallAsset) || !!door?.leaf
  const directStart = appStart || backgroundReference || (hasStartingPicture && !backgroundDesign)
  const madeRequest = request.trim() || joinedWords?.request || wallWords?.request || doorWords?.request || ''
  const madeName = name.trim() || defaultName || joinedWords?.name || wallWords?.name || doorWords?.name || ''
  // W65 (종합 9): two assets made from like requests got the same name; say so before making, the name stays the person's.
  const sameName = !effectSet && madeName && names.includes(madeName)
    ? '같은 이름 있음' : null
  // A layered effect keeps only the canvas; its frame fields are fixed (m38 3-1).
  const backgroundSettings = { kind: 'background', background: { size: backgroundSize, ...(dots && { pixel: true as const }) } } as const
  const uiSettings = { kind: 'ui', ui: { parts: uiParts } } as const
  const placement = kind === 'effect' && scene && !layersEffect ? kindForm.effectPlacement : undefined
  const made = uiSet ? { settings: uiSettings, why: kindSettingsProblem(uiSettings) } : background ? { settings: backgroundSettings, why: referenceSize && !canUseReferenceSize
    ? '가로와 세로가 4096px 이하인 그림을 골라 주세요.' : kindSettingsProblem(backgroundSettings) } : tile ?? (kind === 'character' ? null
    : kindSettings(kind as M6aKind, layersEffect ? { ...kindForm, frameCount: '1', durationMs: '1000', loop: true, effectPlacement: undefined } : { ...kindForm, effectPlacement: placement, suggestTiming: !painting && kindForm.suggestTiming }, chosen))
  // W96: a 문틀 벌's set name is its own; a door frame prop may not take one a 문틀 벌 has.
  const exitSet = made?.settings.kind === 'door' ? made.settings.door.exitSet : made?.settings.kind === 'prop' ? made.settings.prop.exitSet : undefined
  const exitSetTaken = exitSet && (made?.settings.kind === 'door' || made?.settings.kind === 'prop')
    ? exitSetClash(outputExitSets(outputs), exitSet, made.settings.kind) : null
  const other = made && exitSetTaken && !made.why ? { ...made, why: '벌 이름 겹침 · 다른 이름으로' } : made
  const prop = made?.settings.kind === 'prop' ? made.settings.prop : null
  const matchingWalls = prop
    ? doorWallChoices(outputs, chosen, prop.view).filter(({ boxWall }) => boxWall?.tileSize === prop.tileSize) : []
  const recommendDoor = matchingWalls.length ? () => {
    pickKind('door')
    setTileForm((form) => ({ ...form, doorWall: matchingWalls.length === 1 ? matchingWalls[0] : null, view: wallPick(matchingWalls[0]) }))
  } : undefined
  // 옆모습 게임의 벽 세트와 문틀 벌은 시점을 고르기 전에는 견줄 시점이 없습니다.
  const viewToPick = (kind === 'wall' || kind === 'door') && wallView(chosen, tileForm) === 'side'
  const roomWarning = other && !viewToPick ? roomCompatibilityWarning(chosen, other.settings) : null
  const typedHeight = typed && typed !== 'missing' ? typed.characterHeight : null
  const typedBoard = typed && typed !== 'missing' && typed.width !== undefined && typed.height !== undefined ? { width: typed.width, height: typed.height } : null
  const autoBoard = boardForHeight(sizeBase, typedHeight ?? sizeBase.characterHeight)
  const pixelSizeGame = chosen?.tileSize ? { name: gameLabel(chosen), tileSize: chosen.tileSize } : null
  const sizePreview = { ...(typedBoard ?? autoBoard), characterHeight: typedHeight ?? sizeBase.characterHeight }
  const partialBoard = (size.width === '') !== (size.height === '')
  const sizeWhy = typedHeight === null ? null : partialBoard
    ? '캔버스 가로와 세로를 모두 적거나 모두 비워 주세요.' : pixelSizeProblem(sizePreview)
  const startCut = design?.choice.pick?.design ?? (design && { direction: design.set.baseDirection, frame: 0 })
  const designPicture = useDesignPicture(root, design, startCut)
  const startPicture = pasted?.preview ?? designPicture ?? null
  // W75 size: a plan with a game size says what it fits and takes this character's multiple.
  const bodyGameSize = kind === 'character' && !portrait ? choiceGameSize(body) : null
  const gameSize = portrait || (ownHeight && bodyGameSize?.size.measure === 'height') ? null : bodyGameSize
  const times = gameSize ? typedTimes(timesTyped, gameSize.size.measure) : null
  const timesWhy = times !== null && typeof times === 'object' ? times.why : null
  const sizeTimes = typeof times === 'number' ? times : undefined
  const effectPick = layersEffect ? effectLayeredRequestFor(effectChoice, effectTemplate) : { why: null }
  // 이름이 바뀌거나 지워진 템플릿은 고른 것만 바꾸고 캔버스와 요청 글은 적은 대로 둡니다.
  const effectTemplates = useEffectTemplates(root, effectChoice, layersEffect && !hidden, (template) => {
    setEffectTemplate(template)
    if (!template) setEffectChoice((choice) => ({ ...choice, templateId: null }))
  })
  const pickEffectTemplate = (choice: EffectLayeredChoice, template: EffectTemplate | null): void => {
    setEffectChoice(choice)
    setEffectTemplate(template)
    if (!template) return
    setKindForm((form) => ({ ...form, frameWidth: String(template.canvas.width), frameHeight: String(template.canvas.height) }))
    setRequest(template.request)
  }
  const importing = !specialEffect && method === PICTURE_SET_LABEL
  const modeling = !specialEffect && method === '3D'
  const sceneWhy = kind === 'character' ? null : '3D는 지금 캐릭터만 만들 수 있습니다.'
  const glbFileName = glb?.split(/[\/\\]/).at(-1) ?? ''
  const glbName = glbFileName.replace(/\.glb$/i, '')
  const noPaint = paintKindProblem(kind, other?.settings)
  const paintWhy = paintSettingsProblem(kind, other?.settings)
  const layeredProp = kind === 'prop' && method === '픽셀'
  const layeredPick = layeredProp ? layeredRequestFor(propChoice, propTemplate, kindForm.exitFrame) : { why: null }
  // W66 (At1-1): leaving a template (한 장 그림, 빈 레이어 문서, 2D 그림) takes back the request it filled in; a request the
  // person changed stays, with a line saying where it came from.
  const leavePropTemplate = (): void => {
    setPropTemplate(null)
    // 리뷰 2: the template's pill goes off with it, so coming back to 픽셀 asks for a template again.
    setPropChoice((choice) => choice.templateId ? { ...choice, templateId: null } : choice)
    if (!templateText) return
    if (request === templateText.request) setRequest('')
    else if (request.trim()) setTemplateLeft(templateText.name)
    setTemplateText(null)
  }
  const pickPropTemplate = (template: PropTemplate | null): void => {
    if (!template) return leavePropTemplate()
    setPropTemplate(template)
    const { cols, rows, heightAllowance, light } = template.settings
    setKindForm((form) => ({ ...form, cols: String(cols), rows: String(rows), heightAllowance: String(heightAllowance), light: light?.color ?? 'none', lightRange: light?.range ?? form.lightRange, exitFrame: false }))
    setRequest(template.baseRequest)
    setTemplateText({ name: template.name, request: template.baseRequest })
    setTemplateLeft(null)
  }
  const propTemplates = usePropTemplates(root, propChoice, layeredProp && !hidden, leavePropTemplate)
  const choosePropLayered = (choice: PropLayeredChoice, template: PropTemplate | null): void => {
    pickPropTemplate(template)
    setPropChoice(choice)
    if (choice.layered) setKindForm((form) => form.exitFrame ? { ...form, exitFrame: false } : form)
  }
  // A kind or setting that rules 2D out puts the choice back on 픽셀, so a disabled pill never stays pressed.
  useEffect(() => {
    if ((painting && noPaint) || (modeling && sceneWhy)) setMethod('픽셀')
  }, [painting, noPaint, modeling, sceneWhy])
  const opened = sceneImport(sceneForm, chosen)
  // M20 11: the default's keys this kind and method would show; the others stay in the default, not counted here.
  const defaultsOff = offForNewAsset(checkDefaults ?? [], kind, modeling)
  // W66 (U6a): the table makes assets the way the one-asset form does with no starting picture: a design run each.
  const batchable = !portraitSource && !background && !specialEffect && !importing && !modeling && !hasStartingPicture && !appStart && !materialFirst && !nativeTileset
  const batchMode = batch && batchable
  const reserved = new Set([...names, ...batchRows.map(({ name }) => name.trim())])
  const batchNames = batchMode && pixelCharacter ? batchRows.map((row) => {
    if (row.name.trim() || !row.request.trim()) return ''
    const name = numberedName(bodyName, reserved)
    reserved.add(name)
    return name
  }) : []
  const batchNameOf = (request: string, index: number): string => batchNames[index] || nameFromRequest(request)
  const batchPlan = batchEntries(batchRows, batchNameOf)
  const needsCommonStyle = !batchMode || batchPlan.entries.some((row) => !row.assetId && row.style === undefined)
  const mannequinReferenceProblem = kind === 'character' && pixel && !portrait && mannequinReference && !modelable
    ? '마네킹 자세 참고 · 몸 틀 필요' : null
  const requestWhy = nativeTileset && !joined && !materialFirst ? '재질 그림을 고르거나 만들 재질을 설명해 주세요.' : background ? pasted && !referenceSize ? '그림 크기를 읽는 중' : dots && !request.trim() && !pasted ? '요청 글 필요' : null : !madeRequest && !characterStart && !pasted && !materialFirst && !boxWall && tile?.settings.kind !== 'door' ? '요청 글 필요' : null
  const why = !modeling && !importing && !effectSet && sceneState.loading ? sceneState.why : effectSet ? (busy ? '만드는 중입니다…' : null) : layersEffect ? (busy ? '만드는 중입니다…' : paletteWhy ?? (
    [...madeName].length > 40 ? '이름 · 40자까지'
      : [...request.trim()].length > 300 ? '요청 글 · 300자까지'
      : effectPick.why ?? other?.why ?? null
  )) : valueEffect ? (busy ? '만드는 중입니다…' : paletteWhy ?? (
    [...madeName].length > 40 ? '이름 · 40자까지'
      : [...request.trim()].length > 300 ? '요청 글 · 300자까지'
      : effectStart === 'template' ? shapeError ?? (chosenShape ? null : '시작 모양 선택 필요') : null
  )) : uiSet ? (busy ? '만드는 중입니다…' : paletteWhy ?? (
    [...madeName].length > 40 ? '이름 · 40자까지' : [...request.trim()].length > 300 ? '요청 글 · 300자까지' : other?.why ?? null
  )) : modeling ? (busy ? '3D 모델 검사 중' : glb ? null : 'GLB 파일 선택 필요')
    : importing ? (busy ? '그림을 읽는 중입니다…' : file ? null : 'PNG 또는 그림 세트 선택 필요')
    : (painting ? null : paletteWhy) ?? (styleEnabled && needsCommonStyle ? styleProblem : null)
    ?? (mannequinReferenceProblem && (!batchMode || batchPlan.entries.some((row) => !row.assetId)) ? mannequinReferenceProblem : null)
    ?? (batchMode ? batchPlan.why : layeredPick.why ?? tile?.why ?? requestWhy) ?? (
      typed === 'missing' && !other ? '캐릭터 키 필요'
        : sizeWhy && !other ? sizeWhy
        : timesWhy && !other ? timesWhy
        : layeredPick.why ?? (painting ? paintWhy : other?.why) ?? (busy ? '만드는 중입니다…' : directStart ? null : pick.why)
    )

  // W65 (종합 2): the button says when it calls an AI, and which.
  const workerLabel = pick.both ? 'Codex와 agy' : RUN_TOOL_LABELS[pick.choice.tool]
  const makeLabel = layersEffect ? '레이어 이펙트 만들기 · 편집기 열기' : valueEffect ? (request.trim() ? '만들고 Codex 후보 3개 요청' : '값 이펙트 만들기')
    : uiSet ? '게임 UI 만들기' : modeling ? 'GLB 가져오기' : importing ? '그림 세트 가져오기'
    : directStart ? '에셋 만들기' : materialFirst ? `재질부터 만들기 · ${workerLabel}` : `${batchMode ? `${batchPlan.entries.length}개 만들기` : '에셋 만들기'} · ${workerLabel}`

  // 아이템과 이펙트는 만들 때의 시점을 에셋에 적습니다. 다른 종류의 시점은 종류별 설정 안에 있습니다.
  const assetView = kind === 'item' || kind === 'effect' ? { viewpoint: placement === 'ground' ? assetViewpoint(chosen) : kindForm[`${kind}View`] || assetViewpoint(chosen) } : {}
  const make = async (): Promise<void> => {
    if (why) return
    setBusy(true)
    setError(null)
    try {
      if (layersEffect && other && effectPick.layered) {
        const made = await window.aixelStageSetup.createAsset({
          root, plannedAs, ...assetView, assetInputs: [], name: madeName, request: request.trim(), gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion,
          settings: other.settings, ...(palette.ref === undefined ? {} : { palette: palette.ref }), layered: effectPick.layered
        })
        if (!made.ok) {
          setError(made.error)
          return void loadProfiles()
        }
        setRequest('')
        setName('')
        madeOne({ assetId: made.assetId, stageId: PROP_LAYERS_STAGE })
        return
      }
      if (valueEffect && other) {
        const description = request.trim()
        const made = await window.aixelStageSetup.createAsset({
          root, plannedAs, ...assetView, name: madeName, request: description, gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion,
          settings: other.settings, method: EFFECT_VALUES_METHOD, palette: palette.ref, startShapeId: chosenShape?.id
        })
        if (!made.ok) {
          setError(made.error)
          return void loadProfiles()
        }
        const note = await startRequestedValueCandidates(root, made.assetId, description)
        setRequest('')
        setName('')
        madeOne({ assetId: made.assetId, stageId: EFFECT_VALUES_STAGE, note })
        return
      }
      if (uiSet) {
        const made = await window.aixelStageSetup.createAsset({
          root, plannedAs, name: madeName, request: request.trim(), gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion,
          settings: uiSettings, method: UI_METHOD, palette: palette.ref
        })
        if (!made.ok) {
          setError(made.error)
          return void loadProfiles()
        }
        setRequest('')
        setName('')
        madeOne({ assetId: made.assetId, stageId: UI_STAGE })
        return
      }
      if (modeling && glb) {
        const result = await window.aixelScene.importGlb({
          root, plannedAs, file: glb, name: name.trim() || glbName, profileId: chosen?.gameId ?? null,
          view: chosen ? sceneForm.view || null : opened.view, eightDirections: opened.view !== 'side' && sceneForm.eight, baseDirection: opened.base
        })
        if (!result.ok) return setError(result.error)
        setGlb(null)
        setName('')
        madeOne({ assetId: result.value.assetId, stageId: '01-model' })
        return
      }
      if (importing && file) {
        const result = await window.aixelStageSetup.importPictureSet({ root, plannedAs, path: file, name, kind })
        if (!result.ok) return setError(result.error)
        madeOne({ assetId: result.assetId, stageId: '01-import' })
        return
      }
      if (materialFirst) {
        const description = coverDescription.trim()
        const material = await createWithDesign({ name: coverMaterialName, request: description }, {
          create: (entry) => createOne(entry, coverMaterialSettings(materialFirst), {
            tileSize: materialFirst.tileSize, view: materialFirst.view, layout: materialFirst.layout, ...(materialFirst.motion && { motion: materialFirst.motion }),
            ...(join ? { journey: 'join-materials' as const, join } : aiTileset ? { journey: 'ai-tile' as const } : {}),
            ...(typeof join?.other === 'string' && { designCount: count }),
            ...(aiTileset && { scene }), name: name.trim(), request: request.trim(), gameId: chosen?.gameId ?? null,
            ...(chosen?.profileVersion === undefined ? {} : { profileVersion: chosen.profileVersion }),
            ...(palette.ref === undefined ? {} : { palette: palette.ref })
          }),
          startDesign
        })
        if (!material.ok) {
          setError(material.error)
          return void loadProfiles()
        }
        const started = material.design
        setRequest('')
        setName('')
        madeOne({ assetId: material.assetId, stageId: '01-design', note: started.ok ? (join ? JOIN_MATERIAL_NOTE : aiTileset ? AI_TILE_MATERIAL_NOTE : COVER_MATERIAL_NOTE) : `재질을 만들었습니다. 시안 요청은 보내지 못했습니다: ${started.error}` })
        return
      }
      const made = await createWithDesign({ name: madeName, request: madeRequest }, { create: (entry) => createOne(entry, undefined, undefined, plannedAs), startDesign })
      if (!made.ok) {
        setError(made.error)
        return void loadProfiles()
      }
      setRequest('')
      setName('')
      setBodyValue('biped')
      setGoal('move')
      setCharacter({ ...EMPTY_CHARACTER, composition, timesTyped })
      setPastedPicture(null)
      setStartPlan(null)
      if (shapeStart && tileset) openTilesetStart(root, made.assetId, tileset)
      const note = made.design.ok ? undefined : `에셋은 만들었습니다. 시안 요청은 보내지 못했습니다: ${made.design.error}`
      madeOne({ assetId: made.assetId, stageId: aiTileset ? MATERIAL_FINISH_STAGE : background && !backgroundDesign ? BACKGROUND_PAINT_STAGE : '01-design', note })
    } catch (error) {
      if (live.current) setError(error instanceof Error ? error.message : '에셋 만들기 실패')
    } finally {
      if (live.current) setBusy(false)
    }
  }

  /** `settings`: made as another kind than the form's (W84: a cover's upper material, with no inputs). */
  const createOne = async (entry: BatchRow, settings?: TileKindSettings, coverPlan?: CoverPlan, plannedAs?: PlannedAs): Promise<{ ok: true; assetId: string } | { ok: false; error: string }> => {
    if (styleEnabled && entry.style === undefined && styleProblem) return { ok: false, error: styleProblem }
    const pickedStyle = styleEnabled ? entry.style === undefined ? commonStyleRef : entry.style : null
    const assetInputs = settings ? [] : [...(tile?.inputs ?? []), ...(design ? [design.choice] : [])]
    const asked = { root, plannedAs, scene, assetInputs, name: entry.name, request: entry.request, gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion,
      ...(styleEnabled ? { styleRef: pickedStyle ? styleRef(pickedStyle) : null } : {}),
      ...(pasted && !nativeTileset ? pasted.from ? { startingDesign: pasted.from.pick } : { startingPng: pasted.png } : {}),
      ...(painting || palette.ref === undefined ? {} : { palette: palette.ref }) }
    const made = other
      ? await window.aixelStageSetup.createAsset({ ...asked, ...assetView, coverPlan, ...(!settings && tile?.reference ? { materialReference: tile.reference } : {}), ...(nativeTileset && !settings && { nativeTiles: true as const }), settings: settings ?? other.settings, ...(painting ? { method: 'paint' } : {}),
        ...(acceptsPropPicture && palette.propRef ? { propPalette: palette.propRef } : {}),
        ...(layeredPick.layered ? { layered: layeredPick.layered } : {}) })
      : await window.aixelStageSetup.createCharacter({ ...asked, portraitReference: portraitSource?.ref, viewpoint: camera, goal, composition, initialPose: effectivePose, size: typed === 'missing' ? null : typed, partRig: partRig || undefined, bodyPlan: body.bodyPlan, bodyExample: body.example?.id, directionSet: directions, mannequin: withModel,
        mannequinReference: !portrait && mannequinReference, ...(sizeTimes === undefined ? {} : { sizeTimes }) })
    if (!made.ok) return made
    if (!directStart) {
      saveTool(pick.choice.tool, pick.offerBoth ? pick.both : undefined)
      localStorage.setItem(DESIGN_COUNT_KEY, String(count))
    }
    return { ok: true, assetId: made.assetId }
  }

  /** The made asset's design run (none for a start picture); 리뷰 3: a batch line asks again with this alone. */
  const startDesign = async (assetId: string): Promise<DesignStart> => {
    if (directStart) return { ok: true }
    const started = await window.aixelRuns.startRun({
      target: { root, assetId, stageId: '01-design' },
      task: painting ? { kind: 'method', payload: { kind: 'paint-design', count } } : { kind: 'stage', design: { count } },
      worker: { type: 'cli', choice: pick.choice },
      seenDraftHash: null,
      ...(pick.both && !painting ? { withAgy: true } : {})
    }).catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : '시안 요청 실패' }))
    return started.ok ? { ok: true, run: started.run } : { ok: false, error: started.error }
  }

  /** W66 (U6b): the list's 「시안 다시 보내기」: the design request alone; a line it went for leaves the table. */
  /** 리뷰 3: the line leaves the table of the kind it was made as (`tableKey`), not the one shown when it is sent again. */
  const resendFor = (tableKey: string) => async (assetId: string): Promise<DesignStart> => {
    const started = await startDesign(assetId)
    if (started.ok && live.current) writeTable(tableKey, resentChange(assetId, started.run?.runId))
    return started
  }

  /**
   * W66 (U6a): the table's lines one after another (`runBatch`). The form stays: made lines leave the table, lines that failed
   * stay with the reason under it, and a line whose design request alone failed stays to ask for that again. The design
   * runs wait in the run queue and start as runs free up.
   */
  const makeMany = async (): Promise<void> => {
    if (why || !batchMode) return
    // 리뷰 6: the results go to this kind's table only (kind switching is off meanwhile).
    const tableKey = hereKey
    setBusy(true)
    setError(null)
    try {
      const entries = batchPlan.entries.map((row) => styleEnabled ? { ...row, styleLabel: row.assetId ? row.styleLabel : styleLabelFor(row) } : row)
      const { left, outcomes: done } = await runBatch(entries, { create: createOne, startDesign },
        (list) => live.current && writeTable(tableKey, { outcomes: () => list }))
      if (!live.current) return
      writeTable(tableKey, { rows: () => (left.length ? left : FRESH_BATCH) })
      if (left.length) void loadProfiles()
      onMadeMany({ kindLabel, count, from: { kind, effectMode, method }, outcomes: done }, resendFor(tableKey))
    } finally {
      if (live.current) setBusy(false)
    }
  }

  /** W66g 리뷰 7: the bar's 「묶음 만들기」: the set from the picked template, then its screen. */
  const setTitle = name.trim() || SET_TEMPLATE_LABELS[setTemplate]
  const makeSet = async (): Promise<void> => {
    if (why) return
    setBusy(true)
    setError(null)
    try {
      const made = await window.aixelEffectSets.create(root, { template: setTemplate, name: setTitle, gameId: chosen?.gameId ?? null })
      if (!live.current) return
      if (!made.ok) return setError(made.error)
      effectNav?.openSet(made.value.file.setId)
    } catch (error) {
      if (live.current) setError(error instanceof Error ? error.message : '이펙트 묶음 만들기 실패')
    } finally {
      if (live.current) setBusy(false)
    }
  }
  useEffect(() => { onBusy(busy) }, [busy])
  useEffect(() => () => onBusy(false), [])

  const kindLabel = KIND_CARDS.find((card) => card.id === kind)?.label ?? '에셋'
  // The side form's last branch: a request made with the AI (or from a start picture), not a special effect or an import.
  const normal = !specialEffect && !importing && !modeling
  const usesAi = normal && !directStart
  const showsPalette = (normal && !painting) || valueEffect || layersEffect || uiSet
  // W66 (U6b): 「여러 개 한꺼번에」 keeps its place and says why it is off.
  // W83 W2: a tileset by a 경계 모양 says where it opens (W83 qmap: 맵 칠하기 in every view).
  const startWords = background ? `그림판 ${backgroundSize.width}×${backgroundSize.height}px` : boxWall ? '재질로 시작' : tile?.settings.kind === 'door' ? '벽 세트로 시작' : aiTileset ? 'AI 타일로 시작' : !shapeStart || !tileset ? '두 재질 합치기' : hasTestMap(tileset) ? '맵 칠하기로 시작' : '경계 모양으로 시작'
  const batchWhy = batchable ? null : portraitSource ? '얼굴을 확정한 뒤 표정을 만들 수 있습니다.' : hasStartingPicture ? '시작할 그림 · 하나씩' : appStart ? `${startWords} · 하나씩` : materialFirst ? '재질부터 · 하나씩' : null
  const pickBatch = (on: boolean): void => {
    if (on === batch) return
    setBatch(on)
    setOutcomes([])
  }
  const valueDirect = valueEffect && effectStart === 'direct'
  const barLabel = effectSet ? (busy ? '만드는 중…' : '만들고 묶음 열기') : valueDirect ? (request.trim() ? '빈 편집기 · Codex 후보 3개 요청' : '빈 편집기') : makeLabel
  const batchStyleCounts = new Map<string, number>()
  if (batchMode && styleEnabled) {
    for (const row of batchPlan.entries) {
      const label = row.assetId && row.styleLabel ? row.styleLabel : styleLabelFor(row)
      batchStyleCounts.set(label, (batchStyleCounts.get(label) ?? 0) + 1)
    }
  }
  const countText = designCountText(count, pick.both && !painting)
  const batchWords = [`${batchPlan.entries.length}개`, `줄마다 시안 ${countText}`,
    ...Array.from(batchStyleCounts, ([label, count]) => `${label} ${count}줄`)].join(' · ')
  /** 막힌 까닭의 칸. 그림에서 고르는 값이면 그것을 골라 오른쪽 칸을 엽니다. */
  const fix: { id: string; sel?: string } | null = !why || busy ? null
    : why === paletteWhy ? { id: 'new-palette' }
    : why === styleProblem ? { id: 'new-style' }
    : why === mannequinReferenceProblem ? { id: 'new-mannequin-reference-problem', sel: 'pose' }
    : batchMode && why === batchPlan.why ? { id: 'new-batch' }
    : why === requestWhy ? { id: 'new-request' }
    : pixelCharacter && (why === sizeWhy || why === timesWhy || why === '캐릭터 키 필요') ? { id: 'new-size', sel: 'size' }
    : why === pick.why ? { id: 'new-ai' } : null
  const requests = usesAi && pixelCharacter ? (batchMode ? batchPlan.entries.length : 1) * (pick.both ? 2 : 1) : null
  const barWords = busy ? (modeling || importing ? why : '만드는 중…') : why ?? (
    effectSet || specialEffect || modeling || importing ? ''
      : backgroundReference ? '참고 그림으로 열기 · 다음 단계에서 도트로 그리기'
      : hasStartingPicture && !backgroundDesign ? '고른 그림으로 시작' : appStart ? startWords
      : materialFirst ? (join ? '재질부터 만들기 · 확정 뒤 두 재질 합치기' : aiTileset ? '재질부터 만들기 · 확정 뒤 AI 타일' : '재질부터 만들기 · 확정 뒤 덮개')
      : batchMode ? batchWords
      : styleEnabled && selectedStyle
        ? `시안 ${countText} · ${selectedStyle.name} ${selectedStyle.version}판 ${pixel ? ` · 대표 그림 ${selectedStyle.representativeImages.length}장` : ''}`
        : `시안 ${countText}${requests === null ? '' : ` · AI 요청 ${requests}회`}`)
  const usedColors = new Set(scene?.colors.map((color) => color.toLowerCase()))
  const inScene = (color: string) => usedColors.has(color.toLowerCase())
  const firstColors = palette.colors?.filter(inScene) ?? []
  const displayColors = [...firstColors, ...(palette.colors?.filter((color) => !inScene(color)) ?? [])]
  const paletteStatus = paletteWhy ?? [
    firstColors.length ? `장면 색 ${firstColors.length}개 먼저` : null,
    palette.colors ? `${palette.colors.length}색` : valueEffect || layersEffect ? '레이어 색' : usesAi ? '시안에서 제안' : '팔레트 없음',
    palette.note,
    pickedGone ? '팔레트 삭제됨 · 선택 해제' : null
  ].filter(Boolean).join(' · ')

  const styleStatus = !styleEnabled ? '픽셀·2D 그림에서 사용' : styleProblem ?? [
    selectedStyle && gameDefault?.ref && styleKey(selectedStyle) === styleKey(gameDefault.ref) ? '게임 기본' : '',
    styleList?.warning
  ].filter(Boolean).join(' · ')
  const styleField = <NewStyleField root={root} styles={availableStyles} selected={styleEnabled ? selectedStyle : null}
    gameDefault={gameDefault?.ref ?? null} label={batchMode && styleEnabled ? '묶음 화풍' : '화풍'}
    status={styleStatus} disabled={busy} enabled={styleEnabled} palette={palette.ref}
    testImages={testImages}
    paletteName={(ref) => `${palettes.find(({ paletteId }) => paletteId === ref.paletteId)?.name ?? '팔레트'} ${ref.version}판`}
    retry={styleEnabled && (gameDefault?.error || styleList?.warning) ? () => setStyleRetry((n) => n + 1) : undefined}
    onSelect={edit((style: LibraryStyle | null) => setStyleChoice({ gameId, style }))} onNew={onNewStyle} />

  const paletteField = showsPalette ? <div className="new-chip">
    <label htmlFor="new-palette"><b>팔레트</b></label>
    <select id="new-palette" value={paletteWhy ? '' : palette.value} disabled={paletteWhy !== null || busy} aria-describedby="new-palette-hint"
      onChange={(e) => edit(choosePalette)(e.target.value)}>
      {paletteWhy ? <option value="">팔레트 확인 필요</option>
        : paletteChoices.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
    {!paletteWhy && palette.colors ? <div className="palette-strip" aria-hidden="true">
      {displayColors.map((color, i) => <span key={`${i}-${color}`} style={{ background: color }} />)}
    </div> : null}
    <span className="hint" id="new-palette-hint" role="status" title={paletteStatus}>{paletteStatus}</span>
    {paletteWhy && paletteList ? <button type="button" className="btn btn-sm" onClick={retrySetup}>다시 시도</button> : null}
  </div> : painting ? <span className="new-chip"><b>팔레트</b> 팔레트 없음</span> : null

  const shapeColors = palette.colors
  const shapePreview = useMemo(() => chosenShape ? valueStageEffect({
    version: 2, id: chosenShape.id, name: chosenShape.name, description: '', layers: chosenShape.layers
  }, { game: shapeColors ?? undefined }) : null, [chosenShape, shapeColors])
  let assetPreview: React.ReactNode = null
  if (valueDirect) {
    assetPreview = <><button type="button" className="btn" aria-describedby="new-asset-why" disabled={why !== null}
      onClick={() => {
        saveBackForm()
        openPathEditor({
          use: 'effectShape', target: {
            kind: 'valueLayer', assetId: null, name: madeName,
            newEffect: { profile: chosen ?? undefined, gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion, palette: palette.ref, request: request.trim(), plannedAs, ...assetView }
          }
        })
      }}>선으로 모양 그리기</button>
      <p className="hint">만든 모양은 값 편집기의 「시작 모양으로 저장」에서 다시 쓸 수 있습니다.</p></>
  } else if (valueEffect) {
    assetPreview = <EffectThumb effect={shapePreview} width={240} height={240}
      label={chosenShape?.name ?? '시작 모양 미리 보기'} empty={shapeGone && !shapeId ? `시작 모양 삭제됨 · ${shapeGone}` : '시작 모양을 고르면 여기에서 재생됩니다.'} />
  }

  // ── 시작할 그림: 화면 어디에나 끌어다 놓거나 붙여넣습니다 ──
  const [dropping, setDropping] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const readPicture = (image: Blob | null | undefined): void => {
    if (!image?.type.startsWith('image/')) return setNote('그림 파일이 아닙니다.')
    const stillCurrent = beginPictureRead()
    setNote(null)
    void pictureFromBlob(image, background).then((picture) => {
      if (!stillCurrent()) return
      history.remember()
      setDesign(null)
      setPastedPicture(picture)
    }, () => { if (stillCurrent()) setNote('그림 읽기 실패') })
  }
  const takesPicture = normal && (pixel || background) && !busy && !hidden
  const takesFile = (modeling || importing) && !busy && !hidden
  const readFile = (dropped: File): void => {
    const path = window.aixelStageSetup.droppedPath(dropped)
    if (!path || (modeling && !/\.glb$/i.test(path))) return setNote(modeling ? 'GLB 파일이 아닙니다.' : '파일을 읽지 못했습니다.')
    setNote(null)
    setError(null)
    if (modeling) setGlb(path)
    else setFile(path)
  }
  const readPasted = useRef<(event: ClipboardEvent) => void>(() => {})
  readPasted.current = (event) => {
    if (!takesPicture || event.defaultPrevented || document.querySelector('dialog[open]')) return
    if (event.target instanceof Element && event.target.closest('input, textarea')) return
    const image = Array.from(event.clipboardData?.files ?? []).find(({ type }) => type.startsWith('image/'))
    if (!image) return
    event.preventDefault()
    readPicture(image)
  }
  useEffect(() => {
    const paste = (event: ClipboardEvent): void => readPasted.current(event)
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  }, [])
  const go = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (hidden) return
    const enter = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.repeat || event.isComposing || event.defaultPrevented) return
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, textarea, select'))) return
      if (document.querySelector('dialog[open], [role="dialog"]:not([hidden]), :popover-open, [role="menu"], [aria-modal="true"]')) return
      event.preventDefault()
      go.current?.click()
    }
    window.addEventListener('keydown', enter)
    return () => window.removeEventListener('keydown', enter)
  }, [hidden])

  const showsRequest = normal || valueEffect || layersEffect || uiSet
  const nameHint = modeling ? '이름 (비우면 파일 이름)' : importing ? '이름 (비우면 파일이나 폴더 이름)' : specialEffect ? '이름'
    : `이름 (비우면 ${pixelCharacter || libraryDesignName || background ? '자동으로 지음' : '요청 글에서 지음'})`
  const namePlaceholder = modeling ? glbName || '예: 여우' : importing ? '비우면 파일 이름' : effectSet ? '템플릿 이름'
    : defaultName ? `비우면 「${defaultName}」${wordRo(defaultName)} 지음` : '예: 고블린 정찰병'
  const goalHint = pixelCharacter && !portrait && goal === 'move' && !modelable ? '모형 단계에는 몸 틀이 필요합니다. 아래 그림에서 몸 틀을 고르세요.' : null
  const sceneMenu = chosen?.gameId ? <SceneMenu state={sceneState} busy={busy} /> : null
  const showLight = normal && !!scene && !background && kind !== 'character' && (!tile || tileUsesLight(tile.settings))
  const corner = <div className="new-corner">
    {kind === 'effect' ? <>
      <button type="button" className="new-chip" popoverTarget="new-effect-modes" aria-label="만드는 법" disabled={busy}>{EFFECT_MODES.find(([id]) => id === effectMode)?.[1]} ▾</button>
      <div id="new-effect-modes" className="new-menu" popover="auto" role="group" aria-label="만드는 법">
        {EFFECT_MODES.map(([id, label, hint]) => <button key={id} type="button" className="new-option" aria-label={label} aria-pressed={effectMode === id}
          popoverTarget="new-effect-modes" popoverTargetAction="hide" onClick={() => edit(pickEffectMode)(id)}>{label}<small>{hint}</small></button>)}
      </div>
    </> : null}
    {background ? <>
      <button type="button" className="new-chip" popoverTarget="new-methods" aria-label="그림 방식" disabled={busy}>{dots ? '도트' : '2D 그림'} ▾</button>
      <div id="new-methods" className="new-menu" popover="auto" role="group" aria-label="그림 방식">
        {([[true, '도트', '게임 팔레트 · 화면 크기 그대로'], [false, '2D 그림', METHOD_HINTS['2D 그림']]] as const).map(([on, label, hint]) =>
          <button key={label} type="button" className="new-option" aria-label={label} aria-pressed={dots === on} popoverTarget="new-methods" popoverTargetAction="hide"
            onClick={() => edit(setPickedDots)(on)}>{label}<small>{hint}</small></button>)}
      </div>
    </> : !specialEffect ? <>
      <button type="button" className="new-chip" popoverTarget="new-methods" aria-label="그림 방식" disabled={busy}>{method} ▾</button>
      <div id="new-methods" className="new-menu" popover="auto" role="group" aria-label="그림 방식">
        {METHODS.map((m) => {
          const off = m === '2D 그림' ? noPaint : m === '3D' ? sceneWhy : null
          return <button key={m} type="button" className="new-option" aria-label={m} aria-pressed={m === method} disabled={!!off} popoverTarget="new-methods" popoverTargetAction="hide"
            onClick={edit(() => { if (kind === 'prop' && m !== '픽셀') leavePropTemplate()
              // 2D 이펙트는 한 컷에서 시작합니다. 직접 정한 컷 수는 그대로 둡니다.
              if (kind === 'effect' && m === '2D 그림') setKindForm((form) => form.frameCount === EMPTY_KIND_FORM.frameCount ? { ...form, frameCount: '1' } : form)
              cancelPictureRead(); setSel(null); setMethod(m); setError(null) })}>{m}<small>{off ?? METHOD_HINTS[m]}</small></button>
        })}
      </div>
    </> : null}
    {showLight && <SceneLight state={sceneState} busy={busy} />}
  </div>
  const stage = { sel, onSel: setSel, busy }
  const picture = pixelCharacter
    ? <CharacterStage {...stage} value={character} onChange={edit(changeCharacter)} context={characterContext} startPicture={startPicture}
      primary={PRIMARY_BODIES.map((id) => choices.find((c) => c.value === id || c.bodyPlan?.id === id)).map((c) => c && { ...c, plan: choicePlan(c) })}
      others={choices.filter((c) => !PRIMARY_BODIES.some((id) => c.value === id || c.bodyPlan?.id === id)).map((c) => ({ ...c, plan: choicePlan(c) }))}
      onBody={edit(pickBody)} onNewBodySketch={onNewBodySketch} base={sizeBase} tile={pixelSizeGame} gameSize={gameSize} referenceWhy={mannequinReferenceProblem}
      size={{
        why: sizeWhy, times: sizeTimes, timesWhy, board: sizePreview, auto: autoBoard,
        words: typedHeight === null ? '캐릭터 키 필요' : typedBoard ? `캔버스 ${typedBoard.width}×${typedBoard.height}px 고정` : `키 ${typedHeight}px · 자동 캔버스 ${autoBoard.width}×${autoBoard.height}px`
      }}>{corner}</CharacterStage>
    : background ? <div className="new-stage new-background" role="region" aria-label="배경 그림판">
      {corner}
      <div className="new-background-board" style={{ aspectRatio: `${backgroundSize.width} / ${backgroundSize.height}` }}>
        {pasted ? <img key={pasted.preview} src={pasted.preview} alt="배경 기준 그림" onLoad={({ currentTarget: image }) =>
          setReference({ preview: pasted.preview, size: { width: image.naturalWidth, height: image.naturalHeight } })} /> : <span>기준 그림을 끌어 놓으세요</span>}
      </div>
      <div className="new-background-sizes pill-row" role="group" aria-label="배경 크기">
        <button type="button" className="new-chip" aria-pressed={ownReference}
          disabled={busy || !canUseReferenceSize} onClick={() => edit(setUseReferenceSize)(true)}>
          기준 크기{referenceSize ? ` · ${referenceSize.width}×${referenceSize.height}` : ''}
        </button>
        {dots ? ([[false, '화면 크기', screen], [true, '옆으로 길게', wideScreen]] as const).map(([wide, label, { width, height }]) =>
          <button key={label} type="button" className="new-chip" aria-pressed={!ownReference && wideBackground === wide} disabled={busy}
            onClick={edit(() => { setUseReferenceSize(false); setWideBackground(wide) })}>{label} · {width}×{height}</button>)
          : <button type="button" className="new-chip" aria-pressed={!ownReference}
            disabled={busy} onClick={() => edit(setUseReferenceSize)(false)}>1920×1080</button>}
      </div>
      {referenceSize && !canUseReferenceSize ? <p className="hint hint-warn">가로와 세로가 4096px 이하인 그림을 골라 주세요.</p>
        : backgroundReference ? <p className="hint">판보다 큰 그림입니다. 참고 그림으로 열고 「도트로 그리기」로 이어집니다.</p>
          : dots && referenceSize ? <p className="hint">가져온 그림은 1:1 크기로 판 가운데 놓입니다.</p> : null}
    </div>
    : kind === 'prop' && normal ? <PropStage {...stage} gameScene={sceneState.scene} value={kindForm} onChange={edit(setKindForm)} game={chosen} layered={layeredProp && propChoice.layered}
      exitSetTaken={exitSetTaken} onRecommendDoor={recommendDoor && edit(recommendDoor)} startPicture={startPicture} templatePanel={<PropTemplatePanel root={root} templates={propTemplates} />}>
      {corner}{sceneMenu}
      {layeredProp ? <PropTemplateStrip choice={propChoice} templates={propTemplates} disabled={busy} open={sel === 'template'} onPick={edit(choosePropLayered)}
        onOpen={() => setSel(sel === 'template' ? null : 'template')} /> : null}
    </PropStage>
    : kind === 'item' && normal
      ? <ItemStage {...stage} gameScene={previewScene} value={kindForm} onChange={edit(setKindForm)} game={chosen} characters={characters} startPicture={startPicture}>{corner}{sceneMenu}</ItemStage>
      : valueEffect ? <ValueEffectStage {...stage} value={kindForm} onChange={edit(setKindForm)} game={chosen} picture={assetPreview} shape={chosenShape?.name ?? null}>
        {corner}
        <div className="new-strip">
          <button type="button" aria-pressed={effectStart === 'direct'} disabled={busy} onClick={edit(() => setEffectStart('direct'))}><b aria-hidden="true">＋</b><span>직접 그리기</span></button>
          <div role="group" aria-label="시작 모양">
            {shapes.map((shape) => <button key={shape.id} type="button" aria-pressed={effectStart === 'template' && shape.id === shapeId} disabled={busy}
              title={shape.builtin ? undefined : '내가 만듦'} onClick={edit(() => { setEffectStart('template'); setShapeId(shape.id) })}>
              <EffectPicture layers={shape.layers} palettes={{ game: palette.colors ?? undefined }} /><span>{shape.name}</span></button>)}
          </div>
          <button type="button" disabled={!effectNav || busy} onClick={() => {
            saveBackForm()
            effectNav?.openStartShapes()
          }}><b aria-hidden="true">⋯</b><span>시작 모양 관리</span></button>
        </div>
      </ValueEffectStage>
      : uiSet ? <UiStage parts={uiParts} palette={palette.colors ?? null} busy={busy} onChange={edit(setUiParts)} />
      : effectSet ? <EffectSetStage name={setTitle} template={setTemplate} busy={busy} onTemplate={edit(setSetTemplate)}>{corner}</EffectSetStage>
      : kind === 'effect' && (layersEffect || normal) ? <EffectStage key={effectMode} gameScene={scene && !layersEffect ? sceneState.scene : undefined} {...stage} value={kindForm} onChange={edit(setKindForm)} game={chosen} layers={layersEffect} painting={painting} picture={startPicture}
        templatePanel={<EffectTemplatePanel root={root} templates={effectTemplates} />}
        sizeNote={layersEffect && effectTemplate && (String(effectTemplate.canvas.width) !== kindForm.frameWidth || String(effectTemplate.canvas.height) !== kindForm.frameHeight)
          ? `템플릿 ${effectTemplate.canvas.width}×${effectTemplate.canvas.height}px · 크기를 바꾸면 기준점과 레이어가 함께 이동` : null}>
        {corner}{scene && !layersEffect && sceneMenu}
        {layersEffect ? <EffectTemplateStrip choice={effectChoice} templates={effectTemplates} disabled={busy} open={sel === 'template'} onPick={edit(pickEffectTemplate)}
          onOpen={() => setSel(sel === 'template' ? null : 'template')} /> : null}
      </EffectStage>
      : modeling ? <SceneStage {...stage} value={sceneForm} onChange={edit(setSceneForm)} game={chosen} file={glb ? glbFileName : null}>
        {corner}
        <div className="new-file-pick">
          <button type="button" className="btn" disabled={busy} onClick={() => void window.aixelScene.chooseGlb().then((path) => { if (path) { setGlb(path); setError(null) } })}>GLB 파일 고르기</button>
          <span className="hint" title={glb ? glbFileName : undefined}>{glb ? glbFileName : '자체 포함 GLB · 64 MiB까지'}</span>
        </div>
      </SceneStage>
      : kind === 'material' && normal ? <MaterialStage {...stage} value={tileForm} onChange={edit(setTileForm)} game={chosen} startPicture={startPicture}>{corner}</MaterialStage>
      : kind === 'tileset' && normal ? <TilesetStage {...stage} native={nativeTileset} value={tileWords}
        onChange={edit(next => setTileForm(next.upper === tileWords.upper ? { ...next, upper: tileForm.upper } : next))} game={chosen} profiles={profiles} outputs={outputs}>{corner}</TilesetStage>
      : kind === 'wall' && normal ? <WallStage {...stage} root={root} value={tileForm} onChange={edit(setTileForm)} game={chosen} profiles={profiles} outputs={outputs} onRedoMaterial={onRedoMaterial}>{corner}</WallStage>
      : kind === 'door' && normal ? <DoorStage {...stage} value={tileForm} onChange={edit(setTileForm)} game={chosen} profiles={profiles} outputs={outputs} exitSetTaken={exitSetTaken}>{corner}</DoorStage>
      : <div className="new-stage" role="region" aria-label="그림 세트 가져오기">
        {corner}
        <div className="new-import">
          {[false, true].map((folder) => <button key={String(folder)} type="button" className="btn" disabled={busy}
            onClick={() => void window.aixelStageSetup.choosePictureSet(folder).then((path) => { if (path) setFile(path) })}>
            {folder ? '그림 세트 폴더 고르기' : 'PNG 한 장 고르기'}
          </button>)}
          <p className="hint">{file ? file.split(/[\/\\]/).at(-1) : '그림 세트 폴더 · set.json + 컷 PNG'}</p>
        </div>
      </div>

  return (
    <div className="new-screen" hidden={hidden} onDragOver={(event) => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      setDropping(takesPicture || takesFile)
    }} onDragLeave={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
    }} onDrop={(event) => {
      event.preventDefault()
      setDropping(false)
      const dropped = event.dataTransfer.files[0]
      if (dropped && takesPicture) readPicture(dropped)
      if (dropped && takesFile) readFile(dropped)
    }}>
      <div className="new-head">
        <h1>새 에셋 만들기</h1>
        <p className="sub">라이브러리 · {libraryName}</p>
        <div className="new-head-actions">
          <button type="button" className="btn" title="⌘Z" disabled={busy || !history.canUndo} onClick={history.undo}>되돌리기</button>
          <button type="button" className="btn" title="⇧⌘Z" disabled={busy || !history.canRedo} onClick={history.redo}>다시 하기</button>
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>그만두기</button>
        </div>
      </div>
      <div className="new-work">
        <nav className="new-kind-picker" aria-label="종류">
          {KIND_CARDS.map((card) => <button key={card.id} type="button" aria-pressed={kind === card.id} disabled={busy || card.closedWhy !== null}
            title={card.closedWhy ?? card.examples} onClick={() => { if (card.id !== kind) edit(pickKind)(card.id) }}><KindIcon kind={card.id} />{card.label}</button>)}
        </nav>
        {picture}
        {dropping ? <div className="new-dropping">{takesPicture ? '여기에 놓으면 시작할 그림' : '여기에 놓으면 가져올 파일'}</div> : null}
      </div>
      <div className="new-ask" role="group" aria-label="만들 것">
        <div className="new-ask-notes">
          {error ? <details id="new-asset-error" className="hint hint-warn" open><summary>만들기 실패</summary><p>{error}</p></details> : null}
          {profileError !== null ? <div className="new-profile-error">
            <p className="hint hint-warn" role="status">게임 프로필 읽기 실패</p>
            <button type="button" className="btn btn-sm" onClick={retrySetup}>다시 시도</button>
            <details><summary>오류 상세</summary><p className="hint">{profileError}</p></details>
          </div> : profiles.length === 0 ? <p className="hint">연결된 게임 없음</p> : null}
          {!specialEffect && !modeling && !importing && roomWarning ? <p className="hint hint-warn">{roomWarning}</p> : null}
          {planned?.room && !batchMode && <p className="hint new-planned">{planned.room.game} · {planned.room.name} 방에서 온 요청</p>}
          {plannedAs && !batchMode ? <p className="hint new-planned">기획에서 온 요청 · 만들면 기획에 이어짐 <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setPlanned(undefined)}>잇지 않기</button></p> : null}
          {normal && kind === 'item' && kindForm.held && <p className="hint">{HELD_SIZE_HINT}</p>}
          {goalHint ? <p className="hint">{goalHint}</p> : null}
          {!batchMode && sameName ? <p className="hint hint-warn" role="status">{sameName}</p> : null}
          {normal && !batchMode && libraryDesignName && defaultName && !name.trim() ? <p className="hint">자동 이름 · {defaultName}</p> : null}
          {normal && !batchMode && libraryDesignName && !defaultName?.startsWith(libraryDesignName + ' ') ? <p className="hint">원본 이름 · {libraryDesignName}</p> : null}
          {normal && templateLeft && request.trim() && kind === 'prop' ? <p className="hint hint-warn">템플릿 글 수정됨 · {templateLeft}</p> : null}
          {normal && defaultsOff.length ? <p className="hint">검사: 라이브러리 기본으로 시작 · {offSummary(defaultsOff)}</p> : null}
          {normal && !background && batchWhy ? <p className="hint" id="new-batch-why">{batchWhy}</p> : null}
          {note ? <p className="hint hint-warn" role="status">{note}</p> : null}
        </div>
        {normal ? <div>
          <button type="button" className="new-start" popoverTarget="new-start-menu" aria-label="시작할 그림 고르기" disabled={busy}>
            {portraitSource ? <div className="new-design-preview">
              {portraitSource.preview && <img src={portraitSource.preview} alt={portraitSource.name} />}
              <span>전신 참고 · {portraitSource.ref.version}판</span>
            </div> : design && startCut ? <DesignPicture selected={design} cut={startCut} png={designPicture} />
              : pasted ? <img src={pasted.preview} alt={pasted.from ? `시작 그림 · ${pasted.from.label}` : '붙여넣은 시작 그림'} /> : <>시작할 그림{pixel || background ? <><br />끌어 놓기</> : null}</>}
          </button>
          <div id="new-start-menu" className="new-menu up" popover="auto" role="group" aria-label="시작할 그림 목록">
            {pixel || background ? <label className="btn new-file">파일 고르기<input type="file" accept="image/*" onChange={(event) => {
              if (event.currentTarget.files?.length) readPicture(event.currentTarget.files[0])
              event.currentTarget.value = ''
            }} /></label> : null}
            <DesignInput root={root} outputs={background ? [] : designOutputs} selected={design} onChange={edit(setDesign)}
              paste={pixel || background ? { picture: pasted, onPicture: edit(setPastedPicture), beginRead: beginPictureRead } : undefined} designs={libraryDesigns} showPreview={false} showCuts={false} preservePng={background} />
            {design && !design.propPicture && design.choice.pick ? <section aria-label="참고 그림 설정"><PicturePickFields set={design.set} pick={design.choice.pick}
              onPick={edit((cuts: NonNullable<DesignSelection['choice']['pick']>) => setDesign({ ...design, choice: { ...design.choice, pick: cuts } }))} /></section> : null}
          </div>
        </div> : <span />}
        <div className="new-ask-main">
          {normal && batchMode ? <div id="new-batch" tabIndex={-1}><BatchRows rows={batchRows} onChange={setBatchRows} busy={busy} outcomes={outcomes} nameOf={batchNameOf} duplicateWarnings={batchPlan.duplicateWarnings}
            styleSettings={styleEnabled ? { styles: availableStyles, labelFor: styleLabelFor } : undefined} /></div>
            : showsRequest ? <textarea id="new-request" className="input textarea" aria-label={normal ? '요청 글' : layersEffect || uiSet ? '요청 글 (선택)' : '말로 요청 (선택)'} maxLength={normal ? undefined : 300} value={request}
              placeholder={uiSet ? '예: 이끼 낀 돌로 만든 창과 단추. 비우면 기본 그림으로 시작합니다.' : dots ? '어떤 배경인지 한두 문장. 예: 달밤의 숲, 멀리 산과 폐허' : background ? '배경 시안 요청. 고른 그림은 참고로 쓰고, 글을 비우면 그림판에서 시작합니다.' : normal ? characterStart ? '비우면 고른 그림을 시안으로 넣습니다' : '무엇을 그릴지 한두 문장. 예: 횃불을 든 고블린 정찰병' : layersEffect ? '예: 발밑에 푸른 마법진이 돌고 빛 가루가 오른다' : '예: 푸른 불꽃이 튀는 맞은 자리'}
              onChange={(e) => setRequest(e.target.value)} /> : null}
          <div className="new-chips">
            {!batchMode ? <label className="new-chip"><b>이름</b><input id="new-name" aria-label={nameHint} title={nameHint} maxLength={specialEffect ? 40 : undefined}
              placeholder={namePlaceholder} value={name} onChange={(e) => setName(e.target.value)} /></label> : null}
            {/* W65: every way of making but a picture import takes the game. */}
            {!importing ? <div className="new-chip"><label htmlFor="new-profile"><b>게임</b></label>
              <select id="new-profile" aria-label="게임 프로필" value={gameId} disabled={busy} onChange={(e) => edit(chooseGame)(e.target.value)}>
                {profiles.map((p) => <option key={p.gameId} value={p.gameId ?? ''}>{profileText(p, kind, profiles)}</option>)}
                <option value="">고르지 않음</option>
              </select></div> : null}
            {!background && !uiSet && styleField}
            {!importing && !background ? paletteField : null}
            {pixelCharacter && !portrait ? <label className="new-chip"><b>목표</b>
              <select aria-label={goalWords.title} title={withModel ? '모형 단계를 넣습니다.' : '모형 단계를 뺍니다.'} disabled={busy} value={goal} onChange={(e) => edit(pickGoal)(e.target.value === 'move' ? 'move' : 'stand')}>
                <option value="move">{goalWords.move.label}</option>
                <option value="stand">{goalWords.stand.label}</option>
              </select></label> : null}
            {usesAi ? <label className="new-chip"><b>시안</b>
              <select aria-label="시안 수" disabled={busy} value={count} onChange={(e) => edit(setDesignCount)(Number(e.target.value))}>
                {Array.from({ length: 9 }, (_, i) => <option key={i} value={i + 1}>{designCountText(i + 1, pick.both && !painting)}</option>)}
              </select></label> : null}
            {normal && !background ? <div className="new-count" role="group" aria-label="만들 개수">
              <button type="button" className="new-chip" aria-pressed={!batchMode} disabled={busy} onClick={() => edit(pickBatch)(false)}>하나만</button>
              <button type="button" className="new-chip" aria-pressed={batchMode} disabled={busy || !batchable} aria-describedby={batchWhy ? 'new-batch-why' : undefined}
                onClick={() => edit(pickBatch)(true)}>여러 개 한꺼번에</button>
            </div> : null}
          </div>
        </div>
        <div className="new-go">
          <p id="new-asset-why" className={error || (why && !busy) ? 'hint hint-warn' : 'hint'}>{error ? <a href="#new-asset-error">만들기 실패 · 자세히</a>
            : fix ? <a href={`#${fix.id}`} onClick={() => {
              if (fix.sel) setSel(fix.sel)
              window.setTimeout(() => {
                const field = document.getElementById(fix.id)
                field?.scrollIntoView({ block: 'nearest' })
                field?.focus()
              })
            }}>{barWords}</a> : (!busy && sceneState.warning) || barWords}</p>
          <span className="run-split" id="new-ai" tabIndex={-1}>
            <button type="button" ref={go} className="btn-primary new-bar-go" title="⌘Enter" aria-describedby="new-asset-why" disabled={why !== null}
              onClick={() => void (effectSet ? makeSet() : batchMode ? makeMany() : make())}>
              {pixelCharacter ? busy ? '만드는 중…' : !usesAi ? '에셋 만들기' : batchMode ? `${batchPlan.entries.length}개 만들기 · ${workerLabel}` : `시안 요청 · ${workerLabel}` : barLabel}
            </button>
            {usesAi ? <RunPopover label="AI와 모델 고르기" className="ws-next" arrow>
              <RunChoiceFields pick={pick} toolLabel="시안을 그릴 AI" toolId="new-tool" />
              <p className="hint">비우면 기본 계정과 모델</p>
              {pick.why && <p className="hint hint-warn">{pick.why}</p>}
            </RunPopover> : null}
          </span>
        </div>
      </div>
    </div>
  )
}
