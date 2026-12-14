import { useState } from 'react'
import { partLabel } from '../../core/methods/pixel/rigNames'
import type { EditorAction, EditorRig, EditorRigPart } from '../../shared/editor'
import { usualPivot } from '../../shared/partNames'
import { shapeCopyName } from '../../shared/rig'
import { TurnRow, type TurnState } from './TurnPreview'
import { RigHandles } from './RigHandles'
import { GUIDE_SHAPES, type useGuideTools } from './useRigTools'
import { OpacityControl } from '../common/OpacityControl'
import { partColor, partCounts, type RangeMode } from './partRange'
import { drawButtonsNote, type DrawButton } from './drawnCuts'

interface Props {
  rig: EditorRig
  frameId: string
  selected: EditorRigPart | null
  onSelect: (partId: string) => void
  onHoverPart: (partId: string | null) => void
  onFocusPart: (partId: string | null) => void
  /** False while a plain or fx layer of the same picture is being edited. */
  rigActive: boolean
  bone: string | null
  onBone: (id: string) => void
  turn: TurnState
  /** The chosen palette colour, for 「고른 색으로」 on a ramp step; null when none is chosen. */
  paintColor: string | null
  scope: 'frame' | 'all'
  onScope: (scope: 'frame' | 'all') => void
  orderChanged: boolean
  act: (action: EditorAction) => void
  onNote: (text: string) => void
  /** W70b 부위 범위 보기: 끔, 고른 부위, 부위 색 모두 보기, and how strong the colour is. */
  range: { mode: RangeMode; setMode: (mode: RangeMode) => void; strength: number; setStrength: (value: number) => void }
  /** W70b 붙는 점 하나로: whether the chosen part's two points are one handle, and the buttons that split and join them. */
  points: { joined: boolean; onSplit: () => void; onJoin: () => void } | null
  /** W71 새로 그리기 동작: 「이 자세로 다시 그리기」 and 「남은 컷 모두 다시 그리기」 in place of the two build buttons. */
  draw?: { here: DrawButton; left: DrawButton; poseChanged: boolean; onDraw: (button: DrawButton) => void } | null
}

const RANGE_WORDS: { mode: RangeMode; text: string }[] = [
  { mode: 'none', text: '끔' },
  { mode: 'part', text: '고른 부위' },
  { mode: 'all', text: '부위 색 모두 보기' }
]

/**
 * W70b 부위 범위 보기: where the parts reach. 고른 부위 takes in the old 「부위 칸 보기」 (the chosen part whole, the rest
 * faint) and, on the rig, 「가려진 곳 보기」 (its hidden cells drawn out); 모두 보기 shows the stage picture's colours.
 */
function RangeRow({ range }: { range: Props['range'] }): React.JSX.Element {
  return (
    <div className="ed-rig-range">
      <div className="ed-rig-range-seg" role="group" aria-label="부위 색">
        <span className="dim-text">부위 색</span>
        {RANGE_WORDS.map(({ mode, text }) => (
          <button key={mode} type="button" className="ed-btn-sm" aria-pressed={range.mode === mode} onClick={() => range.setMode(mode)}>{text}</button>
        ))}
      </div>
      <OpacityControl label={range.mode === 'all' ? '부위 색 진하기' : '다른 부위 진하기'} value={range.strength} onChange={range.setStrength} visible={range.mode !== 'none'} />
      <p className="dim-text ed-layer-why">{range.mode === 'all'
        ? '부위마다 단계 화면과 같은 색을 덧칠합니다. 고른 부위는 둘레 선, 가려진 칸은 점선'
        : '고른 부위는 제 색에 둘레 선. 다른 부위에 가려진 칸은 그 위로 꺼내 점선으로 묶습니다. 겹친 칸은 부위 고르기로 다시 누르면 아래 부위'}</p>
    </div>
  )
}

/** Shown while a plain or fx layer is active: the part values stay in view but cannot change the rig. */
const OTHER_LAYER_WHY = '다른 레이어를 고치는 중이라 잠김 · 부위를 누르면 풀림'

const STAGE_WORDS: Record<EditorRig['stage'], string> = {
  joints: '관절 단계',
  parts: '부위 단계',
  directions: '방향 그림 단계',
  motion: '캐릭터 동작',
  other: '부위'
}

/**
 * The part rig side panel. U5 (사용성 26): the chosen part's name and main settings (parent, 붙는 점, 도는 점, this cut's
 * order) sit above the part tree, so picking a part never leaves them under the bottom edge; the tree scrolls in the space
 * left, then the cut's pose and the part's shapes, hidden cells and ramps.
 */
export function RigPanel(props: Props): React.JSX.Element {
  const { rig, selected } = props
  const facts = rig.stage !== 'joints' && selected ? selected : null
  return (
    <>
      {facts ? <PartMain {...props} part={facts} /> : null}
      <section className="ed-side-sec ed-side-grow" style={{ minHeight: 'auto' }}>
        <div className="ed-side-head">
          <h2>부위 {rig.parts.length}</h2>
          <span className="dim-text">{STAGE_WORDS[rig.stage]} · {props.rigActive ? '자식 부위는 부모 아래에 들여 씀' : '다른 레이어를 고치는 중'}</span>
        </div>
        {rig.stage === 'parts' || rig.stage === 'motion' ? <RangeRow range={props.range} /> : null}
        <ul className="ed-rig-tree" ref={(tree) => keepChosenInView(tree, selected?.id ?? null)}>
          {rig.parts.map((part) => {
            const on = props.rigActive && part.id === selected?.id
            return (
              <li key={part.id}>
                <button
                  type="button"
                  className="ed-rig-row"
                  aria-pressed={on}
                  style={{
                    paddingLeft: 6 + part.depth * 14,
                    background: on ? '#262626' : 'transparent',
                    fontWeight: on ? 600 : 400
                  }}
                  onClick={() => props.onSelect(part.id)}
                  onMouseEnter={() => props.onHoverPart(part.id)}
                  onMouseLeave={() => props.onHoverPart(null)}
                  onFocus={() => props.onFocusPart(part.id)}
                  onBlur={() => props.onFocusPart(null)}
                >
                  <span><span aria-hidden="true" className="ed-rig-dot" style={{ background: partColor(part, rig) }} />{part.name}</span>
                  <span className="ed-layer-note">{on
                    ? <>{part.placed ? null : '이 컷에 없음 · '}<span style={{ background: '#115e59', color: '#f0fdfa', padding: '2px 6px', borderRadius: 4 }}>고른 부위</span></>
                    : part.placed ? '보임' : '이 컷에 없음'}</span>
                </button>
              </li>
            )
          })}
        </ul>
        {rig.needsRebuild ? <p className="dim-text ed-layer-why">붙는 점이나 도는 점이 바뀌어 다시 지어야 할 컷: {rig.needsRebuild}</p> : null}
      </section>
      {rig.stage === 'joints' ? (
        <section className="ed-side-sec">
          <div className="ed-side-head">
            <h2>관절 {rig.joints.length}</h2>
          </div>
          <p className="dim-text ed-layer-why">점에 마우스를 올리면 관절 이름이 나옵니다. 관절 도구로 점 가까이를 눌러 끌어 옮깁니다. 붙는 점, 앞뒤 순서, 모양은 부위 단계에서 고칩니다</p>
        </section>
      ) : null}
      {rig.stage === 'motion' ? <PoseSection {...props} /> : null}
      {facts ? <PartMore {...props} part={facts} /> : null}
    </>
  )
}

/**
 * W70b: the chosen part comes into view in the list (and the side panel) when it changes, however it was picked (on
 * the picture, by a second press). Only on a change, so reading lower in the panel is not pulled back up. A callback
 * ref without a hook, because tests call the panel as a plain function.
 */
function keepChosenInView(tree: HTMLUListElement | null, chosenId: string | null): void {
  if (!tree || tree.dataset.chosen === (chosenId ?? '')) return
  tree.dataset.chosen = chosenId ?? ''
  tree.querySelector<HTMLElement>('.ed-rig-row[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
}

/** 「가려진 칸 28 · 규칙으로 채움」: the cut's hidden cells, as on the line over the picture, and how they were filled. */
export function hiddenFill(rig: Pick<EditorRig, 'owners'>, part: EditorRigPart): string {
  const { hidden } = partCounts(rig, part, part.cells)
  if (part.hiddenText) return `가려진 칸 ${hidden} · ${part.hiddenText}`
  return hidden > 0 ? `가려진 칸 ${hidden} · 채운 기록 없음` : '가려진 칸 0'
}

/** The chosen part's name and main settings, above the tree. */
function PartMain(props: Props & { part: EditorRigPart }): React.JSX.Element {
  const { rig, part, act } = props
  const pivot = usualPivot(part.id)
  const joined = props.points?.joined ?? false
  const reference = rig.reference
  const zoom = reference && reference.width <= 64 ? 2 : 1
  return (
    <section className="ed-side-sec" aria-label="고른 부위">
      <div className="ed-side-head">
        <h2>고른 부위 · {part.name}</h2>
        <span className="dim-text">{props.rigActive ? '' : OTHER_LAYER_WHY}</span>
      </div>
      <fieldset className="ed-rig-lock" disabled={!props.rigActive}>
      <dl className="ed-rig-facts">
        <dt>부모</dt>
        <dd>{part.parentName ?? '없음 · 맨 위 부위'}</dd>
        <dt>붙는 점</dt>
        <dd>({part.anchor.x}, {part.anchor.y}) <span className="dim-text">{part.parentName ? '부모에 붙는 자리' : '맨 위 부위의 자리'}{joined ? ' · 도는 점도 여기' : ''}</span></dd>
        {joined ? null : <>
          <dt>도는 점</dt>
          <dd>({part.pivot.x}, {part.pivot.y}) <span className="dim-text">{pivot ? `보통 ${pivot} 칸` : part.parentName ? '이 부위가 도는 자리' : '몸 전체가 도는 자리'}</span></dd>
        </>}
      </dl>
      {props.points ? <p className="ed-rig-points">
        {joined
          ? <button type="button" className="ed-btn-sm" onClick={props.points.onSplit}>도는 점 나누기</button>
          : <button type="button" className="ed-btn-sm" onClick={props.points.onJoin}>도는 점 합치기</button>}
        <span className="dim-text">{joined
          ? '붙는 점 하나로 붙고 돕니다. 도는 자리를 따로 정할 때만 나눕니다'
          : '이 부위만 도는 점이 따로 있습니다. 합치면 도는 점이 붙는 점 자리로 갑니다'}</span>
      </p> : null}
      <div className="ed-turn-side">
        <TurnRow state={props.turn} boxW={84} label="고른 부위 돌려 보기" />
        <p className="dim-text ed-layer-why">{joined ? '돌렸을 때 이음새가 벌어지면 「도는 점 나누기」 뒤 도는 점을 관절 쪽으로 옮깁니다' : '돌렸을 때 이음새가 벌어지면 도는 점을 관절 쪽으로 옮깁니다'}</p>
      </div>
      {(rig.stage === 'parts' || rig.stage === 'motion') ? <dl className="ed-rig-facts">
          <dt>이 컷 순서</dt>
          <dd>
            <span>{part.frameOrder === null ? '이 컷에 없음' : `뒤에서 ${part.frameOrder + 1}번째`}</span>
            <button type="button" className="ed-btn-sm" aria-label="이 컷에서 뒤로" disabled={part.frameOrder === null || part.frameOrder === 0} onClick={() => part.frameOrder !== null && act({ type: 'rigReorder', frameId: props.frameId, partId: part.id, to: part.frameOrder - 1, scope: 'frame' })}>뒤로</button>
            <button type="button" className="ed-btn-sm" aria-label="이 컷에서 앞으로" disabled={part.frameOrder === null || part.frameOrder >= rig.parts.filter((p) => p.frameOrder !== null).length - 1} onClick={() => part.frameOrder !== null && act({ type: 'rigReorder', frameId: props.frameId, partId: part.id, to: part.frameOrder + 1, scope: 'frame' })}>앞으로</button>
            <button type="button" className="ed-btn-sm" aria-label="이 컷 순서 되돌리기" disabled={!props.orderChanged} onClick={() => act({ type: 'rigResetOrder', frameId: props.frameId })}>되돌리기</button>
          </dd>
      </dl> : null}
      {reference ? (
        <figure className="ed-rig-reference">
          <figcaption>기준 자세 · 그림의 점을 끌어 옮깁니다</figcaption>
          <div className="ed-rig-reference-scroll">
            <div className="ed-rig-reference-image">
              <img src={reference.png} alt="기준 자세" width={reference.width * zoom} height={reference.height * zoom} />
              <RigHandles key={part.id} reference rig={rig} part={part} joined={joined} bone={null} frameId={props.frameId}
                width={reference.width} height={reference.height} zoom={zoom} flip={false} act={act} onNote={props.onNote} />
            </div>
          </div>
        </figure>
      ) : <p className="dim-text ed-layer-why">{joined
        ? '선택 도구에서는 점이 움직이지 않습니다. 붙는 점 도구로 바꿔 그림에서 옮기면 도는 점도 함께 옮겨집니다'
        : '선택 도구에서는 점이 움직이지 않습니다. 붙는 점이나 도는 점 도구로 바꿔 그림에서 옮깁니다'}</p>}
      </fieldset>
    </section>
  )
}

/** The rest of the chosen part, under the tree: layer spreading, the order of every cut, shapes, hidden cells, ramps. */
function PartMore(props: Props & { part: EditorRigPart }): React.JSX.Element {
  const { rig, part, act } = props
  const n = rig.parts.length
  const visible = rig.parts.filter((p) => p.frameOrder !== null).length
  const backWhy = part.frameOrder === null ? '이 컷에 없는 부위입니다' : part.frameOrder === 0 ? '맨 뒤 부위입니다' : null
  const frontWhy = part.frameOrder === null ? '이 컷에 없는 부위입니다' : part.frameOrder === visible - 1 ? '맨 앞 부위입니다' : null
  const ramps = rig.ramps.filter((r) => part.ramps.length === 0 || part.ramps.includes(r.name))
  return (
    <section className="ed-side-sec" aria-label="고른 부위의 모양과 색">
      <div className="ed-side-head">
        <h2>{part.name}의 모양과 색</h2>
      </div>
      <fieldset className="ed-rig-lock" disabled={!props.rigActive}>
      <dl className="ed-rig-facts">
        {(rig.stage === 'parts' || rig.stage === 'motion') ? <>
          <dt>층 펼치기</dt>
          <dd>
            <label>범위 <select aria-label="부위 순서 변경 범위" value={props.scope} onChange={(e) => props.onScope(e.target.value === 'all' ? 'all' : 'frame')}><option value="frame">이 컷만</option><option value="all">모든 컷</option></select></label>
            <span className="dim-text">Option(Alt)을 누른 채 그림을 끌면 층이 펼쳐집니다</span>
          </dd>
        </> : null}
        <dt>모든 컷의 기본 순서</dt>
        <dd>
          <span>
            {n}개 중 뒤에서 {part.order + 1}번째
          </span>
          <button
            type="button"
            className="ed-btn-sm"
            disabled={backWhy !== null}
            title={backWhy ?? undefined}
            onClick={() =>
              part.frameOrder !== null && act({ type: 'rigReorder', frameId: props.frameId, partId: part.id, to: part.frameOrder - 1, scope: 'all' })
            }
          >
            모든 컷에서 뒤로
          </button>
          <button
            type="button"
            className="ed-btn-sm"
            disabled={frontWhy !== null}
            title={frontWhy ?? undefined}
            onClick={() =>
              part.frameOrder !== null && act({ type: 'rigReorder', frameId: props.frameId, partId: part.id, to: part.frameOrder + 1, scope: 'all' })
            }
          >
            모든 컷에서 앞으로
          </button>
          {backWhy || frontWhy ? <span className="dim-text">{backWhy ?? frontWhy}</span> : null}
        </dd>
        <dt>모양</dt>
        <dd>
          {part.shapes.map((s) => (
            <span key={s.id} className="ed-rig-shape">
              <span title={s.id}>
                {s.name}
                {s.angle ? ` ${s.angle}` : ''}
                {s.id === part.placed?.shapeId ? ' · 이 컷' : ''}
                {s.touched ? ' · 손수정' : ''}
                {s.usedIn ? ` · ${s.usedIn}` : ''}
              </span>
              <button
                type="button"
                className="ed-btn-sm"
                onClick={() =>
                  act({
                    type: 'rigDuplicateShape',
                    shapeId: s.id,
                    name: shapeCopyName(s, part.id, part.shapes.map(({ id }) => id))
                  })
                }
              >
                복제
              </button>
              <button type="button" className="ed-btn-sm" disabled={s.deleteWhy !== null} title={s.deleteWhy ?? undefined} onClick={() => act({ type: 'rigDeleteShape', shapeId: s.id })}>
                지우기
              </button>
            </span>
          ))}
          {part.shapes.find((s) => s.deleteWhy) ? <span className="dim-text">지우기 · {part.shapes.find((s) => s.deleteWhy)?.deleteWhy}</span> : null}
        </dd>
        {/* W70b: the same count as the line over the picture, then how those cells were filled. */}
        <dt>가려진 칸 채움</dt>
        <dd>{hiddenFill(rig, part)}</dd>
        <dt>램프</dt>
        <dd>{ramps.length === 0 ? '없음' : ramps.map((r) => <RampRow key={r.name} ramp={r} paintColor={props.paintColor} act={act} />)}</dd>
      </dl>
      </fieldset>
    </section>
  )
}

function RampRow({ ramp, paintColor, act }: { ramp: { name: string; colors: string[] }; paintColor: string | null; act: (a: EditorAction) => void }): React.JSX.Element {
  const [step, setStep] = useState<number | null>(null)
  const current = step !== null ? ramp.colors[step] : null
  const why = step === null ? '바꿀 단계를 먼저 누르세요' : !paintColor ? '팔레트에서 색을 고르세요' : paintColor === current ? '고른 색이 이 단계 색과 같습니다' : null
  return (
    <span className="ed-rig-shape" style={{ flexWrap: 'wrap' }}>
      <span>{ramp.name}</span>
      {ramp.colors.map((c, i) => (
        <button
          key={`${i}-${c}`}
          type="button"
          className="ed-ramp-step"
          aria-pressed={step === i}
          aria-label={`${ramp.name} ${i + 1}단계 ${c}`}
          title={c}
          style={{ background: c }}
          onClick={() => setStep(step === i ? null : i)}
        />
      ))}
      <button
        type="button"
        className="ed-btn-sm"
        disabled={why !== null}
        title={why ?? undefined}
        onClick={() => {
          if (step === null || !paintColor) return
          act({
            type: 'rigRamp',
            name: ramp.name,
            before: ramp.colors,
            after: ramp.colors.map((c, i) => (i === step ? paintColor : c))
          })
          setStep(null)
        }}
      >
        고른 색으로
      </button>
      <span className="dim-text">{step !== null ? `${step + 1}단계 ${current} 고름` : why}</span>
    </span>
  )
}

function PoseSection(props: Props): React.JSX.Element {
  const { rig, frameId, act, draw } = props
  const saved = rig.pose?.rot ?? {}
  const locked = rig.rebuildWhy ?? (!props.rigActive ? OTHER_LAYER_WHY : null)
  // W70b 31번: a turn handle builds the cut at once; these buttons are for after a 붙는 점 or 도는 점 moved.
  const why = locked ?? (rig.rebuildCuts.length === 0 ? '다시 지을 컷이 없습니다' : !rig.rebuildCuts.includes(frameId) ? '이 컷은 다시 지을 것이 없습니다' : null)
  const allWhy = locked ?? (rig.rebuildCuts.length === 0 ? '다시 지을 컷이 없습니다' : null)
  return (
    <section className="ed-side-sec">
      <div className="ed-side-head">
        <h2>이 컷의 자세</h2>
        <span className="dim-text">{rig.pose ? '관절마다 도는 각도(도)' : '이 컷에는 아직 자세가 없습니다'}</span>
      </div>
      {draw ? <div className="ed-pose-next">
        {draw.poseChanged ? <>
          <span role="status">자세가 바뀜</span>
          <RedrawButton button={draw.here} onDraw={draw.onDraw} />
        </> : null}
      </div> : null}
      {/* W71: on a drawn motion the 「그린 컷」 is the layer usually chosen; a bone button chooses the 자세 그림 itself. */}
      <fieldset className="ed-rig-lock" disabled={!props.rigActive && !props.draw}>
      <dl className="ed-rig-facts">
        {rig.bones.map((bone) => (
          <span key={bone} style={{ display: 'contents' }}>
            <dt title={bone}>{partLabel(bone, rig.partNames)}</dt>
            <dd>
              <button type="button" className="ed-btn-sm" aria-pressed={props.bone === bone} disabled={!rig.parts.some((part) => part.turnBones.some((item) => item.id === bone))} onClick={() => props.onBone(bone)}>{saved[bone] ?? 0}° · {props.bone === bone ? '고름' : '돌리기'}</button>
            </dd>
          </span>
        ))}
      </dl>
      </fieldset>
      {draw ? <DrawButtons {...draw} /> : <>
      <p className="dim-text ed-layer-why">부위 고르기 도구로 부위를 골라 그림의 회전 손잡이를 끌면 그 자리에서 바로 다시 지어집니다. Shift는 15°씩 돕니다.</p>
      <div className="ed-layer-actions">
        <button type="button" className="ed-btn-sm" disabled={why !== null} title={why ?? undefined} onClick={() => act({ type: 'rigPose', frameId, rot: saved })}>
          이 자세로 다시 짓기
        </button>
        <button type="button" className="ed-btn-sm" disabled={allWhy !== null} title={allWhy ?? undefined} onClick={() => act({ type: 'rigRebuildAll' })}>
          {rig.rebuildCuts.length > 0 ? `남은 컷 모두 다시 짓기 · ${rig.rebuildCuts.length}컷` : '남은 컷 모두 다시 짓기'}
        </button>
      </div>
      <p className="dim-text ed-layer-why">
        붙는 점이나 도는 점을 옮긴 뒤에 씁니다. 손수정한 모양은 바꾸지 않습니다 · {locked ?? (rig.needsRebuild ? `다시 지을 컷: ${rig.needsRebuild}` : '지금은 다시 지을 컷이 없습니다')}
      </p>
      </>}
    </section>
  )
}

/**
 * W71 4-3: a drawn motion's cuts are drawn again by the AI from their pose pictures. Each button opens the send box with
 * its cuts (the pose pictures built again first when a 붙는 점 or 도는 점 moved); nothing goes to the AI from here.
 */
function DrawButtons({ here, left, poseChanged, onDraw }: NonNullable<Props['draw']>): React.JSX.Element {
  const note = [drawButtonsNote(left), here.why ?? left.why].filter(Boolean).join(' · ')
  return (
    <>
      <div className="ed-layer-actions">
        <RedrawButton button={here} onDraw={onDraw} placeholder={poseChanged} />
        <RedrawButton button={left} onDraw={onDraw} />
      </div>
      {note ? <p className="dim-text ed-layer-why">{note}</p> : null}
    </>
  )
}

function RedrawButton({ button, onDraw, placeholder }: { button: DrawButton; onDraw: (button: DrawButton) => void; placeholder?: boolean }): React.JSX.Element {
  return <button type="button" className="ed-btn-sm" disabled={placeholder || button.why !== null} title={button.why ?? undefined}
    style={placeholder ? { visibility: 'hidden' } : undefined} onClick={() => onDraw(button)}>{button.label}</button>
}

export function GuidePanel({ guides, locked }: {
  guides: ReturnType<typeof useGuideTools>
  locked: boolean
}): React.JSX.Element {
  const { selected, shape, choosing, choices } = guides
  const size = (key: 'thickness' | 'radius' | 'width' | 'height', label: string, value: number) => (
    <div className="ed-guide-size">
      <span>{label} {value}픽셀</span>
      <button type="button" disabled={locked || value <= .5} aria-label={`${label} 줄이기`} onClick={() => guides.size(key, value - .5)}>−</button>
      <button type="button" disabled={locked} aria-label={`${label} 늘리기`} onClick={() => guides.size(key, value + .5)}>+</button>
    </div>
  )
  return (
    <section className="ed-side-sec ed-guide-panel" aria-label="울타리">
      <h2>울타리</h2>
      <div className="ed-guide-row">
        <strong>{guides.title}</strong>
        <button type="button" disabled={locked} aria-expanded={choosing === 'change'} onClick={() => guides.setChoosing(choosing === 'change' ? null : 'change')}>부위 다시 고르기</button>
      </div>
      {choosing ? (
        <div className="ed-guide-scroll" aria-label="울타리 부위">
          {([['묶음', choices.groups], ['부위 하나', choices.singles]] as const).map(([label, list]) => (
            <div className="ed-guide-options" role="group" aria-label={label} key={label}>
              <h3>{label}</h3>
              {list.map((choice) => {
                const owner = guides.rows.find(({ group }) => choice.parts.some((part) => group.parts.includes(part)))
                const current = choice.parts.length === guides.parts.length && choice.parts.every((id) => guides.parts.includes(id))
                return <div key={choice.id} className="ed-guide-row">
                  <button type="button" aria-pressed={current} disabled={locked} onClick={() => guides.choose(choice)}>{choice.label}</button>
                  <span>{current && choosing === 'change' ? '고름' : owner ? `${owner.name} 울타리` : ''}</span>
                </div>
              })}
            </div>
          ))}
        </div>
      ) : null}
      <div className="ed-guide-buttons" role="group" aria-label="그릴 도형">
        {Object.entries(GUIDE_SHAPES).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={guides.kind === id} disabled={locked} onClick={() => guides.setKind(id as keyof typeof GUIDE_SHAPES)}>{label}</button>
        ))}
      </div>
      {selected?.shapes.length ? (
        <div className="ed-guide-buttons ed-guide-shapes" role="group" aria-label="그린 도형">
          {selected.shapes.map((item, index) => <button key={index} type="button" disabled={locked} aria-pressed={guides.at === index} onClick={() => guides.selectShape(index)}>{index + 1} · {GUIDE_SHAPES[item.kind]}</button>)}
        </div>
      ) : null}
      {shape ? <>
        {shape.kind === 'capsule' ? size('thickness', '굵기', shape.thickness) : null}
        {shape.kind === 'circle' ? size('radius', '반지름', shape.radius) : null}
        {shape.kind === 'rect' ? <>{size('width', '너비', shape.width)}{size('height', '높이', shape.height)}</> : null}
        <button type="button" disabled={locked} onClick={guides.deleteShape}>도형 지우기</button>
      </> : null}
      <div className="ed-guide-row">
        <h3>울타리 목록</h3>
        <button type="button" disabled={locked} aria-expanded={choosing === 'new'} onClick={() => guides.setChoosing(choosing === 'new' ? null : 'new')}>울타리 추가</button>
      </div>
      <ul className="ed-guide-scroll ed-guide-list">
        {guides.rows.map(({ group, name, outside, back, front }) => (
          <li key={group.id}>
            <button type="button" disabled={locked} aria-pressed={selected?.id === group.id} onClick={() => guides.selectGroup(group)}>{name} · 도형 {group.shapes.length}</button>
            <div className="ed-guide-buttons">
              <button type="button" aria-label={`${name} 뒤로`} disabled={locked || !back} onClick={() => guides.order(group.id, -1)}>뒤로</button>
              <button type="button" aria-label={`${name} 앞으로`} disabled={locked || !front} onClick={() => guides.order(group.id, 1)}>앞으로</button>
              {outside.length ? <button type="button" disabled={locked} aria-pressed={guides.outsideId === group.id} onClick={() => guides.selectGroup(group, true)}>관절 밖</button> : null}
              <button type="button" aria-label={`${name} 울타리 지우기`} disabled={locked} onClick={() => guides.deleteGroup(group)}>지우기</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
