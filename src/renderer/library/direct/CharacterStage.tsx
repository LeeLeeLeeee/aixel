import { useMemo, useState, type ReactNode } from 'react'
import type { BodyExample } from '../../../shared/bodyPlan'
import { bodySizeCells, bodySizeLine, bodySizeSummary, type BodyGameSize } from '../../../shared/bodySize'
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
import type { StageDefaults } from '../../../shared/stages'
import { PixelSizeFields, PixelSizePreview } from '../../common/PixelSize'
import { BodyPlanThumb } from '../BodyPlanThumb'
import { characterFacts, type CharacterContext, type CharacterForm } from './characterForm'
import { CELLS, drawFigure, figurePlan, handSpot, paintFigure, partBounds, type Bounds, type Figure } from './figure'
import { Choices, clamp, DirectStage, Grip, Part, Pills, Tag, type Look, type Scene } from './stage'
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
  /** 앞의 네 칸(사람형, 네발, 물고기, 탈것)과 「더 보기」에 놓을 나머지. */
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

interface Shape { figure: Figure | null; src: string; all: Bounds; head: Bounds; rects: Record<Range, Bounds> }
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
    figure, src: figure ? paintFigure(figure, face) : '', all, head, rects: {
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

function AngleFields({ plan, pose, disabled, onPose }: { plan: MannequinTemplate; pose: MannequinPose; disabled: boolean; onPose: (pose: MannequinPose) => void }): React.JSX.Element {
  const [typed, setTyped] = useState<{ key: string; text: string } | null>(null)
  return <>{(['l', 'r'] as const).map((side) => <div className="new-field" role="group" aria-label={side === 'l' ? '왼팔 각도' : '오른팔 각도'} key={side}>
    <span className="field-label">{side === 'l' ? '왼팔 각도' : '오른팔 각도'}</span>
    <div className="new-numbers">{ARM_FIELDS(plan).filter(({ part }) => part.startsWith(`arm_${side}_`)).map(({ key, part, label, min, max }) => <label key={key}>
      <span>{part.endsWith('up') ? '위팔' : '아래팔'} {label}</span>
      <input className="input input-sm" type="number" min={min} max={max} step={1} disabled={disabled}
        value={typed?.key === key ? typed.text : String(Math.round(pose[key] ?? 0))} onBlur={() => setTyped(null)}
        onChange={(event) => {
          const text = event.currentTarget.value
          setTyped({ key, text })
          if (text !== '' && Number.isFinite(Number(text))) onPose({ ...pose, [key]: clamp(Number(text), min, max) })
        }} />
    </label>)}</div>
  </div>)}</>
}

/** 새 캐릭터: 틀로 그릴 범위, 몸으로 시점, 손으로 초기 자세, 옆의 자로 키를 정합니다. */
export function CharacterStage(props: CharacterStageProps): React.JSX.Element {
  const { value, onChange, sel, onSel, busy, context, primary, others, onBody, onNewBodySketch, startPicture, base, tile, gameSize, size, referenceWhy, children } = props
  const { body } = context
  const plan = useMemo(() => (startPicture ? null : figurePlan(body.plan, body.example)), [startPicture, body.plan?.id, body.plan?.version, body.example])
  const kept = useMemo(() => new Map<string, Shape>(), [plan])
  const factsOf = (form: CharacterForm) => characterFacts(form, context)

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
  const heightWords = (form: CharacterForm, heightNow: number): string => {
    if (gameSize) return bodySizeSummary({ ...gameSize.size, times: Number(form.timesTyped) || gameSize.size.times }, base.characterHeight)
    return `키 ${heightNow}px`
  }
  const heightOf = (form: CharacterForm): number => {
    if (gameSize) return bodySizeCells(base.characterHeight, Number(form.timesTyped) || gameSize.size.times)
    return (form.ownHeight && Number(form.size.characterHeight)) || base.characterHeight
  }
  const withHeight = (form: CharacterForm, next: number, fine = true): CharacterForm => {
    const height = clamp(Math.round(next), 8, 510)
    return !fine && Math.abs(height - base.characterHeight) <= 1 ? { ...form, ownHeight: false, size: { ...form.size, characterHeight: '' } }
      : { ...form, ownHeight: true, size: { ...form.size, characterHeight: String(height) } }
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
      if (!portrait) hots.push(['자를 끌면 키', rulerX, top - 16], ['몸을 끌면 시점', W / 2, Y(62)])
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
            if (sel !== 'pose') return <Part key={hand} id="pose" drag={`hand:${hand}`} label={label} on={false} cursor="grab" focusKey={`hand:${hand}`} outline={<circle cx={hx} cy={hy} r={15} />}>
              <circle className="new-clear" cx={hx} cy={hy} r={20} />
            </Part>
            return <g key={hand}>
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
        return gameSize ? withTimes(form, (Number(form.timesTyped) || gameSize.size.times) + step * 0.05, 0.05) : withHeight(form, heightOf(form) + step)
      }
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
          <p className="hint body-hint" id="new-part-rig-hint">{body.hint}</p>
          <button type="button" className="btn" disabled={busy} onClick={onNewBodySketch}>그림으로 새 몸 틀</button>
        </>
      }
      return null
    }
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
    const { effectivePose, arms, choice, topView, armEditable, pose, camera } = factsOf(form)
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
        {armEditable && plan && (arms || choice !== 'custom') ? <AngleFields plan={plan} pose={poseOf(form, restView(form))} disabled={busy}
          onPose={(next) => onChange(withArms(form, next, []))} /> : null}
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
    return <div id="new-size">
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
        {card?.plan ? <BodyPlanThumb id={card.plan.id} version={card.plan.version} label={card.label} /> : null}<span>{['사람형', '네발', '물고기', '탈것'][i]}</span>
      </button>)}
      <button type="button" aria-pressed={!primary.some((card) => card?.value === body.value)} disabled={busy} onClick={() => onSel(sel === 'body' ? null : 'body')}>
        {body.plan && !primary.some((card) => card?.value === body.value) ? <BodyPlanThumb id={body.plan.id} version={body.plan.version} label={body.label} example={body.example} /> : <b aria-hidden="true">⋯</b>}<span>더 보기</span>
      </button>
    </div>
  </DirectStage>
}
