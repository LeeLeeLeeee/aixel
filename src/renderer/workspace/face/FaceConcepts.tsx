import { useMemo, useState } from 'react'
import { FACE_LIMITS, FACE_MOVES, suggestedTiming, type FaceTiming, type FaceValues, type FaceExpressionView, type FaceView } from '../../../shared/face'
import { cutAt, playMs } from '../../../shared/facePlay'
import { faceMotion } from '../../../shared/faceTiming'
import { faceBox, FaceLines, FacePane } from './FacePane'
import { usePlay, type Faces } from './useFaces'

// Before there is a drawn peak, try the timing on the character's own face lines.
function examplePeak(rest: FaceValues, timing: FaceTiming): FaceValues {
  const peak = structuredClone(rest)
  const wide = timing === 'surprise'
  const happy = timing === 'smile' || timing === 'laugh'
  for (const [side, eye] of peak.eyes.entries()) {
    const [left, right] = [eye.upper[0], eye.upper.at(-1)!]
    const x = (left[0] + right[0]) / 2, y = (left[1] + right[1]) / 2, w = (right[0] - left[0]) / 2
    const lift = wide ? 1 : happy ? .55 : timing === 'contempt' ? .15 : .65
    eye.upper = [left, [x, y - w * lift], right]
    eye.lower = happy ? eye.upper : [left, [x, y + w * (wide ? .85 : .35)], right]
    const tilt = (timing === 'angry' ? 1 : timing === 'sad' ? -1 : 0) * (side ? -1 : 1)
    eye.brow = eye.brow.map(([bx, by]) => [bx, by + (bx - x) * tilt * .55 - (wide ? w * .65 : 0)])
  }
  const lip = rest.mouth[0], left = lip[0], right = lip.at(-1)!
  const x = (left[0] + right[0]) / 2, y = (left[1] + right[1]) / 2, w = (right[0] - left[0]) / 2
  const arc = happy ? .45 : timing === 'contempt' ? .15 : -.35
  peak.mouth = [[left, [x, y + w * arc], right]]
  if (wide || timing === 'laugh') peak.mouth.push([left, [x, y + w * .95], right])
  return peak
}

function TimingPreview({ view, rest, timing }: { view: FaceView; rest: FaceValues; timing: FaceTiming }) {
  const [playing, setPlaying] = useState(true)
  const model = useMemo(() => faceMotion(rest, examplePeak(rest, timing), timing, view), [rest, timing, view])
  const time = usePlay(playMs(model.cuts), false, playing)
  return <div className="fw-rest">
    <FacePane size={view} box={faceBox(view, Object.values(model.values), 8, false)}>{() => <>
      <img className="fw-px" data-dim="true" src={view.picture} alt="" draggable={false} />
      <FaceLines size={view} values={model.values[cutAt(model.cuts, time)]} />
    </>}</FacePane>
    <span>{FACE_MOVES.find(move => move.timing === timing)?.name} · 움직임 예시</span>
    <button className="ws-btn" type="button" onClick={() => setPlaying(!playing)}>{playing ? '일시 정지' : '재생'}</button>
  </div>
}

/** 시안: 평온 on the left, a tile for each expression, ticked to be made. */
export function FaceConcepts({ view, faces, onAsk }: { view: FaceView; faces: Faces; onAsk: (id: string, reason?: string) => void }): React.JSX.Element {
  const [asking, setAsking] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [nameInput, setNameInput] = useState('')
  const [choice, setChoice] = useState<FaceTiming | null>(null)
  const timing = choice ?? suggestedTiming(nameInput)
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
    {adding && view.rest ? <TimingPreview key={timing} view={view} rest={view.rest.values} timing={timing} />
      : <div className="fw-rest"><FacePane size={view}>{() => <img className="fw-px" src={view.picture} alt="평온" draggable={false} />}</FacePane><span>평온</span></div>}
    <div className="fw-grid" style={{ gridTemplate: `repeat(${rows}, minmax(0, 1fr)) / repeat(3, minmax(0, 1fr))` }}>
      {view.expressions.map(tile)}
      {adding ? <form className="fw-tile fw-new" onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const [name, request] = [String(form.get('name')).trim(), String(form.get('request')).trim()]
        if (!name || !request) return
        void faces.act({ type: 'add', name, request, timing }).then((read) => { if (read) setAdding(false) })
      }} onKeyDown={(event) => { if (event.key === 'Escape') setAdding(false) }}>
        <input name="name" onChange={event => setNameInput(event.target.value)} className="input" autoFocus required maxLength={FACE_LIMITS.name} aria-label="표정 이름" placeholder="이름" />
        <textarea name="request" className="input" required maxLength={FACE_LIMITS.request} aria-label="어떤 얼굴" placeholder="어떤 얼굴" />
        <span><select name="timing" className="input" aria-label="움직임" value={timing}
          onChange={event => setChoice(event.target.value as FaceTiming)}>{FACE_MOVES.map(({ timing, name }) => <option key={timing} value={timing}>{name}처럼 움직임</option>)}</select>
          <button type="button" className="ws-btn" onClick={() => setAdding(false)}>취소</button><button className="ws-btn ws-btn-primary">더하기</button></span>
      </form> : <button type="button" className="fw-tile fw-add" onClick={() => { setNameInput(''); setChoice(null); setAdding(true) }}><b>＋</b>표정</button>}
    </div>
  </div>
}
