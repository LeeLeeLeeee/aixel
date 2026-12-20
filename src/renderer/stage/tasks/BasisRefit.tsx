import { useEffect, useRef, useState } from 'react'
import type { PoseKeepPreview } from '../../../shared/characterTasks'

export function BasisRefit({ root, assetId, sourceHash, close, onAccepted }: {
  root: string
  assetId: string
  sourceHash: string
  close: () => void
  onAccepted: () => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const open = useRef(false)
  const [preview, setPreview] = useState<PoseKeepPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const showError = (cause: unknown): void => setError(cause instanceof Error ? cause.message : String(cause))
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
    open.current = true
    let reading = true
    void window.aixelStages.previewPoseKeep({ root, assetId, taskId: 'pose' }, sourceHash).then((result) => {
      if (!reading) return
      if (result.ok) setPreview(result.view)
      else setError(result.error)
    }, (cause: unknown) => { if (reading) showError(cause) })
    return () => { open.current = false; reading = false }
  }, [root, assetId, sourceHash])

  const accept = async (choice: 'keep' | 'fresh'): Promise<void> => {
    setSaving(true)
    try {
      const result = await window.aixelStages.preparePose({ root, assetId, taskId: 'pose' }, { kind: 'upstream', choice, sourceHash })
      if (!open.current) return
      if (!result.ok) setError(result.error)
      else onAccepted()
    } catch (cause) {
      if (open.current) showError(cause)
    } finally {
      if (open.current) setSaving(false)
    }
  }

  return <dialog className="card pixel-size-dialog" ref={dialog} aria-label="몸 다시 맞추기" onCancel={(event) => {
    event.preventDefault()
    if (!saving) close()
  }}>
    <h2>몸 다시 맞추기</h2>
    {preview && 'picture' in preview
      ? <img alt="새 기준에 맞춘 몸" src={preview.picture} style={{ maxWidth: '100%', maxHeight: '50vh', imageRendering: 'pixelated' }} />
      : preview ? <p>{preview.blockedWhy}</p> : !error && <p role="status">미리보기 만드는 중</p>}
    {error && <p role="alert">{error}</p>}
    <div className="pixel-size-actions">
      <button type="button" className="btn" disabled={saving} onClick={close}>닫기</button>
      {preview && <button type="button" className="btn btn-primary" disabled={saving}
        onClick={() => void accept('picture' in preview ? 'keep' : 'fresh')}>
        {'picture' in preview ? '받기' : '처음부터 다시'}
      </button>}
    </div>
  </dialog>
}
