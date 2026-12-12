import { useEffect, useRef, useState } from 'react'
import type { StageTarget, TilesetMaterialUpdate, TilesetRebuild } from '../../../shared/stages'
import { TILESET_FINISH_STAGE } from '../../../shared/tileKinds'

export function TilesetRebuildCard({ target, updates, why, onOpen }: {
  target: Omit<StageTarget, 'stageId'>
  updates?: TilesetMaterialUpdate[]
  why?: string | null
  onOpen: (stageId: string, message?: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [touch, setTouch] = useState<Extract<TilesetRebuild, { kind: 'touch' }> | null>(null)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  if (!updates?.length && !busy) return null
  const run = async (seen?: string) => {
    setBusy(true)
    setError(null)
    setTouch(null)
    try {
      const answer = await window.aixelStages.rebuildTileset(target, seen)
      if (!live.current) return
      if (!answer.ok) setError(answer.error)
      else if (answer.result.kind === 'touch') setTouch(answer.result)
      else onOpen(TILESET_FINISH_STAGE, '새 재질로 만든 타일을 보고 확정해 주세요.')
    } catch (cause) {
      if (live.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (live.current) setBusy(false)
    }
  }

  return (
    <section className="card">
      <h3>할 일</h3>
      {updates?.map(({ slot, name, latest }) => <p key={slot}>{name} {latest.version}판이 나왔습니다.</p>)}
      {touch ? <>
        <p role="status">이전 손질본에 고친 칸이 {touch.cells.toLocaleString()}개 있습니다.</p>
        <div className="run-actions">
          <button type="button" className="btn" onClick={() => onOpen('04-touch')}>손질본 보기</button>
          <button type="button" className="btn-primary" disabled={!!why} title={why ?? undefined}
            onClick={() => void run(touch.touch)}>이전 손질본을 참고로 두고 계속</button>
        </div>
      </> : <button type="button" className="btn-primary" disabled={busy || !!why} title={why ?? undefined}
        onClick={() => void run()}>{busy ? '타일셋을 다시 만드는 중…' : '타일셋까지 다시 만들기'}</button>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
