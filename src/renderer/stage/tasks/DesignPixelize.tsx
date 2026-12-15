import { useState } from 'react'
import { RUN_TOOLS, RUN_TOOL_LABELS, type RunTool } from '../../../shared/runs'
import type { PixelizationTargetSize } from '../../../shared/styles'
import { ErrorDetail } from './DesignRedraw'

/**
 * W79 디자인 고르기의 한 시안 흐름: 시안 고르기 → 남길 특징 → 이미지 개선 → 픽셀화 → 받기. The line says which 시안 goes
 * through it and what each step is at (words, fixed places); 남길 특징, 이미지 개선 and 픽셀화 open their own view below.
 */

export type FlowView = '남길 특징' | '이미지 개선' | '픽셀화'
export type FlowStep = { name: '시안 고르기' | FlowView | '받기'; state: string }

export function StepFlow({ candidate, steps, shown, onShow }: {
  candidate: { number: number; preview: string | null }
  steps: FlowStep[]
  shown: FlowView
  onShow: (view: FlowView) => void
}): React.JSX.Element {
  return (
    <nav className="px-flow" aria-label="고른 시안 흐름">
      <span className="px-flow-pick">
        {candidate.preview ? <img src={candidate.preview} alt={`고른 시안 ${candidate.number}`} /> : null}
        <span className="strong">시안 {candidate.number} 한 장</span>
      </span>
      {steps.map((step, i) => {
        const view = step.name === '남길 특징' || step.name === '이미지 개선' || step.name === '픽셀화' ? step.name : null
        const body = (
          <>
            <span className="strong">{step.name}</span>
            <span className="hint px-flow-state">{step.state}</span>
          </>
        )
        return (
          <span key={step.name} className="px-flow-item">
            {i ? <span className="hint" aria-hidden="true">→</span> : null}
            {view ? (
              <button type="button" className="px-flow-step" aria-pressed={shown === view} aria-label={`${step.name} · ${step.state}`} onClick={() => onShow(view)}>
                <span className="redraw-mark">{shown === view ? '✓' : ''}</span>{body}
              </button>
            ) : <span className="px-flow-step px-flow-plain" aria-label={`${step.name} · ${step.state}`}>{body}</span>}
          </span>
        )
      })}
    </nav>
  )
}

export type StepPicture = { name: string; src: string | null; pixel?: boolean }

/**
 * 한 단계의 비교: the picture before the step and its result, 밀어 보기 · 겹쳐 보기(투명도) · 나란히. 픽셀화 gives `zooms`:
 * both drawn on the result's size times 실제 크기·4배·8배 (the result 최근접). 이미지 개선 fits both in the stage.
 */
export function StepCompare({ label, before, after, size, zooms, note }: {
  label: string
  before: StepPicture
  after: StepPicture
  size: { width: number; height: number }
  zooms: boolean
  /** Said in place of the missing picture. */
  note: string
}): React.JSX.Element {
  const fit = Math.min(480 / size.width, 480 / size.height)
  const [zoom, setZoom] = useState(zooms ? (size.width * 8 <= 512 ? 8 : 4) : fit)
  const [dark, setDark] = useState(true)
  const [mode, setMode] = useState<'side' | 'wipe' | 'overlay'>('wipe')
  const [wipe, setWipe] = useState(50)
  const [opacity, setOpacity] = useState(60)
  const [a, b] = mode === 'overlay' ? ['아래', '위'] : ['왼쪽', '오른쪽']
  const z = zooms ? zoom : fit
  const w = Math.round(size.width * z)
  const h = Math.round(size.height * z)
  const layer = (p: StepPicture, style: React.CSSProperties) => p.src
    ? <img src={p.src} alt={p.name} draggable={false} className={p.pixel ? 'redraw-compare-img redraw-pixel' : 'redraw-compare-img'} style={{ width: w, height: h, ...style }} />
    : null
  const both = before.src !== null && after.src !== null
  return (
    <section className="redraw-compare px-compare" aria-label={label}>
      <div className="redraw-compare-bar">
        <div className="seg" role="group" aria-label="비교 방식">
          <button type="button" aria-pressed={mode === 'wipe'} disabled={!both} onClick={() => setMode('wipe')}>밀어 보기 · {mode === 'wipe' ? '켬' : '끔'}</button>
          <button type="button" aria-pressed={mode === 'overlay'} disabled={!both} onClick={() => setMode('overlay')}>겹쳐 보기 · {mode === 'overlay' ? '켬' : '끔'}</button>
          <button type="button" aria-pressed={mode === 'side'} disabled={!both} onClick={() => setMode('side')}>나란히 · {mode === 'side' ? '켬' : '끔'}</button>
        </div>
        <label className="hint">밀기 <input type="range" min={0} max={100} value={wipe} disabled={!both || mode !== 'wipe'} aria-label="밀기" onChange={(e) => setWipe(e.currentTarget.valueAsNumber)} /></label>
        <label className="hint">투명도 <input type="range" min={0} max={100} value={opacity} disabled={!both || mode !== 'overlay'} aria-label="투명도" aria-valuetext={`${opacity}%`} onChange={(e) => setOpacity(e.currentTarget.valueAsNumber)} /></label>
        {zooms ? (
          <label className="hint">크기
            <select className="redraw-select" aria-label="크기" value={zoom} onChange={(e) => setZoom(Number(e.currentTarget.value))}>
              <option value={1}>실제 크기</option>
              <option value={4}>4배</option>
              <option value={8}>8배</option>
            </select>
          </label>
        ) : null}
        <div className="seg" role="group" aria-label="배경">
          <button type="button" aria-pressed={dark} onClick={() => setDark(true)}><span className="redraw-mark">{dark ? '✓' : ''}</span>어둡게</button>
          <button type="button" aria-pressed={!dark} onClick={() => setDark(false)}><span className="redraw-mark">{dark ? '' : '✓'}</span>밝게</button>
        </div>
      </div>
      <div className={dark ? 'redraw-compare-stage px-compare-stage' : 'redraw-compare-stage px-compare-stage redraw-light'}>
        <div className="redraw-compare-labels">
          <span className="strong">{a} · {before.name}</span>
          <span className="strong">{b} · {after.src ? after.name : note}</span>
        </div>
        {mode === 'side' || !both ? (
          <div className="redraw-compare-side">
            <div className="redraw-compare-box" style={{ width: w, height: h }}>{layer(before, {})}</div>
            <div className="redraw-compare-box" style={{ width: w, height: h }}>{layer(after, {})}</div>
          </div>
        ) : (
          <div className="redraw-compare-box" style={{ width: w, height: h }}>
            {layer(before, {})}
            {layer(after, mode === 'wipe' ? { clipPath: `inset(0 0 0 ${wipe}%)` } : { opacity: opacity / 100 })}
            {mode === 'wipe' ? <span className="redraw-wipe-line" style={{ left: `${wipe}%` }} /> : null}
          </div>
        )}
      </div>
    </section>
  )
}

/** One card line: a name on the left, its value on the right. */
function Line({ name, children }: { name: string; children: React.ReactNode }): React.JSX.Element {
  return <div className="task-line"><span className="hint">{name}</span><span>{children}</span></div>
}

export type ImproveState =
  | { kind: 'none' }
  | { kind: 'running'; seconds: number }
  | { kind: 'ready' }
  | { kind: 'failed'; error: string }
  | { kind: 'canceled' }

/** 이미지 개선's word, the same on its card and on the flow line. */
export function improveStateWord(state: ImproveState, received: boolean, skipped: boolean): string {
  return state.kind === 'running' ? `개선 중 · ${state.seconds}초` : state.kind === 'ready' ? '받기 전'
    : skipped ? '건너뜀' : state.kind === 'failed' ? '개선하지 못함' : received ? '받음'
      : state.kind === 'canceled' ? '그만둠' : '없음'
}

/** 이미지 개선 card: what goes with it, how it is going, 받기/버리기, 건너뛰기 and the run button. */
export function ImproveCard({ state, received, skipped, attach, why, busy, onStart, onStop, onDecide, onSkip }: {
  state: ImproveState
  received: boolean
  skipped: boolean
  attach: string
  /** Why 이미지 개선 cannot start now, or null. */
  why: string | null
  busy: boolean
  onStart: () => void
  onStop: () => void
  onDecide: (take: boolean) => void
  onSkip: () => void
}): React.JSX.Element {
  const word = improveStateWord(state, received, skipped)
  return (
    <section className="card px-card" aria-label="이미지 개선">
      <h3>이미지 개선 <span className="hint" role="status">{word}</span></h3>
      <p className="hint px-card-line">{attach}</p>
      <div className="px-card-error">{state.kind === 'failed' ? <ErrorDetail text={state.error} /> : null}</div>
      <div className="redraw-decide">
        {state.kind === 'running' ? (
          <button type="button" className="btn redraw-main" onClick={onStop}>그만두기</button>
        ) : state.kind === 'ready' ? (
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => onDecide(false)}>버리기</button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onDecide(true)}>받기</button>
          </>
        ) : (
          <>
            <button type="button" className="btn" disabled={why !== null || skipped} onClick={onSkip}>건너뛰기</button>
            <button type="button" className="btn redraw-main" disabled={why !== null} title={why ?? undefined} onClick={onStart}>
              {received ? '다시 개선' : '이미지 개선'}
            </button>
          </>
        )}
      </div>
    </section>
  )
}

/** A character's target has its 키; an item's, a prop's and an effect's have their kind (W80 규약). */
export type PixelizeTarget = PixelizationTargetSize

/** The character's target words: 「64×64 · 키 48칸」. */
export const targetWords = (t: PixelizeTarget | null): string => t ? `${t.width}×${t.height} · 키 ${t.characterHeight ?? 0}칸` : '크기 읽을 수 없음'

export type PixelizeState =
  | { kind: 'none' }
  | { kind: 'draft'; seconds: number }
  | { kind: 'ai'; tool: RunTool; seconds: number }
  | { kind: 'ready' }
  | { kind: 'failed'; error: string }
  | { kind: 'canceled' }

/** 픽셀화's word, the same on its card and on the flow line. */
export function pixelizeStateWord(state: PixelizeState, received: boolean): string {
  return state.kind === 'draft' ? `초안 만드는 중 · ${state.seconds}초` : state.kind === 'ai' ? `${RUN_TOOL_LABELS[state.tool]} 손질 중 · ${state.seconds}초`
    : state.kind === 'ready' ? '받기 전' : state.kind === 'failed' ? '픽셀화하지 못함' : received ? '받음'
      : state.kind === 'canceled' ? '그만둠' : '없음'
}

/**
 * 픽셀화 card: 목표 크기(바꾸기), 원본, 진행, 그만두기, 실패 까닭. 받기 is the main button (it goes on to 픽셀 손질, where
 * the details are fixed by hand); 다시 픽셀화 and 버리기 stay small. No automatic second pass.
 */
export function PixelizeCard({ state, received, target, words, setTarget, tool, setTool, source, setSource, improved, why, takeWhy, heightWhy, busy, takeLabel, onStart, onStop, onDecide }: {
  state: PixelizeState
  received: boolean
  target: PixelizeTarget | null
  /** The target's words on the card. */
  words: string
  /** Null: the target is the kind's own (set in its settings), shown without 바꾸기. */
  setTarget: ((target: PixelizeTarget) => void) | null
  tool: RunTool
  setTool: (tool: RunTool) => void
  source: 'improved' | 'design'
  setSource: (source: 'improved' | 'design') => void
  /** A 개선한 시안 has been taken (원본 can be it). */
  improved: boolean
  why: string | null
  takeWhy: string | null
  heightWhy: string | null
  busy: boolean
  /** The main button on a result: 「받기 · 픽셀 손질로」. */
  takeLabel: string
  onStart: () => void
  onStop: () => void
  onDecide: (take: boolean) => void
}): React.JSX.Element {
  const [editing, setEditing] = useState<{ width: string; height: string; characterHeight: string } | null>(null)
  const running = state.kind === 'draft' || state.kind === 'ai'
  const word = pixelizeStateWord(state, received)
  const parsed = editing ? { width: Number(editing.width), height: Number(editing.height), characterHeight: Number(editing.characterHeight) } : null
  const valid = parsed !== null && [parsed.width, parsed.height, parsed.characterHeight].every((n) => Number.isInteger(n) && n >= 8 && n <= 512)
    && parsed.characterHeight <= parsed.height - 2
  const warning = parsed && parsed.characterHeight > parsed.height - 2 ? '키는 위아래에 한 칸씩을 비워야 합니다.'
    : heightWhy ?? (state.kind === 'ready' ? takeWhy : null)
  const field = (key: 'width' | 'height' | 'characterHeight', name: string) => editing ? (
    <input className="px-size-input" type="number" min={8} max={key === 'characterHeight' && parsed ? Math.min(512, parsed.height - 2) : 512} aria-label={name} value={editing[key]}
      onChange={(e) => setEditing({ ...editing, [key]: e.currentTarget.value })} />
  ) : null
  const off = running || busy || editing !== null
  return (
    <section className="card px-card" aria-label="픽셀화">
      <h3>픽셀화 <span className="hint" role="status">{word}</span></h3>
      <div className="task-line px-target">
        <span className="hint">목표</span>
        {editing ? (
          <span className="px-target-edit">
            {field('width', '캔버스 너비')}×{field('height', '캔버스 높이')}<span className="hint">· 키</span>{field('characterHeight', '키 칸 수')}
            <button type="button" className="btn" disabled={!valid} onClick={() => {
              if (!parsed || !valid || !setTarget) return
              setTarget(parsed)
              setEditing(null)
            }}>끝</button>
            <button type="button" className="btn" onClick={() => setEditing(null)}>취소</button>
          </span>
        ) : (
          <span className="px-target-edit">
            <span>{words}</span>
            {setTarget ? <button type="button" className="btn" disabled={off || !target} onClick={() => target && setEditing({
              width: String(target.width), height: String(target.height), characterHeight: String(target.characterHeight ?? 0)
            })}>바꾸기</button> : null}
          </span>
        )}
        <label className="run-pick">
          <span className="hint">픽셀화 AI</span>
          <select className="input input-sm" value={tool} disabled={running || busy}
            onChange={(e) => setTool(e.currentTarget.value as RunTool)}>
            {RUN_TOOLS.map((option) => <option key={option} value={option}>{RUN_TOOL_LABELS[option]}</option>)}
          </select>
        </label>
      </div>
      <div className="task-line">
        <span className="hint">원본</span>
        <div className="seg" role="group" aria-label="픽셀화 원본">
          <button type="button" aria-pressed={source === 'improved'} disabled={off || !improved} onClick={() => setSource('improved')}>
            <span className="redraw-mark">{source === 'improved' ? '✓' : ''}</span>개선한 시안
          </button>
          <button type="button" aria-pressed={source === 'design'} disabled={off} onClick={() => setSource('design')}>
            <span className="redraw-mark">{source === 'design' ? '✓' : ''}</span>시안
          </button>
        </div>
      </div>
      <Line name="진행">{word}</Line>
      <div className="px-card-error">{state.kind === 'failed' ? (
        <>
          <span className="hint hint-warn px-card-line">{state.error.split('\n')[0]}</span>
          <ErrorDetail text={state.error} />
        </>
      ) : warning ? <span className="hint hint-warn">{warning}</span> : null}</div>
      <div className="redraw-decide">
        {running ? (
          <button type="button" className="btn redraw-main" onClick={onStop}>그만두기</button>
        ) : state.kind === 'ready' ? (
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => onDecide(false)}>버리기</button>
            <button type="button" className="btn" disabled={off || why !== null} title={why ?? undefined} onClick={onStart}>다시 픽셀화</button>
            <button type="button" className="btn btn-primary redraw-main" disabled={off || takeWhy !== null} title={takeWhy ?? undefined} onClick={() => onDecide(true)}>{takeLabel}</button>
          </>
        ) : (
          <button type="button" className="btn redraw-main" disabled={why !== null || editing !== null} title={why ?? undefined} onClick={onStart}>
            {received || state.kind === 'failed' || state.kind === 'canceled' ? '다시 픽셀화' : '픽셀화'}
          </button>
        )}
      </div>
    </section>
  )
}
