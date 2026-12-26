import { useEffect, useRef, useState } from 'react'
import { PROP_FINISH_STAGE, type PropSettings } from '../../../shared/kinds'
import { propCanvasPlan, type PropCanvasSide, type PropCanvasView } from '../../../shared/propCanvas'
import type { StageTarget } from '../../../shared/stages'

const SIDES: { value: PropCanvasSide; label: string }[] = [
  { value: 'both', label: '양옆에 나눠서' }, { value: 'left', label: '왼쪽에서' }, { value: 'right', label: '오른쪽에서' }
]

interface Props {
  target: Omit<StageTarget, 'stageId'>
  view: PropCanvasView
  draftHash: string | null
  why: string | null
  onOpen: (stageId: string, message?: string) => void
}

/** The new canvas size being chosen, typed or dragged, until 「바꾸고 손질 확정」. */
export function usePropCanvasSize({ target, view, draftHash, why, onOpen }: Props) {
  const start = { cols: String(view.size.cols), rows: String(view.size.rows), heightAllowance: String(view.size.heightAllowance) }
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState(start)
  const [side, setSide] = useState<PropCanvasSide>('both')
  const [cut, setCut] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  const size = { cols: Number(form.cols), rows: Number(form.rows), heightAllowance: Number(form.heightAllowance) }
  const settings: PropSettings = {
    footprint: view.size, tileSize: view.tileSize, heightAllowance: view.size.heightAllowance,
    view: view.view, exitFrame: view.exitFrame, light: null
  }
  const plan = propCanvasPlan(settings, size, side)
  const same = typeof plan !== 'string' && plan.to.width === view.width && plan.to.height === view.height
  const unavailable = why ?? view.why ?? (!draftHash ? '작업본 없음' : null)
  const stop = unavailable ?? (typeof plan === 'string' ? plan : same ? '변경 없음' : null)
  const set = (next: Partial<typeof form>) => {
    setForm({ ...form, ...next })
    setCut(null)
    setError(null)
  }
  const close = () => {
    setOpen(false)
    setForm(start)
    setSide('both')
    setCut(null)
    setError(null)
  }

  const resize = async (allowCut: boolean) => {
    if (!draftHash || typeof plan === 'string') return
    setBusy(true)
    setError(null)
    try {
      const answer = await window.aixelStages.resizePropCanvas(target, size, side, draftHash, allowCut)
      if (!live.current) return
      if (!answer.ok) return setError(answer.error)
      if (answer.result.kind === 'ask') return setCut(answer.result.cut)
      const { touchVersion, to, finish } = answer.result
      const next = finish === 'moved' ? '마무리 준비됨 · 기준점·부딪히는 영역·빛 자리 옮김 · 검사 후 확정' : '다음은 마무리 실행'
      close()
      onOpen(PROP_FINISH_STAGE, `그림판 ${to.width}×${to.height}px · 손질 ${touchVersion}판 확정함 · ${next}`)
    } catch (cause) {
      if (live.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (live.current) setBusy(false)
    }
  }

  return {
    view, open, setOpen, form, set, side, busy, cut, error, size, settings, plan, same, unavailable, stop, close, resize,
    setSide: (next: PropCanvasSide) => { setSide(next); setCut(null) }
  }
}
export type PropCanvasWork = ReturnType<typeof usePropCanvasSize>

/** W61c: 「그림판 크기 바꾸기」 on a one-picture prop's 손질 (차지하는 칸과 위쪽 여유를 늘리거나 줄이기). */
export function PropCanvasCard(props: Props) {
  return <PropCanvasForm work={usePropCanvasSize(props)} />
}

/** `numbers`: 칸 수를 적는 칸. 새 작업 화면은 그림판의 변에 바로 적습니다. */
export function PropCanvasForm({ work, numbers = true }: { work: PropCanvasWork; numbers?: boolean }) {
  const { view, open, setOpen, form, set, side, setSide, busy, cut, error, plan, same, unavailable, stop, close, resize } = work
  const change = typeof plan === 'string' ? null : plan
  const rows = change ? change.to.height - change.from.height : 0
  const wider = change ? change.to.width - change.from.width : 0
  return (
    <section className="card">
      <h3>그림판 크기</h3>
      <p className="hint">
        그림 {view.width}×{view.height}px · 차지하는 칸 {view.size.cols}×{view.size.rows} · 위쪽 여유 {view.size.heightAllowance}
      </p>
      {!open ? (
        <>
          <button type="button" className="btn" disabled={!!unavailable} onClick={() => setOpen(true)}>그림판 크기 바꾸기</button>
          <p className="hint why-slot">{unavailable ?? ''}</p>
        </>
      ) : <>
        {numbers ? <div className="kind-field-row">
          <label className="kind-field"><span className="hint">가로 칸</span>
            <input className="input input-sm" type="number" min={1} max={8} value={form.cols} disabled={view.exitFrame || busy}
              onChange={(e) => set({ cols: e.target.value })} /></label>
          <label className="kind-field"><span className="hint">세로 칸</span>
            <input className="input input-sm" type="number" min={1} max={8} value={form.rows} disabled={view.exitFrame || busy}
              onChange={(e) => set({ rows: e.target.value })} /></label>
          <label className="kind-field"><span className="hint">위쪽 여유</span>
            <input className="input input-sm" type="number" min={0} max={8} value={form.heightAllowance} disabled={busy}
              onChange={(e) => set({ heightAllowance: e.target.value })} /></label>
        </div> : null}
        {view.exitFrame ? <p className="hint">문틀 바닥 1×1칸 고정</p> : null}
        {wider !== 0 ? (
          <label className="kind-field"><span className="hint">{wider > 0 ? '옆 칸을 늘릴 곳' : '옆 칸을 줄일 곳'}</span>
            <select className="input input-sm" value={side} disabled={busy} onChange={(e) => setSide(e.target.value as PropCanvasSide)}>
              {SIDES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        ) : null}
        {change && !same ? (
          <p className="hint">
            새 그림판 · 발 자리 기준 · {change.to.width}×{change.to.height}px
            {rows !== 0 ? ` · 위 ${rows > 0 ? '+' : '−'}${Math.abs(rows)}px` : ''}
            {wider !== 0 ? ` · 옆 ${wider > 0 ? '+' : '−'}${Math.abs(wider)}px` : ''}
          </p>
        ) : null}
        {change && !same ? (
          <p className="hint">
            손질 작업본을 확정한 뒤 마무리를 다시 시작합니다. 기준점·부딪히는 영역·빛 자리를 다시 정해야 할 수 있습니다.
          </p>
        ) : null}
        {cut !== null ? <p role="status">칠한 칸 {cut.toLocaleString()}개 잘림</p> : null}
        <div className="run-actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>그만두기</button>
          <button type="button" className="btn" disabled={busy || !!stop}
            onClick={() => void resize(cut !== null)}>
            {busy ? '바꾸는 중…' : cut !== null ? '잘라 내고 손질 확정' : '바꾸고 손질 확정'}
          </button>
        </div>
        <p className="hint why-slot">{busy ? '바꾸는 중' : stop ?? ''}</p>
      </>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
