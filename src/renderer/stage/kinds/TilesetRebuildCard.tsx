import { useEffect, useRef, useState } from 'react'
import type { StageTarget, TilesetMaterialUpdate, TilesetRebuild, TilesetRebuildPaletteChoice } from '../../../shared/stages'
import { TILESET_FINISH_STAGE } from '../../../shared/tileKinds'
import { TILESET_WEIGHTS_ID } from '../TileCard'
import { TilePaletteDialog } from './TilePaletteDialog'

export function TilesetRebuildCard({ target, updates, why, onOpen, onReady }: {
  target: StageTarget
  updates?: TilesetMaterialUpdate[]
  why?: string | null
  onOpen: (stageId: string, message?: string) => void
  onReady?: (result: Extract<TilesetRebuild, { kind: 'ready' }>) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [asked, setAsked] = useState<Exclude<TilesetRebuild, { kind: 'ready' }> | null>(null)
  const [allowed, setAllowed] = useState<string[]>([])
  const [weightsLost, setWeightsLost] = useState(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])

  if (!updates?.length && !busy && !asked && !weightsLost && !error) return null
  const run = async (seen: string[] = allowed, reviewed?: TilesetRebuildPaletteChoice) => {
    setBusy(true)
    setError(null)
    setWeightsLost(false)
    setAsked(null)
    setAllowed(seen)
    try {
      const answer = await window.aixelStages.rebuildTileset(target, seen, reviewed)
      if (!live.current) return
      if (!answer.ok) return setError(answer.error)
      if (answer.result.kind !== 'ready') return setAsked(answer.result)
      setAllowed([])
      if (onReady) return onReady(answer.result)
      if (answer.result.weights === 'lost') return setWeightsLost(true)
      const status = answer.result.weights === 'kept' ? ' · 변형 비율 옮김' : ''
      onOpen(TILESET_FINISH_STAGE, `새 재질로 만든 마무리 작업본 준비됨${status}`)
    } catch (cause) {
      if (live.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (live.current) setBusy(false)
    }
  }

  const editWeights = (): void => {
    if (target.stageId === TILESET_FINISH_STAGE) document.getElementById(TILESET_WEIGHTS_ID)?.focus()
    else onOpen(TILESET_FINISH_STAGE, '변형 장수 변경 · 이전 비율을 옮기지 못함')
  }

  return (
    <section className="card">
      <h3>할 일</h3>
      {updates?.map(({ slot, name, latest }) => <p key={slot}>{name} · 새 {latest.version}판</p>)}
      {asked?.kind === 'touch' ? <>
        <p role="status">이전 손질본 · 고친 칸 {asked.cells.toLocaleString()}개</p>
        <div className="run-actions">
          <button type="button" className="btn" onClick={() => onOpen('04-touch')}>손질본 보기</button>
          <button type="button" className="btn-primary" disabled={!!why} title={why ?? undefined}
            onClick={() => void run([...allowed, asked.touch])}>이전 손질본을 참고로 두고 계속</button>
        </div>
      </> : asked?.kind === 'finish' ? <>
        <p role="status">계속하면 확정하지 않은 마무리 작업본이 바뀝니다. 변형 장수가 같으면 비율을 옮깁니다.</p>
        <div className="run-actions">
          <button type="button" className="btn" onClick={() => onOpen(TILESET_FINISH_STAGE)}>마무리 작업본 보기</button>
          <button type="button" className="btn-primary" disabled={!!why} title={why ?? undefined}
            onClick={() => void run([...allowed, asked.finish])}>작업본을 바꾸고 계속</button>
        </div>
      </> : updates?.length || busy ? <button type="button" className="btn-primary" disabled={busy || !!why}
        onClick={() => void run()}>{busy ? '타일셋 다시 만드는 중' : '타일셋까지 다시 만들기'}</button> : null}
      {asked?.kind === 'palette' && <TilePaletteDialog preview={asked.preview}
        refresh={(colors) => window.aixelStages.previewTilePalette({ ...target, stageId: '02-pixel' }, asked.version, undefined, colors)}
        onClose={() => setAsked(null)} onDesign={() => onOpen('01-design')}
        onRun={(additions) => void run(allowed, { version: asked.version, palette: { base: asked.preview.palette, additions } })} />}
      <p className="hint why-slot">{busy ? '' : why ?? ''}</p>
      {weightsLost && <div className="run-actions">
        <span role="status">변형 장수 변경 · 이전 비율을 옮기지 못함</span>
        <button type="button" className="btn btn-sm" onClick={editWeights}>비율 정하기</button>
      </div>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
