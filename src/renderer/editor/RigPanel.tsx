import { useEffect, useState } from 'react'
import { partLabel } from '../../core/methods/pixel/rigNames'
import type { EditorAction, EditorRig, EditorRigPart } from '../../shared/editor'
import { TurnRow, type TurnState } from './TurnPreview'

type Point = { x: number; y: number }

interface Props {
  rig: EditorRig
  frameId: string
  selected: EditorRigPart | null
  onSelect: (partId: string) => void
  /** False while a plain or fx layer of the same picture is being edited. */
  rigActive: boolean
  /** 「±15° 돌려 보기」; shown here in rig motion, where the timeline takes the strip under the canvas. */
  turn: TurnState
  /** The chosen palette colour, for 「고른 색으로」 on a ramp step; null when none is chosen. */
  paintColor: string | null
  act: (action: EditorAction) => void
}

/** Shown while a plain or fx layer is active: the part values stay in view but cannot change the rig. */
const OTHER_LAYER_WHY = '다른 레이어를 고치는 중이라 잠김 · 부위를 누르면 풀림'

const STAGE_WORDS: Record<EditorRig['stage'], string> = {
  joints: '05 관절',
  parts: '06 부위',
  directions: '07 방향',
  motion: '캐릭터 동작',
  other: '부위'
}

/** The part rig side panel: the part tree, then the chosen part (parent, anchor, order, shapes, hidden cells, ramps) and the cut's pose. */
export function RigPanel(props: Props): React.JSX.Element {
  const { rig, selected } = props
  return (
    <>
      <section className="ed-side-sec ed-side-grow" style={{ minHeight: 220 }}>
        <div className="ed-side-head">
          <h2>부위 {rig.parts.length}</h2>
          <span className="dim-text">{STAGE_WORDS[rig.stage]} · {props.rigActive ? '자식 부위는 부모 아래에 들여 씀' : '다른 레이어를 고치는 중'}</span>
        </div>
        <ul className="ed-rig-tree">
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
                >
                  <span>{part.name}</span>
                  <span className="ed-layer-note">{(part.placed ? '보임' : '이 컷에 없음') + (on ? ' · 고른 부위' : '')}</span>
                </button>
              </li>
            )
          })}
        </ul>
        {rig.needsRebuild ? <p className="dim-text ed-layer-why">앵커나 기준점이 바뀌어 다시 지어야 할 컷: {rig.needsRebuild}</p> : null}
      </section>
      {rig.stage === 'joints' ? (
        <section className="ed-side-sec">
          <div className="ed-side-head">
            <h2>관절 {rig.joints.length}</h2>
          </div>
          <p className="dim-text ed-layer-why">관절 도구로 점 가까이를 눌러 끌어 옮깁니다. 앵커, 앞뒤 순서, 모양은 06 부위에서 고칩니다</p>
        </section>
      ) : selected ? (
        <PartFacts {...props} part={selected} />
      ) : null}
      {rig.stage === 'motion' ? <PoseSection {...props} /> : null}
    </>
  )
}

function PartFacts(props: Props & { part: EditorRigPart }): React.JSX.Element {
  const { rig, part, act } = props
  const n = rig.parts.length
  const backWhy = part.order === 0 ? '맨 뒤 부위입니다' : null
  const frontWhy = part.order === n - 1 ? '맨 앞 부위입니다' : null
  const ramps = rig.ramps.filter((r) => part.ramps.length === 0 || part.ramps.includes(r.name))
  return (
    <section className="ed-side-sec">
      <div className="ed-side-head">
        <h2>고른 부위 · {part.name}</h2>
        <span className="dim-text">{props.rigActive ? '' : OTHER_LAYER_WHY}</span>
      </div>
      <fieldset className="ed-rig-lock" disabled={!props.rigActive}>
      <dl className="ed-rig-facts">
        <dt>부모</dt>
        <dd>{part.parentName ?? '없음 · 맨 위 부위'}</dd>
        <dt>앵커</dt>
        <dd>
          <PointInput
            label={`${part.name} 앵커`}
            value={part.anchor}
            onCommit={(after) =>
              act({
                type: 'rigPoint',
                partId: part.id,
                which: 'anchor',
                before: part.anchor,
                after
              })
            }
          />
          {part.parentName ? <span className="dim-text">부모 부위에 붙는 점</span> : null}
        </dd>
        <dt>기준점</dt>
        <dd>
          <PointInput
            label={`${part.name} 기준점`}
            value={part.pivot}
            onCommit={(after) =>
              act({
                type: 'rigPoint',
                partId: part.id,
                which: 'pivot',
                before: part.pivot,
                after
              })
            }
          />
          <span className="dim-text">{part.parentName ? '이 부위가 도는 점' : '몸 전체가 도는 점'}</span>
        </dd>
        <dt>앞뒤 순서</dt>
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
              act({
                type: 'rigOrder',
                partId: part.id,
                before: part.order,
                after: part.order - 1
              })
            }
          >
            뒤로
          </button>
          <button
            type="button"
            className="ed-btn-sm"
            disabled={frontWhy !== null}
            title={frontWhy ?? undefined}
            onClick={() =>
              act({
                type: 'rigOrder',
                partId: part.id,
                before: part.order,
                after: part.order + 1
              })
            }
          >
            앞으로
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
                    name: `${s.name} 복제`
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
        <dt>가려진 곳</dt>
        <dd>{part.hiddenText ?? '없음'}</dd>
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

function PointInput({ label, value, onCommit }: { label: string; value: Point; onCommit: (p: Point) => void }): React.JSX.Element {
  const [x, setX] = useState(String(value.x))
  const [y, setY] = useState(String(value.y))
  useEffect(() => {
    setX(String(value.x))
    setY(String(value.y))
  }, [value.x, value.y])
  const commit = (): void => {
    const next = { x: Number(x), y: Number(y) }
    if (!Number.isInteger(next.x) || !Number.isInteger(next.y)) {
      setX(String(value.x))
      setY(String(value.y))
      return
    }
    if (next.x === value.x && next.y === value.y) return
    onCommit(next)
  }
  const keys = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter') commit()
  }
  return (
    <>
      <input className="ed-input ed-coord" aria-label={`${label} x`} value={x} onChange={(e) => setX(e.target.value)} onBlur={commit} onKeyDown={keys} />
      <input className="ed-input ed-coord" aria-label={`${label} y`} value={y} onChange={(e) => setY(e.target.value)} onBlur={commit} onKeyDown={keys} />
    </>
  )
}

function PoseSection(props: Props): React.JSX.Element {
  const { rig, frameId, act } = props
  const [rot, setRot] = useState<Record<string, string>>({})
  const saved = rig.pose?.rot ?? {}
  useEffect(() => setRot({}), [frameId, rig.pose])
  const value = (bone: string): string => rot[bone] ?? String(saved[bone] ?? 0)
  const bad = rig.bones.filter((b) => !Number.isFinite(Number(value(b))))
  const changed = rig.bones.some((b) => Number(value(b)) !== (saved[b] ?? 0))
  const why = rig.rebuildWhy ?? (!props.rigActive ? OTHER_LAYER_WHY : bad.length > 0 ? `숫자가 아닌 각도가 있습니다: ${bad.join(', ')}` : !changed && !rig.needsRebuild ? '바꾼 각도가 없습니다' : null)
  return (
    <section className="ed-side-sec">
      <div className="ed-side-head">
        <h2>이 컷의 자세</h2>
        <span className="dim-text">{rig.pose ? '관절마다 도는 각도(도)' : '이 컷에는 아직 자세가 없습니다'}</span>
      </div>
      <fieldset className="ed-rig-lock" disabled={!props.rigActive}>
      <dl className="ed-rig-facts">
        {rig.bones.map((bone) => (
          <span key={bone} style={{ display: 'contents' }}>
            <dt title={bone}>{partLabel(bone)}</dt>
            <dd>
              <input className="ed-input ed-coord" aria-label={`${bone} 각도`} value={value(bone)} onChange={(e) => setRot({ ...rot, [bone]: e.target.value })} />
            </dd>
          </span>
        ))}
      </dl>
      </fieldset>
      <div className="ed-layer-actions">
        <button
          type="button"
          className="ed-btn-sm"
          disabled={why !== null}
          onClick={() =>
            act({
              type: 'rigPose',
              frameId,
              rot: Object.fromEntries(rig.bones.map((b) => [b, Number(value(b))]).filter(([, v]) => v !== 0))
            })
          }
        >
          이 자세로 다시 짓기
        </button>
      </div>
      <p className="dim-text ed-layer-why">{why ?? '누르면 이 컷의 부위 모양과 자리를 다시 짓습니다. 손수정한 모양은 바꾸지 않습니다'}</p>
      <div className="ed-turn-side">
        <TurnRow state={props.turn} boxW={84} label="이 컷 자세에서 고른 부위를 ±15° · 1배, 06 기준 모양으로 그림" />
      </div>
    </section>
  )
}
