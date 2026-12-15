import { useEffect, useState } from 'react'

export function DesignMannequinReference({ root, assetId, disabled, setBusy }: {
  root: string; assetId: string; disabled: boolean; setBusy: (busy: boolean) => void
}) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let active = true
    void window.aixelStageSetup.mannequinReference({ root, assetId }).then((reply) => {
      if (!active) return
      if (reply.ok) setEnabled(reply.enabled)
      else setError(reply.error)
    }, () => { if (active) setError('마네킹 자세 참고 설정을 읽지 못했습니다.') })
    return () => { active = false }
  }, [root, assetId, retry])

  const change = async (next: boolean): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const reply = await window.aixelStageSetup.mannequinReference({ root, assetId }, next)
      if (reply.ok) setEnabled(reply.enabled)
      else setError(reply.error)
    } catch {
      setError('마네킹 자세 참고 설정을 저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return <div>
    <label className="check-line">
      <input type="checkbox" checked={enabled === true} disabled={disabled || enabled === null}
        onChange={(event) => void change(event.target.checked)} />
      마네킹 자세 참고
    </label>
    {error ? <p className="hint hint-warn" role="status">{error}</p> : null}
    {error && enabled === null ? <button type="button" className="btn btn-sm" onClick={() => { setError(null); setRetry((n) => n + 1) }}>설정 다시 읽기</button> : null}
  </div>
}
