import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BACK_FORM_KEY, batchEntries, FRESH_BATCH, keepBatch, keepForm, keepPick, keptForm, pickKey, resentChange, routeTableChange, runBatch, styleKey, styleRef, type BatchDrafts, type BatchOutcome, type BatchRow, type DesignStart, type EffectMode, type MadeNotice, type PickDrafts, type TableChange } from './libraryModel'
import { BatchRows } from './BatchRows'
import type { OpenTarget } from './Library'
import { ASSET_BODY_EXAMPLES, bodyPlan, type BodyExample, type StartBody } from '../../shared/bodyPlan'
import { bodySizeLine, bodySizeSummary, gameSizeProblem, type BodyGameSize } from '../../shared/bodySize'
import type { BodyPlanList } from '../../shared/mannequinLibrary'
import { PICTURE_SET_LABEL, type AssetOutputChoice } from '../../shared/assetInputs'
import type { AssetRow } from '../../shared/api'
import { DIRECTION_SET_LABELS, DIRECTION_SETS, directionSetWhy, type DirectionSetName } from '../../shared/rig'
import { paintSettingsProblem } from '../../shared/paint'
import { gameLabel, NO_PROFILE_DEFAULTS, type StageDefaults } from '../../shared/stages'
import { KIND_CARDS, PROP_FINISH_STAGE, PROP_LAYERS_STAGE, type KindId, type M6aKind } from '../../shared/kinds'
import { roomCompatibilityWarning } from '../../shared/profileCompatibility'
import type { EffectTemplate } from '../../shared/effectLayerTemplates'
import { EFFECT_LAYERED_START, EffectLayeredFields, effectLayeredRequestFor, type EffectLayeredChoice } from './EffectLayeredFields'
import { boardForHeight, type CharacterSize, type LibraryDesign, type RigBody } from '../../shared/stageSetup'
import { wordJosa, wordRo } from '../../shared/korean'
import { exitSetClash, type ExitSetRow } from '../../shared/exitSets'
import { boxWallWords, isBoxWall, joinedTilesetWords, tilesetJoinsMaterials, tilesetJoinsShape, type CoverPlan, type TileKindSettings } from '../../shared/tileKinds'
import { offForNewAsset, offSummary } from '../../shared/checkSettings'
import { RunAccountFields, RunToolField, saveTool, useRunChoice } from '../common/RunChoice'
import { RUN_TOOL_LABELS } from '../../shared/runs'
import { EMPTY_KIND_FORM, KindFields, kindSettings, type KindForm } from './KindFields'
import { layeredRequestFor, ONE_PICTURE, PropLayeredFields, type PropLayeredChoice } from './PropLayeredFields'
import type { PropTemplate } from '../../shared/propTemplates'
import { EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE } from '../../shared/effects/editor'
import type { StartShape } from '../../shared/startShapes'
import { EffectThumb } from '../effects/EffectThumb'
import { valueStageEffect } from '../effects/valueStageEffect'
import { EffectPicture } from '../effects/EffectPicture'
import { openPathEditor } from '../effects/pathNav'
import { useEffectSetNav } from '../effects/effectSetNav'
import { setNameFor } from '../effects/EffectSetTemplateFields'
import type { SetTemplateId } from '../../shared/effectSets'
import { startRequestedValueCandidates } from '../effects/startRequestedValueCandidates'
import { DesignInput, DesignPreview, NewStyleField, PicturePickFields, uniquePrefix, type DesignSelection, type StartingPicture } from './InputFields'
import { characterViewpoint } from '../../shared/mannequin'
import { DRAW_RANGES, FACE_VISIBILITY, PORTRAIT_VIEWS, isPortrait, POSE_LABELS, poseChoice, poseGuide, type ArmInitialPose, type CharacterComposition, type PoseChoice } from '../../shared/initialPose'
import type { CharacterGoal } from '../../shared/characterTasks'
import { NewCharacterHeader } from './NewCharacterHeader'
import { InitialArmPreview } from './InitialArmPreview'
import { BodyPlanThumb } from './BodyPlanThumb'
import { buildTile, doorWallChoices, doorWallFits, EMPTY_TILE, TileFields, tileKind } from './TileFields'
import { nameFromRequest } from '../stage/words'
import { useFocusCount, useProfileRefresh } from '../useFocus'
import { SCENE_DIRECTIONS, type SceneDirectionId, type SceneView } from '../../shared/scene'
import { DIRECTION_WORDS } from '../scene/sceneValues'
import type { PaletteListReply } from '../../shared/palettes'
import { lastPaletteKey, paletteOptions, pickedPalette, profilePaletteProblem, propPaletteKey, type PaletteOption } from './paletteField'
import type { LibraryStyle, StyleImageRef, StyleListItem, StyleRef } from '../../shared/styles'
import { sameEdit } from './styleLibraryModel'
import { PixelSizeFields, PixelSizePreview } from '../common/PixelSize'
import { pixelSizeProblem, type CharacterSizeFields } from '../../shared/pixelSize'
import { openTilesetStart } from '../workspace/tileTabs'
import { hasTestMap } from '../../shared/tileTestMap'
import { COVER_MATERIAL_NOTE, coverFirst, coverMaterialName as coverMaterialNameOf, coverMaterialSettings } from './coverFirst'
import { MaterialRepeatPreview, MaterialViewPreview } from './MaterialPreview'
import './w79NewAsset.css'

export interface SketchCharacterFields {
  bodyPlan: { id: string; version: number }
  name: string
  request: string
}

/** One section of the screen: its name and what it is for on the left, its fields on the right. */
function Section({ title, note, children }: { title: string; note?: string | null; children: React.ReactNode }): React.JSX.Element {
  return (
    <section className="new-sec" aria-label={title}>
      <div className="new-sec-h">
        <h2>{title}</h2>
        {note ? <p className="hint">{note}</p> : null}
      </div>
      <div className="new-sec-b">{children}</div>
    </section>
  )
}

// ── 새 에셋 만들기 ─────────────────────────────────────────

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

const DIRECTION_NAMES = Object.keys(DIRECTION_SETS) as DirectionSetName[]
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

export interface AskPick { n: number; kind: KindId; effectMode: EffectMode; method?: string; batch?: boolean; doorWall?: string }

/** W66g 리뷰 1: what stays off while assets are being made, and why. */

/** A saved form to come back to (「시작 모양 관리」, 「선으로 모양 그리기」): the library opens on this screen to take it. */
export const hasBackForm = (): boolean => sessionStorage.getItem(BACK_FORM_KEY) !== null

/**
 * W66 (U6b): 「새 에셋 만들기」 as a screen of its own, apart from the list: the old side form's fields, laid out in sections
 * (종류 → 그림 방식 → 공통 설정 → 만들 것 → 종류별 설정) with 「그만두기」 and the make button in a bar that stays put.
 * The library keeps it mounted while the list shows (`hidden`), so what was picked stays as the side form's did.
 */
export function NewAssetScreen({ hidden, libraryName, onCancel, onBusy, root, bodies, characters, names, onMade, onMadeMany, onRedoMaterial, initialDesign, initialBody, onNewBodySketch, ask, paletteRev, styleRev, savedStyle, onNewStyle }: {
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
  initialDesign?: DesignSelection; initialBody?: SketchCharacterFields; onNewBodySketch: () => void
  /** W65, W66g: the kind (and table) the list asks for: 「새 묶음 만들기」 or 「남은 줄 고치기」. */
  ask: AskPick | null
  /** W66 리뷰 1: changes when a palette was imported or removed in the 팔레트 tab. */
  paletteRev: number
  styleRev?: number
  savedStyle?: LibraryStyle | null
  onNewStyle?: () => void
}): React.JSX.Element {
  const [back] = useState(() => initialBody || initialDesign ? null : takeBackForm())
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
  const specialEffect = valueEffect || effectSet || layersEffect
  const [effectChoice, setEffectChoice] = useState<EffectLayeredChoice>(EFFECT_LAYERED_START)
  const [effectTemplate, setEffectTemplate] = useState<EffectTemplate | null>(null)
  const [method, setMethod] = useState<(typeof METHODS)[number]>('픽셀')
  const [glb, setGlb] = useState<string | null>(null)
  const [sceneView, setSceneView] = useState<SceneView>('top-down')
  const [eightDirections, setEightDirections] = useState(false)
  const [sceneBase, setSceneBase] = useState<SceneDirectionId | null>(null)
  const [file, setFile] = useState<string | null>(null)
  const [tileForm, setTileForm] = useState(EMPTY_TILE)
  const [outputs, setOutputs] = useState<AssetOutputChoice[]>([])
  const [libraryDesigns, setLibraryDesigns] = useState<LibraryDesign[]>([])
  const [selectedDesign, setDesign] = useState<DesignSelection | null>(initialDesign ?? null)
  const [pastedPicture, setPastedPicture] = useState<StartingPicture | null>(null)
  const [kindForm, setKindForm] = useState<KindForm>(EMPTY_KIND_FORM)
  // M37b: 소품의 「한 장 그림 / 레이어로 만들기」와 고른 템플릿.
  const [propChoice, setPropChoice] = useState<PropLayeredChoice>(ONE_PICTURE)
  const [propTemplate, setPropTemplate] = useState<PropTemplate | null>(null)
  /** W66 (At1-1): the request the picked template filled in, and the template left with that request changed. */
  const [templateText, setTemplateText] = useState<{ name: string; request: string } | null>(null)
  const [templateLeft, setTemplateLeft] = useState<string | null>(null)
  // W66 리뷰 7: what was typed for each kind outlives the form (opening a made asset replaces it); see `keepForm`.
  const [kept] = useState(() => keptForm(root))
  const keptHere = kept.drafts[pickKey({ kind: back?.kind ?? 'character', effectMode: back?.effectMode ?? 'frames' })]
  const [request, setRequest] = useState(back?.request ?? initialBody?.request ?? keptHere?.request ?? '')
  const [name, setName] = useState(back?.name ?? initialBody?.name ?? keptHere?.name ?? '')
  const [profiles, setProfiles] = useState<StageDefaults[]>([])
  const [gameId, setGameId] = useState<string>('')
  const [bodyValue, setBodyValue] = useState(initialBody ? `plan:${initialBody.bodyPlan.id}@${initialBody.bodyPlan.version}` : 'biped')
  const [directionSet, setDirectionSet] = useState<DirectionSetName | ''>('')
  const [composition, setComposition] = useState<CharacterComposition>(back?.composition ?? { range: 'full', face: 'visible' })
  const portrait = kind === 'character' && method === '픽셀' && isPortrait(composition)
  const [goal, setGoal] = useState<CharacterGoal>('move')
  const [pickedPose, setPickedPose] = useState<PoseChoice>()
  const [armPose, setArmPose] = useState<ArmInitialPose>()
  const pickPose = (next?: PoseChoice): void => {
    setPickedPose(next)
    setArmPose(undefined)
  }
  const [description, setDescription] = useState('')
  const [designCount, setDesignCount] = useState(3)
  // W91 ④: the plan version a picked 시안's character uses, offered in 몸 틀 (see `bodyChoices`).
  const [startPlan, setStartPlan] = useState<{ id: string; version: number } | null>(null)
  /** W91 리뷰 2-4: when the person last changed 몸 틀, 모형 or 방향 세트 by hand, and the picked 시안 already applied. */
  const bodyEditAt = useRef(0)
  const appliedStart = useRef<StartingPicture['from'] | null>(null)
  const editBody = (): void => { bodyEditAt.current = Date.now() }
  const [mannequinReference, setMannequinReference] = useState(false)
  const pixel = !specialEffect && method === '픽셀'
  const painting = !specialEffect && method === '2D 그림'
  const styleEnabled = pixel || painting
  const pasted = pixel ? pastedPicture : null
  const acceptsPropPicture = kind === 'prop' && method === '픽셀'
  const design = selectedDesign?.propPicture && !acceptsPropPicture ? null : selectedDesign
  const hasStartingPicture = !!(design || pasted)
  const designOutputs = acceptsPropPicture ? outputs : outputs.filter((row) => row.kind !== 'prop' || row.version?.stageId !== PROP_FINISH_STAGE)
  const pick = useRunChoice(painting ? 'none' : 'pair')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [size, setSize] = useState<SizeForm>({ width: '', height: '', characterHeight: '' })
  const [ownHeight, setOwnHeight] = useState(false)
  const [timesTyped, setTimesTyped] = useState('')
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

  useEffect(() => {
    if (!valueEffect || effectStart !== 'template') return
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
  }, [root, valueEffect, effectStart])

  // Read again after a refused request: the game may have written a newer profile meanwhile.
  const loadProfiles = useCallback(async (active: () => boolean = () => true): Promise<void> => {
    const r = await window.aixelStageSetup.listProfiles(root)
    if (!active()) return
    setProfileError(r.ok ? null : r.error)
    if (!r.ok) return
    setProfiles(r.profiles)
    // 1-2: the profile picked last time, so an asset made without opening 「더 정하기」 goes to the same game.
    const last = localStorage.getItem(LAST_PROFILE_KEY)
    setGameId((id) => r.profiles.some((p) => p.gameId === id) ? id
      : last !== null && (last === '' || r.profiles.some((p) => p.gameId === last)) ? last : r.profiles[0]?.gameId ?? '')
  }, [root])
  // M52-7, W65, W66 (At1-6): switching kind or effect way keeps what was typed for the kind left and gives back what was
  // typed for the kind come back to; text never moves to another kind (`keepPick`).
  const switchTo = (to: { kind?: KindId; effectMode?: EffectMode }): void => {
    const kept = keepPick({ kind, effectMode, name, request }, to, drafts)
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
    setError(null)
  }
  // W66 리뷰 7: the form as it is now, for when it is made again; an asset made from it clears only its own kind's text.
  const hereKey = pickKey({ kind, effectMode })
  useEffect(() => {
    keepForm(root, { drafts: { ...drafts, [hereKey]: { name, request } }, batches: { ...batches, [hereKey]: { rows: batchRows, outcomes } } })
  }, [root, drafts, batches, hereKey, name, request, batchRows, outcomes])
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
    keepForm(root, { drafts: { ...drafts, [hereKey]: { name: '', request: '' } }, batches: { ...batches, [hereKey]: { rows: batchRows, outcomes } } })
    onMade(target)
  }
  const pickKind = (id: KindId): void => switchTo({ kind: id })
  const saveBackForm = (): void => {
    const shape = shapes.find((s) => s.id === shapeId)
    sessionStorage.setItem(BACK_FORM_KEY, JSON.stringify({
      kind, effectMode, effectStart, request, name, composition,
      ...(paletteChoice?.gameId === gameId ? { palette: { gameId, value: paletteChoice.value } } : {}),
      ...(effectStart === 'template' && shape ? { shape: { id: shape.id, name: shape.name } } : {})
    } satisfies BackForm))
  }
  const pickEffectMode = (id: EffectMode): void => switchTo({ effectMode: id })
  useEffect(() => {
    if (!ask) return
    switchTo({ kind: ask.kind, effectMode: ask.effectMode })
    const askedMethod = METHODS.find((m) => m === (ask.method === '가져온 그림 세트' ? PICTURE_SET_LABEL : ask.method))
    if (askedMethod) setMethod(askedMethod)
    if (ask.batch !== undefined) setBatch(ask.batch)
    askedWall.current = ask.doorWall ?? null
  }, [ask?.n])
  // W96: the wall set a 문틀 벌 was asked for, picked once the outputs list has it.
  const askedWall = useRef<string | null>(null)
  useEffect(() => {
    const wall = askedWall.current && outputs.find((row) => row.assetId === askedWall.current && row.boxWall && row.version)
    if (!wall) return
    askedWall.current = null
    setTileForm((form) => ({ ...form, doorWall: wall }))
  }, [outputs, ask?.n])
  const chooseGame = (id: string): void => {
    localStorage.setItem(LAST_PROFILE_KEY, id)
    if (id !== gameId) {
      // W96: a 문틀 벌's wall set seen another way than the new game is let go (its list hides it there too).
      const next = profiles.find((profile) => profile.gameId === id) ?? null
      setTileForm((form) => ({ ...form, size: '', view: '', capHeight: '', ...(!doorWallFits(form.doorWall, next) && { doorWall: null }) }))
      setKindForm((form) => ({ ...form, tileSize: '', view: '' }))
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
    pickPose()
    setDescription('')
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
      pickPose()
      setDescription('')
    }
    if (start.directionSet) setDirectionSet(start.directionSet)
  }, [startFrom, kind])
  const body = choices.find((c) => c.value === bodyValue) ?? choices[0]
  const partRig = body.partRig ?? ''
  // A body plan (사람형, 네발 or another) may take the 모형 stage; 직접 구성 and no rig take none.
  const modelable = !portrait && partRig !== '' && body.value !== 'custom'
  const withModel = goal === 'move' && modelable
  const pickGoal = (next: CharacterGoal): void => { editBody(); setGoal(next) }
  const primaryBodies = ['biped', 'quadruped', 'fish', 'vehicle'].map((id) =>
    choices.find((c) => c.value === id || c.bodyPlan?.id === id))
  const extraBody = !primaryBodies.includes(body)
  const preview = choicePlan(body)
  // A profile's camera takes precedence over its older view field.
  const topView = !characterViewpoint(chosen, {}).singleOnly
  const choice = poseChoice(body.partRig, goal, !topView, pickedPose)
  const armEditable = body.value === 'biped' && !portrait && !mannequinReference && !hasStartingPicture
  const drawnArms = armEditable ? armPose : undefined
  const pose = drawnArms ?? (choice === 'custom' ? { description: description.trim() } : choice)
  const effectivePose = portrait || mannequinReference || hasStartingPicture ? undefined : pose
  const characterStart = kind === 'character' && method === '픽셀' && design?.choice.pick?.design ? design.choice : null
  const chosenShape = effectStart === 'template' ? shapes.find((shape) => shape.id === shapeId) : null
  const pixelCharacter = kind === 'character' && method === '픽셀'
  const count = designCount
  const bodyName = body.name ?? '캐릭터'
  const libraryDesignName = pasted?.from?.name.trim()
  const sourceName = characterStart && !request.trim() ? `${characterStart.name ?? '그림'} 픽셀` : null
  const defaultName = layersEffect ? (effectChoice.start === 'template' ? effectTemplate?.name : null) ?? '새 레이어 이펙트'
    : valueEffect ? nameFromRequest(request).slice(0, 40) || chosenShape?.name || '새 값 이펙트'
    : libraryDesignName ? numberedName(libraryDesignName, new Set(names.map((name) => name.trim())), 2)
    : pixelCharacter ? sourceName ?? numberedName(bodyName, new Set(names)) : nameFromRequest(request) || (pasted ? '붙여넣은 그림' : '')
  const typed = sizeFrom(size, ownHeight && (!pixelCharacter || !portrait))
  const sizeBase = chosen ?? NO_PROFILE_DEFAULTS
  const tile = tileKind(kind) ? buildTile(kind, tileForm, chosen, palette.colors) : null
  // M54: two material sides join into the first 시안 in the app; no AI run, and the request may stay empty.
  const tileset = tile?.settings.kind === 'tileset' ? tile.settings.tileset : null
  // W83 W2: a 16-piece tileset by a 경계 모양 (a material over a material or 「빈 곳」) makes no AI run either: it opens on
  // 맵 칠하기 and asks the AI from its 「16조각」 tab.
  const shapeStart = !!tileset && tileset.layout === 16 && tilesetJoinsShape(tileset) && !!tileForm.upperAsset
    && (tileset.lower.source === 'empty' ? tile!.inputs.length === 1 : tile!.inputs.length === 2 && !!tileForm.lowerAsset)
  const joined = tileset && tileForm.upperAsset && (shapeStart || (tilesetJoinsMaterials(tileset) && tile!.inputs.length === 2 && tileForm.lowerAsset))
    ? { upper: tileForm.upperAsset.name, lower: tileForm.lowerAsset && tileset.lower.source !== 'empty' ? tileForm.lowerAsset.name : '빈 곳' } : null
  const joinedWords = joined && tile?.settings.kind === 'tileset' ? joinedTilesetWords(joined.upper, joined.lower, tile.settings.tileset.layout) : null
  // W84 덮개 (가): an upper material described in words over 「빈 곳」 is made as a material first (its design run), and the
  // cover is made from it once its 마무리 is confirmed (`coverFirst.ts`). The request may stay empty: the words say it.
  const cover = coverFirst(tileset)
  const coverMaterialName = cover ? coverMaterialNameOf(cover.upper.description) : ''
  // W95: a box wall says its material in its own field, so the request may stay empty; a material asset becomes the
  // first 시안 in the app (no AI run), as two joined materials do.
  const boxWall = tile?.settings.kind === 'wall' && isBoxWall(tile.settings.wall) ? tile.settings.wall : null
  const wallWords = boxWall ? boxWallWords(boxWall.material.source === 'words' ? boxWall.material.description.trim() : tileForm.wallAsset?.name ?? '') : null
  // W96: a door set is drawn by the app from its wall set and leaf material; its name and request come from the wall set.
  const doorWords = tile?.settings.kind === 'door' && tileForm.doorWall ? { request: `${tileForm.doorWall.name} 문틀`, name: `${tileForm.doorWall.name} 문틀` } : null
  const appStart = !!joined || (!!boxWall && !!tileForm.wallAsset) || tile?.settings.kind === 'door'
  const madeRequest = request.trim() || joinedWords?.request || wallWords?.request || doorWords?.request || ''
  const madeName = name.trim() || defaultName || joinedWords?.name || wallWords?.name || doorWords?.name || ''
  // W65 (종합 9): two assets made from like requests got the same name; say so before making, the name stays the person's.
  const sameName = !effectSet && madeName && names.includes(madeName)
    ? '같은 이름 있음' : null
  // A layered effect keeps only the canvas; its frame fields are fixed (m38 3-1).
  const made = tile ?? (kind === 'character' ? null
    : kindSettings(kind as M6aKind, layersEffect ? { ...kindForm, frameCount: '1', durationMs: '1000', loop: true } : kindForm, chosen))
  // W96: a 문틀 벌's set name is its own; a door frame prop may not take one a 문틀 벌 has.
  const exitSet = made?.settings.kind === 'door' ? made.settings.door.exitSet : made?.settings.kind === 'prop' ? made.settings.prop.exitSet : undefined
  const exitSetTaken = exitSet && (made?.settings.kind === 'door' || made?.settings.kind === 'prop')
    ? exitSetClash(outputExitSets(outputs), exitSet, made.settings.kind) : null
  const other = made && exitSetTaken && !made.why ? { ...made, why: '벌 이름 겹침 · 다른 이름으로' } : made
  const prop = made?.settings.kind === 'prop' ? made.settings.prop : null
  const matchingWalls = prop
    ? doorWallChoices(outputs, chosen).filter(({ boxWall }) => boxWall?.view === prop.view && boxWall.tileSize === prop.tileSize) : []
  const recommendDoor = matchingWalls.length ? () => {
    pickKind('door')
    setTileForm((form) => ({ ...form, doorWall: matchingWalls.length === 1 ? matchingWalls[0] : null }))
  } : undefined
  const roomWarning = other ? roomCompatibilityWarning(chosen, other.settings) : null
  const typedHeight = typed && typed !== 'missing' ? typed.characterHeight : null
  const typedBoard = typed && typed !== 'missing' && typed.width !== undefined && typed.height !== undefined ? { width: typed.width, height: typed.height } : null
  const autoBoard = boardForHeight(sizeBase, typedHeight ?? sizeBase.characterHeight)
  const pixelSizeGame = chosen?.tileSize ? { name: gameLabel(chosen), tileSize: chosen.tileSize } : null
  const sizePreview = { ...(typedBoard ?? autoBoard), characterHeight: typedHeight ?? sizeBase.characterHeight }
  const partialBoard = (size.width === '') !== (size.height === '')
  const sizeWhy = typedHeight === null ? null : partialBoard
    ? '캔버스 가로와 세로를 모두 적거나 모두 비워 주세요.' : pixelSizeProblem(sizePreview)
  const startCut = design?.choice.pick?.design ?? (design && { direction: design.set.baseDirection, frame: 0 })
  const sizePicture = pasted?.preview ?? (startCut ? design?.set.directions
    .find(({ id }) => id === startCut.direction)?.frames[startCut.frame]?.png : null)
  const selectedPicture = design && startCut ? <DesignPreview key={`${design.choice.version.hash}/${startCut.direction}/${startCut.frame}`} root={root} selected={design} cut={startCut} /> : null
  const currentHeight = typedHeight ?? chosen?.characterHeight ?? NO_PROFILE_DEFAULTS.characterHeight
  // W75 size: a plan with a game size says what it fits and takes this character's multiple.
  const bodyGameSize = kind === 'character' && !portrait ? choiceGameSize(body) : null
  const gameSize = portrait || (ownHeight && bodyGameSize?.size.measure === 'height') ? null : bodyGameSize
  const times = gameSize ? typedTimes(timesTyped, gameSize.size.measure) : null
  const timesWhy = times !== null && typeof times === 'object' ? times.why : null
  const sizeTimes = typeof times === 'number' ? times : undefined
  const heightHint = typedHeight === null && (!chosen || chosen.referenceHeight === null)
    ? `기본 키 ${currentHeight}px` : `키 ${currentHeight}px`
  const effectPick = layersEffect ? effectLayeredRequestFor(effectChoice, effectTemplate) : { why: null }
  const pickEffectTemplate = useCallback((template: EffectTemplate | null, options?: { refresh: boolean }): void => {
    setEffectTemplate(template)
    if (!template || options?.refresh) return
    setKindForm((form) => ({ ...form, frameWidth: String(template.canvas.width), frameHeight: String(template.canvas.height) }))
    setRequest(template.request)
  }, [])
  const importing = !specialEffect && method === PICTURE_SET_LABEL
  const modeling = !specialEffect && method === '3D'
  const sceneWhy = kind === 'character' ? null : '3D는 지금 캐릭터만 만들 수 있습니다.'
  const glbFileName = glb?.split(/[\/\\]/).at(-1) ?? ''
  const glbName = glbFileName.replace(/\.glb$/i, '')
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
  const choosePropLayered = useCallback((choice: PropLayeredChoice): void => {
    setPropChoice(choice)
    if (choice.layered) setKindForm((form) => form.exitFrame ? { ...form, exitFrame: false } : form)
  }, [])
  // A kind or setting that rules 2D out puts the choice back on 픽셀, so a disabled pill never stays pressed.
  useEffect(() => {
    if ((painting && paintWhy) || (modeling && sceneWhy)) setMethod('픽셀')
  }, [painting, paintWhy, modeling, sceneWhy])
  // 3D import: a profile's camera fixes the view; without one the person picks it, the direction count and the base.
  const openedView: SceneView = chosen ? chosen.camera ?? (chosen.view === 'side' ? 'side' : 'top-down') : sceneView
  const openedSet = SCENE_DIRECTIONS[openedView].slice(0, openedView === 'side' ? 1 : eightDirections ? 8 : 4) as SceneDirectionId[]
  const openedBase = sceneBase && openedSet.includes(sceneBase) ? sceneBase : openedSet[0]
  const setWhy = (set: DirectionSetName): string | null => (chosen ? directionSetWhy(chosen, partRig !== '', set, withModel) : null)
  const directions = !portrait && topView && directionSet && setWhy(directionSet) === null ? directionSet : undefined
  const { camera } = characterViewpoint(chosen, { directionSet: directions, partRig: body.partRig })
  const guide = poseGuide(pose, camera, body.partRig, body.bodyPlan?.id, composition)
  const blockedText = topView ? DIRECTION_NAMES.flatMap((set) => {
    const reason = setWhy(set)
    return reason ? [`${DIRECTION_SET_LABELS[set]}${wordJosa(DIRECTION_SET_LABELS[set], '은', '는')} 고를 수 없습니다: ${reason}.`] : []
  }).join(' ') : ''
  // M20 11: the default's keys this kind and method would show; the others stay in the default, not counted here.
  const defaultsOff = offForNewAsset(checkDefaults ?? [], kind, modeling)
  const moreWords = [
    // W65 리뷰 7: the name the asset gets (typed, from the request, or the joined tileset's), first so the one line shows it.
    cover ? `재질 이름 ${coverMaterialName || '설명에서'}` : madeName ? `이름 ${madeName}` : '이름은 요청 글에서',
    // W66g 리뷰 9: the AI and its account sit folded here, so the line says them.
    ...(!specialEffect && !importing && !modeling && !hasStartingPicture && !appStart ? [pick.both ? 'Codex와 agy' : RUN_TOOL_LABELS[pick.choice.tool], pick.choice.account ?? '기본 계정'] : []),
    ...(kind === 'character' ? [
      // W75real2-10: a plan with a game size says its measure, as the 몸 틀 line does.
      typedHeight === null && gameSize ? bodySizeSummary({ ...gameSize.size, times: sizeTimes ?? gameSize.size.times }, sizeBase.characterHeight)
        : typedHeight === null ? `키는 ${chosen && chosen.referenceHeight !== null ? '게임 기준' : '기본'} ${currentHeight}px`
        : typedBoard ? `키 ${typedHeight}px · 캔버스 ${typedBoard.width}×${typedBoard.height}px` : `키 ${typedHeight}px`,
      directions ? DIRECTION_SET_LABELS[directions] : '방향 그림 없음'] : []),
    // The palette is in its own box above; its long name comes after the folded values.
    ...(painting ? [] : [paletteWhy ? '팔레트 확인 필요' : palette.short]),
    ...(defaultsOff.length ? [`검사 ${offSummary(defaultsOff)}`] : [])
  ].join(' · ')
  // W66 (U6a): the table makes assets the way the one-asset form does with no starting picture: a design run each.
  const batchable = !specialEffect && !importing && !modeling && !hasStartingPicture && !appStart && !cover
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
  const requestWhy = !madeRequest && !characterStart && !pasted && !cover && !boxWall && tile?.settings.kind !== 'door' ? '요청 글 필요' : null
  const why = effectSet ? (busy ? '만드는 중입니다…' : null) : layersEffect ? (busy ? '만드는 중입니다…' : paletteWhy ?? (
    [...madeName].length > 40 ? '이름 · 40자까지'
      : [...request.trim()].length > 300 ? '요청 글 · 300자까지'
      : effectPick.why ?? other?.why ?? null
  )) : valueEffect ? (busy ? '만드는 중입니다…' : paletteWhy ?? (
    [...madeName].length > 40 ? '이름 · 40자까지'
      : [...request.trim()].length > 300 ? '요청 글 · 300자까지'
      : effectStart === 'template' ? shapeError ?? (chosenShape ? null : '시작 모양 선택 필요') : null
  )) : modeling ? (busy ? '3D 모델 검사 중' : glb ? null : 'GLB 파일 선택 필요')
    : importing ? (busy ? '그림을 읽는 중입니다…' : file ? null : 'PNG 또는 그림 세트 선택 필요')
    : (painting ? null : paletteWhy) ?? (styleEnabled && needsCommonStyle ? styleProblem : null)
    ?? (mannequinReferenceProblem && (!batchMode || batchPlan.entries.some((row) => !row.assetId)) ? mannequinReferenceProblem : null)
    ?? (batchMode ? batchPlan.why : layeredPick.why ?? tile?.why ?? requestWhy) ?? (
      typed === 'missing' && !other ? '캐릭터 키 필요'
        : sizeWhy && !other ? sizeWhy
        : timesWhy && !other ? timesWhy
        : (painting ? paintWhy : null) ?? layeredPick.why ?? other?.why ?? (busy ? '만드는 중입니다…' : hasStartingPicture || appStart ? null : pick.why)
    )

  // W65 (종합 2): the button says when it calls an AI, and which.
  const makeLabel = layersEffect ? '레이어 이펙트 만들기 · 편집기 열기' : valueEffect ? (request.trim() ? '만들고 Codex 후보 3개 요청' : '값 이펙트 만들기')
    : modeling ? 'GLB 가져오기' : importing ? '그림 세트 가져오기'
    : hasStartingPicture || appStart ? '에셋 만들기' : cover ? `재질부터 만들기 · ${pick.both ? 'Codex와 agy' : RUN_TOOL_LABELS[pick.choice.tool]}` : `${batchMode ? `${batchPlan.entries.length}개 만들기` : '에셋 만들기'} · ${pick.both ? 'Codex와 agy' : RUN_TOOL_LABELS[pick.choice.tool]}`

  const make = async (): Promise<void> => {
    if (why) return
    setBusy(true)
    setError(null)
    try {
      if (layersEffect && other && effectPick.layered) {
        const made = await window.aixelStageSetup.createAsset({
          root, assetInputs: [], name: madeName, request: request.trim(), gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion,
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
          root, name: madeName, request: description, gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion,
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
      if (modeling && glb) {
        const result = await window.aixelScene.importGlb({
          root, file: glb, name: name.trim() || glbName, profileId: chosen?.gameId ?? null,
          view: chosen ? null : sceneView, eightDirections: openedView !== 'side' && eightDirections, baseDirection: openedBase
        })
        if (!result.ok) return setError(result.error)
        setGlb(null)
        setName('')
        madeOne({ assetId: result.value.assetId, stageId: '01-model' })
        return
      }
      if (importing && file) {
        const result = await window.aixelStageSetup.importPictureSet({ root, path: file, name, kind })
        if (!result.ok) return setError(result.error)
        madeOne({ assetId: result.assetId, stageId: '01-import' })
        return
      }
      if (cover) {
        const description = cover.upper.description.trim()
        const material = await createOne({ name: coverMaterialName, request: description }, coverMaterialSettings(cover), {
          tileSize: cover.tileSize, view: cover.view, layout: cover.layout, ...(cover.motion && { motion: cover.motion }),
          name: name.trim(), request: request.trim(), gameId: chosen?.gameId ?? null,
          ...(chosen?.profileVersion === undefined ? {} : { profileVersion: chosen.profileVersion }),
          ...(palette.ref === undefined ? {} : { palette: palette.ref })
        })
        if (!material.ok) {
          setError(material.error)
          return void loadProfiles()
        }
        const started = await startDesign(material.assetId)
        setRequest('')
        setName('')
        madeOne({ assetId: material.assetId, stageId: '01-design', note: started.ok ? COVER_MATERIAL_NOTE : `재질을 만들었습니다. 시안 요청은 보내지 못했습니다: ${started.error}` })
        return
      }
      const made = await makeOne({ name: madeName, request: madeRequest })
      if (!made.ok) {
        setError(made.error)
        return void loadProfiles()
      }
      setRequest('')
      setName('')
      setBodyValue('biped')
      setGoal('move')
      pickPose()
      setDescription('')
      setDesignCount(3)
      setMannequinReference(false)
      setPastedPicture(null)
      setStartPlan(null)
      setDirectionSet('')
      setSize({ width: '', height: '', characterHeight: '' })
      setOwnHeight(false)
      if (shapeStart && tileset) openTilesetStart(root, made.assetId, tileset)
      madeOne({ assetId: made.assetId, stageId: '01-design', note: made.note ?? undefined })
    } finally {
      setBusy(false)
    }
  }

  /** One asset from the form's settings and this name and request, with its design run started (none for a start picture). */
  const makeOne = async (entry: BatchRow): Promise<{ ok: true; assetId: string; note: string | null } | { ok: false; error: string }> => {
    const made = await createOne(entry)
    if (!made.ok) return made
    const started = await startDesign(made.assetId)
    return { ok: true, assetId: made.assetId, note: started.ok ? null : `에셋은 만들었습니다. 시안 요청은 보내지 못했습니다: ${started.error}` }
  }

  /** `settings`: made as another kind than the form's (W84: a cover's upper material, with no inputs). */
  const createOne = async (entry: BatchRow, settings?: TileKindSettings, coverPlan?: CoverPlan): Promise<{ ok: true; assetId: string } | { ok: false; error: string }> => {
    if (styleEnabled && entry.style === undefined && styleProblem) return { ok: false, error: styleProblem }
    const pickedStyle = styleEnabled ? entry.style === undefined ? commonStyleRef : entry.style : null
    const assetInputs = settings ? [] : [...(tile?.inputs ?? []), ...(design ? [design.choice] : [])]
    const asked = { root, assetInputs, name: entry.name, request: entry.request, gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion,
      ...(styleEnabled ? { styleRef: pickedStyle ? styleRef(pickedStyle) : null } : {}),
      ...(pasted ? pasted.from ? { startingDesign: pasted.from.pick } : { startingPng: pasted.png } : {}),
      ...(painting || palette.ref === undefined ? {} : { palette: palette.ref }) }
    const made = other
      ? await window.aixelStageSetup.createAsset({ ...asked, coverPlan, settings: settings ?? other.settings, ...(painting ? { method: 'paint' } : {}),
        ...(acceptsPropPicture && palette.propRef ? { propPalette: palette.propRef } : {}),
        ...(layeredPick.layered ? { layered: layeredPick.layered } : {}) })
      : await window.aixelStageSetup.createCharacter({ ...asked, goal, composition, initialPose: effectivePose, size: typed === 'missing' ? null : typed, partRig: partRig || undefined, bodyPlan: body.bodyPlan, bodyExample: body.example?.id, directionSet: directions, mannequin: withModel,
        mannequinReference: !portrait && mannequinReference, ...(sizeTimes === undefined ? {} : { sizeTimes }) })
    if (!made.ok) return made
    if (!hasStartingPicture && !appStart) saveTool(pick.choice.tool, pick.offerBoth ? pick.both : undefined)
    return { ok: true, assetId: made.assetId }
  }

  /** The made asset's design run (none for a start picture); 리뷰 3: a batch line asks again with this alone. */
  const startDesign = async (assetId: string): Promise<DesignStart> => {
    if (hasStartingPicture || appStart) return { ok: true }
    const started = await window.aixelRuns.startRun({
      target: { root, assetId, stageId: '01-design' },
      task: painting ? { kind: 'method', payload: { kind: 'paint-design', count } } : { kind: 'stage', design: { count } },
      worker: { type: 'cli', choice: pick.choice },
      seenDraftHash: null,
      ...(pick.both && !painting ? { withAgy: true } : {})
    })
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
  const makeSet = async (): Promise<void> => {
    if (why) return
    setBusy(true)
    setError(null)
    try {
      const made = await window.aixelEffectSets.create(root, { template: setTemplate, name: setNameFor(name, setTemplate), gameId: chosen?.gameId ?? null })
      if (!live.current) return
      if (!made.ok) return setError(made.error)
      effectNav?.openSet(made.value.file.setId)
    } finally {
      if (live.current) setBusy(false)
    }
  }
  useEffect(() => { onBusy(busy) }, [busy])
  useEffect(() => () => onBusy(false), [])

  const kindLabel = KIND_CARDS.find((card) => card.id === kind)?.label ?? '에셋'
  // The side form's last branch: a request made with the AI (or from a start picture), not a special effect or an import.
  const normal = !specialEffect && !importing && !modeling
  const usesAi = normal && !hasStartingPicture && !appStart
  const showsPalette = (normal && !painting) || valueEffect || layersEffect
  // W66 (U6b): 「여러 개 한꺼번에」 keeps its place and says why it is off.
  // W83 W2: a tileset by a 경계 모양 says where it opens (W83 qmap: 맵 칠하기 in every view).
  const startWords = boxWall ? '재질로 시작' : tile?.settings.kind === 'door' ? '벽 세트로 시작' : !shapeStart || !tileset ? '두 재질 합치기' : hasTestMap(tileset) ? '맵 칠하기로 시작' : '경계 모양으로 시작'
  const batchWhy = batchable ? null : hasStartingPicture ? '시작할 그림 · 하나씩' : appStart ? `${startWords} · 하나씩` : cover ? '재질부터 · 하나씩' : null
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
  const batchWords = [`${batchPlan.entries.length}개`, `줄마다 시안 ${count}장`,
    ...Array.from(batchStyleCounts, ([label, count]) => `${label} ${count}줄`)].join(' · ')
  const fixTarget = !pixelCharacter || !why || busy ? null
    : why === paletteWhy ? 'new-palette-hint'
    : why === styleProblem ? 'new-style-status'
    : why === mannequinReferenceProblem ? 'new-mannequin-reference-problem'
    : batchMode && why === batchPlan.why ? 'new-batch-why'
    : why === requestWhy ? 'new-request'
    : why === sizeWhy || why === timesWhy || why === '캐릭터 키 필요' ? 'new-size'
    : why === pick.why ? 'new-ai' : null
  const barWords = busy ? (modeling || importing ? why : '만드는 중…') : why ?? (
    effectSet || specialEffect || modeling || importing ? ''
      : hasStartingPicture ? '고른 그림으로 시작' : appStart ? startWords
      : cover ? '위 재질부터 시안 3장 · 확정 뒤 덮개'
      : batchMode ? batchWords
      : styleEnabled && selectedStyle
        ? `시안 ${count}장 · ${selectedStyle.name} ${selectedStyle.version}판 ${pixel ? ` · 대표 그림 ${selectedStyle.representativeImages.length}장` : ''}`
        : `시안 ${count}장`)
  const paletteStatus = paletteWhy ?? [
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
    onSelect={(style) => setStyleChoice({ gameId, style })} onNew={onNewStyle} />

  const paletteField = showsPalette ? <>
    <label className="field-label" htmlFor="new-palette">팔레트</label>
    <select id="new-palette" className="input" value={paletteWhy ? '' : palette.value} disabled={paletteWhy !== null} aria-describedby="new-palette-hint"
      onChange={(e) => choosePalette(e.target.value)}>
      {paletteWhy ? <option value="">팔레트 확인 필요</option>
        : paletteChoices.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
    <div className="palette-strip" aria-hidden="true">
      {paletteWhy ? null : palette.colors?.map((color, i) => <span key={`${i}-${color}`} style={{ background: color }} />)}
    </div>
    <p className="hint" id="new-palette-hint" role="status">{paletteStatus}</p>
    {paletteWhy && paletteList ? <button type="button" className="btn" onClick={retrySetup}>다시 시도</button> : null}
  </> : painting ? <>
    <span className="field-label">팔레트</span>
    <p className="hint">팔레트 없음</p>
  </> : null

  const shapeColors = palette.colors
  const shapePreview = useMemo(() => chosenShape ? valueStageEffect({
    version: 2, id: chosenShape.id, name: chosenShape.name, description: '', layers: chosenShape.layers
  }, { game: shapeColors ?? undefined }) : null, [chosenShape, shapeColors])
  const settings = made?.settings
  let assetPreview: React.ReactNode = null
  if (valueDirect) {
    assetPreview = <button type="button" className="btn" aria-describedby="new-asset-why" disabled={why !== null}
      onClick={() => {
        saveBackForm()
        openPathEditor({
          use: 'effectShape', target: {
            kind: 'valueLayer', assetId: null, name: madeName,
            newEffect: { gameId: chosen?.gameId ?? null, profileVersion: chosen?.profileVersion, palette: palette.ref, request: request.trim() }
          }
        })
      }}>선으로 모양 그리기</button>
  } else if (valueEffect) {
    assetPreview = <EffectThumb effect={shapePreview} width={240} height={240}
      label={chosenShape?.name ?? '시작 모양 미리 보기'} empty="시작 모양을 고르면 여기에서 재생됩니다." />
  } else if (settings && !valueEffect && !effectSet) {
    switch (settings.kind) {
      case 'item': {
        const { size } = settings.item
        assetPreview = <><PixelSizePreview target={{ kind: 'item', width: size, height: size }} game={null} picture={sizePicture} /><span>{size}×{size}px</span></>
        break
      }
      case 'prop': {
        const { view, tileSize, footprint, heightAllowance } = settings.prop
        assetPreview = <><MaterialViewPreview view={view} /><span>{VIEW_WORDS[view]} · 바닥 {footprint.cols}×{footprint.rows}칸 · 한 칸 {tileSize}px{heightAllowance > 0 && ` · 위로 ${heightAllowance}칸`}</span></>
        break
      }
      case 'material': {
        const { view, tileSize, repeat } = settings.material
        assetPreview = <><div className="new-preview-diagrams"><MaterialViewPreview view={view} /><MaterialRepeatPreview repeat={repeat} /></div><span>{VIEW_WORDS[view]} · 한 칸 {tileSize}×{tileSize}px</span></>
        break
      }
      case 'tileset': {
        const { view, tileSize, layout } = settings.tileset
        assetPreview = <><MaterialViewPreview view={view} /><span>{VIEW_WORDS[view]} · 한 칸 {tileSize}×{tileSize}px · {layout}조각</span></>
        break
      }
      case 'wall': {
        const { view, tileSize } = settings.wall
        assetPreview = <><MaterialViewPreview view={view} /><span>{VIEW_WORDS[view]} · 한 칸 {tileSize}×{tileSize}px</span></>
        break
      }
      case 'door': {
        const { view, tileSize } = settings.door
        if (tileForm.doorWall) assetPreview = <><MaterialViewPreview view={view} /><span>{VIEW_WORDS[view]} · 한 칸 {tileSize}×{tileSize}px</span></>
        break
      }
      case 'effect': {
        const { frameWidth: width, frameHeight: height, frameCount } = settings.effect
        assetPreview = <><PixelSizePreview target={{ kind: 'effect', width, height }} game={null} picture={sizePicture} /><span>{width}×{height}px{!layersEffect && ` · ${frameCount}컷`}</span></>
        break
      }
    }
  }
  if (kind === 'door' && !assetPreview) {
    assetPreview = <p className="hint">벽 세트를 고르면 문틀 벌의 시점과 한 칸 크기가 여기에 표시됩니다.</p>
  }
  if (!pixelCharacter && (selectedPicture || pasted) && normal) {
    assetPreview = <>{selectedPicture ?? (pasted && settings?.kind !== 'item' && settings?.kind !== 'effect' &&
      <img src={pasted.preview} alt={pasted.from ? `시작 그림 · ${pasted.from.label}` : '붙여넣은 시작 그림'} />)}{assetPreview}</>
  }

  return (
    <div className="new-screen" hidden={hidden}>
      {pixelCharacter && !hidden && <NewCharacterHeader goal={goal} portrait={portrait} onGoal={pickGoal} standing={effectivePose === 't'}
        busy={busy} blocked={why !== null} pick={pick} onCancel={onCancel} onMake={() => void (batchMode ? makeMany() : make())}
        batchSize={batchMode ? batchPlan.entries.length : null} requests={usesAi ? (batchMode ? batchPlan.entries.length : 1) * (pick.both ? 2 : 1) : null} />}
      <div className="new-screen-scroll">
        <div className="new-screen-form">
          <div className="new-screen-head">
            <h1>새 에셋 만들기</h1>
            <p className="sub">라이브러리 · {libraryName}</p>
          </div>
          <aside className="new-kind-picker"><Section title="종류">
            <div className="pill-row">
              {KIND_CARDS.map((card) => (
                <button key={card.id} type="button" className="pill" aria-pressed={kind === card.id} disabled={busy || card.closedWhy !== null}
                  title={card.closedWhy ?? card.examples} onClick={() => pickKind(card.id)}>
                  {card.label}
                </button>
              ))}
            </div>
            {kind === 'effect' ? <>
              <div className="field-label">만드는 법</div>
              <div className="pill-row">
                {EFFECT_MODES.map(([id, label]) =>
                  <button key={id} type="button" className="pill" aria-pressed={effectMode === id} disabled={busy}
                    onClick={() => pickEffectMode(id)}>{label}</button>)}
              </div>
              <p className="hint">{EFFECT_MODES.find(([id]) => id === effectMode)?.[2]}</p>
            </> : null}
          </Section></aside>

          <main className="new-create-main">
          {!specialEffect ? <div className="new-method">
            <div className="new-method-row">
              <div className="pill-row" role="group" aria-label="그림 방식">
                {METHODS.filter((m) => m === '2D 그림' ? !paintWhy : m === '3D' ? !sceneWhy : true).map((m) => (
                  <button key={m} type="button" className="pill" aria-pressed={m === method} disabled={busy}
                    title={METHOD_HINTS[m]} onClick={() => { if (kind === 'prop' && m !== '픽셀') leavePropTemplate(); setMethod(m); setError(null) }}>
                    {m}
                  </button>
                ))}
              </div>
              <span className="hint">{METHOD_HINTS[method]}</span>
              {(paintWhy || sceneWhy) && <details className="new-method-help">
                <summary>다른 방식 안내</summary>
                <div>{paintWhy && <p>2D 그림 · {paintWhy}</p>}{sceneWhy && <p>3D · {sceneWhy}</p>}</div>
              </details>}
            </div>
            {modeling ? <div className="kind-fields scene-import-fields">
              <label>이름 (비우면 파일 이름)
                <input className="input" value={name} placeholder={glbName || '예: 여우'} onChange={(event) => setName(event.target.value)} />
              </label>
              <div className="pill-row">
                <button type="button" className="btn" onClick={() => void window.aixelScene.chooseGlb().then((path) => { if (path) { setGlb(path); setError(null) } })}>GLB 파일 고르기</button>
              </div>
              <p className="hint">{glb ? <span className="scene-import-filename" title={glbFileName}>{glbFileName}</span> : '자체 포함 GLB · 64 MiB까지'}</p>
              <details className="new-more">
                <summary>더 정하기 <span className="hint">{VIEW_WORDS[openedView]} · {openedSet.length}방향 · 기준 {DIRECTION_WORDS[openedBase]}</span></summary>
                <div className="kind-fields">
                  <label className="field-label" htmlFor="new-3d-view">시점</label>
                  <select id="new-3d-view" className="input" value={openedView} disabled={!!chosen}
                    onChange={(e) => { setSceneView(e.target.value as SceneView); setSceneBase(null) }}>
                    {(Object.keys(VIEW_WORDS) as SceneView[]).map((view) => <option key={view} value={view}>{VIEW_WORDS[view]}</option>)}
                  </select>
                  <p className="hint">{chosen ? `${gameLabel(chosen)} 시점` : '시점 직접 선택'}</p>
                  <label className="field-label" htmlFor="new-3d-count">방향 수</label>
                  <select id="new-3d-count" className="input" value={openedView === 'side' ? '1' : eightDirections ? '8' : '4'} disabled={openedView === 'side'}
                    onChange={(e) => { setEightDirections(e.target.value === '8'); setSceneBase(null) }}>
                    {openedView === 'side' ? <option value="1">한 방향</option> : <><option value="4">4방향</option><option value="8">8방향</option></>}
                  </select>
                  <p className="hint">{openedView === 'side' ? '오른쪽 한 방향' : '게임 등록은 4방향'}</p>
                  <label className="field-label" htmlFor="new-3d-base">기준 방향</label>
                  <select id="new-3d-base" className="input" value={openedBase} disabled={openedSet.length < 2} onChange={(e) => setSceneBase(e.target.value as SceneDirectionId)}>
                    {openedSet.map((id) => <option key={id} value={id}>{DIRECTION_WORDS[id]}</option>)}
                  </select>
                </div>
              </details>
            </div> : importing ? <div className="kind-fields">
              <label>이름 (비우면 파일이나 폴더 이름)
                <input className="input" value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              <div className="pill-row">
                {[false, true].map((folder) => <button key={String(folder)} type="button" className="btn"
                  onClick={() => void window.aixelStageSetup.choosePictureSet(folder).then((path) => { if (path) setFile(path) })}>
                  {folder ? '그림 세트 폴더 고르기' : 'PNG 한 장 고르기'}
                </button>)}
              </div>
              <p className="hint">{file ? file.split(/[\/\\]/).at(-1) : '그림 세트 폴더 · set.json + 컷 PNG'}</p>
            </div> : null}
          </div> : null}

          {pixelCharacter && <section className="new-character-stage" aria-label="캐릭터 설정">
              <div className="s01-preview">
                <strong>{guide.view}</strong>
                <div className="new-preview-picture" data-range={composition.range} data-face={composition.face}>
                  {selectedPicture ?? (pasted ? <img src={pasted.preview} alt={pasted.from ? `시작 그림 · ${pasted.from.label}` : '붙여넣은 시작 그림'} /> : armEditable ?
                    <div className="new-arm-preview">
                      <InitialArmPreview key={`${camera}-${choice}`} camera={camera} base={drawnArms?.base ?? (choice === 't' ? 't' : 'down')}
                        angles={drawnArms?.angles} label={body.label} disabled={busy} onChange={setArmPose} />
                    </div> : preview ? <BodyPlanThumb id={preview.id} version={preview.version} example={body.example} label={body.label}
                  preview={{ camera, rig: body.partRig, pose: portrait ? 'down' : mannequinReference ? 'reference' : choice, composition }} /> : null)}
                  {composition.face !== 'visible' && <span className="new-preview-face">얼굴 {FACE_VISIBILITY[composition.face]}</span>}
                </div>
                {composition.range !== 'face' && <span>{hasStartingPicture ? '시작할 그림의 자세 유지' : !preview ? '몸 틀을 고르면 예시가 보입니다.' : mannequinReference ? '마네킹 자세' : !drawnArms && choice === 'custom' ? '몸 틀 예시 · 설명한 자세는 시안에 반영' : guide.label}</span>}
              </div>
            <div className="new-character-tools">
            <div className="pill-row" role="group" aria-label="몸 틀 모양">
              {primaryBodies.map((c, index) => (
                <button key={index} type="button" className="pill" aria-label={c?.label} aria-pressed={c === body} disabled={busy || !c}
                  onClick={() => c && pickBody(c.value)}>{['사람형', '네발', '물고기', '탈것'][index]}</button>
              ))}
              <button type="button" className="pill" aria-pressed={extraBody} disabled={busy} onClick={() => !extraBody && pickBody('')}>직접 설명</button>
            </div>
            {extraBody && <>
              <div className="field-label">몸 틀 선택</div>
              <div className="body-thumbs" role="group" aria-label="몸 틀 선택" aria-describedby="new-part-rig-hint">
                {choices.filter((c) => !primaryBodies.includes(c)).map((c) => {
                  const plan = choicePlan(c)
                  return (
                    <button key={c.value} type="button" className="body-thumb-pick" aria-label={c.label} aria-pressed={c.value === body.value}
                      title={c.label} disabled={busy} onClick={() => pickBody(c.value)}>
                      {plan ? <BodyPlanThumb id={plan.id} version={plan.version} label={c.label} example={c.example} /> : null}
                      <span className="body-thumb-name">{c.label.replace(c.bodyPlan ? / \d+판 \(라이브러리\)$/ : / \(.+\)$/, '')}</span>
                      {c.example ? <span>예시</span> : null}
                      {c.label.endsWith(' (라이브러리)') && c.bodyPlan ? <span>{c.bodyPlan.version}판</span> : null}
                      <span className="body-thumb-selected" aria-hidden="true">선택됨</span>
                    </button>
                  )
                })}
              </div>
              <p className="hint body-hint" id="new-part-rig-hint">{body.hint}</p>
              <div className="pill-row">
                <button type="button" className="btn" disabled={busy} onClick={onNewBodySketch}>그림으로 새 몸 틀</button>
              </div>
            </>}
            <div className="new-framing">
              <label>그릴 범위 <select className="input" value={composition.range} disabled={busy}
                onChange={(e) => setComposition({ ...composition, range: e.target.value as CharacterComposition['range'] })}>
                {Object.entries(DRAW_RANGES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select></label>
              <label>얼굴 <select className="input" aria-label="얼굴" value={composition.face} disabled={busy}
                onChange={(e) => setComposition({ ...composition, face: e.target.value as CharacterComposition['face'] })}>
                {Object.entries(FACE_VISIBILITY).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select></label>
              {portrait && <label>보는 쪽 <select className="input" value={composition.view ?? 'front'} disabled={busy}
                onChange={(e) => setComposition({ ...composition, view: e.target.value as keyof typeof PORTRAIT_VIEWS })}>
                {Object.entries(PORTRAIT_VIEWS).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
              </select></label>}
            </div>
              {!portrait && <div className="s01-pose" role="group" aria-label="초기 자세">
                {!effectivePose ? <p>{hasStartingPicture ? '시작할 그림을 그대로 씁니다.' : '참고할 마네킹의 자세를 우선합니다.'}</p> : <>
                  <div className="pill-row">
                    {body.partRig === 'biped' && <>
                      {!topView && <button type="button" className="pill" disabled={busy} aria-pressed={!drawnArms && choice === 'stride'} onClick={() => pickPose('stride')}>{POSE_LABELS.stride}</button>}
                      <button type="button" className="pill" disabled={busy} aria-pressed={!drawnArms && choice === 't'} onClick={() => pickPose('t')}>팔 벌리기</button>
                      <button type="button" className="pill" disabled={busy} aria-pressed={!drawnArms && choice === 'down'} onClick={() => pickPose('down')}>팔 내리기</button>
                    </>}
                    <button type="button" className="pill" disabled={busy} aria-pressed={!drawnArms && choice === 'custom'} onClick={() => pickPose('custom')}>직접 설명</button>
                  </div>
                  {!drawnArms && choice === 'custom' ? <textarea aria-label="자세 설명" className="input textarea" disabled={busy} value={description}
                    placeholder={guide.instruction} onChange={(e) => setDescription(e.target.value)} /> : null}
                  <details className="new-pose-help">
                    <summary>자세 안내</summary>
                    {armEditable && <p>미리 보기에서 팔 끝을 끌거나 방향키로 움직입니다.</p>}
                    <p>{guide.instruction} {guide.visible}</p>
                    {!drawnArms && choice === 't' && <p>팔을 벌리면 부위를 나누기 쉽습니다. 팔을 내리고 서 있을 한 컷은 모형 자세로 그립니다.</p>}
                  </details>
                </>}
                <label className="check-line body-check">
                  <input type="checkbox" checked={mannequinReference} disabled={busy}
                    aria-describedby={mannequinReferenceProblem ? 'new-mannequin-reference-problem' : undefined}
                    onChange={(e) => setMannequinReference(e.target.checked)} />
                  마네킹 자세 참고{hasStartingPicture && ' (다시 요청할 때)'}
                </label>
                {mannequinReferenceProblem ? <p className="hint hint-warn" id="new-mannequin-reference-problem">{mannequinReferenceProblem}</p> : null}
              </div>}
            </div>
            <div className="new-character-goal">
            {portrait ? <p className="hint">그림을 손질한 뒤 PNG 파일로 저장할 수 있습니다.</p> : <div className="pill-row" role="group" aria-label="목표">
              <button type="button" className="pill" aria-pressed={goal === 'stand'} disabled={busy} onClick={() => pickGoal('stand')}>서 있기만</button>
              <button type="button" className="pill" aria-pressed={goal === 'move'} disabled={busy} onClick={() => pickGoal('move')}>움직임까지</button>
              <span className="hint">{withModel ? '모형 단계를 넣습니다.' : modelable ? '모형 단계를 뺍니다.' : '모형 단계에는 몸 틀이 필요합니다. 위에서 몸 틀을 고르세요.'}</span>
            </div>}
            </div>
          </section>}
          {!pixelCharacter && assetPreview && <div className="new-create-preview" aria-label={`${kindLabel} 미리 보기`}>{assetPreview}</div>}
          {normal && batchMode ? <BatchRows rows={batchRows} onChange={setBatchRows} busy={busy} outcomes={outcomes} nameOf={batchNameOf} duplicateWarnings={batchPlan.duplicateWarnings}
              styleSettings={styleEnabled ? { styles: availableStyles, labelFor: styleLabelFor } : undefined} /> : null}
          {error ? <details id="new-asset-error" className="hint hint-warn" open>
            <summary>만들기 실패</summary>
            <p>{error}</p>
          </details> : null}
          </main>
          <aside className="new-create-settings">
            {normal && design && !design.propPicture && design.choice.pick && <Section title="참고 그림 설정">
              <PicturePickFields set={design.set} pick={design.choice.pick}
                onPick={(pick) => setDesign({ ...design, choice: { ...design.choice, pick } })} />
            </Section>}
            <details id="new-create-settings">
              <summary>설정</summary>
          {importing ? <Section title="공통 설정">{styleField}</Section> : null}
          {/* W65: every way of making but a picture import takes the game. */}
          {!importing ? <Section title="공통 설정" note={batchMode ? '모든 줄에 적용' : null}>
            <div className="new-common w79-new-common">
              <div className="new-common-cell">
                <label className="field-label" htmlFor="new-profile">게임 프로필</label>
                <select id="new-profile" className="input" value={gameId} onChange={(e) => chooseGame(e.target.value)}>
                  {profiles.map((p) => <option key={p.gameId} value={p.gameId ?? ''}>{profileText(p, kind, profiles)}</option>)}
                  <option value="">고르지 않음</option>
                </select>
                {profileError !== null ? <>
                  <div className="pill-row">
                    <span className="hint hint-warn" role="status">게임 프로필 읽기 실패</span>
                    <button type="button" className="btn" onClick={retrySetup}>다시 시도</button>
                  </div>
                  <details className="new-profile-error">
                    <summary>오류 상세</summary>
                    <p className="hint">{profileError}</p>
                  </details>
                </> : <p className="hint">{[
                  profiles.length === 0 ? '연결된 게임 없음' : null,
                  kind === 'character' && !modeling ? heightHint : null,
                  kind === 'character' && chosen && normal ? VIEW_WORDS[camera] : null
                ].filter(Boolean).join(' · ')}</p>}
              </div>
              {!pixelCharacter && <div className="new-common-cell">
                {normal ? <RunToolField pick={pick} toolLabel="시안을 그릴 AI" toolId="new-tool" disabled={!usesAi} /> : null}
                {normal && !usesAi ? <p className="hint">AI 시안 없음</p> : null}
              </div>}
              <div className="new-common-cell">{styleField}</div>
              <div className="new-common-cell">{paletteField}</div>
            </div>
            {!specialEffect && !modeling && roomWarning ? <p className="hint hint-warn">{roomWarning}</p> : null}
            {normal ? <details className="new-more" id="new-size">
              <summary>{pixelCharacter ? '게임 크기' : '더 정하기'} <span className="hint" title={moreWords}>{moreWords}</span></summary>
              {!pixelCharacter && <div className="new-more-group">
                <h3>AI 계정과 모델</h3>
                <div className="run-choice"><RunAccountFields pick={pick} disabled={!usesAi} /></div>
                <p className="hint">{usesAi ? '비우면 기본 계정과 모델' : 'AI 시안 없음'}</p>
              </div>}
              {defaultsOff.length ? <p className="hint">검사: 라이브러리 기본으로 시작 · {offSummary(defaultsOff)}</p> : null}
              {kind === 'character' && !portrait ? (
                <div className="kind-fields">
                  <div className="new-more-group">
                    <h3>크기</h3>
                    <label className="check-line">
                      <input type="checkbox" checked={ownHeight} onChange={(e) => setOwnHeight(e.target.checked)} /> 이 캐릭터만 키 따로 정하기
                    </label>
                    {ownHeight ? <div className="size-own">
                      <PixelSizeFields fields={size} defaults={{ ...autoBoard, characterHeight: sizeBase.characterHeight }}
                        game={pixelSizeGame} onChange={setSize} />
                      <p className={sizeWhy ? 'hint hint-warn' : 'hint'} aria-live="polite">{sizeWhy ?? (typedHeight === null ? '캐릭터 키 필요'
                        : typedBoard ? `캔버스 ${typedBoard.width}×${typedBoard.height}px 고정`
                          : `키 ${typedHeight}px · 자동 캔버스 ${autoBoard.width}×${autoBoard.height}px`)}</p>
                      <PixelSizePreview target={sizeWhy ? { ...sizeBase.canvas, characterHeight: sizeBase.characterHeight } : sizePreview}
                        game={pixelSizeGame} picture={sizePicture} />
                    </div> : null}
                  </div>
                  {gameSize ? (
                    <div className="body-size" role="group" aria-label="게임 크기">
                      <p className="hint">{bodySizeLine(gameSize.label, { ...gameSize.size, times: sizeTimes ?? gameSize.size.times }, sizeBase.characterHeight)}</p>
                      <label className="size-field">
                        <span className="hint">사람 키의 배수</span>
                        <input className="input input-sm" inputMode="decimal" aria-label="사람 키의 배수" placeholder={String(gameSize.size.times)} disabled={busy}
                          value={timesTyped} onChange={(e) => setTimesTyped(e.target.value.replace(/[^0-9.]/g, ''))} />
                      </label>
                      <p className={timesWhy ? 'hint hint-warn' : 'hint'}>{timesWhy ?? `비우면 ${gameSize.size.times}배`}</p>
                    </div>
                  ) : null}
                  <div className="new-more-group">
                    <h3><label htmlFor="new-directions">방향 세트</label></h3>
                    <select id="new-directions" className="input" value={directions ?? ''} disabled={!topView} aria-describedby="new-directions-hint"
                      onChange={(e) => { editBody(); setDirectionSet(e.target.value as DirectionSetName | '') }}>
                      <option value="">만들지 않음</option>
                      {DIRECTION_NAMES.map((value) => (
                        <option key={value} value={value} disabled={setWhy(value) !== null}>{DIRECTION_SET_LABELS[value]}</option>
                      ))}
                    </select>
                    <p className="hint" id="new-directions-hint">
                      {topView ? [directions ? `4방향 · 기준 ${guide.direction}` : '한 방향', blockedText].filter(Boolean).join(' ') : '방향 세트 없음'}
                    </p>
                  </div>
                </div>
              ) : null}
            </details> : null}
          </Section> : null}

            </details>
          {specialEffect ? <Section title="이펙트 설정">
            {valueEffect ? <>
              <div className="field-label">시작 방식</div>
              <div className="pill-row">
                <button type="button" className="pill" aria-pressed={effectStart === 'direct'} onClick={() => setEffectStart('direct')}>직접 그리기</button>
                <button type="button" className="pill" aria-pressed={effectStart === 'template'} onClick={() => setEffectStart('template')}>템플릿에서 시작</button>
              </div>
              {effectStart === 'template' ? <div className="value-start-shapes" aria-label="시작 모양">
                <button type="button" className="pill value-create-shape" onClick={() => setEffectStart('direct')}>+ 새 모양 만들기</button>
                {shapes.map((shape) => <button key={shape.id} type="button" className="pill" aria-pressed={shape.id === shapeId}
                  onClick={() => setShapeId(shape.id)}><EffectPicture layers={shape.layers} palettes={{ game: palette.colors ?? undefined }} />
                  <span>{shape.name}{shape.builtin ? '' : ' · 내가 만듦'}</span>
                </button>)}
              </div> : null}
              <p className="hint">만든 모양은 값 편집기의 「시작 모양으로 저장」에서 다시 쓸 수 있습니다.</p>
              {effectStart === 'template' && shapeGone && !shapeId ? <p className="hint hint-warn">시작 모양 삭제됨 · {shapeGone}</p> : null}
              {effectStart === 'template' ? <div className="pill-row">
                <button type="button" className="btn" disabled={!effectNav || busy} onClick={() => {
                  saveBackForm()
                  effectNav?.openStartShapes()
                }}>시작 모양 관리</button>
              </div> : null}
            </> : null}
            {layersEffect ? <EffectLayeredFields root={root} choice={effectChoice} width={kindForm.frameWidth} height={kindForm.frameHeight}
              onChange={setEffectChoice} onTemplate={pickEffectTemplate} onSize={({ width, height }) => setKindForm((form) => ({ ...form, frameWidth: width, frameHeight: height }))} /> : null}
            {effectSet ? <KindFields kind="effect" form={kindForm} onChange={setKindForm} profile={chosen} characters={characters}
              effectSet={{ name, template: setTemplate, onTemplate: setSetTemplate }} /> : null}
          </Section> : null}

          {normal && !pixelCharacter ? <Section title={`${kindLabel} 설정`}>
            {tileKind(kind) ? <TileFields root={root} kind={kind} onRedoMaterial={onRedoMaterial} form={tileForm} onChange={setTileForm} profile={chosen} profiles={profiles} outputs={outputs} exitSetTaken={exitSetTaken} /> : <>
              {layeredProp ? <PropLayeredFields root={root} choice={propChoice} onChange={choosePropLayered} onTemplate={pickPropTemplate} /> : null}
              <KindFields kind={kind as M6aKind} form={kindForm} onChange={setKindForm} profile={chosen} characters={characters} layered={layeredProp && propChoice.layered} exitSetTaken={exitSetTaken} onRecommendDoor={recommendDoor} />
            </>}
          </Section> : null}
          </aside>
        </div>
      </div>
      {normal ? <div className="new-create-inputs" role="group" aria-label="만들 것">
        <div className="new-batch-pick" role="group" aria-label="만들 개수">
          <div className="pill-row">
          <button type="button" className="pill" aria-pressed={!batchMode} disabled={busy} onClick={() => pickBatch(false)}>하나만</button>
          <button type="button" className="pill" aria-pressed={batchMode} disabled={busy || !batchable} aria-describedby="new-batch-why"
            onClick={() => pickBatch(true)}>여러 개 한꺼번에</button>
          </div>
          {usesAi && <label>시안 수 <select aria-label="시안 수" className="input" disabled={busy} value={count} onChange={(e) => setDesignCount(Number(e.target.value))}>
            {Array.from({ length: 9 }, (_, i) => <option key={i} value={i + 1}>{i + 1}장</option>)}
          </select></label>}
          <span id="new-batch-why" className="hint new-batch-why">{batchWhy ?? ''}</span>
        </div>
        {!batchMode && <div className="new-one">
          <div>
            <label className="field-label" htmlFor="new-name">
              이름 (비우면 {pixelCharacter || libraryDesignName ? '자동으로 지음' : '요청 글에서 지음'})
            </label>
            <input
              id="new-name"
              className="input"
              placeholder={defaultName ? `비우면 「${defaultName}」${wordRo(defaultName)} 지음` : '예: 고블린 정찰병'}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            {libraryDesignName && defaultName && !name.trim() ? <p className="hint" style={{ overflowWrap: 'anywhere' }}>자동 이름 · {defaultName}</p> : null}
            {libraryDesignName && !defaultName?.startsWith(libraryDesignName + ' ') ? <p className="hint" style={{ overflowWrap: 'anywhere' }}>원본 이름 · {libraryDesignName}</p> : null}
            {sameName ? <p className="hint hint-warn">{sameName}</p> : null}
          </div>
          <div>
            <label className="field-label" htmlFor="new-request">
              요청 글
            </label>
            <textarea id="new-request" className="input textarea" placeholder={characterStart ? '비우면 고른 그림을 시안으로 넣습니다' : '무엇을 그릴지 한두 문장. 예: 횃불을 든 고블린 정찰병'} value={request} onChange={(e) => setRequest(e.target.value)} />
          </div>
        </div>}
        <DesignInput root={root} outputs={designOutputs} selected={design} onChange={setDesign}
          paste={pixel ? { picture: pasted, onPicture: setPastedPicture } : undefined} designs={libraryDesigns} showPreview={false} showCuts={false} />
        {templateLeft && request.trim() && kind === 'prop' ? <p className="hint hint-warn">템플릿 글 수정됨 · {templateLeft}</p> : null}
      </div> : null}

      {specialEffect ? <div className="new-create-inputs new-effect-inputs" role="group" aria-label="만들 것">
        <div className="new-one">
          <div><label>이름 <input className="input" maxLength={40} value={name} placeholder={valueEffect || layersEffect ? defaultName : '템플릿 이름'} onChange={(event) => setName(event.target.value)} /></label>
          {sameName && <p className="hint hint-warn" role="status">{sameName}</p>}</div>
          {valueEffect || layersEffect ? <div>
            <label>{layersEffect ? '요청 글 (선택)' : '말로 요청 (선택)'} <textarea className="input textarea" maxLength={300} value={request}
              placeholder={layersEffect ? '예: 발밑에 푸른 마법진이 돌고 빛 가루가 오른다' : '예: 푸른 불꽃이 튀는 맞은 자리'} onChange={(event) => setRequest(event.target.value)} /></label>
            <p className="hint">{layersEffect ? '레이어 그림 요청에 포함' : 'Codex 값 후보 3개'}</p>
          </div> : null}
        </div>
      </div> : null}

      <div className="new-bar">
        <div className="new-bar-in">
          {pixelCharacter ? <span>막힘 {why && !busy || error ? 1 : 0} · 알림 {batchMode ? batchPlan.duplicateWarnings.length : sameName ? 1 : 0}</span>
            : <button type="button" className="btn" disabled={busy} onClick={onCancel}>그만두기</button>}
          <p id="new-asset-why" className={error || (why && !busy) ? 'hint hint-warn new-bar-words' : 'hint new-bar-words'}>{error ? <a href="#new-asset-error">만들기 실패 · 자세히</a>
            : fixTarget ? <a href={`#${fixTarget}`} onClick={() => {
              let parent = document.getElementById(fixTarget)?.parentElement
              while (parent) {
                if (parent instanceof HTMLDetailsElement) parent.open = true
                parent = parent.parentElement
              }
            }}>{barWords}</a> : barWords}</p>
          {pixelCharacter ? <span className="hint">⌘Enter</span> : <button type="button" className="btn-primary new-bar-go" aria-describedby="new-asset-why" disabled={why !== null}
            onClick={() => void (effectSet ? makeSet() : batchMode ? makeMany() : make())}>
            {barLabel}
          </button>}
        </div>
      </div>
    </div>
  )
}
