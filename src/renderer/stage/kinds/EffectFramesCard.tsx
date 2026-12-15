import { useEffect, useMemo, useState } from 'react'
import type { EffectFramesView, StageCompare, StageEffect } from '../../../shared/effectStage'
import type { StageTarget } from '../../../shared/stages'
import { OpacityControl } from '../../common/OpacityControl'
import { EffectStageHost } from '../../effects/EffectStage'
import { seamOrder, timeBar } from '../../effects/previewScene'
import './effectFrames.css'

/** 프레임 이펙트를 무대가 트는 이펙트로. */
export function framesStageEffect(view: Omit<EffectFramesView, 'frames'> & { frames: Pick<EffectFramesView['frames'][number], 'preview' | 'durationMs'>[] }): StageEffect {
  return {
    kind: 'frames', width: view.width, height: view.height, anchor: view.anchor, loop: view.loop,
    frames: view.frames.map(({ preview, durationMs }) => ({ image: preview, durationMs }))
  }
}

/** 이음새 창: 끝 두 컷 → 처음 두 컷을 컷마다 제 시간으로 되풀이합니다. */
function SeamWindow({ view, playing }: { view: EffectFramesView; playing: boolean }): React.JSX.Element {
  const order = useMemo(() => seamOrder(view.frames.length), [view.frames.length])
  const [at, setAt] = useState(0)
  useEffect(() => setAt(0), [order])
  useEffect(() => {
    if (!playing || !order.length) return
    const timer = window.setTimeout(() => setAt((i) => (i + 1) % order.length), view.frames[order[at]]?.durationMs ?? 100)
    return () => window.clearTimeout(timer)
  }, [playing, at, order, view.frames])
  const cut = order[at] ?? 0
  return (
    <div className="seam-window-box">
      <div className="seam-window" style={{ aspectRatio: `${view.width} / ${view.height}` }}>
        {view.frames[cut] ? <img src={view.frames[cut].preview} alt={`이음새 · 컷 ${cut + 1}`} /> : null}
      </div>
      <p className="seam-order" data-testid="seam-order">
        {order.map((i, n) => (
          <span key={n} className={n === at ? 'chip chip-mine' : 'chip chip-wait'}>{i + 1}</span>
        ))}
      </p>
    </div>
  )
}

/**
 * M33b: 이펙트 프레임 단계의 시간 막대(컷 번호와 시간, 컷마다 시간 고치기), 이음새 보기(끝→처음 반복 재생, 마지막 컷과
 * 첫 컷 겹쳐 보기), [캐릭터 위에서 보기]. 「앞 컷 겹쳐 보기」는 편집기의 보기 단추로 따로 켜고 끕니다.
 */
export function EffectFramesCard({ target, view, why, onDurations }: {
  target: StageTarget
  view: EffectFramesView
  /** 시간을 저장할 수 없는 까닭(작업본 없음, 처리 중), 또는 null. */
  why: string | null
  onDurations: (durations: Record<string, number>) => void
}): React.JSX.Element {
  const key = view.frames.map((f) => `${f.id}:${f.durationMs}`).join(',')
  const [typed, setTyped] = useState<Record<string, string>>({})
  useEffect(() => setTyped({}), [key])
  const shown = view.frames.map((f) => ({ ...f, text: typed[f.id] ?? String(f.durationMs) }))
  const timeValid = (text: string) => /^\d+$/.test(text) && Number(text) >= 20 && Number(text) <= 60000
  const bad = shown.findIndex((f) => !timeValid(f.text))
  const changed = shown.filter((f) => f.text !== String(f.durationMs))
  const saveWhy = why ?? (bad >= 0 ? `컷 ${bad + 1} · 20–60000ms 사이의 정수` : changed.length ? null : '변경 없음')
  const bar = timeBar(shown.map((f) => (timeValid(f.text) ? Number(f.text) : f.durationMs)))
  const total = bar.reduce((sum, seg) => sum + seg.ms, 0)

  const [seamPlaying, setSeamPlaying] = useState(true)
  const [overlap, setOverlap] = useState(false)
  const [opacity, setOpacity] = useState(50)
  const [stageOpen, setStageOpen] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const latest = view.latest ?? null
  const compare: StageCompare | null = latest ? {
    choices: [{ key: 'latest', label: `${latest.version}판` }],
    picked, onPick: setPicked,
    effect: picked ? framesStageEffect({ ...view, ...latest }) : null
  } : null
  const last = view.frames[view.frames.length - 1]
  const first = view.frames[0]

  return (
    <section className="card effect-frames-card" aria-label="시간과 이음새">
      <p className="strong">시간 막대 · {view.frames.length}컷 · {total}ms · {view.loop ? '반복' : '한 번'}</p>
      <p className="hint">막대 길이 · 컷 시간</p>
      <div className="time-bar" aria-label="시간 막대">
        {bar.map((seg) => (
          <span key={seg.cut} className="time-seg" style={{ left: `${seg.left}%`, width: `${seg.width}%` }} title={`컷 ${seg.cut} · ${seg.ms}ms`}>
            {seg.cut} · {seg.ms}
          </span>
        ))}
      </div>
      <div className="cut-times">
        {shown.map((f, i) => (
          <label key={f.id} className="cut-time">
            <span className="hint">컷 {i + 1}</span>
            <input className="input input-sm mono" inputMode="numeric" aria-label={`컷 ${i + 1} 시간`} value={f.text}
              onChange={(e) => setTyped({ ...typed, [f.id]: e.target.value.trim() })} />
          </label>
        ))}
      </div>
      <div className="run-actions">
        <button type="button" className="btn btn-sm" disabled={saveWhy !== null}
          onClick={() => onDurations(Object.fromEntries(changed.map((f) => [f.id, Number(f.text)])))}>시간 저장</button>
        <button type="button" className="btn btn-sm" onClick={() => setStageOpen(true)}>캐릭터 위에서 보기</button>
      </div>
      <p className="hint why-slot">{saveWhy ?? `${changed.length}컷 시간 변경 · 편집기에서 한 번에 되돌리기`}</p>

      <p className="strong">이음새 · 끝 두 컷 → 처음 두 컷 반복</p>
      {view.loop ? (
        <div className="seam-row">
          <SeamWindow view={view} playing={seamPlaying} />
          <div className="seam-window-box">
            <div className="seam-window" style={{ aspectRatio: `${view.width} / ${view.height}` }}>
              {overlap && last && first ? (
                <>
                  <img src={last.preview} alt={`마지막 컷 ${view.frames.length}`} />
                  <img src={first.preview} alt="첫 컷 1" style={{ opacity: opacity / 100 }} />
                </>
              ) : <span className="hint seam-off">겹쳐 보기 끔</span>}
            </div>
            <p className="seam-order hint">마지막 컷 {view.frames.length} 위에 첫 컷 1</p>
          </div>
        </div>
      ) : (
        <p className="hint seam-placeholder">한 번 재생 · 이음새 없음</p>
      )}
      <div className="run-actions">
        <button type="button" className="btn btn-sm seam-play" disabled={!view.loop} onClick={() => setSeamPlaying(!seamPlaying)}>{seamPlaying ? '멈춤' : '재생'}</button>
        <button type="button" className="pill" aria-pressed={overlap} disabled={!view.loop} onClick={() => setOverlap(!overlap)}>겹쳐 보기 {overlap ? '켬' : '끔'}</button>
        <OpacityControl value={opacity} onChange={setOpacity} visible={view.loop && overlap} label="첫 컷" />
      </div>

      {stageOpen ? (
        <div className="fxs-dialog" role="dialog" aria-label="캐릭터 위에서 보기">
          <div className="fxs-dialog-body">
            <div className="fxs-dialog-head">
              <span className="strong">캐릭터 위에서 보기 · 지금 작업본</span>
              <button type="button" className="btn btn-sm" onClick={() => setStageOpen(false)}>닫기</button>
            </div>
            <EffectStageHost root={target.root} assetId={target.assetId} effect={framesStageEffect(view)} compare={compare} />
          </div>
        </div>
      ) : null}
    </section>
  )
}
