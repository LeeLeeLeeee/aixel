import { useEffect, useRef, useState } from 'react'
import { PROP_FINISH_STAGE, type PropSettings } from '../../../shared/kinds'
import { propCanvasPlan, type PropCanvasSide, type PropCanvasView } from '../../../shared/propCanvas'
import type { StageTarget } from '../../../shared/stages'

const SIDES: { value: PropCanvasSide; label: string }[] = [
  { value: 'both', label: '양옆에 나눠서' }, { value: 'left', label: '왼쪽에서' }, { value: 'right', label: '오른쪽에서' }
]

/** W61c: 「그림판 크기 바꾸기」 on a one-picture prop's 손질 (차지하는 칸과 위쪽 여유를 늘리거나 줄이기). */
export function PropCanvasCard({ target, view, draftHash, why, onOpen }: {
  target: Omit<StageTarget, 'stageId'>
  view: PropCanvasView
  draftHash: string | null
  why: string | null
  onOpen: (stageId: string, message?: string) => void
}) {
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
    view: view.view, exitFrame: view.exitFrame, shadow: false, light: null
  }
  const plan = propCanvasPlan(settings, size, side)
  const same = typeof plan !== 'string' && plan.to.width === view.width && plan.to.height === view.height
  const stop = why ?? view.why ?? (typeof plan === 'string' ? plan : same ? '칸 수를 바꾸면 그림판 크기를 바꿀 수 있습니다.' : null)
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
      const next = finish === 'moved' ? '마무리는 기준점, 부딪히는 영역, 빛 자리를 같은 만큼 옮겨 다시 시작했습니다. 검사를 보고 확정해 주세요.'
        : finish === 'again' ? '마무리를 새 그림판에서 다시 실행해 주세요.' : '이어서 마무리를 실행해 주세요.'
      close()
      onOpen(PROP_FINISH_STAGE, `그림판을 ${to.width}×${to.height}px로 바꿔 손질 ${touchVersion}판을 확정했습니다. ${next}`)
    } catch (cause) {
      if (live.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (live.current) setBusy(false)
    }
  }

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
        <button type="button" className="btn" disabled={!!(why ?? view.why)} title={why ?? view.why ?? undefined}
          onClick={() => setOpen(true)}>그림판 크기 바꾸기</button>
      ) : <>
        <div className="kind-field-row">
          <label className="kind-field"><span className="hint">가로 칸</span>
            <input className="input input-sm" type="number" min={1} max={8} value={form.cols} disabled={view.exitFrame || busy}
              onChange={(e) => set({ cols: e.target.value })} /></label>
          <label className="kind-field"><span className="hint">세로 칸</span>
            <input className="input input-sm" type="number" min={1} max={8} value={form.rows} disabled={view.exitFrame || busy}
              onChange={(e) => set({ rows: e.target.value })} /></label>
          <label className="kind-field"><span className="hint">위쪽 여유</span>
            <input className="input input-sm" type="number" min={0} max={8} value={form.heightAllowance} disabled={busy}
              onChange={(e) => set({ heightAllowance: e.target.value })} /></label>
        </div>
        {view.exitFrame ? <p className="hint">문틀 소품은 바닥 1×1칸 그대로 두고 위쪽 여유만 바꿉니다.</p> : null}
        {wider !== 0 ? (
          <label className="kind-field"><span className="hint">{wider > 0 ? '옆 칸을 늘릴 곳' : '옆 칸을 줄일 곳'}</span>
            <select className="input input-sm" value={side} disabled={busy} onChange={(e) => {
              setSide(e.target.value as PropCanvasSide)
              setCut(null)
            }}>
              {SIDES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        ) : null}
        {change && !same ? (
          <p className="hint">
            바꾼 뒤 그림 {change.to.width}×{change.to.height}px. 그림은 발 자리 그대로 있고,
            {rows > 0 ? ` 위에 빈 줄 ${rows}px이 생깁니다.` : rows < 0 ? ` 위에서 ${-rows}px을 잘라 냅니다.` : ''}
            {wider > 0 ? ` 옆에 빈 자리 ${wider}px이 생깁니다.` : wider < 0 ? ` 옆에서 ${-wider}px을 잘라 냅니다.` : ''}
            {' '}바꾸면 지금 손질 작업본을 새 판으로 확정하고 마무리를 다시 시작합니다. 부딪히는 영역이 잘리거나 기준점·영역·빛 자리를 마무리에서 다시 정해야 할 수 있습니다.
          </p>
        ) : null}
        {cut !== null ? <p role="status">칠한 칸 {cut.toLocaleString()}개가 잘려 나갑니다.</p> : null}
        <div className="run-actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>그만두기</button>
          <button type="button" className="btn" disabled={busy || !!stop || !draftHash} title={stop ?? undefined}
            onClick={() => void resize(cut !== null)}>
            {busy ? '바꾸는 중…' : cut !== null ? '잘라 내고 손질 확정' : '바꾸고 손질 확정'}
          </button>
        </div>
      </>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
