import { useState } from 'react'
import { FACE_LIMITS, FACE_STARTERS, type FaceExpressionView, type FaceView } from '../../../shared/face'
import { FacePane } from './FacePane'
import type { Faces } from './useFaces'

/** 시안: 평온 on the left, a tile for each expression, ticked to be made. */
export function FaceConcepts({ view, faces, onAsk }: { view: FaceView; faces: Faces; onAsk: (id: string, reason?: string) => void }): React.JSX.Element {
  const [asking, setAsking] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const rows = Math.ceil((view.expressions.length + 1) / 3)
  const tile = (face: FaceExpressionView): React.JSX.Element => {
    const run = faces.runOf(face.id)
    const failure = faces.failureOf(face.id, ['concept'])
    const at = face.concepts.findIndex(({ id }) => id === face.concept)
    const picked = face.concepts[at]
    const turn = (by: number): void => { void faces.act({ type: 'change', id: face.id, concept: face.concepts[(at + by + face.concepts.length) % face.concepts.length].id }) }
    return <article key={face.id} className="fw-tile" data-on={face.use} aria-label={face.name}>
      <button type="button" className="fw-tile-pick" role="checkbox" aria-checked={face.use} aria-label={`${face.name} 만들기`} onClick={() => void faces.act({ type: 'change', id: face.id, use: !face.use })}>
        {picked ? <img src={picked.picture} alt={`${face.name} 시안`} draggable={false} /> : <span className="fw-empty">{face.request}</span>}
        <i aria-hidden="true">{face.use ? '✓' : ''}</i>
      </button>
      {run && <span className="fw-tag fw-tag-top"><span className="ws-spin">↻</span>그리는 중</span>}
      {!run && failure && <span className="fw-tag fw-tag-top" data-tone="block">{failure}</span>}
      <div className="fw-foot"><strong>{face.name}</strong>
        {asking === face.id ? <form onSubmit={(event) => {
          event.preventDefault()
          onAsk(face.id, String(new FormData(event.currentTarget).get('reason')).trim() || undefined)
          setAsking(null)
        }}><input name="reason" className="input" autoFocus maxLength={FACE_LIMITS.request} aria-label="바꿀 점" placeholder="바꿀 점" onKeyDown={(event) => { if (event.key === 'Escape') setAsking(null) }} /></form> : <>
          {face.concepts.length > 1 && <span className="fw-turn"><button type="button" className="ws-btn" aria-label="앞 시안" onClick={() => turn(-1)}>‹</button>{at + 1} / {face.concepts.length}<button type="button" className="ws-btn" aria-label="다음 시안" onClick={() => turn(1)}>›</button></span>}
          <button type="button" className="ws-btn" disabled={!!run} onClick={() => picked ? setAsking(face.id) : onAsk(face.id)}>{picked ? '다시 요청' : '그리기'}</button>
          <button type="button" className="ws-btn ws-btn-quiet" aria-label={`${face.name} 빼기`} disabled={!!run || !!face.peak || !!picked} title={picked ? '시안이 있으면 체크를 꺼 주세요' : undefined}
            hidden={!!picked} onClick={() => void faces.act({ type: 'remove', id: face.id })}>×</button>
        </>}
      </div>
    </article>
  }
  return <div className="fw-concepts">
    <div className="fw-rest"><FacePane size={view}>{() => <img className="fw-px" src={view.picture} alt="평온" draggable={false} />}</FacePane><span>평온</span></div>
    <div className="fw-grid" style={{ gridTemplate: `repeat(${rows}, minmax(0, 1fr)) / repeat(3, minmax(0, 1fr))` }}>
      {view.expressions.map(tile)}
      {adding ? <form className="fw-tile fw-new" onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const [name, request] = [String(form.get('name')).trim(), String(form.get('request')).trim()]
        if (!name || !request) return
        void faces.act({ type: 'add', name, request, timing: FACE_STARTERS.find(({ timing }) => timing === form.get('timing'))?.timing }).then((read) => { if (read) setAdding(false) })
      }} onKeyDown={(event) => { if (event.key === 'Escape') setAdding(false) }}>
        <input name="name" className="input" autoFocus required maxLength={FACE_LIMITS.name} aria-label="표정 이름" placeholder="이름" />
        <textarea name="request" className="input" required maxLength={FACE_LIMITS.request} aria-label="어떤 얼굴" placeholder="어떤 얼굴" />
        <span><select name="timing" className="input" aria-label="움직임">{FACE_STARTERS.map(({ timing, name }) => <option key={timing} value={timing}>{name}처럼 움직임</option>)}</select>
          <button type="button" className="ws-btn" onClick={() => setAdding(false)}>취소</button><button className="ws-btn ws-btn-primary">더하기</button></span>
      </form> : <button type="button" className="fw-tile fw-add" onClick={() => setAdding(true)}><b>＋</b>표정</button>}
    </div>
  </div>
}
