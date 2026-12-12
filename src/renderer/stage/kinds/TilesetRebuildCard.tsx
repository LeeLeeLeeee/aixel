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
  const [asked, setAsked] = useState<Exclude<TilesetRebuild, { kind: 'ready' }> | null>(null)
  const [allowed, setAllowed] = useState<string[]>([])
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  if (!updates?.length && !busy) return null
  const run = async (seen: string[] = allowed) => {
    setBusy(true)
    setError(null)
    setAsked(null)
    setAllowed(seen)
    try {
      const answer = await window.aixelStages.rebuildTileset(target, seen)
      if (!live.current) return
      if (!answer.ok) return setError(answer.error)
      if (answer.result.kind !== 'ready') return setAsked(answer.result)
      setAllowed([])
      const weights = answer.result.weights === 'kept' ? ' 저장한 변형 비율도 옮겼습니다.'
        : answer.result.weights === 'lost' ? ' 변형 장수가 바뀌어 저장한 비율은 옮기지 못했습니다. 비율을 다시 정해 주세요.' : ''
      onOpen(TILESET_FINISH_STAGE, `새 재질로 만든 타일을 보고 확정해 주세요.${weights}`)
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
      {asked?.kind === 'touch' ? <>
        <p role="status">이전 손질본에 고친 칸이 {asked.cells.toLocaleString()}개 있습니다.</p>
        <div className="run-actions">
          <button type="button" className="btn" onClick={() => onOpen('04-touch')}>손질본 보기</button>
          <button type="button" className="btn-primary" disabled={!!why} title={why ?? undefined}
            onClick={() => void run([...allowed, asked.touch])}>이전 손질본을 참고로 두고 계속</button>
        </div>
      </> : asked?.kind === 'finish' ? <>
        <p role="status">확정하지 않은 마무리 작업본이 있습니다. 계속하면 새 재질로 마무리를 다시 만들고, 저장한 변형 비율은 장수가 같으면 옮깁니다.</p>
        <div className="run-actions">
          <button type="button" className="btn" onClick={() => onOpen(TILESET_FINISH_STAGE)}>마무리 작업본 보기</button>
          <button type="button" className="btn-primary" disabled={!!why} title={why ?? undefined}
            onClick={() => void run([...allowed, asked.finish])}>작업본을 바꾸고 계속</button>
        </div>
      </> : <button type="button" className="btn-primary" disabled={busy || !!why} title={why ?? undefined}
        onClick={() => void run()}>{busy ? '타일셋을 다시 만드는 중…' : '타일셋까지 다시 만들기'}</button>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
