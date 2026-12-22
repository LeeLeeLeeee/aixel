import { useCallback, useEffect, useRef, useState } from 'react'
import { FINISH_OFF, FINISH_STEP_ON, finishWords, type FinishSettings } from '../../shared/finish'
import type { AssetFinishView } from '../../shared/stages'
import { usePopClose } from './usePopClose'

/**
 * M14b 「마무리」: outline, shade colour and anti-aliasing drawn over every picture sent to the game. Each change is
 * saved at once; the confirmed pictures stay as drawn, so nothing needs confirming again.
 */
export function FinishSetting({ root, assetId, view, onSaved, setMessage, inline, disabled, onSaving }: {
  root: string
  assetId: string
  view: AssetFinishView
  onSaved: () => void | Promise<void>
  inline?: boolean
  disabled?: boolean
  onSaving?: (busy: boolean) => void
  setMessage: (text: string) => void
}) {
  const [pending, setPending] = useState<FinishSettings | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => setPending(null), [root, assetId])
  // A read that began before the change answers with the old value: keep showing the change while it is being saved.
  useEffect(() => { if (!saving) setPending(null) }, [view.settings])
  const now = pending ?? view.settings ?? FINISH_OFF
  const save = async (next: FinishSettings) => {
    setPending(next)
    setSaving(true)
    onSaving?.(true)
    try {
      const result = await window.aixelStages.setAssetFinish({ root, assetId }, next)
      if (result.ok) {
        await onSaved()
        return
      }
      setMessage(result.error)
      setPending(null)
    } catch (error) {
      setMessage(String(error))
      setPending(null)
    } finally {
      setSaving(false)
      onSaving?.(false)
    }
  }
  const busy = saving || disabled
  const step = <K extends keyof FinishSettings>(key: K, on: boolean) => void save({ ...now, [key]: on ? FINISH_STEP_ON[key] : false })
  // W66 U15: Esc, a press outside or 「닫기」 closes it, as 검사 설정 does.
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDetailsElement>(null)
  const close = useCallback(() => setOpen(false), [])
  usePopClose(open, box, close)
  const title = `보낼 때 덧그리기 · ${finishWords(now)}`
  const controls = (
    <>
      <label>
        <input type="checkbox" checked={!!now.outline} disabled={busy} onChange={(e) => step('outline', e.currentTarget.checked)} /> 보낼 때 외곽선
      </label>
      {now.outline ? (
        <span className="asset-finish-opt">
          <select className="input input-sm" aria-label="외곽선 모서리" value={now.outline.neighbors} disabled={busy}
            onChange={(e) => now.outline && void save({ ...now, outline: { ...now.outline, neighbors: Number(e.currentTarget.value) === 8 ? 8 : 4 } })}>
            <option value={4}>4방향</option>
            <option value={8}>8방향</option>
          </select>
          <span className="hint">색: {now.outline.color === 'auto' ? '자동 · 안쪽 색보다 어둡게' : now.outline.color}</span>
        </span>
      ) : null}
      {now.outline ? <p className="hint">외곽선 정리 검사에서 제외</p> : null}
      <label>
        <input type="checkbox" checked={!!now.shade} disabled={busy} onChange={(e) => step('shade', e.currentTarget.checked)} /> 그늘색
      </label>
      {now.shade ? (
        <span className="asset-finish-opt">
          <select className="input input-sm" aria-label="빛 방향" value={now.shade.light} disabled={busy}
            onChange={(e) => void save({ ...now, shade: { light: e.currentTarget.value === 'top-right' ? 'top-right' : 'top-left' } })}>
            <option value="top-left">빛 왼쪽 위</option>
            <option value="top-right">빛 오른쪽 위</option>
          </select>
        </span>
      ) : null}
      <label>
        <input type="checkbox" checked={!!now.antialias} disabled={busy} onChange={(e) => step('antialias', e.currentTarget.checked)} /> 안티에일리어싱
      </label>
      {now.antialias ? (
        <span className="asset-finish-opt">
          <select className="input input-sm" aria-label="안티에일리어싱 최소 길이" value={now.antialias.minRun} disabled={busy}
            onChange={(e) => void save({ ...now, antialias: { minRun: Number(e.currentTarget.value) } })}>
            {[2, 3, 4].map((n) => <option key={n} value={n}>{n}칸 이상 이어진 꺾임만</option>)}
          </select>
        </span>
      ) : null}
      {view.sent ? <p className="hint hint-warn">{view.sent}</p> : null}
    </>
  )
  if (inline) return <div className="send-finish"><h3>{title}</h3>{controls}</div>
  return (
    <details className="asset-finish" ref={box} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="btn btn-sm" aria-label="더 보기: 보낼 때 덧그리기" title="보낼 때 덧그리기">더 보기</summary>
      <div className="asset-finish-pop">
        <div className="pop-head">
          <p className="strong">{title}</p>
          <button type="button" className="btn btn-sm" onClick={close}>닫기</button>
        </div>
        {controls}
      </div>
    </details>
  )
}
