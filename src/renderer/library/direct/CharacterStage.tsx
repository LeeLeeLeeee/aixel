import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { BodyExample } from '../../../shared/bodyPlan'
import { bodySizeCells, bodySizeLine, bodySizeSummary, type BodyGameSize } from '../../../shared/bodySize'
import { boardForReach, CHARACTER_ROLES, GUESSED_UP, reachCut, reachCutWords, ROLE_IDS, roleHeight, roleShare, type BodyReach, type CharacterRole } from '../../../shared/characterRole'
import { initialDrawPose } from '../../../shared/drawPose'
import {
  ARM_ENDS, DRAW_RANGES, FACE_VISIBILITY, initialArmAngles, PORTRAIT_VIEWS, portraitView, POSE_LABELS, poseGuide, readArmAngles,
  type ArmInitialPose, type CharacterComposition, type PoseChoice
} from '../../../shared/initialPose'
import { modelView, poseKeys, resolvePose, type AssetViewpoint, type MannequinFit, type MannequinPose, type MannequinTemplate } from '../../../shared/mannequin'
import { cameraFor } from '../../../shared/mannequinModel'
import { createMannequinReach } from '../../../shared/mannequinReach'
import { pixelsToCells, type PixelSizeGame } from '../../../shared/pixelSize'
import { DIRECTION_SET_LABELS, DIRECTION_SETS, type DirectionSetName } from '../../../shared/rig'
import { boardForHeight } from '../../../shared/stageSetup'
import type { StageDefaults } from '../../../shared/stages'
import { TagValue } from '../../workspace/effects/HandleTags'
import { PixelSizeFields, PixelSizePreview } from '../../common/PixelSize'
import { BodyPlanThumb } from '../BodyPlanThumb'
import { characterFacts, type CharacterContext, type CharacterForm } from './characterForm'
import { CELLS, drawFigure, figurePlan, handSpot, paintFigure, partBounds, type Bounds, type Figure } from './figure'
import { measureReach, NOT_ARM } from './reach'
import { Beside, Choices, clamp, DirectStage, Grip, Part, Pills, Tag, type Look, type Scene } from './stage'
import { viewpointScene } from './viewpoint'

type Range = CharacterComposition['range']
type PortraitSide = keyof typeof PORTRAIT_VIEWS
const RANGES: readonly Range[] = ['full', 'upper', 'face']
const FACES = Object.entries(FACE_VISIBILITY) as [CharacterComposition['face'], string][]
const SIDES = (Object.entries(PORTRAIT_VIEWS) as [PortraitSide, { label: string }][]).map(([id, { label }]) => [id, label] as const)
const CAMERAS: readonly AssetViewpoint[] = ['side', 'quarter', 'top-down']
const DIRECTION_NAMES = Object.keys(DIRECTION_SETS) as DirectionSetName[]
/** 끄는 동안 정면을 360도로 두어 옆(270도)까지 한 방향으로 이어집니다. */
const turned = (azimuth: number): number => (azimuth === 0 ? 360 : azimuth)

export interface BodyCard {
  value: string
  label: string
  hint: string
  partRig?: CharacterContext['body']['partRig']
  example?: BodyExample
  bodyPlan?: { id: string; version: number }
  /** 그림으로 보일 몸 틀. 몸 틀 없음과 직접 구성은 null입니다. */
  plan: { id: string; version: number | null } | null
}

export interface CharacterStageProps {
  value: CharacterForm
  onChange: (value: CharacterForm) => void
  sel: string | null
  onSel: (sel: string | null) => void
  busy: boolean
  context: CharacterContext & { body: BodyCard }
  /** 앞에 보일 몸 틀과 「더 보기」에 놓을 나머지. */
  primary: readonly (BodyCard | undefined)[]
  others: readonly BodyCard[]
  onBody: (value: string) => void
  onNewBodySketch: () => void
  startPicture: string | null
  base: StageDefaults | { characterHeight: number; canvas: { width: number; height: number } }
  tile: PixelSizeGame | null
  /** 몸 틀의 게임 크기(사람 키의 배수). 없으면 키를 px로 정합니다. */
  gameSize: { label: string; size: BodyGameSize } | null
  size: { why: string | null; words: string; times: number | undefined; timesWhy: string | null; board: { width: number; height: number; characterHeight: number }; auto: { width: number; height: number } }
  referenceWhy: string | null
  children?: ReactNode
}

interface Shape { figure: Figure | null; src: string; all: Bounds; head: Bounds; standing: Bounds; rects: Record<Range, Bounds> }
const STAND_IN: Bounds = { left: 26, right: 70, top: 7, bottom: 90 }

function shapeOf(plan: MannequinTemplate | null, view: MannequinFit['view'], pose: MannequinPose, face: CharacterComposition['face'], held?: MannequinFit): Shape {
  const figure = plan && drawFigure(plan, view, pose, held)
  const find = (test: RegExp): Bounds | null => figure && partBounds(figure, (id) => test.test(id))
  const all = find(/./) ?? STAND_IN
  const head = find(/^(head|muzzle|snout|jaw|beak)$/) ?? { left: all.left + (all.right - all.left) * 0.25, right: all.right - (all.right - all.left) * 0.25, top: all.top, bottom: all.top + (all.bottom - all.top) * 0.35 }
  const torso = find(/^(torso|chest|spine|body|neck|head|arm_[lr]_(up|lo)|hand_[lr])$/) ?? all
  const hip = find(/^(pelvis|hips)$/)
  const small = { left: head.left - 4, right: head.right + 4, top: head.top - 4, bottom: head.bottom + 2 }
  const waist = hip ? hip.top + 2 : all.top + (all.bottom - all.top) * 0.55
  return {
    figure, src: figure ? paintFigure(figure, face) : '', all, head, standing: find(NOT_ARM) ?? all, rects: {
      full: { left: 0, right: CELLS, top: 0, bottom: CELLS },
      upper: { left: torso.left - 3, right: torso.right + 3, top: head.top - 4, bottom: Math.max(waist, small.bottom + 8) },
      face: small
    }
  }
}

const mix = (a: Bounds, b: Bounds, t: number, bottom: number): Bounds =>
  ({ left: a.left + (b.left - a.left) * t, right: a.right + (b.right - a.right) * t, top: a.top + (b.top - a.top) * t, bottom })
function rectAt({ full, upper, face }: Shape['rects'], y: number): Bounds {
  if (y <= upper.bottom) return mix(face, upper, clamp((y - face.bottom) / (upper.bottom - face.bottom), 0, 1), y)
  return mix(upper, full, clamp((y - upper.bottom) / (full.bottom - upper.bottom), 0, 1), y)
}

/** 모형을 놓을 네모. 키를 끄는 동안에만 커지거나 작아지고, 놓으면 화면에 맞춥니다. */
function place({ W, H, free }: Pick<Look<unknown>, 'W' | 'H' | 'free'>) {
  const size = Math.min(H - 194, 520), foot = H / 2 + size / 2 - 40, side = size * (free?.grow ?? 1)
  const k = side / CELLS, x = W / 2 - side / 2, y = foot + (6 * size) / CELLS - side
  return { k, side, x, y, X: (v: number) => x + v * k, Y: (v: number) => y + v * k }
}

const ARM_FIELDS = (plan: MannequinTemplate) => poseKeys(plan).filter(({ unit, part }) => unit === '°' && /^arm_[lr]_(up|lo)$/.test(part))

/** 고른 팔의 각도. 숫자를 누르면 적습니다. */
function ArmAngles({ side, plan, pose, disabled, onPose }: { side: 'l' | 'r'; plan: MannequinTemplate; pose: MannequinPose; disabled: boolean; onPose: (pose: MannequinPose) => void }): React.JSX.Element {
  const arm = side === 'l' ? '왼팔' : '오른팔'
  return <div role="group" aria-label={`${arm} 각도`}>
    <span className="hint">{arm}</span>
    {ARM_FIELDS(plan).filter(({ part }) => part.startsWith(`arm_${side}_`)).map(({ key, part, label, min, max }) => {
      const name = `${part.endsWith('up') ? '위팔' : '아래팔'} ${label}`
      return <div key={key} className="new-angle"><span>{name}</span>
        <TagValue label={`${arm} ${name}`} disabled={disabled} number={{ unit: '°', value: Math.round(pose[key] ?? 0), min, max, save: (value) => onPose({ ...pose, [key]: value }) }} />
      </div>
    })}
  </div>
}

/** 새 캐릭터: 틀로 그릴 범위, 몸으로 시점, 손으로 초기 자세, 옆의 자로 키를 정합니다. */
export function CharacterStage(props: CharacterStageProps): React.JSX.Element {
  const { value, onChange, sel, onSel, busy, context, primary, others, onBody, onNewBodySketch, startPicture, base, tile, gameSize, size, referenceWhy, children } = props
  const { body } = context
  const plan = useMemo(() => (startPicture ? null : figurePlan(body.plan, body.example)), [startPicture, body.plan?.id, body.plan?.version, body.example])
  const kept = useMemo(() => new Map<string, Shape>(), [plan])
  const factsOf = (form: CharacterForm) => characterFacts(form, context)
  /** 누르거나 가리키거나 끄는 팔. 그 팔의 각도만 보입니다. */
  const [arm, setArm] = useState<string | null>(null)
  useEffect(() => { if (sel !== 'pose') setArm(null) }, [sel])

  const poseOf = (form: CharacterForm, view: MannequinFit['view']): MannequinPose => {
    if (!plan) return {}
    const { choice, arms, portrait } = factsOf(form)
    if (arms) return resolvePose(plan, initialArmAngles(plan, view, arms))
    return resolvePose(plan, initialDrawPose(plan, view, choice === 't' && !portrait && !form.mannequinReference))
  }
  const restView = (form: CharacterForm): MannequinFit['view'] => {
    const { portrait, camera } = factsOf(form)
    return (portrait ? portraitView(form.composition)?.view : null) ?? modelView(camera, body.partRig)
  }
  /** 손을 끄는 동안의 배율. 팔을 벌려도 모형이 작아지지 않습니다. */
  const held = useMemo<{ fit?: MannequinFit }>(() => ({}), [plan])
  const shapeNow = ({ value: form, free, drag }: Look<CharacterForm>): Shape => {
    const view = free?.azimuth === undefined ? restView(form) : { azimuth: free.azimuth % 360, elevation: free.elevation }
    const pose = poseOf(form, view), fit = drag?.startsWith('hand:') ? held.fit : undefined
    const key = JSON.stringify([view, pose, form.composition.face, !!fit])
    const found = kept.get(key)
    if (found) return found
    const shape = shapeOf(plan, view, pose, form.composition.face, fit)
    if (kept.size > 24) kept.clear()
    kept.set(key, shape)
    return shape
  }

  const setRange = (form: CharacterForm, range: Range): CharacterForm => ({ ...form, composition: { ...form.composition, range } })
  const setFace = (form: CharacterForm, face: CharacterComposition['face']): CharacterForm => ({ ...form, composition: { ...form.composition, face } })
  const setSide = (form: CharacterForm, view: PortraitSide): CharacterForm => ({ ...form, composition: { ...form.composition, view } })
  const setPose = (form: CharacterForm, pickedPose?: PoseChoice): CharacterForm => ({ ...form, pickedPose, armPose: undefined })
  const armsBase = (form: CharacterForm): ArmInitialPose['base'] => {
    const { arms, choice } = factsOf(form)
    return arms?.base ?? (choice === 't' ? 't' : 'down')
  }
  /** 팔을 내린 자리의 이름. 옆모습에서는 앞뒤로 조금 벌린 자세가 처음 값입니다. */
  const downChoice = (form: CharacterForm): PoseChoice => (!factsOf(form).topView && form.pickedPose !== 'down' ? 'stride' : 'down')
  const poseWords = (form: CharacterForm): string => {
    if (form.mannequinReference) return '마네킹 자세'
    const { arms, choice } = factsOf(form)
    return arms ? '끌어 정한 팔 자세' : choice === 'custom' ? '직접 설명' : POSE_LABELS[choice]
  }
  /** 몸길이로 재는 몸(물고기 등)은 키가 아니어서 역할과 여백을 따지지 않습니다. */
  const lengthways = gameSize?.size.measure === 'length'
  const screen = (!lengthways && context.game?.screenHeight) || null
  /** 몸 틀의 배수로 크기를 정하고 있는지. 키를 px로 정하면 배수를 쓰지 않습니다. */
  const timed = (form: CharacterForm): boolean => !!gameSize && (lengthways || !form.ownHeight)
  const heightWords = (form: CharacterForm, heightNow: number): string => {
    if (gameSize && timed(form)) return bodySizeSummary({ ...gameSize.size, times: Number(form.timesTyped) || gameSize.size.times }, base.characterHeight)
    return `키 ${heightNow}px`
  }
  const heightOf = (form: CharacterForm): number => {
    if (gameSize && timed(form)) return bodySizeCells(base.characterHeight, Number(form.timesTyped) || gameSize.size.times)
    return (form.ownHeight && Number(form.size.characterHeight)) || base.characterHeight
  }
  const withHeight = (form: CharacterForm, next: number, fine = true): CharacterForm => {
    const height = clamp(Math.round(next), 8, 510)
    return !fine && Math.abs(height - base.characterHeight) <= 1 ? { ...form, ownHeight: false, size: { ...form.size, characterHeight: '' } }
      : { ...form, ownHeight: true, size: { ...form.size, characterHeight: String(height) } }
  }
  const reaches = useMemo(() => new Map<string, BodyReach>(), [plan])
  const reachOf = (form: CharacterForm): BodyReach => {
    if (!plan) return { up: form.tip ?? GUESSED_UP, wide: 0, measured: form.tip !== undefined }
    const view = restView(form), pose = poseOf(form, view), faceShown = form.composition.face === 'visible', key = JSON.stringify([view, pose, faceShown])
    const found = reaches.get(key) ?? measureReach(plan, view, pose, faceShown)
    if (reaches.size > 24) reaches.clear()
    reaches.set(key, found)
    return form.tip === undefined ? found : { ...found, up: form.tip, measured: true }
  }
  const boardOf = (form: CharacterForm): { width: number; height: number } => {
    const width = Number(form.size.width), height = Number(form.size.height)
    return form.ownHeight && width && height ? { width, height } : boardForHeight(base, heightOf(form))
  }
  const cutWords = (form: CharacterForm): string | null =>
    (lengthways || factsOf(form).portrait ? null : reachCutWords(heightOf(form), boardOf(form), reachOf(form)))
  /** 팔과 무기 끝까지 들어가는 캔버스. 자동 캔버스로 충분하면 비워 둡니다. */
  const fitOf = (form: CharacterForm): { width: string; height: string } => {
    const auto = boardForHeight(base, heightOf(form)), need = boardForReach(heightOf(form), reachOf(form))
    if (need.width <= auto.width && need.height <= auto.height) return { width: '', height: '' }
    return { width: String(Math.max(auto.width, need.width)), height: String(Math.max(auto.height, need.height)) }
  }
  const fitted = (form: CharacterForm): CharacterForm => {
    const fit = fitOf(form)
    return form.ownHeight || fit.width ? { ...form, ownHeight: true, size: { ...fit, characterHeight: String(heightOf(form)) } } : form
  }
  /** 크기를 끌면 캔버스도 따라갑니다. 직접 적은 캔버스는 그대로 둡니다. */
  const resized = (form: CharacterForm, next: CharacterForm): CharacterForm => {
    const { width, height } = form.size, fit = fitOf(form)
    const own = form.ownHeight && (width !== '' || height !== '') && (width !== fit.width || height !== fit.height)
    return own ? next : fitted(next)
  }
  const pickHeight = (form: CharacterForm, height: number, fine = false): CharacterForm => resized(form, withHeight(form, height, fine || !!gameSize))
  const withTip = (form: CharacterForm, px: number, fine = false): CharacterForm => {
    const height = heightOf(form), found = reachOf({ ...form, tip: undefined }).up * height
    const tip = !fine && Math.abs(px - found) <= 1.5 ? undefined : clamp(Math.round(px) / height, 1, 4)
    return resized(form, { ...form, tip })
  }
  const roleOf = (height: number): CharacterRole | null => {
    if (!screen) return null
    const share = height / screen, of = (id: CharacterRole): ReturnType<typeof roleShare> => roleShare(id, screen)
    const gap = (id: CharacterRole): number => Math.abs(of(id).share - share)
    return ROLE_IDS.filter((id) => share >= of(id).from && share <= of(id).to).sort((a, b) => gap(a) - gap(b))[0] ?? null
  }
  /** 크기를 고르는 동안 게임 화면 높이에 맞춰 놓는 자리. `s`는 게임 1px의 크기입니다. */
  const placeOnScreen = ({ value: form, free, W, H }: Look<CharacterForm>, { all, head, standing }: Shape) => {
    const tall = Math.min(H - 230, 520), height = heightOf(form), reach = reachOf(form)
    const s = free?.zoom ?? tall / Math.max(screen ?? 0, height * reach.up * 1.05)
    const fitted = form.composition.face === 'visible' ? standing : all
    const k = (height * s) / (all.bottom - fitted.top), floor = H / 2 + tall / 2 - 49
    /** 키에서 머리 위끝까지의 몫. 얼굴이 안 보이는 몸이 팔을 들고 있으면 1보다 작습니다. */
    const body = (all.bottom - head.top) / (all.bottom - fitted.top)
    return { s, k, floor, height, reach, body, x: W / 2 - ((all.left + all.right) / 2) * k, y: floor - all.bottom * k }
  }
  const withTimes = (form: CharacterForm, next: number, step: number): CharacterForm =>
    ({ ...form, timesTyped: String(clamp(Math.round(Math.round(next / step) * step * 100) / 100, 0.1, 10)) })

  const viewpoint = viewpointScene<CharacterForm>({
    pickOf: (form) => ({ picked: form.viewpoint, game: factsOf(form).gameCamera, hasGame: context.game !== null }),
    put: (form, picked) => ({ ...form, viewpoint: picked }),
    extra: (form) => {
      const { topView, directions, setWhy, pose, camera } = factsOf(form)
      const blocked = topView ? DIRECTION_NAMES.flatMap((set) => {
        const why = setWhy(set)
        return why ? [`${DIRECTION_SET_LABELS[set]} · ${why}.`] : []
      }) : []
      return <div className="new-field">
        <label className="field-label" htmlFor="new-directions">방향 세트</label>
        <select id="new-directions" className="input" value={directions ?? ''} disabled={!topView || busy} aria-describedby="new-directions-hint"
          onChange={(event) => onChange({ ...form, directionSet: event.target.value as DirectionSetName | '' })}>
          <option value="">만들지 않음</option>
          {DIRECTION_NAMES.map((set) => <option key={set} value={set} disabled={setWhy(set) !== null}>{DIRECTION_SET_LABELS[set]}</option>)}
        </select>
        <p className="hint" id="new-directions-hint">
          {topView ? [directions ? `4방향 · 기준 ${poseGuide(pose, camera, body.partRig).direction}` : '한 방향', ...blocked].join(' ') : '방향 세트 없음'}
        </p>
      </div>
    }
  })

  const faceChoices = (form: CharacterForm, x: number, y: number): React.JSX.Element =>
    <Choices x={x} y={y} label="얼굴 고르기" options={FACES} now={form.composition.face} onPick={(face) => onChange(setFace(form, face))} />

  const scene: Scene<CharacterForm> = {
    draw(look) {
      const { value: form, free, drag, W, H } = look
      const { portrait, armEditable, directions, camera, choice } = factsOf(form)
      const shape = shapeNow(look), { k, side, x, y, X, Y } = place(look)
      if (screen && look.sel === 'size' && !portrait) return { hots: [], svg: sizeOnScreen(look, shape, screen) }
      const cut = form.ownHeight || form.timesTyped ? cutWords(form) : null
      const range = form.composition.range, rect = free?.cut === undefined ? shape.rects[range] : rectAt(shape.rects, free.cut)
      const frame = { x: X(rect.left), y: Y(rect.top), w: (rect.right - rect.left) * k, h: (rect.bottom - rect.top) * k }
      const edge = `M${frame.x} ${frame.y}h${frame.w}v${frame.h}h${-frame.w}z`
      const picture = (opacity: number, clip?: string): React.JSX.Element | null => {
        const src = startPicture ?? shape.src
        return src ? <image className="new-pixels" href={src} x={x} y={y} width={side} height={side} opacity={opacity} clipPath={clip} preserveAspectRatio="xMidYMid meet" /> : null
      }
      const elevation = free?.elevation ?? restView(form).elevation
      const ring = { cx: W / 2, cy: Y(88), rx: side * 0.34, ry: Math.max(5, side * 0.21 * Math.sin(elevation * Math.PI / 180)) }
      const labels = Math.min(H - 96, Y(CELLS) + 22)
      const hots: (readonly [string, number, number])[] = [['틀을 끌면 그릴 범위', frame.x + frame.w / 2, frame.y + frame.h - 14]]
      const head = { x: X(shape.head.left) - 4, y: Y(shape.head.top) - 4, w: (shape.head.right - shape.head.left) * k + 8, h: (shape.head.bottom - shape.head.top) * k + 8 }
      hots.push(['얼굴 누르기', head.x + head.w / 2, head.y + 8])
      const hands = armEditable && shape.figure ? ARM_ENDS.flatMap((hand) => {
        const at = handSpot(shape.figure!, shape.figure!.pose, hand)
        return at ? [{ hand, x: X(at.x), y: Y(at.y), label: hand === 'hand_l' ? '왼팔 끝 끌기' : '오른팔 끝 끌기' }] : []
      }) : []
      if (hands[0]) hots.push(['손을 끌면 팔 자세', hands[0].x, hands[0].y - 26])
      const top = Y(shape.all.top), bottom = Y(shape.all.bottom), rulerX = X(0) - 34
      const height = heightOf(form), tileHeight = tile ? ((bottom - top) / height) * tile.tileSize.height : 0
      const tileWidth = tile ? ((bottom - top) / height) * tile.tileSize.width : 0
      const ruler = `M${rulerX - 7} ${top}h14M${rulerX} ${top}V${bottom}M${rulerX - 7} ${bottom}h14`
      if (!portrait) hots.push([screen ? '자를 누르면 키' : '자를 끌면 키', rulerX, top - 16], ['몸을 끌면 시점', W / 2, Y(62)])
      else hots.push(['그림을 끌면 보는 쪽', W / 2, frame.y + frame.h / 2])
      const words = !startPicture && !plan ? body.value === 'custom' ? '직접 구성 · 모형 없음' : body.value === '' ? '몸 틀 없음 · 나중에 더할 수 있음' : '몸 틀 예시 없음' : null
      return {
        hots, svg: <>
          <clipPath id="new-frame"><rect x={frame.x} y={frame.y} width={frame.w} height={frame.h} /></clipPath>
          <rect className="new-clear" data-d="turn" x={0} y={0} width={W} height={H} />
          {!portrait ? <Part id="view" drag="turn" label="시점 고리" on={sel === 'view'} cursor="ew-resize" focusKey="s-view-ring" outline={<ellipse {...ring} />}>
            <ellipse className="new-ring" {...ring} />
            {directions ? [0, 90, 180, 270].map((angle) => {
              const turn = (angle + (camera === 'quarter' ? 45 : 0)) * Math.PI / 180
              return <circle key={angle} className="new-direction" data-base={angle === 0} cx={ring.cx + Math.sin(turn) * ring.rx} cy={ring.cy + Math.cos(turn) * ring.ry} r={5} />
            }) : null}
          </Part> : null}
          <g data-d="turn" data-s="view" className="new-turn">{portrait || free?.cut !== undefined ? picture(0.16) : null}{picture(1, 'url(#new-frame)')}</g>
          {words ? <Tag x={W / 2} y={Y(48)} text={words} /> : null}
          {cut ? <Tag x={W / 2} y={24} text={cut} tone="warn" /> : null}
          <Part id="frame" drag="range" label={`그릴 범위 ${DRAW_RANGES[range]}`} on={sel === 'frame'} cursor="ns-resize" outline={<path d={edge} />}>
            <path className="new-wide" d={edge} /><path className="new-frame" d={edge} />
          </Part>
          <Tag x={frame.x + frame.w / 2} y={frame.y - 16} text={DRAW_RANGES[range]} tone={sel === 'frame' ? 'hot' : ''} />
          {drag?.startsWith('range') ? RANGES.map((id) => {
            const at = Y(shape.rects[id].bottom)
            return <g key={id}><path className="new-snap" data-on={id === range} d={`M${W / 2 - side * 0.62} ${at}h${side * 1.24}`} />
              <Tag x={W / 2 + side * 0.62 + 34} y={at} text={DRAW_RANGES[id]} tone={id === range ? 'hot' : 'dim'} /></g>
          }) : null}
          <Part id="face" label={`얼굴 ${FACE_VISIBILITY[form.composition.face]}`} on={sel === 'face'} outline={<rect x={head.x} y={head.y} width={head.w} height={head.h} rx={8} />}>
            <rect className="new-clear" x={head.x} y={head.y} width={head.w} height={head.h} />
          </Part>
          {sel === 'face' && !drag ? faceChoices(form, head.x + head.w + 100, head.y + head.h / 2) : null}
          {form.composition.face !== 'visible' && sel !== 'face' ? <Tag x={head.x + head.w + 52} y={head.y + head.h / 2} text={`얼굴 ${FACE_VISIBILITY[form.composition.face]}`} /> : null}
          {sel === 'frame' ? <>
            <Grip drag="range:b" x={frame.x + frame.w / 2} y={frame.y + frame.h} label="그릴 범위" text={DRAW_RANGES[range]} cursor="ns-resize" />
            <Grip drag="range:l" x={frame.x} y={frame.y + frame.h} label="그릴 범위 왼쪽 모서리" text={DRAW_RANGES[range]} cursor="nesw-resize" />
            <Grip drag="range:r" x={frame.x + frame.w} y={frame.y + frame.h} label="그릴 범위 오른쪽 모서리" text={DRAW_RANGES[range]} cursor="nwse-resize" />
          </> : null}
          {hands.map(({ hand, x: hx, y: hy, label }) => {
            if (sel !== 'pose') return <g key={hand} onPointerDown={() => setArm(hand)} onFocus={() => setArm(hand)}><Part id="pose" drag={`hand:${hand}`} label={label} on={false} cursor="grab" focusKey={`hand:${hand}`} outline={<circle cx={hx} cy={hy} r={15} />}>
              <circle className="new-clear" cx={hx} cy={hy} r={20} />
            </Part></g>
            return <g key={hand} onPointerEnter={() => { if (!drag) setArm(hand) }} onPointerDown={() => setArm(hand)} onFocus={() => setArm(hand)}>
              {drag === `hand:${hand}` && shape.figure ? armSpots(form, shape.figure).map(({ id, at }) => {
                const spot = at[hand]
                return spot ? <g key={id}><circle className="new-drop" data-on={!form.armPose && choice === id} cx={X(spot.x)} cy={Y(spot.y)} r={13} />
                  <Tag x={X(spot.x)} y={Y(spot.y) + 28} text={POSE_LABELS[id]} tone={!form.armPose && choice === id ? 'hot' : 'dim'} /></g> : null
              }) : null}
              <Grip drag={`hand:${hand}`} x={hx} y={hy} label={label} text={poseWords(form)} round />
            </g>
          })}
          {!portrait ? <>
            <Part id="size" drag="height" label={heightWords(form, height)} on={sel === 'size'} cursor="ns-resize" outline={<path d={ruler} />}>
              <rect className="new-clear" x={rulerX - 16} y={top - 6} width={32} height={bottom - top + 12} /><path className="new-ruler" d={ruler} />
            </Part>
            {sel === 'size' && tile ? <rect className="new-tile" x={rulerX - 26 - tileWidth} y={bottom - tileHeight} width={tileWidth} height={tileHeight} /> : null}
            <Tag x={rulerX - (gameSize ? 110 : 44)} y={(top + bottom) / 2} text={heightWords(form, height)} tone={sel === 'size' ? 'hot' : ''} />
            {sel === 'size' ? <>
              {tile ? <Tag x={rulerX - 26 - tileWidth / 2} y={bottom + 14} text={`한 칸 ${tile.tileSize.height}px`} tone="dim" /> : null}
              <Grip drag="height" x={rulerX} y={top} label="캐릭터 키 끌기" text={heightWords(form, height)} cursor="ns-resize" />
            </> : null}
            {sel === 'view' ? <Grip drag="turn:knob" x={ring.cx + ring.rx} y={ring.cy} label="시점 돌리기" text={camera} cursor="ew-resize" round /> : null}
            {viewpoint.tag(look, sel === 'view' ? W / 2 : W / 2 - 100, labels, onChange, directions ? ' · 4방향' : '')}
            {sel !== 'view' ? <Part id="pose" label={`초기 자세 ${startPicture ? '시작할 그림' : poseWords(form)}`} on={sel === 'pose'} focusKey="s-pose-name">
              <rect className="new-clear" x={W / 2 + 20} y={labels - 14} width={160} height={28} />
              <Tag x={W / 2 + 100} y={labels} text={startPicture ? '시작할 그림의 자세 유지' : `자세 · ${poseWords(form)}`} tone={sel === 'pose' ? 'hot' : ''} />
            </Part> : null}
          </> : sel === 'view' ? <Choices x={W / 2} y={Math.min(labels, frame.y + frame.h + 40)} label="보는 쪽 고르기" options={SIDES} now={form.composition.view ?? 'front'} onPick={(view) => onChange(setSide(form, view))} />
            : <Part id="view" drag="turn" label={`보는 쪽 ${PORTRAIT_VIEWS[form.composition.view ?? 'front'].label}`} on={false} cursor="ew-resize" focusKey="s-view-name">
              <rect className="new-clear" x={W / 2 - 60} y={Math.min(labels, frame.y + frame.h + 40) - 14} width={120} height={28} />
              <Tag x={W / 2} y={Math.min(labels, frame.y + frame.h + 40)} text={PORTRAIT_VIEWS[form.composition.view ?? 'front'].label} />
            </Part>}
        </>
      }
    },
    fields(look) {
      const { value: form } = look, { portrait, effectivePose, armEditable, arms, choice } = factsOf(form)
      if (sel !== 'pose' || !arm || portrait || !effectivePose || !armEditable || !plan || (!arms && choice === 'custom')) return null
      const shape = shapeNow(look), { figure } = shape, { X, Y } = place(look)
      const hands = figure ? ARM_ENDS.flatMap((hand) => { const at = handSpot(figure, figure.pose, hand); return at ? [{ hand, x: X(at.x), y: Y(at.y) }] : [] }) : []
      // 왼쪽에 보이는 손의 칸은 왼쪽에, 다른 손의 칸은 오른쪽에 둡니다.
      const spots = hands.sort((a, b) => a.x - b.x).map((hand, i) => ({
        ...hand, left: i ? Math.min(X(CELLS) + 100, look.W - 390) : Math.max(X(0) - 140, 96), top: clamp(i ? hand.y : Math.max(hand.y, (Y(shape.all.top) + Y(shape.all.bottom)) / 2 + 88), 90, look.H - 170)
      }))
      return <>
        <svg className="new-beside-line" aria-hidden="true">{spots.filter(({ hand }) => hand === arm).map(({ hand, x, y, left, top }) => <path key={hand} d={`M${x} ${y}L${left} ${top}`} />)}</svg>
        {spots.filter(({ hand }) => hand === arm).map(({ hand, left, top }) => <Beside key={hand} of={`hand:${hand}`} x={left} y={top}>
          <ArmAngles side={hand === 'hand_l' ? 'l' : 'r'} plan={plan} pose={poseOf(form, restView(form))} disabled={busy} onPose={(next) => onChange(withArms(form, next, []))} />
        </Beside>)}
      </>
    },
    drags: {
      turn: (_arg, { value: form }) => {
        const { portrait } = factsOf(form), start = restView(form)
        const from = { azimuth: turned(start.azimuth), elevation: start.elevation }
        const targets = portrait ? SIDES.map(([id]) => ({ next: setSide(form, id), view: PORTRAIT_VIEWS[id].view })) : CAMERAS.map((id) => ({ next: viewpoint.set(form, id), view: modelView(id, body.partRig) }))
        const gap = (view: { azimuth: number; elevation: number }, at: typeof from): number => Math.hypot((turned(view.azimuth) - at.azimuth) * 0.6, view.elevation - at.elevation)
        return {
          move(dx, dy) {
            const free = { azimuth: clamp(from.azimuth + dx * 0.35, 262, 368), elevation: portrait ? 0 : clamp(from.elevation + dy * 0.25, 0, 58) }
            return { free, value: targets.reduce((a, b) => (gap(b.view, free) < gap(a.view, free) ? b : a)).next }
          },
          rest: (next) => {
            const { azimuth, elevation } = restView(next)
            return { azimuth: turned(azimuth), elevation }
          }
        }
      },
      range: (_arg, look) => {
        const { rects } = shapeNow(look), { k } = place(look), from = rects[look.value.composition.range].bottom
        return {
          move(_dx, dy) {
            const cut = clamp(from + dy / k, rects.face.bottom - 1, CELLS)
            return { free: { cut }, value: setRange(look.value, RANGES.reduce((a, b) => (Math.abs(rects[b].bottom - cut) < Math.abs(rects[a].bottom - cut) ? b : a))) }
          },
          rest: (next) => ({ cut: rects[next.composition.range].bottom })
        }
      },
      hand: (hand, look) => {
        const { figure } = shapeNow(look), { k } = place(look), form = look.value
        const reach = figure && createMannequinReach(figure.fit, figure.pose, { part: hand, at: 'tip' })
        if (!figure || !reach) return null
        held.fit = figure.fit
        const { r, u } = cameraFor(figure.fit.view), spots = armSpots(form, figure)
        return {
          move(dx, dy, fine) {
            const { pose } = reach.aim(reach.origin.clone().addScaledVector(r, dx / k / figure.fit.scale).addScaledVector(u, -dy / k / figure.fit.scale))
            const at = handSpot(figure, pose, hand)
            const hit = fine || !at ? undefined : spots.find(({ at: { [hand]: spot } }) => spot && Math.hypot(spot.x - at.x, spot.y - at.y) < 3.5)
            const own = (key: string): boolean => key.startsWith(`arm_${hand.slice(-1)}_`) || key.startsWith(hand)
            const snapped = hit ? { ...pose, ...Object.fromEntries([...new Set([...Object.keys(pose), ...Object.keys(hit.pose)])].filter(own).map((key) => [key, hit.pose[key] ?? 0])) } : pose
            return { free: {}, value: withArms(form, snapped, spots) }
          }
        }
      },
      height: (_arg, look) => {
        if (screen) {
          // 자를 처음 누를 때는 게임 화면을 보이기만 합니다. 머리는 그 안에서 끕니다.
          if (look.sel !== 'size') return null
          const { s, body, height } = placeOnScreen(look, shapeNow(look))
          return {
            move(_dx, dy, fine) {
              const px = height - dy / s / body, near = ROLE_IDS.map((id) => roleHeight(id, screen)).find((at) => Math.abs(at - px) <= 1.5)
              return { value: pickHeight(look.value, !fine && near ? near : px, fine), free: { zoom: s } }
            }
          }
        }
        const { all } = shapeNow(look), form = look.value, from = heightOf(form)
        const px = (all.bottom - all.top) * place(look).k, times = gameSize ? Number(form.timesTyped) || gameSize.size.times : 1
        return {
          move(_dx, dy, fine) {
            const ratio = Math.max(0.05, (px - dy) / px)
            const next = gameSize ? withTimes(form, times * ratio, fine ? 0.01 : 0.05) : withHeight(form, from * ratio, fine)
            return { value: next, free: { grow: gameSize ? Number(next.timesTyped) / times : heightOf(next) / from } }
          },
          rest: () => ({ grow: 1 })
        }
      },
      tip: (_arg, look) => {
        const { s, height, reach } = placeOnScreen(look, shapeNow(look))
        return { move: (_dx, dy, fine) => ({ value: withTip(look.value, height * reach.up - dy / s, fine), free: { zoom: s } }) }
      }
    },
    keys: {
      range: (_arg, dx, dy, _big, { value: form }) => {
        const order: readonly Range[] = ['face', 'upper', 'full'], next = order[order.indexOf(form.composition.range) + (dy || -dx)]
        return next ? setRange(form, next) : null
      },
      turn: (_arg, dx, dy, _big, { value: form }) => {
        if (!factsOf(form).portrait) {
          const next = CAMERAS[CAMERAS.indexOf(factsOf(form).camera) + (dx || dy)]
          return next ? viewpoint.set(form, next) : null
        }
        const order: readonly PortraitSide[] = ['side', 'angled', 'front'], next = order[order.indexOf(form.composition.view ?? 'front') + (dx || dy)]
        return next ? setSide(form, next) : null
      },
      hand: (hand, dx, dy, big, look) => {
        const { figure } = shapeNow(look), step = big ? 0.07 : 0.025
        const reach = figure && createMannequinReach(figure.fit, figure.pose, { part: hand, at: 'tip' })
        if (!figure || !reach) return null
        const { r, u } = cameraFor(figure.fit.view)
        return withArms(look.value, reach.aim(reach.origin.clone().addScaledVector(r, dx * step).addScaledVector(u, -dy * step)).pose, [])
      },
      height: (_arg, dx, dy, big, { value: form }) => {
        const step = (dx - dy) * (big ? 8 : 1)
        if (screen) return pickHeight(form, heightOf(form) + step, true)
        return gameSize ? withTimes(form, (Number(form.timesTyped) || gameSize.size.times) + step * 0.05, 0.05) : withHeight(form, heightOf(form) + step)
      },
      tip: (_arg, dx, dy, big, { value: form }) => withTip(form, heightOf(form) * reachOf(form).up + (dx - dy) * (big ? 8 : 1), true)
    },
    again: { face: (form) => setFace(form, FACES[(FACES.findIndex(([id]) => id === form.composition.face) + 1) % FACES.length][0]) },
    panel({ value: form }) {
      const { portrait } = factsOf(form)
      const facePills = <Pills label="얼굴" options={FACES} now={form.composition.face} disabled={busy} onPick={(face) => onChange(setFace(form, face))} />
      if (sel === 'frame') return {
        title: '그릴 범위', body: <>
          <Pills label="담을 곳" options={RANGES.map((id) => [id, DRAW_RANGES[id]] as const)} now={form.composition.range} disabled={busy} onPick={(range) => onChange(setRange(form, range))} />
          {facePills}
          {portrait ? <p className="hint">그림을 손질한 뒤 PNG 파일로 저장할 수 있습니다.</p> : null}
        </>
      }
      if (sel === 'face') return { title: '얼굴', body: facePills }
      if (sel === 'view') return portrait
        ? { title: '보는 쪽', body: <Pills label="방향" options={SIDES} now={form.composition.view ?? 'front'} disabled={busy} onPick={(view) => onChange(setSide(form, view))} /> }
        : viewpoint.panel(form, onChange)
      if (sel === 'pose' && !portrait) return { title: '초기 자세', body: posePanel(form) }
      if (sel === 'size' && !portrait) return { title: '크기', body: sizePanel(form) }
      if (sel === 'body') return {
        title: '몸 틀', body: <>
          <div className="body-thumbs new-field" role="group" aria-label="몸 틀 선택" aria-describedby="new-part-rig-hint">
            {others.map((card) => <button key={card.value} type="button" className="body-thumb-pick" aria-label={card.label} aria-pressed={card.value === body.value}
              title={card.label} disabled={busy} onClick={() => onBody(card.value)}>
              {card.plan ? <BodyPlanThumb id={card.plan.id} version={card.plan.version} label={card.label} example={card.example} /> : null}
              <span className="body-thumb-name">{card.label.replace(card.bodyPlan ? / \d+판 \(라이브러리\)$/ : / \(.+\)$/, '')}</span>
              {card.example ? <span>예시</span> : null}
              {card.label.endsWith(' (라이브러리)') && card.bodyPlan ? <span>{card.bodyPlan.version}판</span> : null}
              <span className="body-thumb-selected" aria-hidden="true">선택됨</span>
            </button>)}
          </div>
          <p className="hint body-hint" id="new-part-rig-hint">{body.hint}
            {plan && <><br />움직이는 부위 · {plan.parts.map(p => p.label).join(', ')}</>}
          </p>
          <button type="button" className="btn" disabled={busy} onClick={onNewBodySketch}>그림으로 새 몸 틀</button>
        </>
      }
      return null
    }
  }

  /** 게임 화면 높이 안에 놓은 몸. 머리를 끌면 키, 팔·무기 끝을 끌면 비워 둘 자리입니다. */
  function sizeOnScreen(look: Look<CharacterForm>, shape: Shape, screenHeight: number): React.JSX.Element {
    const { value: form, drag, W, H } = look, { all } = shape
    const { s, k, floor, height, reach, body, x, y } = placeOnScreen(look, shape)
    const at = (px: number): number => floor - px * s
    const board = boardOf(form), cut = cutWords(form), src = startPicture ?? shape.src
    const half = Math.max(height * reach.wide * s, (all.right - all.left) * k) / 2
    // 오른쪽에는 설정 칸이 겹치므로 글은 왼쪽에 둡니다.
    const edge = half + 26, words = Math.max(100, W / 2 - edge - 96), role = roleOf(height)
    const bodyPx = Math.round(height * body), tipPx = Math.round(height * reach.up)
    const share = Math.round((bodyPx / screenHeight) * 100)
    const headWords = body > 0.97 ? `키 ${height}px · 화면의 ${share}%` : `몸 ${bodyPx}px · 그림 키 ${height}px`
    return <>
      <rect className="new-clear" x={0} y={0} width={W} height={H} />
      <rect className="new-screen-band" x={24} y={at(screenHeight)} width={W - 48} height={screenHeight * s} />
      <Tag x={102} y={at(screenHeight) + 16} text={`게임 화면 높이 ${screenHeight}px`} tone="dim" />
      {tile ? <rect className="new-tile" x={W / 2 + edge} y={at(tile.tileSize.height)} width={tile.tileSize.width * s} height={tile.tileSize.height * s} /> : null}
      <rect className="new-frame" data-canvas="" x={W / 2 - (board.width * s) / 2} y={floor + s - board.height * s} width={board.width * s} height={board.height * s} />
      <rect className="new-reach" data-cut={!!cut} x={W / 2 - half} y={at(height * reach.up)} width={half * 2} height={height * reach.up * s} />
      {src ? <image className="new-pixels" href={src} x={x} y={y} width={CELLS * k} height={CELLS * k} preserveAspectRatio="xMidYMid meet" />
        : <rect className="new-tile" x={W / 2 - half} y={at(height)} width={half * 2} height={height * s} />}
      {role ? <rect className="new-role-band" x={W / 2 - edge - 3} y={at(roleShare(role, screenHeight).to * screenHeight)} width={6} height={(roleShare(role, screenHeight).to - roleShare(role, screenHeight).from) * screenHeight * s} rx={3} /> : null}
      {drag === 'height' ? ROLE_IDS.map((id) => {
        const px = roleHeight(id, screenHeight), on = px === height
        return <g key={id}><path className="new-snap" data-on={on} d={`M${W / 2 - edge} ${at(px)}h${edge * 2}`} />
          <Tag x={W / 2 + edge + (id === 'enemy' ? 104 : 40)} y={at(px)} text={CHARACTER_ROLES[id].label} tone={on ? 'hot' : 'dim'} /></g>
      }) : null}
      <Tag x={words} y={at(bodyPx)} text={headWords} tone="hot" />
      {Math.abs(tipPx - bodyPx) * s > 24 || drag === 'tip' ? <Tag x={words} y={at(tipPx)} text={`${reach.measured ? '팔·무기 끝' : '팔·무기 끝 어림'} ${tipPx}px`} tone={cut ? 'warn' : ''} /> : null}
      <Grip drag="tip" x={W / 2 + half} y={at(height * reach.up)} label="팔·무기 끝 끌기" text={`${tipPx}px`} cursor="ns-resize" round />
      <Grip drag="height" x={W / 2} y={at(bodyPx)} label="캐릭터 머리 끌기" text={headWords} cursor="ns-resize" />
      <Choices x={W / 2} y={floor + 32} label="역할에 맞는 키" options={ROLE_IDS.map((id) => [id, CHARACTER_ROLES[id].label] as const)} now={role}
        onPick={(id) => onChange(pickHeight(form, roleHeight(id, screenHeight)))} />
      <Tag x={W / 2} y={floor + 62} text={cut ?? `캔버스 ${board.width}×${board.height}px`} tone={cut ? 'warn' : ''} />
    </>
  }

  function armSpots(form: CharacterForm, figure: Figure): { id: 't' | 'down' | 'stride'; pose: MannequinPose; at: Record<string, { x: number; y: number } | null> }[] {
    if (!plan) return []
    const down = downChoice(form)
    return (['t', down === 'stride' ? 'stride' : 'down'] as const).map((id) => {
      const pose = resolvePose(plan, initialDrawPose(plan, figure.fit.view, id === 't'))
      return { id, pose, at: Object.fromEntries(ARM_ENDS.map((hand) => [hand, handSpot(figure, pose, hand)])) }
    })
  }
  /** 두 팔이 이름 있는 자세와 같으면 그 이름으로, 아니면 각도로 적습니다. */
  function withArms(form: CharacterForm, pose: MannequinPose, spots: ReturnType<typeof armSpots>): CharacterForm {
    const angles = readArmAngles(pose)
    const named = spots.find((spot) => {
      const own = readArmAngles(spot.pose)
      return Object.entries(angles).every(([key, angle]) => Math.abs((own[key] ?? 0) - angle) < 0.01)
    })
    return named ? setPose(form, named.id) : { ...form, armPose: { base: armsBase(form), angles } }
  }

  function posePanel(form: CharacterForm): ReactNode {
    const { effectivePose, arms, choice, topView, pose, camera } = factsOf(form)
    const guide = poseGuide(pose, camera, body.partRig, body.bodyPlan?.id, form.composition)
    const options: (readonly [PoseChoice, string])[] = [
      ...(body.partRig === 'biped' ? [...(topView ? [] : [['stride', POSE_LABELS.stride] as const]), ['t', POSE_LABELS.t] as const, ['down', POSE_LABELS.down] as const] : []),
      ['custom', '직접 설명']
    ]
    return <>
      {!effectivePose ? <p className="hint new-field">{context.hasStartingPicture ? '시작할 그림을 그대로 씁니다.' : '참고할 마네킹의 자세를 우선합니다.'}</p> : <>
        <Pills label="자세" options={options} now={arms ? null : choice} disabled={busy} onPick={(next) => onChange(setPose(form, next))} hint={arms ? '끌어 정한 팔 자세' : body.partRig === 'biped' ? '팔 벌리기는 부위로 만들 때 씁니다' : null} />
        {!arms && choice === 'custom' ? <textarea aria-label="자세 설명" className="input textarea new-field" disabled={busy} value={form.description}
          placeholder={guide.instruction} onChange={(event) => onChange({ ...form, description: event.target.value })} /> : null}
        <details className="new-field">
          <summary>자세 안내</summary>
          <p className="hint">{guide.instruction} {guide.visible}</p>
          {!arms && choice === 't' ? <p className="hint">팔을 벌리면 부위를 나누기 쉽습니다. 팔을 내리고 서 있는 그림은 방향마다 모형 자세로 따로 그립니다.</p> : null}
        </details>
      </>}
      <label className="check-line">
        <input type="checkbox" checked={form.mannequinReference} disabled={busy} aria-describedby={referenceWhy ? 'new-mannequin-reference-problem' : undefined}
          onChange={(event) => onChange({ ...form, mannequinReference: event.target.checked })} />
        마네킹 자세 참고{context.hasStartingPicture && ' (다시 요청할 때)'}
      </label>
      {referenceWhy ? <p className="hint hint-warn" id="new-mannequin-reference-problem">{referenceWhy}</p> : null}
    </>
  }

  function sizePanel(form: CharacterForm): ReactNode {
    const cut = cutWords(form), wider = cut ? fitted(form) : null
    return <div id="new-size">
      {cut ? <div className="new-field">
        <p className="hint hint-warn" aria-live="polite">{cut}</p>
        {wider && reachCut(heightOf(form), boardOf(wider), reachOf(form)) === null
          ? <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onChange(wider)}>잘리지 않게 캔버스 넓히기</button>
          : <p className="hint">캔버스는 512px까지입니다. 키를 낮춰 주세요.</p>}
      </div> : null}
      {gameSize ? <div className="body-size new-field" role="group" aria-label="게임 크기">
        <p className="hint">{bodySizeLine(gameSize.label, { ...gameSize.size, times: size.times ?? gameSize.size.times }, base.characterHeight)}</p>
        <label className="size-field"><span className="hint">사람 키의 배수</span>
          <input className="input input-sm" inputMode="decimal" aria-label="사람 키의 배수" placeholder={String(gameSize.size.times)} disabled={busy}
            value={form.timesTyped} onChange={(event) => onChange({ ...form, timesTyped: event.target.value.replace(/[^0-9.]/g, '') })} />
        </label>
        <p className={size.timesWhy ? 'hint hint-warn' : 'hint'}>{size.timesWhy ?? `비우면 ${gameSize.size.times}배`}</p>
      </div> : null}
      <label className="check-line">
        <input type="checkbox" checked={form.ownHeight} disabled={busy} onChange={(event) => onChange({ ...form, ownHeight: event.target.checked })} /> 이 캐릭터만 키 따로 정하기
      </label>
      {form.ownHeight ? <div className="size-own">
        <PixelSizeFields fields={form.size} defaults={{ ...size.auto, characterHeight: base.characterHeight }} game={tile} onChange={(next) => onChange({ ...form, size: next })} />
        <p className={size.why ? 'hint hint-warn' : 'hint'} aria-live="polite">{size.why ?? size.words}</p>
        <PixelSizePreview target={size.why ? { ...base.canvas, characterHeight: base.characterHeight } : size.board} game={tile} picture={startPicture} />
      </div> : <p className="hint">{context.game && context.game.referenceHeight !== null ? '게임 기준 키' : '기본 키'} {base.characterHeight}px{tile ? ` · ${pixelsToCells(base.characterHeight, tile.tileSize.height)}칸` : ''}</p>}
    </div>
  }

  return <DirectStage name="character" label="캐릭터 설정" scene={scene} value={value} sel={sel} busy={busy} onChange={onChange} onSel={onSel}>
    {children}
    <div className="new-strip" role="group" aria-label="몸 틀 모양">
      {primary.map((card, i) => <button key={i} type="button" aria-label={card?.label} aria-pressed={card?.value === body.value} disabled={busy || !card}
        onClick={() => card && onBody(card.value)}>
        {card?.plan ? <BodyPlanThumb id={card.plan.id} version={card.plan.version} label={card.label} /> : null}<span>{['사람형', '네발'][i] ?? card?.label}</span>
      </button>)}
      <button type="button" aria-pressed={!primary.some((card) => card?.value === body.value)} disabled={busy} onClick={() => onSel(sel === 'body' ? null : 'body')}>
        {body.plan && !primary.some((card) => card?.value === body.value) ? <BodyPlanThumb id={body.plan.id} version={body.plan.version} label={body.label} example={body.example} /> : <b aria-hidden="true">⋯</b>}<span>더 보기</span>
      </button>
    </div>
  </DirectStage>
}
