import { useEffect, useState } from 'react'
import type { MotionView } from '../../../shared/motions'
import type { RunResult } from '../../../shared/runs'
import { fitZoom, gameZoom, useArea } from '../../common/pictureZoom'
import './motionPose.css'

interface Props {
  name: string
  result: RunResult
  sheet: NonNullable<RunResult['poseSheet']>
  view: MotionView | null
  busy: string | null
  takeWhy: string | null
  note: string | null
  onBack: () => void
  onPose: (() => void) | null
  onCanvas: () => void
  onTake: () => void
  onDiscard: () => void
}

/** What one cut takes besides its three pictures: its number, their names and the 자세 글. */
const CUT_WORDS = 170
/** The playing picture's part of the height, so the three rows keep theirs. */
const PLAY_SHARE = 0.4

/** One cell of a grid picture. */
function Cell({ src, at, columns, rows, width, height, label, pixel }: { src: string; at: number; columns: number; rows: number; width: number; height: number; label: string; pixel?: boolean }): React.JSX.Element {
  return <div role="img" aria-label={label} className="mc-cell" style={{ width, height, backgroundImage: `url("${src}")`, backgroundSize: `${width * columns}px ${height * rows}px`,
    backgroundPosition: `${-(at % columns) * width}px ${-Math.floor(at / columns) * height}px`, imageRendering: pixel ? 'pixelated' : 'auto' }} />
}

/** W126: before 받기, each cut's model, the picture the AI drew and its pixels, one under the other. */
export function MotionCompareWork({ name, result, sheet, view, busy, takeWhy, note, onBack, onPose, onCanvas, onTake, onDiscard }: Props): React.JSX.Element {
  const { width, height, frameIds, cutIds } = sheet
  const pixels = result.afterPreview
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [playing, play] = useState(true)
  const [shown, show] = useState(0)
  const [mode, setMode] = useState<'game' | 'fit' | null>(null)
  const { ref, area } = useArea<HTMLDivElement>()
  useEffect(() => {
    if (!pixels) return
    const image = new Image()
    image.onload = () => setSize({ width: image.naturalWidth, height: image.naturalHeight })
    image.src = pixels
    return () => { image.onload = null }
  }, [pixels])
  const cuts = view?.aiPlan?.cuts ?? []
  const ms = cuts.find(({ cutId }) => cutId === cutIds[shown])?.durationMs ?? 100
  useEffect(() => {
    if (!playing || cutIds.length < 2) return
    const timer = setTimeout(() => show((shown + 1) % cutIds.length), ms)
    return () => clearTimeout(timer)
  }, [playing, shown, ms, cutIds.length])
  const game = gameZoom()
  const room = area ?? { width: 1000, height: 640 }
  const playRoom = { width: room.width * 0.7, height: room.height * PLAY_SHARE }
  const seen = mode ?? (height * game.zoom <= playRoom.height ? 'game' : 'fit')
  const playZoom = seen === 'game' ? game.zoom : fitZoom({ width, height }, playRoom)
  const rows = sheet.picture ? 3 : 2
  // The rows of a tall character are as small as they must be to show it from head to foot.
  const rowRoom = (room.height - Math.min(playRoom.height, height * playZoom) - CUT_WORDS) / rows
  const zoom = Math.min(Math.max(1, Math.round(128 / width)), fitZoom({ width, height }, { width: Infinity, height: Math.max(48, rowRoom) }))
  const box = { width: width * zoom, height: height * zoom }
  const grid = size && { columns: Math.max(1, Math.round(size.width / width)), rows: Math.max(1, Math.round(size.height / height)) }
  const pixelCell = (id: string, scale: number, label: string): React.ReactNode => pixels && grid && <Cell pixel={scale >= 1} src={pixels} label={label}
    // A one-cut result is that cut alone.
    at={grid.columns * grid.rows === 1 ? 0 : frameIds.indexOf(id)} {...grid} width={width * scale} height={height * scale} />
  const number = (id: string): number => cuts.findIndex(({ cutId }) => cutId === id) + 1
  return <main className="motion-pose motion-compare" aria-busy={!!busy}>
    <header>
      <button disabled={!!busy} onClick={onBack}>‹ 동작</button>
      <strong>{name} / 견주기</strong>
      <span>모형과 다른 컷이 있으면 받은 뒤 그 컷만 다시 그릴 수 있습니다.</span>
      {onPose && <button disabled={!!busy} onClick={onPose}>자세</button>}
      <button onClick={onCanvas}>그림 위에서 보기</button>
      <button disabled={!!busy} onClick={onDiscard}>버리기</button>
      <button className="primary" disabled={!!takeWhy} title={takeWhy ?? undefined} onClick={onTake}>{cutIds.length}컷 받기</button>
    </header>
    <div role="status">{busy ?? note ?? takeWhy}</div>
    <div className="mc-body" ref={ref}>
    <div className="mc-play">
      <button onClick={() => play(!playing)}>{playing ? '■ 멈춤' : '▶ 원래 속도'}</button>
      <button aria-pressed={seen === 'game'} onClick={() => setMode('game')}>게임 배율 · {game.times}배</button>
      <button aria-pressed={seen === 'fit'} onClick={() => setMode('fit')}>전체 맞춤</button>
      <div className="mc-shown" style={{ maxHeight: playRoom.height }}>{pixelCell(cutIds[shown], playZoom, seen === 'game' ? '게임 배율 재생' : '전체 맞춤 재생')}</div>
    </div>
    <div className="mc-cuts" aria-label="컷별 견주기">
      {cutIds.map((id, i) => <article key={id} aria-current={i === shown} onClick={() => { play(false); show(i) }}>
        <strong>{number(id)}번 컷</strong>
        <span>모형</span><Cell src={sheet.model} at={i} columns={sheet.columns} rows={sheet.rows} {...box} label={`${number(id)}번 모형`} />
        {sheet.picture && <><span>AI 그림</span><Cell src={sheet.picture} at={i} columns={sheet.columns} rows={sheet.rows} {...box} label={`${number(id)}번 AI 그림`} /></>}
        <span>픽셀</span>{pixelCell(id, zoom, `${number(id)}번 픽셀`)}
        {sheet.notes?.[id]?.map((note) => <p key={note} className="mc-note">{note}</p>)}
        <p>{cuts.find(({ cutId }) => cutId === id)?.poseText}</p>
      </article>)}
    </div>
    </div>
  </main>
}
