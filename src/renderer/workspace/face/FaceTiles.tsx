import { useState, type ReactNode } from 'react'
import type { FaceCheck, FaceExpressionView, FaceView } from '../../../shared/face'
import { faceBox, FacePane, useRoom } from './FacePane'
import type { Faces } from './useFaces'

/** One tile an expression, all on one screen, every face at the same scale. A tile that is pressed fills the screen with its whole picture. */
export function FaceTiles({ view, shown: all, faces, poses, picture, sub, checks, foot }: {
  view: FaceView
  shown: FaceExpressionView[]
  faces: Faces
  poses: Parameters<typeof faceBox>[1]
  picture: (face: FaceExpressionView) => ReactNode
  sub?: (face: FaceExpressionView) => string | null | undefined
  checks: (face: FaceExpressionView) => FaceCheck[]
  foot: (face: FaceExpressionView) => ReactNode
}): React.JSX.Element {
  const [place, room] = useRoom<HTMLDivElement>()
  const [picked, setPicked] = useState<string | null>(null)
  const whole = all.find(({ id }) => id === picked)
  const shown = whole ? [whole] : all
  const box: ReturnType<typeof faceBox> = whole ? [0, 0, view.width, view.height] : faceBox(view, poses, Math.round(view.height / 8), false)
  /** As many in a row as makes the faces largest. */
  const fit = (columns: number): number => room ? Math.min(room.w / columns / (box[2] - box[0]), room.h / Math.ceil(shown.length / columns) / (box[3] - box[1])) : 0
  const columns = shown.map((_, i) => i + 1).reduce((best, count) => fit(count) > fit(best) ? count : best, shown.length)
  const rows = Math.ceil(shown.length / columns)
  /** The last row shares its whole width, so no place stays empty. */
  const tile = { flex: `1 0 calc(${100 / columns}% - 6px)`, height: `calc(${100 / rows}% - ${6 * (rows - 1) / rows}px)` }
  return <div ref={place} className="fw-tiles">
    {shown.map((face) => {
      const run = faces.runOf(face.id)
      const failure = !run && faces.failureOf(face.id, ['peak', 'redraw', 'word', 'cuts'])
      const marks = checks(face)
      const small = sub?.(face)
      return <article key={face.id} className="fw-tile" style={tile} aria-label={face.name} data-tone={marks.some(({ level }) => level === 'block') || failure ? 'block' : marks.length ? 'warn' : undefined}>
        <FacePane size={view} box={box} most={fit(columns)}>{() => picture(face)}</FacePane>
        <button type="button" className="fw-whole" aria-label={whole ? '모두 보기' : `${face.name} 전체 보기`} onClick={() => setPicked(whole ? null : face.id)} />
        {small && <img className="fw-sub" src={small} alt={`${face.name} 시안`} draggable={false} />}
        <div className="fw-marks">
          {run && <span className="fw-tag"><span className="ws-spin">↻</span>{run.state === 'queued' ? '기다리는 중' : '그리는 중'}</span>}
          {failure && <span className="fw-tag" data-tone="block">{failure}</span>}
          {marks.map(({ level, text }, i) => <span key={i} className="fw-tag" data-tone={level === 'block' ? 'block' : 'warn'}>{text}</span>)}
        </div>
        <div className="fw-foot"><strong>{face.name}</strong>{foot(face)}</div>
      </article>
    })}
  </div>
}
